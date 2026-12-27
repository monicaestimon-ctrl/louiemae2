import { v } from 'convex/values';
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from './_generated/server';
import type { Doc, Id } from './_generated/dataModel';
import { internal } from './_generated/api';
import { requireCjAdminIdentity } from './cjAdminAccess';
import {
  emailDeliveryStatusValidator,
  emailEntityKindValidator,
} from './holmSupportTables';
import {
  isValidEmailAddress,
  resolveApprovedSender,
  resolveEnvHouseRepresentative,
  type EmailDeliveryStatus,
  type EmailRoute,
  type HouseRepresentative,
} from '../lib/holmSupport';

type Ctx = QueryCtx | MutationCtx;

const SAFE_RETRY_WINDOW_MS = 23 * 60 * 60 * 1000;
const MAX_AUTOMATIC_ATTEMPTS = 3;

export async function resolveHouseRepForUser(
  ctx: Ctx,
  userId?: Id<'users'>,
  ownerKey?: string
): Promise<HouseRepresentative> {
  if (ownerKey) {
    const byKey = await ctx.db
      .query('holmRepresentatives')
      .withIndex('by_rep_key', (q) => q.eq('repKey', ownerKey))
      .first();
    if (byKey && byKey.active && isValidEmailAddress(byKey.email)) {
      return { repKey: byKey.repKey, name: byKey.name, email: byKey.email };
    }
  }
  if (userId) {
    const assignment = await ctx.db
      .query('holmAccountRepresentatives')
      .withIndex('by_user', (q) => q.eq('userId', userId))
      .first();
    if (assignment) {
      const assignedRep = await ctx.db
        .query('holmRepresentatives')
        .withIndex('by_rep_key', (q) => q.eq('repKey', assignment.repKey))
        .first();
      if (assignedRep && assignedRep.active && isValidEmailAddress(assignedRep.email)) {
        return {
          repKey: assignedRep.repKey,
          name: assignedRep.name,
          email: assignedRep.email,
        };
      }
    }
  }
  const activeDefault = await ctx.db
    .query('holmRepresentatives')
    .withIndex('by_default', (q) => q.eq('isDefault', true).eq('active', true))
    .first();
  if (activeDefault && isValidEmailAddress(activeDefault.email)) {
    return {
      repKey: activeDefault.repKey,
      name: activeDefault.name,
      email: activeDefault.email,
    };
  }
  return resolveEnvHouseRepresentative(process.env);
}

export function serializeDelivery(d: Doc<'holmEmailDeliveries'>) {
  return {
    id: String(d._id),
    key: d.key,
    route: d.route,
    audience: d.audience,
    entityKind: d.entityKind,
    entityId: d.entityId,
    reference: d.reference,
    to: d.to,
    replyTo: d.replyTo,
    subject: d.subject,
    status: d.status,
    attempts: d.attempts,
    generation: d.generation,
    providerId: d.providerId,
    lastError: d.lastError,
    bounceReason: d.bounceReason,
    needsAttention: d.needsAttention,
    acceptedAt: d.acceptedAt,
    deliveredAt: d.deliveredAt,
    bouncedAt: d.bouncedAt,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
  };
}

/**
 * Persists a queued House email delivery record before scheduling dispatch so every
 * notification is durable, deduplicated by event key, and visible in the staff queue.
 */
export async function queueTrackedHouseEmail(
  ctx: MutationCtx,
  input: {
    key: string;
    audience: 'owner' | 'customer';
    entityKind: 'support' | 'sourcing' | 'project' | 'application' | 'client_quote' | 'other';
    entityId?: string;
    reference?: string;
    ownerKey?: string;
    to: string;
    replyTo?: string;
    subject: string;
    text: string;
  }
): Promise<Id<'holmEmailDeliveries'>> {
  const existing = await ctx.db
    .query('holmEmailDeliveries')
    .withIndex('by_key', (q) => q.eq('key', input.key))
    .first();
  if (existing) return existing._id;

  const now = Date.now();
  const from = resolveApprovedSender(process.env);
  const deliveryId = await ctx.db.insert('holmEmailDeliveries', {
    key: input.key,
    route: 'house',
    audience: input.audience,
    entityKind: input.entityKind,
    entityId: input.entityId,
    reference: input.reference,
    ownerKey: input.ownerKey,
    from,
    to: input.to,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    subject: input.subject,
    text: input.text,
    status: 'queued',
    attempts: 0,
    generation: 0,
    needsAttention: false,
    createdAt: now,
    updatedAt: now,
  });

  await ctx.scheduler.runAfter(0, internal.holmEmail.send, {
    key: input.key,
    to: input.to,
    subject: input.subject,
    text: input.text,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    route: 'house',
    audience: input.audience,
    entityKind: input.entityKind,
    ...(input.entityId ? { entityId: input.entityId } : {}),
    ...(input.reference ? { reference: input.reference } : {}),
    ...(input.ownerKey ? { ownerKey: input.ownerKey } : {}),
    deliveryId,
    generation: 0,
  });

  return deliveryId;
}

