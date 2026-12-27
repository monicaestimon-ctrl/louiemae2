import { v } from 'convex/values';
import { mutation, query } from './_generated/server';
import type { Doc } from './_generated/dataModel';
import { rateLimit } from './sysCore';
import { requireCjAdminIdentity } from './cjAdminAccess';
import { isPartner, isVerified, viewer } from './holmAccess';
import {
  queueTrackedHouseEmail,
  resolveHouseRepForUser,
  serializeDelivery,
} from './holmEmailTracking';
import {
  curatedAlternativeValidator,
  supportKindValidator,
  supportStatusValidator,
} from './holmSupportTables';
import {
  classifySupportPriority,
  compareSupportQueueItems,
  formatCustomerFollowUpEmail,
  formatCustomerSupportAckEmail,
  formatOwnerSupportEmail,
  isValidEmailAddress,
  normalizeDeadline,
  resolveEnvHouseRepresentative,
  sanitizeHouseProjectLink,
  type AccountSupportState,
  type CuratedAlternative,
} from '../lib/holmSupport';

function resolveAccountSupportState(
  profile: Doc<'holmProfiles'> | null | undefined,
  signedIn: boolean
): AccountSupportState {
  if (!signedIn) return 'guest';
  if (!profile) return 'none';
  if (isVerified(profile)) return 'approved';
  if (profile.tradeStatus === 'pending') return 'pending';
  if (profile.tradeStatus === 'needs_info') return 'needs_info';
  if (profile.tradeStatus === 'rejected') {
    return profile.tradeRevokedAt ? 'revoked' : 'rejected';
  }
  if (isPartner(profile)) return 'partner';
  return 'none';
}

function sanitizeAlternatives(items: CuratedAlternative[]): CuratedAlternative[] {
  if (items.length > 8) throw new Error('Add up to 8 curated alternatives.');
  return items.map((item) => {
    const title = item.title.trim();
    const specifications = item.specifications.trim();
    const packQuantity = item.packQuantity.trim();
    const availability = item.availability.trim();
    const leadTime = item.leadTime.trim();
    if (!title || title.length > 200) throw new Error('Each alternative needs a title.');
    if (
      specifications.length > 600 ||
      packQuantity.length > 120 ||
      availability.length > 200 ||
      leadTime.length > 160 ||
      (item.sku?.length ?? 0) > 80 ||
      (item.note?.length ?? 0) > 600
    ) {
      throw new Error('Shorten the curated alternative details.');
    }
    const rawLink = item.projectLink?.trim();
    const projectLink = rawLink ? sanitizeHouseProjectLink(rawLink) : undefined;
    if (rawLink && !projectLink) {
      throw new Error('Project links must point to House of Louie Mae (louiemae.com).');
    }
    return {
      title,
      ...(item.sku?.trim() ? { sku: item.sku.trim() } : {}),
      specifications,
      packQuantity,
      availability,
      leadTime,
      ...(projectLink ? { projectLink } : {}),
      ...(item.note?.trim() ? { note: item.note.trim() } : {}),
    };
  });
}

/**
 * Returns the assigned House representative for the current visitor or signed-in account.
 * Existing and new House accounts default to Monica (Monica@louiemae.com).
 */
export const myContact = query({
  args: {},
  handler: async (ctx) => {
    const me = await viewer(ctx);
    const rep = await resolveHouseRepForUser(ctx, me?.userId);
    const hasCustom = me?.userId
      ? Boolean(
          await ctx.db
            .query('holmAccountRepresentatives')
            .withIndex('by_user', (q) => q.eq('userId', me.userId))
            .first()
        )
      : false;
    return {
      repKey: rep.repKey,
      name: rep.name,
      email: rep.email,
      label: `Your trade contact · ${rep.name}`,
      isDefault: !hasCustom,
    };
  },
});

/**
 * Saves a tracked House support / specification / project follow-up / application help request
 * before confirming receipt, then queues once-per-event owner and customer notifications.
 */
