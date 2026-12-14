// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { blankCommerceDraft, listingSnapshot } from '../lib/commerce';
import { STANDARD_ACCESS } from '../lib/delivery/destination';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { ensureAshcroftIdentity } from './catAshcroft';
import { computeEstimate } from './dlvEngine';
import { availableAshcroftSkuAfterCommitments } from './ordInventory';
import schema from './schema';

const modules = import.meta.glob(['./**/*.ts', './_generated/*.js']);
const sku = 'BEN123';
const address = {
  recipientName: 'Fixture customer', access: STANDARD_ACCESS, phone: '+12095550100',
  line1: '1 Main St', city: 'Stockton', state: 'CA', postalCode: '95206', country: 'US',
};

async function fixture(units: number | null = 1) {
  const t = convexTest(schema, modules);
  const { productId, listingId } = await t.run(async ctx => {
    const draft = {
      ...blankCommerceDraft(),
      name: 'Fixture bench', description: 'Wood bench', category: 'Benches',
      images: ['https://example.com/fixture-bench.jpg'],
      factsApproved: true, imagesApproved: true,
      variants: [{ id: 'oak', name: 'Oak', sku, cost: 300, minimum: 1, increment: 1, retail: 75000, commercial: 60000 }],
    };
    const productId = await ctx.db.insert('commerceProducts', {
      provider: 'ashcroft', sourceKey: 'ashcroft:fixture', draft, revision: 1, updatedAt: 1,
    });
    const listingId = await ctx.db.insert('commerceListings', {
      productId, channel: 'retail', published: true, revision: 1, updatedAt: 1,
      snapshot: listingSnapshot(draft, 'ashcroft', 'retail'), fulfillment: draft.variants,
    });
    return { productId, listingId };
  });
  const replaceFeed = (quantity: number, next = false) => t.mutation(internal.ashcroftInventory.reconcile, {
    source: 'Synthetic daily inventory', sha256: (next ? 'b' : 'a').repeat(64),
    observedAt: Date.now() - (next ? 1000 : 2000), rows: [{ sku, quantity }],
  });
  if (units !== null) await replaceFeed(units);
  const item = { productId, variantId: 'oak', quantity: 1 };
  const create = () => t.mutation(internal.retailLaunch.createSnapshot, { items: [item] });
  const holds = () => t.run(ctx => ctx.db.query('legacyAshcroftInventoryHolds').collect());
  return { t, item, listingId, create, holds, replaceFeed };
}

async function prepareV2({ t, item }: Awaited<ReturnType<typeof fixture>>) {
  vi.stubEnv('DELIVERY_AUTOMATION_ENABLED', 'true');
  vi.stubEnv('RETAIL_ZUO_CHECKOUT_ENABLED', 'true');
  await t.mutation(internal.sysConfig.seed, {});
  const lines = [{ productId: item.productId, variantId: item.variantId, packs: 1 }];
  await t.run(async ctx => {
    for (const key of ['delivery-curbside', 'estimate-policy']) {
      const row = (await ctx.db.query('sysConfig').filter(q => q.eq(q.field('key'), key)).first())!;
      await ctx.db.patch(row._id, {
        status: 'approved',
        ...(key === 'delivery-curbside' ? { value: { code: 'curbside', modes: {
          per_item: { label: 'Fixture delivery', details: ['Fixture terms'], evidenceRef: 'Fixture source' },
        } } } : {}),
      });
    }
    const now = Date.now();
    await ctx.db.insert('sysConfig', {
      kind: 'taxProviderPolicy', key: 'delivery-tax', status: 'approved', version: 1,
      value: { provider: 'stripe', validityMinutes: 15, categoryCodes: { furniture: 'txcd_99999999' }, shippingTaxCode: 'txcd_92010001' },
      createdAt: now, effectiveFrom: now, createdBy: 'fixture', source: 'Synthetic tax configuration',
      note: 'Synthetic tax configuration',
    });
    const estimate = await computeEstimate(ctx, {
      lines, channel: 'retail', destination: { zip: address.postalCode, address }, service: 'curbside',
    });
    await ctx.db.insert('dlvTaxCalculations', {
      baseKey: estimate.taxBaseKey!, deliveryMinor: estimate.deliveryMinor!,
      lineTaxes: [{ key: estimate.lines[0].lineKey, taxMinor: 0 }], deliveryTaxMinor: 0, taxMinor: 0,
      provider: 'stripe', reference: 'taxcalc_synthetic', policyVersion: 1, createdAt: now, expiresAt: now + 60000,
    });
  });
  const estimate = await t.mutation(internal.dlvEstimates.compute, {
    lines, channel: 'retail', zip: address.postalCode, address, visitorKey: 'fixture-visitor',
  });
  expect(estimate.totalMinor).toBeGreaterThan(0);
  return () => t.mutation(internal.ordCheckout.createIntent, {
    idempotencyKey: 'ashcroft-v2-inventory-fixture', estimateId: estimate.estimateId,
    guestCapability: estimate.guestCapability, lines, address, service: 'curbside', acceptTotalMinor: estimate.totalMinor!,
  });
}

