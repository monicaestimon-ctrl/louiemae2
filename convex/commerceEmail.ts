'use node';
import { Resend } from 'resend';
import { v } from 'convex/values';
import { internalAction } from './_generated/server';
import { internal } from './_generated/api';
import {
  HOUSE_HUB_URL,
  HOUSE_STAFF_URL,
  resolveApprovedSender,
  resolveEnvHouseRepresentative,
} from '../lib/holmSupport';
import { holmEmailTrackingInternal } from '../lib/holmSupportRefs';

export const deliver = internalAction({
  args: {
    id: v.id('commerceProjects'),
    audience: v.union(v.literal('customer'), v.literal('owner')),
    attempt: v.number(),
  },
  handler: async (ctx, a) => {
    const p = await ctx.runQuery(internal.commerceProjects.record, { id: a.id });
    if (!p || (a.audience === 'customer' ? p.customerEmailStatus : p.ownerEmailStatus) === 'sent')
      return;
    const isHouse = p.channel === 'house';
    const key = process.env.RESEND_API_KEY?.trim();

    if (isHouse) {
      const rep = await ctx
        .runQuery(holmEmailTrackingInternal.resolveRepresentative, {
          ...(p.tradeBuyerId ? { userId: String(p.tradeBuyerId) } : {}),
        })
        .catch(() => resolveEnvHouseRepresentative(process.env));
      const reference = String(p._id).slice(-8).toUpperCase();
      const deliveryKey = `commerce-house:${p._id}:${a.audience}`;
      const from = resolveApprovedSender(process.env);
      const to = a.audience === 'owner' ? rep.email : p.email;
      const replyTo = a.audience === 'customer' ? rep.email : p.tradeBuyerId
        ? (await ctx.runQuery(internal.commerceProjects.verifiedReply, { userId: p.tradeBuyerId, address: p.email })) ?? undefined
        : undefined;
      const subject = `House of Louie Mae — project quote request ${reference}`;
      // Keep trade prices behind sign-in even when the recipient is approved.
      const itemsText = p.requested
        .map((l) => `${l.name} / ${l.variantName} × ${l.quantity}`)
        .join('\n');
      const text = [
        `House of Louie Mae — project quote request ${reference}`,
        '',
        a.audience === 'owner'
          ? `A new House project request is assigned to ${rep.name} for review.`
          : `Thank you. Your House project request is saved under reference ${reference} and assigned to ${rep.name} (${rep.email}).`,
        '',
        itemsText,
        '',
        `${p.name}`,
        `${p.email}`,
        `${p.phone}`,
        `${p.business}`,
        `${p.address.line1}, ${p.address.city}, ${p.address.state} ${p.address.postalCode}, ${p.address.country}`,
        p.notes,
        '',
        'No payment has been taken. Sign in to House of Louie Mae to review approved project pricing, delivery and tax.',
        a.audience === 'owner'
          ? `Staff review: ${HOUSE_STAFF_URL} · Project quotes: https://louiemae.com/furniture/admin`
          : `Reply directly to this email to follow up with ${rep.name}. View your quotes: ${HOUSE_HUB_URL}`,
      ]
        .filter((line) => line !== undefined)
        .join('\n');

      if (!rep.email || !key) {
        await ctx.runMutation(holmEmailTrackingInternal.claimAttempt, {
          key: deliveryKey,
          route: 'house',
          audience: a.audience,
          entityKind: 'project',
          entityId: String(p._id),
          reference,
          ownerKey: rep.repKey,
          from,
          to: to || '',
          replyTo,
          subject,
          text,
          configured: false,
          missingReason: !key ? 'RESEND_API_KEY is not configured' : 'House representative email is missing',
        });
        await ctx.runMutation(internal.commerceProjects.emailStatus, {
          id: a.id,
          audience: a.audience,
          status: 'configuration_required',
        });
        return;
      }

      // Provider idempotency expires after 24 hours. An older uncertain send needs manual reconciliation.
      if (p.createdAt < Date.now() - 20 * 3600000) {
        await ctx.runMutation(holmEmailTrackingInternal.claimAttempt, {
          key: deliveryKey,
          route: 'house',
          audience: a.audience,
          entityKind: 'project',
          entityId: String(p._id),
          reference,
          ownerKey: rep.repKey,
          from,
          to,
          replyTo,
          subject,
          text,
          configured: false,
          missingReason: 'Safe provider idempotency window elapsed; manual review required',
        });
        await ctx.runMutation(internal.commerceProjects.emailStatus, {
          id: a.id,
          audience: a.audience,
          status: 'manual_review_required',
        });
        return;
      }

      const claim = await ctx.runMutation(holmEmailTrackingInternal.claimAttempt, {
        key: deliveryKey,
        route: 'house',
        audience: a.audience,
        entityKind: 'project',
        entityId: String(p._id),
        reference,
        ownerKey: rep.repKey,
        from,
        to,
        replyTo,
        subject,
        text,
        configured: true,
      });
      if (claim.skip) return;

      try {
        const result = await new Resend(key).emails.send(
          {
            from: claim.envelope?.from || from,
            to: claim.envelope?.to || to,
            replyTo: claim.envelope?.replyTo || replyTo,
            subject: claim.envelope?.subject || subject,
            text: claim.envelope?.text || text,
          },
          { idempotencyKey: `commerce:${p._id}:${a.audience}` }
        );
        const providerId = typeof result.data?.id === 'string' ? result.data.id.trim() : '';
        if (result.error || !providerId) throw new Error('Email failed');
        if (claim.deliveryId) {
          await ctx.runMutation(holmEmailTrackingInternal.markAccepted, {
            deliveryId: claim.deliveryId,
            providerId,
            generation: claim.generation,
            attempts: claim.attempts,
          });
        }
        await ctx.runMutation(internal.commerceProjects.emailStatus, {
          id: a.id,
          audience: a.audience,
          status: 'sent',
        });
      } catch {
        const willRetry = a.attempt < 2;
        if (claim.deliveryId) {
          await ctx.runMutation(holmEmailTrackingInternal.markFailed, {
            deliveryId: claim.deliveryId,
            generation: claim.generation,
            attempts: claim.attempts,
            error: 'House project email delivery attempt failed',
            willRetry,
            ...(willRetry ? { nextRetryAt: Date.now() + 60000 * (a.attempt + 1) } : {}),
          });
        }
        await ctx.runMutation(internal.commerceProjects.emailStatus, {
          id: a.id,
          audience: a.audience,
          status: willRetry ? 'retrying' : 'failed',
        });
        if (willRetry)
          await ctx.scheduler.runAfter(60000 * (a.attempt + 1), internal.commerceEmail.deliver, {
            ...a,
            attempt: a.attempt + 1,
          });
      }
      return;
    }

    // Unrelated retail project routing remains unchanged.
    const owner = process.env.FURNITURE_QUOTE_EMAIL;
    if (!owner || !key) {
      await ctx.runMutation(internal.commerceProjects.emailStatus, {
        id: a.id,
        audience: a.audience,
        status: 'configuration_required',
      });
      return;
    }
    // Provider idempotency expires after 24 hours. An older uncertain send needs manual reconciliation.
    if (p.createdAt < Date.now() - 20 * 3600000) {
      await ctx.runMutation(internal.commerceProjects.emailStatus, {
        id: a.id,
        audience: a.audience,
        status: 'manual_review_required',
      });
      return;
    }
    const brand = 'Louie Mae';
    const text = `${brand} — quote request\n\n${a.audience === 'owner' ? 'A new request is ready for review in Project quotes & fulfillment.' : 'Thank you. Your request is saved. We will confirm availability, delivery timing, and your final price before requesting payment.'}\n\n${p.requested.map((l) => `${l.name} / ${l.variantName} × ${l.quantity} — estimated $${(l.unitPrice / 100).toFixed(2)} each`).join('\n')}\n\n${p.name}\n${p.email}\n${p.phone}\n${p.business}\n${p.address.line1}, ${p.address.city}, ${p.address.state} ${p.address.postalCode}, ${p.address.country}\n${p.notes}\n\nEstimates exclude delivery and tax. No payment has been taken.${a.audience === 'owner' ? '\nhttps://louiemae.com/furniture/admin' : '\nReply to this email with any changes.'}`;
    try {
      const result = await new Resend(key).emails.send(
        {
          from: process.env.FURNITURE_EMAIL_FROM || 'Louie Mae <withlove@louiemae.com>',
          to: a.audience === 'owner' ? owner : p.email,
          replyTo: a.audience === 'owner' ? p.email : owner,
          subject: `${brand} — quote request ${String(p._id).slice(-8).toUpperCase()}`,
          text,
        },
        { idempotencyKey: `commerce:${p._id}:${a.audience}` }
      );
      if (result.error) throw new Error('Email failed');
      await ctx.runMutation(internal.commerceProjects.emailStatus, {
        id: a.id,
        audience: a.audience,
        status: 'sent',
      });
    } catch {
      await ctx.runMutation(internal.commerceProjects.emailStatus, {
        id: a.id,
        audience: a.audience,
        status: a.attempt < 2 ? 'retrying' : 'failed',
      });
      if (a.attempt < 2)
        await ctx.scheduler.runAfter(60000 * (a.attempt + 1), internal.commerceEmail.deliver, {
          ...a,
          attempt: a.attempt + 1,
        });
    }
  },
});