export const resolveRepresentative = internalQuery({
  args: {
    userId: v.optional(v.string()),
    ownerKey: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    const normalizedUserId = a.userId ? ctx.db.normalizeId('users', a.userId) : null;
    return resolveHouseRepForUser(ctx, normalizedUserId ?? undefined, a.ownerKey);
  },
});

export const claimAttempt = internalMutation({
  args: {
    key: v.string(),
    route: v.union(v.literal('house'), v.literal('shared')),
    audience: v.union(v.literal('owner'), v.literal('customer')),
    entityKind: v.optional(emailEntityKindValidator),
    entityId: v.optional(v.string()),
    reference: v.optional(v.string()),
    ownerKey: v.optional(v.string()),
    from: v.string(),
    to: v.string(),
    replyTo: v.optional(v.string()),
    subject: v.string(),
    text: v.string(),
    generation: v.optional(v.number()),
    configured: v.boolean(),
    missingReason: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    const now = Date.now();
    const existing = await ctx.db
      .query('holmEmailDeliveries')
      .withIndex('by_key', (q) => q.eq('key', a.key))
      .first();

    if (existing) {
      if (existing.status === 'accepted' || existing.status === 'delivered') {
        return {
          skip: true,
          deliveryId: String(existing._id),
          generation: existing.generation,
          attempts: existing.attempts,
        };
      }
      if (a.generation !== undefined && a.generation !== existing.generation) {
        return {
          skip: true,
          deliveryId: String(existing._id),
          generation: existing.generation,
          attempts: existing.attempts,
        };
      }
      if (!a.configured) {
        await ctx.db.patch(existing._id, {
          status: 'failed',
          needsAttention: true,
          lastError: (a.missingReason || 'Email provider or recipient is not configured').slice(0, 240),
          nextRetryAt: undefined,
          updatedAt: now,
        });
        return {
          skip: true,
          deliveryId: String(existing._id),
          generation: existing.generation,
          attempts: existing.attempts,
        };
      }
      if (
        existing.attempts >= MAX_AUTOMATIC_ATTEMPTS ||
        (existing.firstAttemptAt !== undefined && now - existing.firstAttemptAt >= SAFE_RETRY_WINDOW_MS)
      ) {
        await ctx.db.patch(existing._id, {
          status: 'failed',
          needsAttention: true,
          lastError: 'Automatic retry limit or safe idempotency window reached; review before retrying',
          nextRetryAt: undefined,
          updatedAt: now,
        });
        return {
          skip: true,
          deliveryId: String(existing._id),
          generation: existing.generation,
          attempts: existing.attempts,
        };
      }
      const nextAttempts = existing.attempts + 1;
      const from = existing.from || a.from;
      const to = existing.to || a.to;
      const replyTo = existing.replyTo ?? a.replyTo;
      const subject = existing.subject || a.subject;
      const text = existing.text || a.text;
      await ctx.db.patch(existing._id, {
        status: 'sending',
        attempts: nextAttempts,
        firstAttemptAt: existing.firstAttemptAt ?? now,
        needsAttention: false,
        nextRetryAt: undefined,
        updatedAt: now,
      });
      return {
        skip: false,
        deliveryId: String(existing._id),
        generation: existing.generation,
        attempts: nextAttempts,
        envelope: { from, to, ...(replyTo ? { replyTo } : {}), subject, text },
        idempotencyKey: `holm:${existing.key}:g${existing.generation}`,
      };
    }

    const generation = a.generation ?? 0;
    if (!a.configured) {
      const id = await ctx.db.insert('holmEmailDeliveries', {
        key: a.key,
        route: a.route,
        audience: a.audience,
        entityKind: a.entityKind,
        entityId: a.entityId,
        reference: a.reference,
        ownerKey: a.ownerKey,
        from: a.from,
        to: a.to,
        ...(a.replyTo ? { replyTo: a.replyTo } : {}),
        subject: a.subject,
        text: a.text,
        status: 'failed',
        attempts: 0,
        generation,
        lastError: (a.missingReason || 'Email provider or recipient is not configured').slice(0, 240),
        needsAttention: true,
        createdAt: now,
        updatedAt: now,
      });
      return { skip: true, deliveryId: String(id), generation, attempts: 0 };
    }

    const id = await ctx.db.insert('holmEmailDeliveries', {
      key: a.key,
      route: a.route,
      audience: a.audience,
      entityKind: a.entityKind,
      entityId: a.entityId,
      reference: a.reference,
      ownerKey: a.ownerKey,
      from: a.from,
      to: a.to,
      ...(a.replyTo ? { replyTo: a.replyTo } : {}),
      subject: a.subject,
      text: a.text,
      status: 'sending',
      attempts: 1,
      generation,
      firstAttemptAt: now,
      needsAttention: false,
      createdAt: now,
      updatedAt: now,
    });
    return {
      skip: false,
      deliveryId: String(id),
      generation,
      attempts: 1,
      envelope: {
        from: a.from,
        to: a.to,
        ...(a.replyTo ? { replyTo: a.replyTo } : {}),
        subject: a.subject,
        text: a.text,
      },
      idempotencyKey: `holm:${a.key}:g${generation}`,
    };
  },
});