export const submit = mutation({
  args: {
    kind: supportKindValidator,
    subject: v.string(),
    message: v.string(),
    name: v.optional(v.string()),
    email: v.optional(v.string()),
    businessName: v.optional(v.string()),
    projectId: v.optional(v.string()),
    projectName: v.optional(v.string()),
    productId: v.optional(v.string()),
    productName: v.optional(v.string()),
    orderReference: v.optional(v.string()),
    sourcingId: v.optional(v.string()),
    deadline: v.optional(v.string()),
    idempotencyKey: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    const me = await viewer(ctx);
    const subject = a.subject.trim();
    const message = a.message.trim();
    if (subject.length < 3 || subject.length > 160) {
      throw new Error('Add a short subject for your request.');
    }
    if (message.length < 5 || message.length > 3000) {
      throw new Error('Share a few details so Monica can help.');
    }

    const requesterEmail = me ? me.email.trim().toLowerCase() : (a.email || '').trim().toLowerCase();
    if (!isValidEmailAddress(requesterEmail)) {
      throw new Error('Enter a valid email address so we can reply.');
    }
    const emailVerified = Boolean(me?.emailVerified && me.email && isValidEmailAddress(me.email));
    const requesterName = (
      a.name?.trim() ||
      me?.profile?.displayName?.trim() ||
      me?.profile?.businessName?.trim() ||
      requesterEmail.split('@')[0] ||
      'Trade Member'
    ).slice(0, 150);
    const businessName = (a.businessName?.trim() || me?.profile?.businessName?.trim() || '').slice(
      0,
      200
    ) || undefined;

    const idempotencyKey = a.idempotencyKey?.trim();
    if (idempotencyKey) {
      if (!/^[\w:-]{8,120}$/.test(idempotencyKey)) {
        throw new Error('Invalid request token.');
      }
      const existing = await ctx.db
        .query('holmSupportRequests')
        .withIndex('by_idempotency', (q) => q.eq('idempotencyKey', idempotencyKey))
        .first();
      if (existing) {
        if (existing.requesterEmail !== requesterEmail) {
          throw new Error('Refresh the page and try again.');
        }
        return {
          id: String(existing._id),
          reference: existing.reference,
          status: existing.status,
          priority: existing.priority,
          ownerName: existing.ownerName,
          ownerEmail: existing.ownerEmail,
          createdAt: existing.createdAt,
        };
      }
    }

    const projectId = a.projectId?.trim().slice(0, 120) || undefined;
    const projectName = a.projectName?.trim().slice(0, 160) || undefined;
    const productId = a.productId?.trim().slice(0, 120) || undefined;
    const productName = a.productName?.trim().slice(0, 200) || undefined;
    const orderReference = a.orderReference?.trim().slice(0, 120) || undefined;
    const rawDeadline = a.deadline?.trim();
    const deadline = normalizeDeadline(rawDeadline);
    if (rawDeadline && !deadline) {
      throw new Error('Use YYYY-MM-DD for the project deadline.');
    }

    let sourcingId = undefined;
    if (a.sourcingId) {
      const normalized = ctx.db.normalizeId('holmSourcing', a.sourcingId);
      const sourcingRow = normalized ? await ctx.db.get(normalized) : null;
      if (!sourcingRow || !me || sourcingRow.userId !== me.userId) {
        throw new Error('Sourcing request not found.');
      }
      sourcingId = sourcingRow._id;
    }

    const accountStatus = resolveAccountSupportState(me?.profile, Boolean(me));
    if (!emailVerified && !await rateLimit(ctx, 'house:unverified-support', 20, 0.5)) {
      throw new Error('Support is busy. Please try again in a few minutes.');
    }
    const dailyLimit = accountStatus === 'approved' ? 15 : 5;
    const recent = me
      ? await ctx.db
          .query('holmSupportRequests')
          .withIndex('by_user', (q) => q.eq('userId', me.userId))
          .order('desc')
          .take(dailyLimit)
      : await ctx.db
          .query('holmSupportRequests')
          .withIndex('by_requester_email', (q) => q.eq('requesterEmail', requesterEmail))
          .order('desc')
          .take(dailyLimit);
    if (recent.length === dailyLimit && recent[dailyLimit - 1].createdAt > Date.now() - 86_400_000) {
      throw new Error(
        'You have sent several support requests today. Reply to an existing reference or wait before sending another.'
      );
    }

    const rep = await resolveHouseRepForUser(ctx, me?.userId);
    const { priority, priorityRank } = classifySupportPriority({
      kind: a.kind,
      accountStatus,
      orderReference,
      deadline,
      projectName,
      projectId,
    });

    const latest = await ctx.db.query('holmSupportRequests').order('desc').first();
    const latestSeq = latest?.reference?.startsWith('HS-')
      ? Number(latest.reference.slice(3))
      : 1000;
    const nextSeq = Number.isFinite(latestSeq) && latestSeq >= 1000 ? latestSeq + 1 : 1001;
    const reference = `HS-${nextSeq}`;
    const now = Date.now();

    // Save the request before confirming receipt or scheduling any notification.
    const id = await ctx.db.insert('holmSupportRequests', {
      reference,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      kind: a.kind,
      priority,
      priorityRank,
      status: 'open',
      ...(me ? { userId: me.userId } : {}),
      accountStatus,
      requesterName,
      requesterEmail,
      emailVerified,
      ...(businessName ? { businessName } : {}),
      ...(projectId ? { projectId } : {}),
      ...(projectName ? { projectName } : {}),
      ...(productId ? { productId } : {}),
      ...(productName ? { productName } : {}),
      ...(orderReference ? { orderReference } : {}),
      ...(sourcingId ? { sourcingId } : {}),
      ...(deadline ? { deadline } : {}),
      subject,
      message,
      ownerKey: rep.repKey,
      ownerName: rep.name,
      ownerEmail: rep.email,
      curatedAlternatives: [],
      createdAt: now,
      updatedAt: now,
    });

    // Notify Monica (or assigned rep) once per event with secure staff link & verified reply address.
    await queueTrackedHouseEmail(ctx, {
      key: `support:${id}:owner`,
      audience: 'owner',
      entityKind: 'support',
      entityId: String(id),
      reference,
      ownerKey: rep.repKey,
      to: rep.email,
      ...(emailVerified ? { replyTo: requesterEmail } : {}),
      subject: `House of Louie Mae — ${reference}: ${subject}`,
      text: formatOwnerSupportEmail({
        reference,
        priority,
        kind: a.kind,
        accountStatus,
        requesterName,
        requesterEmail,
        emailVerified,
        businessName,
        projectName,
        projectId,
        productName,
        orderReference,
        deadline,
        subject,
        message,
        ownerName: rep.name,
        createdAt: now,
      }),
    });

    // Customer acknowledgment accepting replies to Monica, with no response-time guarantee.
    await queueTrackedHouseEmail(ctx, {
      key: `support:${id}:customer`,
      audience: 'customer',
      entityKind: 'support',
      entityId: String(id),
      reference,
      ownerKey: rep.repKey,
      to: requesterEmail,
      replyTo: rep.email,
      subject: `House of Louie Mae — request ${reference} received`,
      text: formatCustomerSupportAckEmail({
        reference,
        kind: a.kind,
        subject: emailVerified ? subject : 'House support request',
        ...(emailVerified ? { projectName, orderReference } : {}),
        ownerName: rep.name,
        ownerEmail: rep.email,
      }),
    });

    return {
      id: String(id),
      reference,
      status: 'open' as const,
      priority,
      ownerName: rep.name,
      ownerEmail: rep.email,
      createdAt: now,
    };
  },
});

