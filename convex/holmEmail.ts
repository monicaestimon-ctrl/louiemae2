'use node';
import { Resend } from 'resend';
import { v } from 'convex/values';
import { internalAction } from './_generated/server';
import { internal } from './_generated/api';
import { emailEntityKindValidator } from './holmSupportTables';
import {
  inferEntityKind,
  parseResendDeliveryEvent,
  isValidEmailAddress,
  resolveApprovedSender,
  resolveEnvHouseRepresentative,
  resolveHolmEmailRoute,
} from '../lib/holmSupport';
import { holmEmailTrackingInternal } from '../lib/holmSupportRefs';

/** Verify the original request body with the provider SDK before trusting delivery events. */
export const deliveryEvent = internalAction({
  args: { payload: v.string(), id: v.string(), timestamp: v.string(), signature: v.string() },
  handler: async (ctx, { payload, ...headers }): Promise<number> => {
    const webhookSecret = process.env.HOLM_RESEND_WEBHOOK_SECRET;
    const key = process.env.RESEND_API_KEY;
    if (!webhookSecret || !key) return 503;
    let verified: unknown;
    try {
      verified = new Resend(key).webhooks.verify({ payload, headers, webhookSecret });
    } catch {
      return 401;
    }
    const event = parseResendDeliveryEvent(verified);
    if (event) await ctx.runMutation(internal.holmEmailTracking.recordProviderEvent, event);
    return 204;
  },
});

function isRetryableProviderError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return true;
  const err = error as { statusCode?: unknown; status?: unknown; name?: unknown };
  const status = typeof err.statusCode === 'number' ? err.statusCode : typeof err.status === 'number' ? err.status : null;
  if (status === null) return true;
  return status === 429 || status >= 500 || (status === 409 && err.name === 'concurrent_idempotent_requests');
}

function safeErrorLabel(error: unknown): string {
  if (!error || typeof error !== 'object') return 'Email delivery attempt failed';
  const err = error as { statusCode?: unknown; status?: unknown; name?: unknown };
  const status = typeof err.statusCode === 'number' ? err.statusCode : typeof err.status === 'number' ? err.status : null;
  if (status !== null) return `Email provider did not confirm acceptance (HTTP ${status})`;
  if (typeof err.name === 'string' && /^[a-zA-Z0-9_ -]{1,60}$/.test(err.name)) {
    return `Email delivery failed (${err.name})`;
  }
  return 'Email delivery attempt failed';
}

/**
 * House of Louie Mae notifications.
 * - House trade/sourcing/support events route to the assigned House representative (default Monica@louiemae.com).
 * - Unrelated shared/partner/billing keys (`w9:`, `tier:`, `payout:`) stay on `FURNITURE_QUOTE_EMAIL`.
 * - Every delivery attempt is tracked; provider acceptance is recorded as `'accepted'` (never `'delivered'` until confirmed).
 */