export const markAccepted = internalMutation({
  args: {
    deliveryId: v.string(),
    providerId: v.string(),
    generation: v.number(),
    attempts: v.number(),
  },
  handler: async (ctx, a) => {
    const id = ctx.db.normalizeId('holmEmailDeliveries', a.deliveryId);
    if (!id) return false;
    const row = await ctx.db.get(id);
    if (
      !row ||
      row.generation !== a.generation ||
      row.attempts !== a.attempts ||
      row.status === 'delivered' ||
      row.status === 'bounced'
    ) {
      return false;
    }
    if (!/^[a-zA-Z0-9_-]{1,200}$/.test(a.providerId)) return false;
    const now = Date.now();
    await ctx.db.patch(row._id, {
      status: 'accepted',
      providerId: a.providerId,
      acceptedAt: now,
      lastError: undefined,
      nextRetryAt: undefined,
      needsAttention: false,
      updatedAt: now,
    });
    return true;
  },
});

export const markFailed = internalMutation({
  args: {
    deliveryId: v.string(),
    generation: v.number(),
    attempts: v.number(),
    error: v.string(),
    willRetry: v.boolean(),
    nextRetryAt: v.optional(v.number()),
  },
  handler: async (ctx, a) => {
    const id = ctx.db.normalizeId('holmEmailDeliveries', a.deliveryId);
    if (!id) return false;
    const row = await ctx.db.get(id);
    if (
      !row ||
      row.generation !== a.generation ||
      row.attempts !== a.attempts ||
      row.status === 'accepted' ||
      row.status === 'delivered'
    ) {
      return false;
    }
    const now = Date.now();
    await ctx.db.patch(row._id, {
      status: a.willRetry ? 'queued' : 'failed',
      lastError: a.error.slice(0, 240),
      nextRetryAt: a.willRetry ? a.nextRetryAt : undefined,
      needsAttention: !a.willRetry,
      updatedAt: now,
    });
    return true;
  },
});

export const recordProviderEvent = internalMutation({
  args: {
    providerId: v.string(),
    status: v.union(v.literal('delivered'), v.literal('bounced'), v.literal('failed')),
    reason: v.optional(v.string()),
    occurredAt: v.optional(v.number()),
  },
  handler: async (ctx, a) => {
    const row = await ctx.db
      .query('holmEmailDeliveries')
      .withIndex('by_provider_id', (q) => q.eq('providerId', a.providerId))
      .first();
    if (!row) return { matched: false };
    const at = a.occurredAt ?? Date.now();
    if (a.status === 'delivered') {
      if (row.status === 'bounced') return { matched: true, deliveryId: String(row._id) };
      await ctx.db.patch(row._id, {
        status: 'delivered',
        deliveredAt: at,
        needsAttention: false,
        lastError: undefined,
        updatedAt: Date.now(),
      });
    } else if (a.status === 'bounced') {
      await ctx.db.patch(row._id, {
        status: 'bounced',
        bouncedAt: at,
        bounceReason: (a.reason || 'Email bounced').slice(0, 240),
        needsAttention: true,
        updatedAt: Date.now(),
      });
    } else if (row.status !== 'delivered' && row.status !== 'bounced') {
      await ctx.db.patch(row._id, {
        status: 'failed',
        lastError: (a.reason || 'Provider reported failure').slice(0, 240),
        needsAttention: true,
        updatedAt: Date.now(),
      });
    }
    return { matched: true, deliveryId: String(row._id) };
  },
});