export const mine = query({
  args: {},
  handler: async (ctx) => {
    const me = await viewer(ctx);
    if (!me) return [];
    const rows = await ctx.db
      .query('holmSupportRequests')
      .withIndex('by_user', (q) => q.eq('userId', me.userId))
      .order('desc')
      .take(50);
    return rows.map((r) => ({
      id: String(r._id),
      reference: r.reference,
      kind: r.kind,
      priority: r.priority,
      status: r.status,
      subject: r.subject,
      message: r.message,
      projectName: r.projectName ?? null,
      productName: r.productName ?? null,
      orderReference: r.orderReference ?? null,
      deadline: r.deadline ?? null,
      ownerName: r.ownerName,
      ownerEmail: r.ownerEmail,
      curatedAlternatives: r.curatedAlternatives,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      lastResponseAt: r.lastResponseAt ?? null,
    }));
  },
});

/**
 * Staff inbox sorted by priority:
 * 1. Active order & delivery issues
 * 2. Approved-account project deadlines (earliest deadline first)
 * 3. Standard trade & partner requests
 * 4. Applicant & guest inquiries (kept visible)
 */
export const adminQueue = query({
  args: {
    status: v.optional(v.union(v.literal('all'), supportStatusValidator)),
  },
  handler: async (ctx, a) => {
    await requireCjAdminIdentity(ctx);
    const status = a.status ?? 'open';
    const rows =
      status === 'all'
        ? await ctx.db.query('holmSupportRequests').order('desc').take(200)
        : await ctx.db
            .query('holmSupportRequests')
            .withIndex('by_status_priority', (q) => q.eq('status', status))
            .take(200);

    const sorted = [...rows].sort(compareSupportQueueItems);
    return Promise.all(
      sorted.map(async (r) => {
        const deliveries = await ctx.db
          .query('holmEmailDeliveries')
          .withIndex('by_entity', (q) => q.eq('entityKind', 'support').eq('entityId', String(r._id)))
          .collect();
        return {
          id: String(r._id),
          reference: r.reference,
          kind: r.kind,
          priority: r.priority,
          priorityRank: r.priorityRank,
          status: r.status,
          accountStatus: r.accountStatus,
          requesterName: r.requesterName,
          requesterEmail: r.requesterEmail,
          emailVerified: r.emailVerified,
          businessName: r.businessName ?? null,
          projectId: r.projectId ?? null,
          projectName: r.projectName ?? null,
          productId: r.productId ?? null,
          productName: r.productName ?? null,
          orderReference: r.orderReference ?? null,
          deadline: r.deadline ?? null,
          subject: r.subject,
          message: r.message,
          ownerKey: r.ownerKey,
          ownerName: r.ownerName,
          ownerEmail: r.ownerEmail,
          curatedAlternatives: r.curatedAlternatives,
          staffNote: r.staffNote ?? null,
          lastResponseAt: r.lastResponseAt ?? null,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          deliveries: deliveries
            .sort((x, y) => y.updatedAt - x.updatedAt)
            .map(serializeDelivery),
        };
      })
    );
  },
});

