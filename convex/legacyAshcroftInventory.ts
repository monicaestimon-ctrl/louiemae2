import { v, type Infer } from 'convex/values';
import { ashcroftQuantity } from '../lib/ashcroftInventory';
import { CommerceError } from '../lib/errors';
import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx, QueryCtx } from './_generated/server';
import { latestFeed } from './ashcroftInventory';
import { settleCredit } from './holmCredit';
import { audit, openReview } from './sysCore';

export const inventoryEvent = v.union(
  v.object({ kind: v.literal('session_created'), sessionId: v.string() }),
  v.object({ kind: v.literal('paid'), sessionId: v.string(), paymentIntentId: v.optional(v.string()) }),
  v.object({ kind: v.literal('expired'), sessionId: v.string() }),
  v.object({ kind: v.literal('payment_failed'), sessionId: v.string() }),
  v.object({ kind: v.literal('creation_failed') }),
);

export function unitsBySku(items: Doc<'retailCheckouts'>['items']) {
  const totals = new Map<string, number>();
  for (const { supplierSku, quantity } of items) {
    const units = (totals.get(supplierSku) ?? 0) + quantity;
    if (!supplierSku || !Number.isSafeInteger(quantity) || quantity < 1 || !Number.isSafeInteger(units))
      throw new CommerceError('INVALID_INPUT', 'Invalid Ashcroft selling units');
    totals.set(supplierSku, units);
  }
  return totals;
}

export async function legacyAshcroftCommittedUnits(ctx: QueryCtx, sku: string) {
  let units = 0;
  for (const status of ['held', 'consumed'] as const) {
    // Stripe may have created a payable session even if its response was lost.
    const rows = await ctx.db.query('legacyAshcroftInventoryHolds')
      .withIndex('by_sku_status', q => q.eq('sku', sku).eq('status', status)).take(501);
    if (rows.length > 500) throw new CommerceError('STOCK_UNAVAILABLE', 'Ashcroft commitments require review');
    for (const row of rows) {
      units += row.units;
      if (!Number.isSafeInteger(row.units) || row.units < 1 || !Number.isSafeInteger(units))
        throw new CommerceError('STOCK_UNAVAILABLE', 'Ashcroft commitments require review');
    }
  }
  return units;
}

/** Called only after the checkout mutation has checked the whole basket against competing holds. */
export async function holdLegacyAshcroftUnits(
  ctx: MutationCtx,
  retailCheckoutId: Id<'retailCheckouts'>,
  basket: Map<string, number>,
  createdAt: number,
  ashcroftFeedId?: Id<'ashcroftInventoryFeeds'>,
) {
  for (const [sku, units] of basket)
    await ctx.db.insert('legacyAshcroftInventoryHolds', {
      retailCheckoutId, sku, units, status: 'held', createdAt,
      ...(ashcroftFeedId ? { ashcroftFeedId } : {}),
    });
}

export const legacySupplierAcknowledgement = v.object({
  sku: v.string(),
  units: v.number(),
  acknowledgedAt: v.number(),
});

export async function reconcileLegacyAshcroftHold(ctx: MutationCtx, a: {
  holdId: Id<'legacyAshcroftInventoryHolds'>;
  expectedFeedId: Id<'ashcroftInventoryFeeds'>;
  acknowledgement: Infer<typeof legacySupplierAcknowledgement>;
  evidence: string;
  note: string;
  actor: string;
  requestId: string;
}) {
  const hold = await ctx.db.get(a.holdId);
  const checkout = hold ? await ctx.db.get(hold.retailCheckoutId) : null;
  const sessionId = checkout?.stripeSessionId;
  if (hold?.status !== 'consumed' || !checkout || !sessionId)
    throw new CommerceError('INVALID_INPUT', 'Only a verified paid legacy commitment can be reconciled');

  const order = await ctx.db.query('orders').withIndex('by_session', q => q.eq('stripeSessionId', sessionId)).unique();
  const exception = await ctx.db.query('ordPaidExceptions').withIndex('by_session', q => q.eq('stripeSessionId', sessionId)).first();
  const paymentIntentId = order?.stripePaymentIntentId;
  const paymentException = paymentIntentId && await ctx.db.query('ordPaidExceptions')
    .withIndex('by_payment', q => q.eq('paymentIntentId', paymentIntentId)).first();
  // Legacy exceptions have no structured resolution that links a verified recovered legacy order.
  if (exception || paymentException)
    throw new CommerceError('INVALID_INPUT', 'Resolve the legacy paid-order exception before reconciling supplier stock');
  if (!order || !['paid', 'processing', 'shipped', 'delivered'].includes(order.status))
    throw new CommerceError('INVALID_INPUT', 'Only a verified paid legacy order can be reconciled');

  const siblings = await ctx.db.query('legacyAshcroftInventoryHolds')
    .withIndex('by_checkout', q => q.eq('retailCheckoutId', checkout._id)).collect();
  const snapshotLines = checkout.items.map(legacyLineIdentity).sort();
  const orderLines = order.items.map(legacyLineIdentity).sort();
  if (siblings.filter(row => row.sku === hold.sku).length !== 1
    || unitsBySku(checkout.items).get(hold.sku) !== hold.units
    || orderLines.length !== snapshotLines.length
    || orderLines.some((line, index) => line !== snapshotLines[index]))
    throw new CommerceError('INVALID_INPUT', 'Paid order and commitment must match the complete Ashcroft checkout snapshot');

  const paidAt = Date.parse(order.createdAt);
  const now = Date.now();
  const feed = await latestFeed(ctx);
  const originalFeed = hold.ashcroftFeedId ? await ctx.db.get(hold.ashcroftFeedId) : null;
  const availableUnits = ashcroftQuantity(feed, hold.sku, now);
  if (!feed || feed._id !== a.expectedFeedId || availableUnits === null
    || !Number.isSafeInteger(availableUnits) || availableUnits < 0
    || (hold.ashcroftFeedId && !originalFeed) || !Number.isFinite(paidAt)
    || feed.observedAt <= Math.max(paidAt, hold.createdAt, checkout.createdAt, originalFeed?.observedAt ?? 0))
    throw new CommerceError('INVALID_INPUT', 'Use a newer current Ashcroft selling-unit feed containing this SKU');

  // Legacy dealer ordering is manual. The approver records the supplier acknowledgement they
  // reviewed, including when it was issued, so its timing and exact scope can be checked here.
  const { sku, units, acknowledgedAt } = a.acknowledgement;
  if (sku !== hold.sku || units !== hold.units || !Number.isSafeInteger(acknowledgedAt)
    || acknowledgedAt < paidAt || acknowledgedAt > feed.observedAt)
    throw new CommerceError('INVALID_INPUT', 'Record supplier acknowledgement for the exact paid SKU and units before the feed count');

  const reconciliation = {
    feedId: feed._id, orderId: order._id, acknowledgedAt, evidence: a.evidence,
    reconciledAt: now, reconciledBy: a.actor,
  };
  await ctx.db.patch(hold._id, { status: 'reconciled', reconciliation });
  await audit(ctx, {
    actor: a.actor,
    action: 'inventory.supplier_allocation_reconciled',
    entityTable: 'legacyAshcroftInventoryHolds',
    entityId: hold._id,
    before: hold,
    after: { status: 'reconciled', sku, units, reconciliation },
    reason: a.note,
    requestId: a.requestId,
  });
}

