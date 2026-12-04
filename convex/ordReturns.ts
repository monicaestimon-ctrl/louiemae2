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
import { mulBps, mulDiv } from '../lib/money';
import { reconcileAwardsForOrder } from './businessCreditAwards';

export type { ReturnPolicy } from '../lib/config';

const DAY_MS = 86_400_000;
const outsideWindow = () => new CommerceError('INVALID_INPUT', 'Outside the return window', 'This item is outside the return window.');
type DeliveryItems = NonNullable<Doc<'ordReturns'>['deliveryItems']>;
type RefundAllocation = NonNullable<Doc<'ordReturns'>['refundAllocation']>;
type RefundLine = Pick<Doc<'ordOrderLines'>, 'pieces' | 'unitPackMinor' | 'packs' | 'discountMinor' |
  'creditMinor' | 'taxMinor' | 'deliveryAllocMinor' | 'deliveryTaxAllocMinor' | 'refundedMinor'>;
const validMoney = (amount: number) => Number.isSafeInteger(amount) && amount >= 0;
const inconsistentRefunds = () => new CommerceError('PAYMENT_RECONCILIATION_REQUIRED', 'Return balances do not reconcile with the order line');

function validateQuantity(line: RefundLine, pieces: number, previousPieces: number) {
  if (!Number.isSafeInteger(pieces) || pieces < 1 || pieces > line.pieces) throw new CommerceError('INVALID_INPUT', 'Return quantity is not valid');
  if (!Number.isSafeInteger(previousPieces) || previousPieces < 0 || previousPieces + pieces > line.pieces) throw new CommerceError('INVALID_INPUT', 'Invalid cumulative returned quantity');
}

const restockingFor = (gross: number, policy: ReturnPolicy, goodwill: boolean) => goodwill ? 0 : mulBps(gross, policy.restockingBps, 'floor');

function priceRefund(gross: number, restocking: number, allocation: RefundAllocation, includeFreight: boolean) {
  const merchandise = gross - restocking;
  const creditRestored = Math.min(allocation.credit, merchandise);
  const tax = allocation.merchandiseTax + (includeFreight ? allocation.deliveryTax : 0);
  const delivery = includeFreight ? allocation.delivery : 0;
  const cash = merchandise - creditRestored + tax + delivery;
  return { merchandise, tax, delivery, creditRestored, cash, restocking };
}

/** Refund split when every earlier quantity share is still assigned in sequence. */
export function refundSplit(line: RefundLine, pieces: number, policy: ReturnPolicy, goodwill: boolean, previousPieces = 0) {
  validateQuantity(line, pieces, previousPieces);
  const share = (amount: number) => mulDiv(amount, previousPieces + pieces, line.pieces, 'floor') - mulDiv(amount, previousPieces, line.pieces, 'floor');
  const gross = share(line.unitPackMinor * line.packs - line.discountMinor);
  return priceRefund(gross, restockingFor(gross, policy, goodwill), {
    credit: share(line.creditMinor), merchandiseTax: share(line.taxMinor),
    delivery: share(line.deliveryAllocMinor), deliveryTax: share(line.deliveryTaxAllocMinor ?? 0),
  }, policy.refundOriginalDelivery || goodwill);
}

// Legacy returns stored combined tax and omitted excluded freight. When a rejection obscures
// their original position, retain component and combined bounds. Included freight
// has an exact combined tax; excluded freight retains an uncertain reserved share.
function legacyAllocation(r: Doc<'ordReturns'>, totals: RefundAllocation, pieces: number, offset?: number) {
  const range = (amount: number) => {
    if (offset === undefined) return [mulDiv(amount, r.pieces, pieces, 'floor'), mulDiv(amount, r.pieces, pieces, 'ceil')];
    const share = mulDiv(amount, offset + r.pieces, pieces, 'floor') - mulDiv(amount, offset, pieces, 'floor');
    return [share, share];
  };
  const [minTax, maxTax] = range(totals.merchandiseTax);
  const [minDelivery, maxDelivery] = range(totals.delivery);
  const [minDeliveryTax, maxDeliveryTax] = range(totals.deliveryTax);
  const { tax, delivery, merchandise, creditRestored } = r.refund;
  const [minCredit] = range(totals.credit);
  const credit = creditRestored === merchandise
    ? Math.min(merchandise + r.restockingMinor, Math.max(creditRestored, minCredit))
    : creditRestored;
  const includesFreight = r.goodwill || delivery > 0 || tax > maxTax;
  const minMerchandiseTax = includesFreight ? Math.max(minTax, tax - maxDeliveryTax) : tax;
  const maxMerchandiseTax = Math.min(maxTax, tax - (includesFreight ? minDeliveryTax : 0));
  if ((!includesFreight && tax < minTax) || minMerchandiseTax > maxMerchandiseTax || delivery > maxDelivery || (includesFreight && delivery < minDelivery)) throw inconsistentRefunds();
  return {
    taxMinimum: includesFreight ? tax : tax + minDeliveryTax,
    taxMaximum: includesFreight ? tax : tax + maxDeliveryTax,
    minimum: {
      credit, merchandiseTax: minMerchandiseTax,
      delivery: includesFreight ? delivery : minDelivery,
      deliveryTax: includesFreight ? tax - maxMerchandiseTax : minDeliveryTax,
    },
    reserved: {
      credit, merchandiseTax: maxMerchandiseTax,
      delivery: includesFreight ? delivery : maxDelivery,
      deliveryTax: includesFreight ? tax - minMerchandiseTax : maxDeliveryTax,
    },
  };
}