export const adminRespond = mutation({
  args: {
    id: v.string(),
    status: supportStatusValidator,
    staffNote: v.optional(v.string()),
    ownerKey: v.optional(v.string()),
    curatedAlternatives: v.optional(v.array(curatedAlternativeValidator)),
    sendFollowUp: v.optional(v.boolean()),
    followUpMessage: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    await requireCjAdminIdentity(ctx);
    const id = ctx.db.normalizeId('holmSupportRequests', a.id);
    if (!id) throw new Error('Support request not found.');
    const req = await ctx.db.get(id);
    if (!req) throw new Error('Support request not found.');

    const curatedAlternatives =
      a.curatedAlternatives !== undefined
        ? sanitizeAlternatives(a.curatedAlternatives)
        : req.curatedAlternatives;
    const owner = a.ownerKey
      ? await resolveHouseRepForUser(ctx, undefined, a.ownerKey)
      : { repKey: req.ownerKey, name: req.ownerName, email: req.ownerEmail };
    const now = Date.now();
    const staffNote = a.staffNote !== undefined ? a.staffNote.trim().slice(0, 2000) || undefined : req.staffNote;
    const followUpMessage = a.followUpMessage?.trim().slice(0, 2000) || undefined;
    const shouldSend = Boolean(a.sendFollowUp);

    await ctx.db.patch(req._id, {
      status: a.status,
      ownerKey: owner.repKey,
      ownerName: owner.name,
      ownerEmail: owner.email,
      curatedAlternatives,
      staffNote,
      ...(shouldSend ? { lastResponseAt: now } : {}),
      updatedAt: now,
    });

    if (shouldSend) {
      await queueTrackedHouseEmail(ctx, {
        key: `support-followup:${req._id}:${now}`,
        audience: 'customer',
        entityKind: 'support',
        entityId: String(req._id),
        reference: req.reference,
        ownerKey: owner.repKey,
        to: req.requesterEmail,
        replyTo: owner.email,
        subject: `House of Louie Mae — update on ${req.reference}: ${req.subject}`,
        text: formatCustomerFollowUpEmail({
          reference: req.reference,
          subject: req.subject,
          status: a.status,
          ownerName: owner.name,
          ownerEmail: owner.email,
          note: followUpMessage,
          curatedAlternatives,
        }),
      });
    }

    return { ok: true as const, followUpQueued: shouldSend };
  },
});

