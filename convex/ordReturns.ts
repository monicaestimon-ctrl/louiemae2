// Returns, refunds and goodwill (spec S22, v2 §13). Terms come from an approved returnPolicy per
// supplier and category. A refund is split into merchandise, tax, delivery, restored credit and
// cash by the accepted policy and the actual event; credit-funded shares go back as credit, never
// cash. Recording a refund here does not move money: the payment refund is a separate,
// authorized operations step, and its Stripe event drives commission reversal.
import { v } from 'convex/values';
import type { Doc, Id } from './_generated/dataModel';
import { mutation, query, type MutationCtx } from './_generated/server';
import { requireDeliveryRole } from './dlvAccess';
import { activeConfig } from './sysConfig';
import { audit } from './sysCore';
import { parseConfig, type ReturnPolicy } from '../lib/config';
import { CommerceError } from '../lib/errors';
import { reconcileAwardsForOrder } from './businessCreditAwards';

export type { ReturnPolicy } from '../lib/config';

const DAY_MS = 86_400_000;
const outsideWindow = () => new CommerceError('INVALID_INPUT', 'Outside the return window', 'This item is outside the return window.');
type DeliveryItems = NonNullable<Doc<'ordReturns'>['deliveryItems']>;

/** Refund split for returning `pieces` of a line, using the policy. Pure arithmetic, exact cents. */
export function refundSplit(line: { pieces: number; unitPackMinor: number; packs: number; discountMinor: number; creditMinor: number; taxMinor: number; deliveryAllocMinor: number; deliveryTaxAllocMinor?:number; refundedMinor: number }, pieces: number, policy: ReturnPolicy, goodwill: boolean, previousPieces=0) {
  if (!Number.isInteger(pieces) || pieces < 1 || pieces > line.pieces) throw new CommerceError('INVALID_INPUT', 'Return quantity is not valid');
  if(!Number.isInteger(previousPieces)||previousPieces<0||previousPieces+pieces>line.pieces)throw new CommerceError('INVALID_INPUT','Invalid cumulative returned quantity');
  const share = (x: number) => Math.floor((x * (previousPieces+pieces)) / line.pieces)-Math.floor((x*previousPieces)/line.pieces);
  const gross = share(line.unitPackMinor * line.packs - line.discountMinor);
  const restocking = goodwill ? 0 : Math.floor((gross * policy.restockingBps) / 10_000);
  const merchandise = gross - restocking;
  const creditRestored = Math.min(share(line.creditMinor), merchandise);
  const tax = share(line.taxMinor) + (policy.refundOriginalDelivery || goodwill ? share(line.deliveryTaxAllocMinor??0) : 0);
  const delivery = policy.refundOriginalDelivery || goodwill ? share(line.deliveryAllocMinor) : 0;
  const cash = merchandise - creditRestored + tax + delivery;
  return { merchandise, tax, delivery, creditRestored, cash, restocking };
}

async function checkDeliveryItems(
  ctx: MutationCtx,
  line: Doc<'ordOrderLines'>,
  prior: Doc<'ordReturns'>[],
  deliveryItems: DeliveryItems,
  now: number,
  windowMs: number | null,
) {
  const returnedByItem = new Map<Id<'ordShipmentItems'>, number>();
  let unattributed = 0;
  for (const r of prior) {
    if (!r.deliveryItems) {
      unattributed += r.pieces;
      continue;
    }
    for (const item of r.deliveryItems)
      returnedByItem.set(item.shipmentItemId, (returnedByItem.get(item.shipmentItemId) ?? 0) + item.pieces);
  }

  for (const selection of deliveryItems) {
    const item = await ctx.db.get(selection.shipmentItemId);
    const allocation = item && await ctx.db.get(item.allocationId);
    const shipment = item && await ctx.db.get(item.shipmentId);
    const deliveredAt = shipment?.deliveredAt;
    if (!item || allocation?.orderLineId !== line._id || allocation.status === 'cancelled' ||
        shipment?.supplierOrderId !== allocation.supplierOrderId || shipment.status !== 'delivered' ||
        deliveredAt === undefined || !Number.isSafeInteger(deliveredAt) || deliveredAt <= 0 || deliveredAt > now ||
        !Number.isSafeInteger(item.pieces) || item.pieces < 1 || item.pieces > allocation.pieces) {
      throw new CommerceError('INVALID_INPUT', 'Delivery of the selected shipment item has not been verified', 'Delivery must be verified for these items before a return can be requested.');
    }
    if (windowMs !== null && now - deliveredAt > windowMs) throw outsideWindow();

    // Any prior unassigned return could have used pieces from this shipment item.
    const alreadyReturned = (returnedByItem.get(item._id) ?? 0) + unattributed;
    if (alreadyReturned + selection.pieces > item.pieces)
      throw new CommerceError('INVALID_INPUT', 'Insufficient delivered pieces after accounting for earlier returns', 'The selected delivery does not have enough pieces available to return.');
  }
}