async function paidLegacyFixture() {
  vi.useFakeTimers({ toFake: ['Date'] });
  const f = await fixture();
  const { t } = f;
  const approverEmail = 'approver@example.com';
  const operationsEmail = 'operations@example.com';
  vi.stubEnv('CJ_ADMIN_EMAILS', `${approverEmail},${operationsEmail}`);
  vi.stubEnv('DELIVERY_ADMIN_ROLES', JSON.stringify({ [approverEmail]: ['approver'], [operationsEmail]: ['operations'] }));
  const staff = async (email: string) => {
    const user = await t.run(ctx => ctx.db.insert('users', { email }));
    return t.withIdentity({ subject: `${user}|s`, email });
  };
  const approver = await staff(approverEmail);
  const operations = await staff(operationsEmail);
  const { id, items, subtotal, shipping } = await f.create();
  const sessionId = 'cs_fixture_legacy';
  const paymentIntentId = 'pi_fixture_legacy';
  const update = (kind: 'paid' | 'expired' | 'payment_failed') => t.mutation(internal.retailLaunch.updateInventory, {
    id, event: kind === 'paid' ? { kind, sessionId, paymentIntentId } : { kind, sessionId },
  });
  const createOrder = async () => {
    const order = await t.mutation(internal.orders.createOrder, {
      stripeSessionId: sessionId, stripePaymentIntentId: paymentIntentId, items,
      customerEmail: 'buyer@example.com', currency: 'usd', subtotal: subtotal / 100,
      shipping: shipping / 100, total: (subtotal + shipping) / 100,
    });
    if (!order) throw new Error('Expected a legacy order');
    return order;
  };
  const newerFeed = async (quantity = 1, feedSku = sku) => {
    vi.setSystemTime(Date.now() + 60_000);
    return t.mutation(internal.ashcroftInventory.reconcile, {
      source: 'New synthetic supplier count', sha256: `${Date.now()}`.padStart(64, '0'),
      observedAt: Date.now() - 1000, rows: [{ sku: feedSku, quantity }],
    });
  };
  const [hold] = await f.holds();
  const args = (expectedAshcroftFeedId: Id<'ashcroftInventoryFeeds'>) => ({
    legacyHoldId: hold._id, expectedAshcroftFeedId,
    legacyAcknowledgement: { sku, units: 1, acknowledgedAt: hold.createdAt },
    evidence: 'Ashcroft dealer PO confirmation AC-001', note: 'Verified feed accounts for the full paid allocation',
    confirmed: true, requestKey: 'fixture-legacy-supplier-reconciliation',
  });
  const reconcile = (input: ReturnType<typeof args>) => approver.mutation(api.ordInventory.reconcile, input);
  return { ...f, id, hold, approver, operations, approverEmail, update, createOrder, newerFeed, args, reconcile };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('legacy Ashcroft SKU commitments', () => {
  it('lets only one of two concurrent legacy checkouts hold the last unit', async () => {
    const { create, holds, t } = await fixture();
    const attempts = await Promise.allSettled([create(), create()]);
    expect(attempts.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await holds()).toMatchObject([{ sku, status: 'held', units: 1 }]);
    expect(await t.run(ctx => ctx.db.query('retailCheckouts').collect())).toHaveLength(1);
  });

  it('aggregates legacy aliases for the same SKU before creating any checkout', async () => {
    const { t, item, listingId, holds } = await fixture();
    await t.run(async ctx => {
      const listing = (await ctx.db.get(listingId))!;
      await ctx.db.patch(listingId, {
        snapshot: { ...listing.snapshot, variants: [...listing.snapshot.variants, { ...listing.snapshot.variants[0], id: 'alias' }] },
        fulfillment: [...listing.fulfillment!, { ...listing.fulfillment![0], id: 'alias' }],
      });
    });
    await expect(t.mutation(internal.retailLaunch.createSnapshot, {
      items: [item, { ...item, variantId: 'alias' }],
    })).rejects.toThrow(/committed/);
    expect(await holds()).toHaveLength(0);
  });

  it.each(['legacy', 'v2'] as const)('blocks a competing checkout when %s claims the last unit first', async first => {
    const f = await fixture();
    const createV2 = await prepareV2(f);
    if (first === 'legacy') {
      await f.create();
      await expect(createV2()).rejects.toThrow(/committed/);
    } else {
      expect((await createV2()).status).toBe('created');
      await expect(f.create()).rejects.toThrow(/committed/);
    }
  });

  it('lets only one concurrent legacy or v2 checkout reserve the last unit', async () => {
    const f = await fixture();
    const createV2 = await prepareV2(f);
    const attempts = await Promise.allSettled([f.create(), createV2()]);
    expect(attempts.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    const v2Holds = await f.t.run(ctx => ctx.db.query('ordInventoryReservations').collect());
    expect(v2Holds.length + (await f.holds()).length).toBe(1);
  });

  it('retains an uncertain creation across time and feed refresh, then releases on confirmed expiry', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { t, item, create, holds, replaceFeed } = await fixture();
    const { id } = await create();
    vi.setSystemTime(Date.now() + 4 * 86400000);
    await replaceFeed(1, true);
    await expect(create()).rejects.toThrow(/committed/);
    const review = () => t.query(api.retailLaunch.cartReview, {
      id: item.productId, variantId: item.variantId, quantity: 1, attempt: 0,
    });
    expect((await review())?.maximum).toBe(0);
    const event = { kind: 'expired', sessionId: 'cs_expired' } as const;
    await t.mutation(internal.retailLaunch.updateInventory, { id, event });
    await t.mutation(internal.retailLaunch.updateInventory, { id, event });
    expect(await holds()).toMatchObject([{ status: 'released', units: 1 }]);
    expect((await review())?.maximum).toBe(1);
    await expect(create()).resolves.toHaveProperty('id');
  });

  it('consumes the original basket once and keeps the paid units through refresh and expiry replay', async () => {
    const { t, listingId, create, holds, replaceFeed } = await fixture();
    const { id } = await create();
    const update = (event: { kind: 'session_created' | 'paid' | 'expired'; sessionId: string }) =>
      t.mutation(internal.retailLaunch.updateInventory, { id, event });
    const sessionId = 'cs_paid';
    await update({ kind: 'session_created', sessionId });
    await expect(update({ kind: 'paid', sessionId: 'cs_wrong' })).rejects.toThrow(/does not match/);
    expect(await update({ kind: 'expired', sessionId: 'cs_wrong' })).toBe(false);
    await t.run(ctx => ctx.db.patch(listingId, { published: false }));
    await update({ kind: 'paid', sessionId });
    await update({ kind: 'paid', sessionId });
    expect(await update({ kind: 'expired', sessionId })).toBe(false);
    await t.run(ctx => ctx.db.patch(listingId, { published: true }));
    await replaceFeed(1, true);
    await expect(create()).rejects.toThrow(/committed/);
    expect(await holds()).toMatchObject([{ sku, status: 'consumed', units: 1 }]);
    expect(await t.run(ctx => ctx.db.query('orders').collect())).toHaveLength(0);
  });

  it('preserves pre-feed legacy eligibility and releases only a confirmed creation failure', async () => {
    const { t, create, holds } = await fixture(null);
    const { id } = await create();
    await expect(create()).rejects.toThrow(/committed/);
    await t.mutation(internal.retailLaunch.updateInventory, { id, event: { kind: 'creation_failed' } });
    expect(await holds()).toMatchObject([{ sku, status: 'released' }]);
    await expect(create()).resolves.toHaveProperty('id');
  });

  it.each(['before-rollout', 'after-failure'] as const)('retains a verified paid obligation %s', async scenario => {
    const { t, create, holds } = await fixture();
    const { id } = await create();
    const sessionId = 'cs_delayed_paid';
    if (scenario === 'before-rollout') {
      await t.run(async ctx => {
        const row = (await ctx.db.query('legacyAshcroftInventoryHolds').first())!;
        await ctx.db.delete(row._id);
      });
    } else {
      const event = { kind: 'payment_failed', sessionId } as const;
      await t.mutation(internal.retailLaunch.updateInventory, { id, event });
      expect(await holds()).toMatchObject([{ status: 'released' }]);
    }
    const event = { kind: 'paid', sessionId, paymentIntentId: 'pi_delayed' } as const;
    expect(await t.mutation(internal.retailLaunch.updateInventory, { id, event })).toBe(scenario === 'before-rollout');
    expect(await t.mutation(internal.retailLaunch.updateInventory, { id, event })).toBe(scenario === 'before-rollout');
    const exceptions = await t.run(ctx => ctx.db.query('ordPaidExceptions').collect());
    expect(exceptions).toHaveLength(scenario === 'after-failure' ? 1 : 0);
    expect(await holds()).toMatchObject([{ sku, units: 1, status: 'consumed' }]);
    await expect(create()).rejects.toThrow(/committed/);
  });

  it('finds and reconciles a legacy SKU without a canonical variant', async () => {
    const f = await paidLegacyFixture();
    await f.update('paid');
    await f.createOrder();
    const input = f.args((await f.newerFeed()).id);
    expect(await f.t.run(ctx => ctx.db.query('catVariants').collect())).toEqual([]);
    await expect(f.t.query(api.ordInventory.pending, { legacySku: sku })).rejects.toThrow();
    expect(await f.operations.query(api.ordInventory.pending, { legacySku: sku })).toMatchObject({
      supplierCode: 'ashcroft', rows: [], legacyRows: [{ id: f.hold._id, sku, units: 1 }],
    });
    await f.reconcile(input);
    expect((await f.approver.query(api.ordInventory.pending, { legacySku: sku })).legacyRows).toEqual([]);
  });
  it('requires an approver and explicit acknowledgement, evidence, note and confirmation', async () => {
    const f = await paidLegacyFixture();
    await f.update('paid');
    await f.createOrder();
    const input = f.args((await f.newerFeed()).id);
    await expect(f.t.mutation(api.ordInventory.reconcile, input)).rejects.toThrow();
    await expect(f.operations.mutation(api.ordInventory.reconcile, input)).rejects.toThrow(/authorized staff role/);
    await expect(f.approver.mutation(api.ordInventory.reconcile, { ...input, legacyAcknowledgement: undefined }))
      .rejects.toThrow(/dated supplier acknowledgement/);
    for (const change of [{ confirmed: false }, { evidence: ' ' }, { note: ' ' }, { requestKey: 'short' }]) {
      await expect(f.reconcile({ ...input, ...change })).rejects.toThrow(/source reference and review note/);
    }
    for (const change of [{ sku: 'wrong' }, { units: 2 }, { acknowledgedAt: f.hold.createdAt - 1 }, { acknowledgedAt: Date.now() }]) {
      await expect(f.reconcile({ ...input, legacyAcknowledgement: { ...input.legacyAcknowledgement, ...change } }))
        .rejects.toThrow(/exact paid SKU and units before the feed count/);
    }
    expect(await f.holds()).toMatchObject([{ status: 'consumed' }]);
  });

  it('requires a newer current feed that includes the exact SKU', async () => {
    const f = await paidLegacyFixture();
    await f.update('paid');
    await f.createOrder();
    const original = f.hold.ashcroftFeedId!;
    await expect(f.reconcile(f.args(original))).rejects.toThrow(/newer current Ashcroft/);
    const wrongSku = await f.newerFeed(1, 'OTHER');
    await expect(f.reconcile(f.args(wrongSku.id))).rejects.toThrow(/containing this SKU/);
    const current = await f.newerFeed(0);
    await expect(f.reconcile(f.args(wrongSku.id))).rejects.toThrow(/newer current Ashcroft/);
    await f.t.run(ctx => ctx.db.patch(current.id, { validUntil: Date.now() }));
    await expect(f.reconcile(f.args(current.id))).rejects.toThrow(/newer current Ashcroft/);
    expect(await f.holds()).toMatchObject([{ status: 'consumed' }]);
  });

  it('requires a paid order whose complete line identities and quantities match the snapshot', async () => {
    const f = await paidLegacyFixture();
    await expect(f.reconcile(f.args(f.hold.ashcroftFeedId!))).rejects.toThrow(/verified paid legacy commitment/);
    await f.update('paid');
    await expect(f.reconcile(f.args(f.hold.ashcroftFeedId!))).rejects.toThrow(/verified paid legacy order/);
    const orderId = await f.createOrder();
    const input = f.args((await f.newerFeed()).id);
    await f.t.run(ctx => ctx.db.patch(orderId, { status: 'pending' }));
    await expect(f.reconcile(input)).rejects.toThrow(/verified paid legacy order/);
    const items = (await f.t.run(ctx => ctx.db.get(orderId)))!.items;
    for (const change of [{ quantity: 2 }, { supplierSku: 'OTHER' }, { variantId: 'alias' }, { productId: 'different' }, { fulfillmentProvider: undefined }]) {
      await f.t.run(ctx => ctx.db.patch(orderId, { status: 'paid', items: [{ ...items[0], ...change }] }));
      await expect(f.reconcile(input)).rejects.toThrow(/complete Ashcroft checkout snapshot/);
    }
    await f.t.run(async ctx => {
      await ctx.db.patch(orderId, { items });
      await ctx.db.patch(f.hold._id, { units: 2 });
    });
    await expect(f.reconcile(input)).rejects.toThrow(/complete Ashcroft checkout snapshot/);
  });

  it('blocks paid-after-release exceptions even with a matching order and a generic resolution', async () => {
    const f = await paidLegacyFixture();
    expect(await f.update('payment_failed')).toBe(true);
    expect(await f.update('paid')).toBe(false);
    await f.createOrder();
    const input = f.args((await f.newerFeed()).id);
    await expect(f.reconcile(input)).rejects.toThrow(/Resolve the legacy paid-order exception/);
    await f.t.run(async ctx => {
      const exception = (await ctx.db.query('ordPaidExceptions').first())!;
      await ctx.db.patch(exception._id, { status: 'resolved', resolutionKind: 'verified_refund' });
    });
    await expect(f.reconcile(input)).rejects.toThrow(/Resolve the legacy paid-order exception/);
    expect(await f.update('paid')).toBe(false);
    expect(await f.holds()).toMatchObject([{ status: 'consumed' }]);
    await expect(f.create()).rejects.toThrow(/committed/);
  });

  it('reconciles a pre-rollout paid hold against a verified zero-unit count', async () => {
    const f = await paidLegacyFixture();
    await f.t.run(ctx => ctx.db.delete(f.hold._id));
    expect(await f.update('paid')).toBe(true);
    const [hold] = await f.holds();
    expect(hold.ashcroftFeedId).toBeUndefined();
    await f.createOrder();
    await expect(f.reconcile({ ...f.args((await f.newerFeed(0)).id), legacyHoldId: hold._id })).resolves.toBe(hold._id);
    expect(await f.holds()).toMatchObject([{ status: 'reconciled' }]);
    expect((await f.t.query(api.retailLaunch.cartReview, {
      id: f.item.productId, variantId: f.item.variantId, quantity: 1, attempt: 0,
    }))?.maximum ?? 0).toBe(0);
  });

  it.each(['legacy', 'v2'] as const)('opens capacity to %s only after staff reconciliation and preserves it across paid replay', async next => {
    const f = await paidLegacyFixture();
    expect(await f.update('paid')).toBe(true);
    const orderId = await f.createOrder();
    const order = await f.t.run(ctx => ctx.db.get(orderId));
    const input = f.args((await f.newerFeed()).id);
    const { _id: variantId } = await f.t.run(ctx => ensureAshcroftIdentity(ctx, {
      productId: f.item.productId, variantId: f.item.variantId, sku, name: 'Fixture bench', minimum: 1, increment: 1,
    }, 'fixture'));
    expect(await f.operations.query(api.ordInventory.pending, { variantId })).toMatchObject({
      canReconcile: false, rows: [], legacyRows: [{ id: f.hold._id, sku, units: 1, retailCheckoutId: f.id }],
    });
    await expect(f.create()).rejects.toThrow(/committed/);
    expect(await f.t.run(ctx => availableAshcroftSkuAfterCommitments(ctx, sku, 1, Date.now()))).toBe(0);
    await expect(f.reconcile(input)).resolves.toBe(f.hold._id);
    await expect(f.reconcile(input)).resolves.toBe(f.hold._id);
    await expect(f.reconcile({ ...input, note: 'Changed review note' })).rejects.toThrow(/Retry differs/);
    expect(await f.update('paid')).toBe(true);
    expect(await f.update('expired')).toBe(false);
    expect(await f.holds()).toMatchObject([{ status: 'reconciled', reconciliation: {
      feedId: input.expectedAshcroftFeedId, evidence: input.evidence, acknowledgedAt: input.legacyAcknowledgement.acknowledgedAt,
      orderId, reconciledBy: f.approverEmail,
    } }]);
    expect(await f.t.run(ctx => ctx.db.get(orderId))).toEqual(order);
    const audits = await f.t.run(ctx => ctx.db.query('sysAuditEvents').collect());
    expect(audits.filter(a => a.entityId === f.hold._id)).toMatchObject([{ reason: input.note, actor: f.approverEmail }]);
    expect((await f.approver.query(api.ordInventory.pending, { variantId })).legacyRows).toEqual([]);
    const createV2 = await prepareV2(f);
    if (next === 'legacy') {
      await expect(f.create()).resolves.toHaveProperty('id');
      await expect(createV2()).rejects.toThrow(/committed/);
    } else {
      await expect(createV2()).resolves.toHaveProperty('status', 'created');
      await expect(f.create()).rejects.toThrow(/committed/);
    }
  });
});
