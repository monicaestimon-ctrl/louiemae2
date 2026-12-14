// Payment reversals that arrive before (or during) asynchronous order creation (spec S19, S38).
// Signed refunds, succeeded refund updates and lost/created disputes are stored once, keyed by payment
// intent, in the same transaction that acknowledges it. Order creation reads this evidence in its
// own transaction, so a reversal can never be silently dropped because the paid order did not
// exist yet: the payment becomes a paid-order exception for reconciliation instead.
import type { Doc } from './_generated/dataModel';
import type { MutationCtx, QueryCtx } from './_generated/server';
import { audit } from './sysCore';
import { CommerceError } from '../lib/errors';
import { refundEventTypes } from './ordRefundFollowup';

export type ReversalPayload = {
  kind: 'refund' | 'dispute';
  paymentIntentId: string;
  chargeId: string | null;
  disputeId: string | null;
  amountMinor: number;
  refundedMinor: number;
  created: number;
};

const id = (x: unknown) => typeof x === 'string' && x.length > 0 && x.length <= 255;
const minor = (x: unknown) => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;

/** Validates the projected provider evidence; never trusts raw provider objects. */
export function reversalPayload(type: string, p: unknown): ReversalPayload {
  let r = p as Record<string, unknown> | null;
  const refundUpdate = refundEventTypes.has(type);
  if (refundUpdate && r?.status === 'succeeded') {
    r = { ...r, kind: 'refund', disputeId: null, amountMinor: r.amountMinor ?? 0, refundedMinor: r.amountMinor ?? 0 };
  }
  const kind = type === 'charge.refunded' || (refundUpdate && r?.status === 'succeeded') ? 'refund'
    : type === 'charge.dispute.created' || (type === 'charge.dispute.closed' && r?.status === 'lost') ? 'dispute' : null;
  if (
    !kind ||
    !r ||
    r.kind !== kind ||
    !id(r.paymentIntentId) ||
    !(r.chargeId === null || id(r.chargeId)) ||
    !(r.disputeId === null || id(r.disputeId)) ||
    (kind === 'dispute' && !id(r.disputeId)) ||
    !minor(r.amountMinor) ||
    !minor(r.refundedMinor) ||
    !minor(r.created) ||
    (r.created as number) <= 0
  )
    throw new CommerceError('PAYMENT_RECONCILIATION_REQUIRED', 'Invalid payment reversal evidence');
  return {
    kind,
    paymentIntentId: r.paymentIntentId as string,
    chargeId: r.chargeId as string | null,
    disputeId: r.disputeId as string | null,
    amountMinor: r.amountMinor as number,
    refundedMinor: r.refundedMinor as number,
    created: r.created as number,
  };
}

export function isBlockingReversal(type: string, payload: unknown) {
  const status = (payload as Record<string, unknown> | null)?.status;
  return type === 'charge.refunded' || type === 'charge.dispute.created'
    || (type === 'charge.dispute.closed' && status === 'lost')
    || (refundEventTypes.has(type) && status === 'succeeded');
}

/** Stored reversal events for one payment intent, oldest first (bounded). */
export async function reversalsFor(ctx: QueryCtx | MutationCtx, paymentIntentId: string | null | undefined) {
  if (!paymentIntentId) return [];
  const rows = await ctx.db
    .query('sysPaymentEvents')
    .withIndex('by_payment_intent', (q) => q.eq('paymentIntentId', paymentIntentId))
    .take(51);
  if (rows.length > 50)
    throw new CommerceError('PAYMENT_RECONCILIATION_REQUIRED', 'Payment reversal references need investigation');
  return rows.filter((r) => isBlockingReversal(r.type, r.payload));
}

/** Compact evidence for an exception or audit row. */
export function reversalSummary(rows: Doc<'sysPaymentEvents'>[]) {
  return rows.map((r) => ({ eventId: r.eventId, type: r.type, receivedAt: r.receivedAt, ...(r.payload as ReversalPayload) }));
}

/**
 * Projects a freshly stored reversal event. Invalidates any staff payment proof for an existing
 * paid exception (proofs bind to paymentStateVersion). It never refunds, charges, creates or
 * cancels an order: existing orders keep their normal refund/dispute ledger processing.
 */
export async function projectReversal(ctx: MutationCtx, ev: Doc<'sysPaymentEvents'>) {
  const p = reversalPayload(ev.type, ev.payload);
  const exceptions = await ctx.db
    .query('ordPaidExceptions')
    .withIndex('by_payment', (q) => q.eq('paymentIntentId', p.paymentIntentId))
    .take(101);
  if (exceptions.length > 100)
    throw new CommerceError('PAYMENT_RECONCILIATION_REQUIRED', 'Payment exception references need investigation');
  for (const ex of exceptions) {
    const version = (ex.paymentStateVersion ?? 0) + 1;
    await ctx.db.patch(ex._id, { paymentStateVersion: version });
    await audit(ctx, {
      actor: 'stripe:webhook',
      action: 'paid_exception.payment_reversed',
      entityTable: 'ordPaidExceptions',
      entityId: ex._id,
      before: { paymentStateVersion: ex.paymentStateVersion ?? 0 },
      after: { paymentStateVersion: version, reversal: { eventId: ev.eventId, type: ev.type } },
      requestId: ev.eventId,
    });
  }
  return 'processed' as const;
}

/** Hard stop for every order-creation path (normal, async-success and staff recovery). */
export async function assertNoReversal(ctx: MutationCtx, paymentIntentId: string | undefined) {
  if ((await reversalsFor(ctx, paymentIntentId)).length)
    throw new CommerceError(
      'PAYMENT_RECONCILIATION_REQUIRED',
      'This payment was refunded or disputed before its order existed; reconcile it as a paid exception'
    );
}