/** For delivery-based policies, staff identify the shipment items being returned. */
export const request = mutation({
  args: {
    orderLineId: v.id('ordOrderLines'), pieces: v.number(), reason: v.string(), goodwill: v.boolean(),
    deliveryItems: v.optional(v.array(v.object({ shipmentItemId: v.id('ordShipmentItems'), pieces: v.number() }))),
  },
  handler: async (ctx, a) => {
    const admin = await requireDeliveryRole(ctx, a.goodwill ? 'approver' : 'finance');
    const line = await ctx.db.get(a.orderLineId);
    if (!line) throw new CommerceError('INVALID_INPUT', 'Order line not found');
    const policyKey = `returns-${line.supplierCode}-${line.commissionCategory}`;
    const now = Date.now();
    const { value } = await activeConfig(ctx, 'returnPolicy', policyKey, { at: now });
    const policy = parseConfig('returnPolicy', value) as ReturnPolicy;
    const windowMs = policy.windowDays * DAY_MS;
    const useDelivery = !a.goodwill && policy.windowBasis === 'delivered_at';
    if (!a.goodwill && !useDelivery) {
      const order = await ctx.db.get(line.orderId);
      if (!order) throw new CommerceError('INVALID_INPUT', 'Order not found');
      if (now - order.paidAt > windowMs) throw outsideWindow();
    }
    const prior = (await ctx.db.query('ordReturns').withIndex('by_line', (q) => q.eq('orderLineId', line._id)).collect())
      .filter(r => r.status !== 'rejected');
    const returned = prior.reduce((total, r) => total + r.pieces, 0);
    if (returned + a.pieces > line.pieces) throw new CommerceError('INVALID_INPUT', 'More pieces than were ordered');
    const refund = refundSplit(line, a.pieces, policy, a.goodwill, returned);
    const deliveryItems = a.deliveryItems;
    if (useDelivery || (a.goodwill && deliveryItems !== undefined)) {
      if (!deliveryItems?.length || new Set(deliveryItems.map(item => item.shipmentItemId)).size !== deliveryItems.length ||
          deliveryItems.some(item => !Number.isSafeInteger(item.pieces) || item.pieces < 1) ||
          deliveryItems.reduce((total, item) => total + item.pieces, 0) !== a.pieces) {
        throw new CommerceError('INVALID_INPUT', 'Select distinct shipment items with quantities matching the requested return');
      }
      await checkDeliveryItems(ctx, line, prior, deliveryItems, now, a.goodwill ? null : windowMs);
    } else if (deliveryItems !== undefined) {
      throw new CommerceError('INVALID_INPUT', 'Shipment items can only be selected for a delivery-based return');
    }
    const id = await ctx.db.insert('ordReturns', {
      orderLineId: line._id,
      policyKey,
      reason: a.reason,
      pieces: a.pieces,
      ...(deliveryItems ? { deliveryItems } : {}),
      restockingMinor: refund.restocking,
      refund: { merchandise: refund.merchandise, tax: refund.tax, delivery: refund.delivery, creditRestored: refund.creditRestored, cash: refund.cash },
      goodwill: a.goodwill,
      status: policy.requiresAuthorization ? 'requested' : 'authorized',
      ...(policy.requiresAuthorization ? {} : { authorizedAt: now }),
      createdBy: admin.email,
      createdAt: now,
    });
    await audit(ctx, { actor: admin.email, action: a.goodwill ? 'return.goodwill' : 'return.request', entityTable: 'ordReturns', entityId: id, after: refund, reason: a.reason });
    return { id, refund };
  },
});

export const transition = mutation({
  args: { returnId: v.id('ordReturns'), to: v.union(v.literal('authorized'), v.literal('received'), v.literal('refunded'), v.literal('rejected')), condition: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const admin = await requireDeliveryRole(ctx, a.to === 'received' ? 'finance' : 'approver');
    const r = await ctx.db.get(a.returnId);
    if (!r) throw new CommerceError('INVALID_INPUT', 'Return not found');
    const allowed: Record<string, string[]> = { requested: ['authorized', 'rejected'], authorized: ['received', 'refunded', 'rejected'], received: ['refunded', 'rejected'] };
    if (!allowed[r.status]?.includes(a.to)) throw new CommerceError('INVALID_INPUT', `Cannot move a ${r.status} return to ${a.to}`);
    await ctx.db.patch(r._id, { status: a.to, ...(a.to === 'authorized' ? { authorizedAt: Date.now() } : {}), ...(a.condition ? { condition: a.condition } : {}) });
    if (a.to === 'refunded') {
      const line = (await ctx.db.get(r.orderLineId))!;
      await ctx.db.patch(line._id, { refundedMinor: line.refundedMinor + r.refund.merchandise, ...(line.refundedMinor + r.refund.merchandise >= line.unitPackMinor * line.packs - line.discountMinor ? { status: 'refunded' as const } : {}) });
      await reconcileAwardsForOrder(ctx, line.orderId);
    }
    await audit(ctx, { actor: admin.email, action: `return.${a.to}`, entityTable: 'ordReturns', entityId: r._id });
  },
});

export const forOrder = query({
  args: { orderId: v.id('ordOrders') },
  handler: async (ctx, a) => {
    await requireDeliveryRole(ctx, 'finance');
    const lines = await ctx.db.query('ordOrderLines').withIndex('by_order', (q) => q.eq('orderId', a.orderId)).collect();
    return (await Promise.all(lines.map((l) => ctx.db.query('ordReturns').withIndex('by_line', (q) => q.eq('orderLineId', l._id)).collect()))).flat();
  },
});