function allocateRefund(line: RefundLine, pieces: number, policy: ReturnPolicy, goodwill: boolean, previousPieces: number, history: Doc<'ordReturns'>[]) {
  validateQuantity(line, pieces, previousPieces);
  const grossTotal = line.unitPackMinor * line.packs - line.discountMinor;
  const totals = { credit: line.creditMinor, merchandiseTax: line.taxMinor, delivery: line.deliveryAllocMinor, deliveryTax: line.deliveryTaxAllocMinor ?? 0 };
  const merchandiseCashTotal = grossTotal - totals.credit;
  const taxTotal = totals.merchandiseTax + totals.deliveryTax;
  if (![grossTotal, merchandiseCashTotal, line.refundedMinor, merchandiseCashTotal + taxTotal + totals.delivery, ...Object.values(totals)].every(validMoney)) throw inconsistentRefunds();

  const minimum = { credit: 0, merchandiseTax: 0, delivery: 0, deliveryTax: 0 };
  const reserved = { ...minimum };
  let grossReserved = 0, merchandiseCashReserved = 0, minimumReservedTax = 0, maximumReservedTax = 0, refundedMerchandise = 0;
  let offset: number | undefined = 0;
  for (const r of history) {
    if (r.status === 'rejected') {
      offset = undefined;
      continue;
    }
    const { merchandise, creditRestored, tax, delivery, cash } = r.refund;
    if (!Number.isSafeInteger(r.pieces) || r.pieces < 1 || r.pieces > line.pieces ||
        ![merchandise, creditRestored, tax, delivery, cash, r.restockingMinor].every(validMoney) ||
        creditRestored > merchandise || cash !== merchandise - creditRestored + tax + delivery) throw inconsistentRefunds();
    const allocation = r.refundAllocation;
    if (allocation && (!Object.values(allocation).every(validMoney) || allocation.credit < creditRestored ||
        allocation.credit - creditRestored > r.restockingMinor || delivery > allocation.delivery ||
        tax < allocation.merchandiseTax || tax - allocation.merchandiseTax > allocation.deliveryTax)) throw inconsistentRefunds();
    const prior = allocation ? {
      minimum: allocation, reserved: allocation,
      taxMinimum: allocation.merchandiseTax + allocation.deliveryTax,
      taxMaximum: allocation.merchandiseTax + allocation.deliveryTax,
    } : legacyAllocation(r, totals, line.pieces, offset);
    for (const key of ['credit', 'merchandiseTax', 'delivery', 'deliveryTax'] as const) {
      minimum[key] += prior.minimum[key];
      reserved[key] += prior.reserved[key];
      if (minimum[key] > totals[key]) throw inconsistentRefunds();
    }
    grossReserved += merchandise + r.restockingMinor;
    merchandiseCashReserved += merchandise - creditRestored;
    minimumReservedTax += prior.taxMinimum;
    maximumReservedTax += prior.taxMaximum;
    if (r.status === 'refunded') refundedMerchandise += merchandise;
    if (offset !== undefined) offset += r.pieces;
  }
  if (grossReserved > grossTotal || merchandiseCashReserved > merchandiseCashTotal || minimumReservedTax > taxTotal ||
      refundedMerchandise !== line.refundedMinor) throw inconsistentRefunds();

  // Ambiguous legacy splits share one original balance. Choose a conservative
  // merchandise-tax total within every row's combined bounds, then assign its
  // freight-tax complement. Per-row maxima need not be jointly possible.
  const reservedTax = Math.min(maximumReservedTax,
    Math.min(reserved.merchandiseTax, totals.merchandiseTax) + Math.min(reserved.deliveryTax, totals.deliveryTax));
  reserved.merchandiseTax = Math.min(reserved.merchandiseTax, totals.merchandiseTax, reservedTax - minimum.deliveryTax);
  reserved.deliveryTax = reservedTax - reserved.merchandiseTax;
  if (reservedTax < minimumReservedTax || reserved.merchandiseTax < minimum.merchandiseTax || reserved.deliveryTax > totals.deliveryTax)
    throw inconsistentRefunds();

  // Catch up to the cumulative target using actual reservations. A surviving return can
  // already be ahead of that target after a rejection, so its cents stay assigned.
  const share = (amount: number, used: number) => Math.max(0, mulDiv(amount, previousPieces + pieces, line.pieces, 'floor') - used);
  const gross = share(grossTotal, grossReserved);
  const restocking = restockingFor(gross, policy, goodwill);
  const merchandiseCashRemaining = merchandiseCashTotal - merchandiseCashReserved;
  const creditShare = Math.min(gross, share(totals.credit, reserved.credit));
  const allocation = {
    credit: Math.max(gross - restocking - merchandiseCashRemaining, creditShare),
    merchandiseTax: share(totals.merchandiseTax, reserved.merchandiseTax),
    delivery: share(totals.delivery, reserved.delivery),
    deliveryTax: share(totals.deliveryTax, reserved.deliveryTax),
  };
  if (allocation.credit > totals.credit - reserved.credit) throw inconsistentRefunds();
  return { allocation, refund: priceRefund(gross, restocking, allocation, policy.refundOriginalDelivery || goodwill) };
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
    const history = await ctx.db.query('ordReturns').withIndex('by_line', (q) => q.eq('orderLineId', line._id)).collect();
    const prior = history.filter(r => r.status !== 'rejected');
    const returned = prior.reduce((total, r) => total + r.pieces, 0);
    if (returned + a.pieces > line.pieces) throw new CommerceError('INVALID_INPUT', 'More pieces than were ordered');
    const { allocation, refund } = allocateRefund(line, a.pieces, policy, a.goodwill, returned, history);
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
      refundAllocation: allocation,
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