export const send = internalAction({
  args: {
    key: v.string(),
    to: v.string(),
    subject: v.string(),
    text: v.string(),
    replyTo: v.optional(v.string()),
    attempt: v.optional(v.number()),
    route: v.optional(v.union(v.literal('house'), v.literal('shared'))),
    audience: v.optional(v.union(v.literal('owner'), v.literal('customer'))),
    entityKind: v.optional(emailEntityKindValidator),
    entityId: v.optional(v.string()),
    reference: v.optional(v.string()),
    ownerKey: v.optional(v.string()),
    deliveryId: v.optional(v.id('holmEmailDeliveries')),
    generation: v.optional(v.number()),
  },
  handler: async (ctx, a) => {
    const route = resolveHolmEmailRoute(a.key, a.to, a.route);
    const audience =
      a.audience ?? (a.to === 'owner' || a.to === 'house' ? ('owner' as const) : ('customer' as const));
    const entityKind = a.entityKind ?? inferEntityKind(a.key);
    const from = resolveApprovedSender(process.env);
    const apiKey = process.env.RESEND_API_KEY?.trim();

    let to: string | undefined;
    let replyTo: string | undefined;
    let resolvedOwnerKey = a.ownerKey;

    if (route === 'house') {
      const rep =
        typeof ctx.runQuery === 'function'
          ? await ctx
              .runQuery(holmEmailTrackingInternal.resolveRepresentative, {
                ...(a.ownerKey ? { ownerKey: a.ownerKey } : {}),
              })
              .catch(() => resolveEnvHouseRepresentative(process.env))
          : resolveEnvHouseRepresentative(process.env);
      resolvedOwnerKey = rep.repKey;
      const isOwnerTarget = a.to === 'owner' || a.to === 'house';
      to = isOwnerTarget ? rep.email : a.to.trim();
      if (isOwnerTarget) {
        replyTo = a.replyTo && isValidEmailAddress(a.replyTo) ? a.replyTo.trim() : undefined;
      } else {
        replyTo = a.replyTo && isValidEmailAddress(a.replyTo) ? a.replyTo.trim() : rep.email;
      }
    } else {
      const sharedOwner = process.env.FURNITURE_QUOTE_EMAIL?.trim();
      to = a.to === 'owner' ? sharedOwner : a.to.trim();
      replyTo = a.replyTo?.trim() || sharedOwner || undefined;
    }

    const footer = 'House of Louie Mae · louiemae.com/trade';
    const bodyText = a.text.includes(footer) ? a.text : `${a.text}\n\n${footer}`;
    const configured = Boolean(apiKey && to && isValidEmailAddress(to));
    const missingReason = !apiKey
      ? 'Email provider (RESEND_API_KEY) is not configured'
      : 'Recipient email address is missing or invalid';

    let deliveryId = a.deliveryId ? String(a.deliveryId) : undefined;
    let generation = a.generation ?? 0;
    let attempts = (a.attempt ?? 0) + 1;
    let envelope = {
      from,
      to: to || '',
      ...(replyTo ? { replyTo } : {}),
      subject: a.subject,
      text: bodyText,
    };
    let idempotencyKey = `holm:${a.key}:g${generation}`;

    if (typeof ctx.runMutation === 'function') {
      const claim = await ctx.runMutation(holmEmailTrackingInternal.claimAttempt, {
        key: a.key,
        route,
        audience,
        entityKind,
        ...(a.entityId ? { entityId: a.entityId } : {}),
        ...(a.reference ? { reference: a.reference } : {}),
        ...(resolvedOwnerKey ? { ownerKey: resolvedOwnerKey } : {}),
        from: envelope.from,
        to: envelope.to,
        ...(envelope.replyTo ? { replyTo: envelope.replyTo } : {}),
        subject: envelope.subject,
        text: envelope.text,
        generation,
        configured,
        ...(!configured ? { missingReason } : {}),
      });
      if (claim.skip) {
        if (!configured) {
          console.warn(`House email not sent (${a.key}): ${missingReason}.`);
        }
        return;
      }
      deliveryId = claim.deliveryId;
      generation = claim.generation;
      attempts = claim.attempts;
      if (claim.envelope) envelope = claim.envelope;
      if (claim.idempotencyKey) idempotencyKey = claim.idempotencyKey;
    } else if (!configured) {
      console.warn(`House email not sent (${a.key}): ${missingReason}.`);
      return;
    }

    const attempt = a.attempt ?? 0;
    try {
      const result = await new Resend(apiKey!).emails.send(
        {
          from: envelope.from,
          to: envelope.to,
          ...(envelope.replyTo ? { replyTo: envelope.replyTo } : {}),
          subject: envelope.subject,
          text: envelope.text,
        },
        { idempotencyKey }
      );
      if (result.error) {
        const err = Object.assign(new Error(safeErrorLabel(result.error)), {
          statusCode: (result.error as { statusCode?: number }).statusCode,
          name: (result.error as { name?: string }).name,
        });
        throw err;
      }
      const providerId = typeof result.data?.id === 'string' ? result.data.id.trim() : '';
      if (!providerId) {
        const err = Object.assign(new Error('Provider acceptance receipt is missing'), {
          statusCode: 502,
        });
        throw err;
      }
      if (deliveryId && typeof ctx.runMutation === 'function') {
        await ctx.runMutation(holmEmailTrackingInternal.markAccepted, {
          deliveryId,
          providerId,
          generation,
          attempts,
        });
      }
    } catch (error) {
      const retryable = isRetryableProviderError(error);
      const willRetry = retryable && attempt < 2;
      const delayMs = 60000 * (attempt + 1);
      if (deliveryId && typeof ctx.runMutation === 'function') {
        await ctx.runMutation(holmEmailTrackingInternal.markFailed, {
          deliveryId,
          generation,
          attempts,
          error: safeErrorLabel(error),
          willRetry,
          ...(willRetry ? { nextRetryAt: Date.now() + delayMs } : {}),
        });
      }
      if (willRetry) {
        await ctx.scheduler.runAfter(delayMs, internal.holmEmail.send, {
          ...a,
          route,
          audience,
          entityKind,
          ...(resolvedOwnerKey ? { ownerKey: resolvedOwnerKey } : {}),
          generation,
          attempt: attempt + 1,
        });
      }
    }
  },
});