function legacyLineIdentity(line: Doc<'orders'>['items'][number]) {
  return JSON.stringify([line.productId, line.variantId, line.fulfillmentProvider, line.supplierSku, line.quantity]);
}

/** Stripe evidence is authenticated by the HTTP handler before reaching this mutation. */
export async function applyLegacyInventoryEvent(
  ctx: MutationCtx,
  id: Id<'retailCheckouts'>,
  event: Infer<typeof inventoryEvent>,
) {
  const checkout = await ctx.db.get(id);
  const sessionId = 'sessionId' in event ? event.sessionId : undefined;
  const release = event.kind === 'creation_failed' || event.kind === 'expired' || event.kind === 'payment_failed';
  if (!checkout || (checkout.stripeSessionId && checkout.stripeSessionId !== sessionId)) {
    if (release) return false;
    throw new CommerceError('PAYMENT_RECONCILIATION_REQUIRED', 'Legacy checkout session does not match');
  }
  const holds = await ctx.db.query('legacyAshcroftInventoryHolds')
    .withIndex('by_checkout', q => q.eq('retailCheckoutId', id)).collect();
  if (event.kind === 'session_created' && holds.some(row => row.status === 'released'))
    throw new CommerceError('PAYMENT_RECONCILIATION_REQUIRED', 'Legacy checkout inventory was released');
  if (release && holds.some(row => row.status === 'consumed' || row.status === 'reconciled')) return false;
  if (sessionId && !checkout.stripeSessionId) await ctx.db.patch(id, { stripeSessionId: sessionId });

  if (event.kind === 'paid') {
    // Use the immutable basket so a verified payment can still be accounted for after
    // rollout or an out-of-order failure event. Preserve original feed evidence if present.
    for (const [sku, units] of unitsBySku(checkout.items)) {
      const row = holds.find(hold => hold.sku === sku);
      if (!row) {
        await ctx.db.insert('legacyAshcroftInventoryHolds', {
          retailCheckoutId: id, sku, units, status: 'consumed', createdAt: checkout.createdAt,
        });
      } else if (row.status === 'held' || row.status === 'released') {
        await ctx.db.patch(row._id, { status: 'consumed' });
      }
    }
    const prior = await ctx.db.query('ordPaidExceptions').withIndex('by_session', q => q.eq('stripeSessionId', event.sessionId)).first();
    if (holds.some(row => row.status === 'released') || prior) {
      if (!prior) {
        const exceptionId = await ctx.db.insert('ordPaidExceptions', {
          stripeSessionId: event.sessionId, paymentIntentId: event.paymentIntentId,
          reason: 'stock_failed', status: 'open', createdAt: Date.now(),
          evidence: { legacy: true, retailCheckoutId: id, inventoryReleasedBeforePayment: true },
        });
        await openReview(ctx, 'legacy_payment_after_release', 'ordPaidExceptions', exceptionId,
          'Payment arrived after inventory and credit were released. Reconcile stock and credit before fulfillment.');
      }
      return false;
    }
  } else if (release) {
    for (const row of holds) {
      if (row.status === 'held') await ctx.db.patch(row._id, { status: 'released' });
    }
    await settleCredit(ctx, `checkout:${id}`, 'released');
  }
  return true;
}