export const adminListRepresentatives = query({
  args: {},
  handler: async (ctx) => {
    await requireCjAdminIdentity(ctx);
    const rows = await ctx.db.query('holmRepresentatives').collect();
    if (!rows.length) {
      const fallback = resolveEnvHouseRepresentative(process.env);
      return [
        {
          id: null,
          repKey: fallback.repKey,
          name: fallback.name,
          email: fallback.email,
          active: true,
          isDefault: true,
          updatedAt: 0,
          updatedBy: null,
        },
      ];
    }
    return rows
      .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name))
      .map((r) => ({
        id: String(r._id),
        repKey: r.repKey,
        name: r.name,
        email: r.email,
        active: r.active,
        isDefault: r.isDefault,
        updatedAt: r.updatedAt,
        updatedBy: r.updatedBy ?? null,
      }));
  },
});

export const adminUpsertRepresentative = mutation({
  args: {
    repKey: v.string(),
    name: v.string(),
    email: v.string(),
    active: v.boolean(),
    isDefault: v.boolean(),
  },
  handler: async (ctx, a) => {
    const admin = await requireCjAdminIdentity(ctx);
    const repKey = a.repKey.trim().toLowerCase();
    const name = a.name.trim();
    const email = a.email.trim();
    if (!/^[a-z0-9_-]{2,40}$/.test(repKey)) {
      throw new Error('Representative key must be 2–40 lowercase letters, numbers, dashes or underscores.');
    }
    if (!name || name.length > 80) throw new Error('Enter the representative name.');
    if (!isValidEmailAddress(email)) throw new Error('Enter a valid email address.');
    if (a.isDefault && !a.active) {
      throw new Error('The default House representative must be active.');
    }

    const now = Date.now();
    if (a.isDefault) {
      const existingDefaults = await ctx.db
        .query('holmRepresentatives')
        .withIndex('by_default', (q) => q.eq('isDefault', true))
        .collect();
      for (const row of existingDefaults) {
        if (row.repKey !== repKey) {
          await ctx.db.patch(row._id, { isDefault: false, updatedAt: now, updatedBy: admin.email });
        }
      }
    }

    const existing = await ctx.db
      .query('holmRepresentatives')
      .withIndex('by_rep_key', (q) => q.eq('repKey', repKey))
      .first();
    if (existing) {
      await ctx.db.patch(existing._id, {
        name,
        email,
        active: a.active,
        isDefault: a.isDefault,
        updatedAt: now,
        updatedBy: admin.email,
      });
    } else {
      await ctx.db.insert('holmRepresentatives', {
        repKey,
        name,
        email,
        active: a.active,
        isDefault: a.isDefault,
        updatedAt: now,
        updatedBy: admin.email,
      });
    }
    return { repKey };
  },
});

export const adminAssignRepresentative = mutation({
  args: {
    userId: v.string(),
    repKey: v.string(),
    note: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    const admin = await requireCjAdminIdentity(ctx);
    const userId = ctx.db.normalizeId('users', a.userId);
    if (!userId || !(await ctx.db.get(userId))) throw new Error('Account not found.');
    const repKey = a.repKey.trim().toLowerCase();
    const rep = await resolveHouseRepForUser(ctx, undefined, repKey);
    if (rep.repKey !== repKey) throw new Error('Active representative not found.');
    const now = Date.now();
    const existing = await ctx.db
      .query('holmAccountRepresentatives')
      .withIndex('by_user', (q) => q.eq('userId', userId))
      .first();
    const note = a.note?.trim().slice(0, 300) || undefined;
    if (existing) {
      await ctx.db.patch(existing._id, {
        repKey,
        assignedAt: now,
        assignedBy: admin.email,
        ...(note ? { note } : {}),
      });
    } else {
      await ctx.db.insert('holmAccountRepresentatives', {
        userId,
        repKey,
        assignedAt: now,
        assignedBy: admin.email,
        ...(note ? { note } : {}),
      });
    }
    return { ok: true as const };
  },
});
