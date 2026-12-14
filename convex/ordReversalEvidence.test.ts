// @vitest-environment node
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { convexTest } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { finishVerifiedOrder } from './ordPayments';
import { isCommerceError, commerceErrorData } from '../lib/errors';

// Real Stripe signature verification; the only provider read (invoice reversal lookup) is a fixture.
const provider = vi.hoisted(() => ({ retrieve: vi.fn(async () => ({ latest_charge: null })) }));
vi.mock('stripe', async (load) => {
  const Actual = ((await load()) as { default: new (...a: unknown[]) => object }).default;
  return {
    default: class extends Actual {
      paymentIntents = { retrieve: provider.retrieve };
    },
  };
});

const modules = import.meta.glob(['./**/*.ts', './_generated/*.js']);
const secret = 'whsec_local_fixture_only';
beforeEach(() => {
  // Hold scheduled processing so each test controls the delivery/processing order.
  vi.useFakeTimers();
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_local_fixture_only');
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', secret);
  vi.stubEnv('STRIPE_CONNECT_WEBHOOK_SECRET', '');
  vi.stubEnv('STRIPE_ALLOW_UNSIGNED_WEBHOOKS', 'false');
  provider.retrieve.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

type T = ReturnType<typeof convexTest>;
const PI = 'pi_early';
const SESSION = 'cs_early';

function signed(value: unknown) {
  const body = JSON.stringify(value),
    time = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', secret).update(`${time}.${body}`).digest('hex');
  return { method: 'POST', body, headers: { 'stripe-signature': `t=${time},v1=${signature}` } };
}
const refundEvent = (id = 'evt_refund_early', extra: Record<string, unknown> = {}) => ({
  id,
  type: 'charge.refunded',
  livemode: false,
  created: Math.floor(Date.now() / 1000),
  data: { object: { id: 'ch_early', object: 'charge', payment_intent: PI, amount: 1000, amount_refunded: 1000, metadata: { private: 'must-not-persist' } } },
  ...extra,
});
const disputeEvent = (id = 'evt_dispute_early') => ({
  id,
  type: 'charge.dispute.created',
  livemode: false,
  created: Math.floor(Date.now() / 1000),
  data: { object: { id: 'dp_early', object: 'dispute', charge: 'ch_early', payment_intent: PI, amount: 1000, status: 'needs_response' } },
});

async function intent(t: T, totalMinor = 1000) {
  return t.run(async (ctx) => {
    const estimateId = await ctx.db.insert('dlvEstimates', { channel: 'retail', destination: { zip: '95206', precision: 'zip' }, service: 'curbside', lines: [], groups: [], status: 'ok', merchandiseMinor: totalMinor, discountMinor: 0, creditMinor: 0, expiresAt: 0, cartHash: '', sourceVersionsHash: '', internal: {}, createdAt: 0 });
    return ctx.db.insert('ordCheckoutIntents', { idempotencyKey: 'reversal-fixture', estimateId, cartHash: '', channel: 'retail', buyer: { email: 'buyer@example.com' }, lineSnapshot: [], merchandiseMinor: totalMinor, deliveryMinor: 0, taxMinor: 0, creditMinor: 0, totalMinor, stripeSessionId: SESSION, status: 'session_open', expiresAt: Date.now() + 3_600_000, createdAt: Date.now() });
  });
}
const completed = (intentId: Id<'ordCheckoutIntents'>, eventId = 'evt_completed', type = 'checkout.session.completed') => ({
  eventId,
  type,
  livemode: false,
  payloadHash: 'fixture',
  payload: { id: SESSION, intentId, payment_status: 'paid', amount_total: 1000, currency: 'usd', payment_intent: PI, email: 'buyer@example.com' },
});
async function processAll(t: T) {
  for (const ev of await t.run((ctx) => ctx.db.query('sysPaymentEvents').collect()))
    if (ev.status === 'received') await t.mutation(internal.ordPayments.process, { id: ev._id });
}
const counts = (t: T) =>
  t.run(async (ctx) => ({
    orders: (await ctx.db.query('ordOrders').collect()).length,
    supplierOrders: (await ctx.db.query('ordSupplierOrders').collect()).length,
    commissions: (await ctx.db.query('ldgCommissions').collect()).length,
    taxTransactions: (await ctx.db.query('dlvTaxTransactions').collect()).length,
    exceptions: await ctx.db.query('ordPaidExceptions').collect(),
    reversalEvents: (await ctx.db.query('sysPaymentEvents').collect()).filter((e) => e.type.startsWith('charge.')),
  }));

describe('payment reversal before order creation', () => {
  it.each(['refund.created', 'refund.updated', 'charge.refund.updated', 'charge.dispute.closed'])('blocks completion after early %s evidence', async type => {
    const t = convexTest(schema, modules);
    const intentId = await intent(t);
    const event = type === 'charge.dispute.closed'
      ? { ...disputeEvent(), type, data: { object: { ...disputeEvent().data.object, status: 'lost' } } }
      : { id: `evt_${type}`, type, livemode: false, created: Math.floor(Date.now() / 1000),
          data: { object: { id: 're_early', payment_intent: PI, charge: 'ch_early', amount: 1000, status: 'succeeded' } } };
    for (let n = 0; n < 2; n++) expect((await t.fetch('/stripe/webhook', signed(event))).status).toBe(200);
    await t.mutation(internal.ordPayments.receive, completed(intentId));
    await processAll(t);
    const c = await counts(t);
    expect(c.orders).toBe(0);
    expect(c.supplierOrders).toBe(0);
    expect(c.exceptions).toMatchObject([{ reason: 'payment_reversed' }]);
    const stored = await t.run(ctx => ctx.db.query('sysPaymentEvents').withIndex('by_payment_intent', q => q.eq('paymentIntentId', PI)).collect());
    expect(stored).toHaveLength(1);
  });

  it('stores signed early refund evidence once and routes the later completion to a paid exception', async () => {
    const t = convexTest(schema, modules);
    const intentId = await intent(t);
    for (let n = 0; n < 2; n++) expect((await t.fetch('/stripe/webhook', signed(refundEvent()))).status).toBe(200);
    let c = await counts(t);
    expect(c.reversalEvents).toHaveLength(1);
    expect(c.reversalEvents[0]).toMatchObject({ status: 'processed', attempts: 1, paymentIntentId: PI, payload: { kind: 'refund', paymentIntentId: PI, chargeId: 'ch_early', disputeId: null, amountMinor: 1000, refundedMinor: 1000 } });
    expect(c.reversalEvents[0].payload).not.toHaveProperty('metadata');

    await t.mutation(internal.ordPayments.receive, completed(intentId));
    await processAll(t);
    // Replays: the same completion, an async-success completion, and backlog recovery.
    expect(await t.mutation(internal.ordPayments.receive, completed(intentId))).toBe(false);
    await t.mutation(internal.ordPayments.receive, completed(intentId, 'evt_async', 'checkout.session.async_payment_succeeded'));
    await processAll(t);
    await t.mutation(internal.ordPayments.recoverBacklog, {});
    expect((await t.fetch('/stripe/webhook', signed(refundEvent()))).status).toBe(200);

    c = await counts(t);
    expect(c).toMatchObject({ orders: 0, supplierOrders: 0, commissions: 0, taxTransactions: 0 });
    expect(c.reversalEvents).toHaveLength(1);
    expect(c.exceptions).toHaveLength(1);
    expect(c.exceptions[0]).toMatchObject({ reason: 'payment_reversed', status: 'open', paymentIntentId: PI, stripeSessionId: SESSION, intentId });
    expect(c.exceptions[0].evidence.reversals).toEqual([expect.objectContaining({ eventId: 'evt_refund_early', type: 'charge.refunded' })]);
    expect((await t.run((ctx) => ctx.db.get(intentId)))?.status).toBe('exception');
    const reviews = await t.run((ctx) => ctx.db.query('sysReviewItems').collect());
    expect(reviews.filter((r) => r.kind === 'payment_reversed_before_order')).toHaveLength(1);
    expect(await t.query(internal.ordPayments.reversalEvidence, { paymentIntentId: PI })).toHaveLength(1);
  }, 20000);

  it('wins the race when the completion was stored but not yet processed (dispute)', async () => {
    const t = convexTest(schema, modules);
    const intentId = await intent(t);
    await t.mutation(internal.ordPayments.receive, completed(intentId));
    expect((await t.fetch('/stripe/webhook', signed(disputeEvent()))).status).toBe(200);
    await processAll(t);
    await processAll(t);
    const c = await counts(t);
    expect(c).toMatchObject({ orders: 0, supplierOrders: 0, commissions: 0 });
    expect(c.reversalEvents).toHaveLength(1);
    expect(c.reversalEvents[0].payload).toMatchObject({ kind: 'dispute', disputeId: 'dp_early', chargeId: 'ch_early' });
    expect(c.exceptions.map((e) => e.reason)).toEqual(['payment_reversed']);
  }, 20000);

  it('keeps normal order creation and records a later reversal without an exception', async () => {
    const t = convexTest(schema, modules);
    const intentId = await intent(t);
    await t.mutation(internal.ordPayments.receive, completed(intentId));
    await processAll(t);
    expect((await counts(t)).orders).toBe(1);
    expect((await t.fetch('/stripe/webhook', signed(refundEvent()))).status).toBe(200);
    const c = await counts(t);
    expect(c.orders).toBe(1);
    expect(c.exceptions).toHaveLength(0);
    expect(c.reversalEvents).toHaveLength(1);
    expect((await t.run((ctx) => ctx.db.get(intentId)))?.status).toBe('paid');
  }, 20000);

  it('refuses every other order-creation path, including staff recovery, after a reversal', async () => {
    const t = convexTest(schema, modules);
    const intentId = await intent(t);
    await t.mutation(internal.ordPayments.receive, { eventId: 'evt_r', type: 'charge.refunded', livemode: false, payloadHash: 'h', payload: { kind: 'refund', paymentIntentId: PI, chargeId: 'ch_1', disputeId: null, amountMinor: 1000, refundedMinor: 400, created: 1 } });
    const error = await t
      .run(async (ctx) => {
        await finishVerifiedOrder(ctx, (await ctx.db.get(intentId))!, { paymentIntentId: PI, email: 'buyer@example.com', paidAt: Date.now() });
      })
      .catch((e: unknown) => e);
    expect(isCommerceError(error) && commerceErrorData(error)?.code).toBe('PAYMENT_RECONCILIATION_REQUIRED');
    expect((await counts(t)).orders).toBe(0);
    expect((await t.run((ctx) => ctx.db.get(intentId)))?.status).toBe('session_open');
  });

  it('invalidates staff payment proofs on an existing paid exception', async () => {
    const t = convexTest(schema, modules);
    const intentId = await intent(t);
    const exceptionId = await t.run((ctx) => ctx.db.insert('ordPaidExceptions', { intentId, paymentIntentId: PI, stripeSessionId: SESSION, reason: 'intent_expired', evidence: {}, status: 'open', paymentStateVersion: 2, createdAt: Date.now() }));
    expect((await t.fetch('/stripe/webhook', signed(disputeEvent()))).status).toBe(200);
    expect((await t.run((ctx) => ctx.db.get(exceptionId)))?.paymentStateVersion).toBe(3);
    const audits = await t.run((ctx) => ctx.db.query('sysAuditEvents').collect());
    expect(audits.filter((a) => a.action === 'paid_exception.payment_reversed')).toHaveLength(1);
  }, 20000);

  it('rejects malformed evidence and other payment scopes without storing anything', async () => {
    const t = convexTest(schema, modules);
    const base = { eventId: 'evt_bad', type: 'charge.dispute.created', livemode: false, payloadHash: 'h' };
    await expect(t.mutation(internal.ordPayments.receive, { ...base, payload: { kind: 'dispute', paymentIntentId: PI, chargeId: null, disputeId: null, amountMinor: 1, refundedMinor: 0, created: 1 } })).rejects.toThrow(/Invalid payment reversal evidence/);
    await expect(t.mutation(internal.ordPayments.receive, { ...base, type: 'charge.refunded', payload: { kind: 'dispute', paymentIntentId: PI, chargeId: null, disputeId: 'dp', amountMinor: 1, refundedMinor: 0, created: 1 } })).rejects.toThrow(/Invalid payment reversal evidence/);
    const good = { kind: 'refund', paymentIntentId: PI, chargeId: 'ch', disputeId: null, amountMinor: 1, refundedMinor: 1, created: 1 };
    expect(await t.mutation(internal.ordPayments.receive, { ...base, type: 'charge.refunded', livemode: true, payload: good })).toBe(false);
    expect(await t.mutation(internal.ordPayments.receive, { ...base, type: 'charge.refunded', account: 'acct_other', payload: good })).toBe(false);
    for (const scope of [{ livemode: true }, { account: 'acct_other' }])
      expect((await t.fetch('/stripe/webhook', signed(refundEvent('evt_scope', scope)))).status).toBe(200);
    expect(await t.run((ctx) => ctx.db.query('sysPaymentEvents').collect())).toHaveLength(0);
    expect(provider.retrieve).not.toHaveBeenCalled();
  }, 20000);
});
  it('also stops legacy order creation transactionally and exposes only review status', async () => {
    const t = convexTest(schema, modules);
    await t.fetch('/stripe/webhook', signed(refundEvent()));
    const args = { stripeSessionId: SESSION, stripePaymentIntentId: PI, customerEmail: 'buyer@example.com', items: [], subtotal: 10, total: 10, currency: 'usd' };
    expect(await t.mutation(internal.orders.createOrder, args)).toBeNull();
    expect(await t.mutation(internal.orders.createOrder, args)).toBeNull();
    expect(await t.run(ctx => ctx.db.query('orders').collect())).toHaveLength(0);
    expect(await t.run(ctx => ctx.db.query('ordPaidExceptions').collect())).toHaveLength(1);
    expect(await t.query(api.ordReceipts.receipt, { sessionId: SESSION })).toEqual({ state: 'review_required' });
  });