export const adminEmailQueue = query({
  args: {
    filter: v.optional(
      v.union(
        v.literal('needs_attention'),
        v.literal('all'),
        emailDeliveryStatusValidator
      )
    ),
  },
  handler: async (ctx, a) => {
    await requireCjAdminIdentity(ctx);
    const all = await ctx.db.query('holmEmailDeliveries').order('desc').take(300);
    const attention = await ctx.db.query('holmEmailDeliveries')
      .withIndex('by_attention', q => q.eq('needsAttention', true)).order('asc').collect();
    const counts = {
      needsAttention: attention.length,
      queued: 0,
      sending: 0,
      accepted: 0,
      delivered: 0,
      bounced: 0,
      failed: 0,
    };
    for (const row of all) {
      counts[row.status]++;
    }
    const filter = a.filter ?? 'needs_attention';
    const filtered = filter === 'needs_attention' ? attention
      : all.filter(row => filter === 'all' || row.status === filter).sort((x, y) => y.updatedAt - x.updatedAt);
    return {
      counts,
      items: filtered.slice(0, 100).map(serializeDelivery),
    };
  },
});

export const adminRetryDelivery = mutation({
  args: {
    id: v.string(),
    overrideTo: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    await requireCjAdminIdentity(ctx);
    const id = ctx.db.normalizeId('holmEmailDeliveries', a.id);
    if (!id) throw new Error('Delivery record not found.');
    const row = await ctx.db.get(id);
    if (!row) throw new Error('Delivery record not found.');
    if (row.status !== 'failed' && row.status !== 'bounced') {
      throw new Error(
        'Only failed or bounced notifications can be retried. Accepted or delivered messages are not resent.'
      );
    }
    let nextTo = row.to;
    if (a.overrideTo !== undefined && a.overrideTo.trim()) {
      const candidate = a.overrideTo.trim();
      if (!isValidEmailAddress(candidate)) throw new Error('Enter a valid recipient email address.');
      nextTo = candidate;
    }
    if (!isValidEmailAddress(nextTo)) {
      throw new Error('Add a valid recipient email address before retrying.');
    }
    const nextGeneration = row.generation + 1;
    const now = Date.now();
    await ctx.db.patch(row._id, {
      to: nextTo,
      status: 'queued',
      attempts: 0,
      generation: nextGeneration,
      firstAttemptAt: undefined,
      nextRetryAt: undefined,
      providerId: undefined,
      lastError: undefined,
      bounceReason: undefined,
      acceptedAt: undefined,
      bouncedAt: undefined,
      needsAttention: false,
      updatedAt: now,
    });
    await ctx.scheduler.runAfter(0, internal.holmEmail.send, {
      key: row.key,
      to: nextTo,
      subject: row.subject,
      text: row.text,
      ...(row.replyTo ? { replyTo: row.replyTo } : {}),
      route: row.route as EmailRoute,
      audience: row.audience,
      ...(row.entityKind ? { entityKind: row.entityKind } : {}),
      ...(row.entityId ? { entityId: row.entityId } : {}),
      ...(row.reference ? { reference: row.reference } : {}),
      ...(row.ownerKey ? { ownerKey: row.ownerKey } : {}),
      deliveryId: row._id,
      generation: nextGeneration,
      attempt: 0,
    });
    return { ok: true as const, generation: nextGeneration };
  },
});

export const adminRecordDeliveryOutcome = mutation({
  args: {
    id: v.string(),
    status: v.union(v.literal('delivered'), v.literal('bounced'), v.literal('failed')),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    await requireCjAdminIdentity(ctx);
    const id = ctx.db.normalizeId('holmEmailDeliveries', a.id);
    if (!id) throw new Error('Delivery record not found.');
    const row = await ctx.db.get(id);
    if (!row) throw new Error('Delivery record not found.');
    if (a.status === 'delivered' && row.status !== 'accepted' && row.status !== 'delivered') {
      throw new Error('Only provider-accepted notifications can be marked confirmed delivered.');
    }
    const now = Date.now();
    if (a.status === 'delivered') {
      await ctx.db.patch(row._id, {
        status: 'delivered',
        deliveredAt: now,
        needsAttention: false,
        lastError: undefined,
        updatedAt: now,
      });
    } else if (a.status === 'bounced') {
      await ctx.db.patch(row._id, {
        status: 'bounced',
        bouncedAt: now,
        bounceReason: (a.reason?.trim() || 'Bounce recorded by staff').slice(0, 240),
        needsAttention: true,
        updatedAt: now,
      });
    } else {
      await ctx.db.patch(row._id, {
        status: 'failed',
        lastError: (a.reason?.trim() || 'Failure recorded by staff').slice(0, 240),
        needsAttention: true,
        updatedAt: now,
      });
    }
    return { ok: true as const };
  },
});

export type DeliveryStatusFilter = 'needs_attention' | 'all' | EmailDeliveryStatus;
