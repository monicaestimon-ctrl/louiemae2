// @vitest-environment node
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest, type TestConvexForDataModel } from 'convex-test';
import { randomBytes } from 'node:crypto';
import type { FunctionArgs } from 'convex/server';
import schema from './schema';
import { api, internal } from './_generated/api';
import type { DataModel, Id } from './_generated/dataModel';
import { signRequest } from '../lib/delivery/requestProof';
import { STANDARD_ACCESS } from '../lib/delivery/destination';
import { SPLIT_WILL } from '../lib/customerCopy';
import { isCommerceError } from '../lib/errors';
import { digest } from './dlvSecurity';
import { applyCreditEvent } from './ldgCore';
import { ensureAshcroftIdentity } from './catAshcroft';

const PERIMETER_SECRET = '3'.repeat(64);

vi.mock('stripe', () => ({
  default: class {
    tax = {
      calculations: {
        create: async (a: any) => {
          const amount =
            a.line_items.reduce((n: number, l: any) => n + l.amount, 0) + a.shipping_cost.amount;
          const tax = Math.ceil((amount * 825) / 10000);
          return {
            id: `taxcalc_sandbox_${amount}`,
            currency: 'usd',
            tax_amount_inclusive: 0,
            tax_amount_exclusive: tax,
            amount_total: amount + tax,
            line_items: {
              data: a.line_items.map((l: any, i: number) => ({
                reference: l.reference,
                amount_tax: i === 0 ? tax : 0,
              })),
            },
            shipping_cost: { amount_tax: 0 },
            expires_at: Math.floor(Date.now() / 1000) + 3600,
          };
        },
      },
    };
  },
}));

const modules = import.meta.glob(['./**/*.ts', './_generated/*.js']);
const ADMIN = 'owner@louiemae.com';
const OPS_STAFF = 'ops@louiemae.com';
const FINANCE_STAFF = 'finance@louiemae.com';
const NOW = Date.UTC(2026, 11, 8, 16, 0, 0);

const ADDRESS = {
  recipientName: 'Sandbox Buyer',
  access: STANDARD_ACCESS,
  phone: '+12095550199',
  line1: '100 Main St',
  city: 'Stockton',
  state: 'CA',
  postalCode: '95206',
  country: 'US',
};

const FREIGHT = {
  fixedPaymentMinor: 0,
  evidenceRef: 'sandbox freight fixture',
  verifiedAt: 0,
  validUntil: NOW + 86400000,
  pallet: {
    lengthMm: 1200,
    widthMm: 1200,
    maxHeightMm: 2000,
    maxGrossWeightG: 1000000,
    tareWeightG: 20000,
    maxPallets: 10,
    freightClass: 'fixture-class',
    packing: 'one_carton_per_pallet',
  },
  rule: {
    carrier: 'sandbox',
    service: 'ground',
    effectiveFrom: 0,
    dimDivisorMm3PerG: 5_021,
    ground: { maxLongestMm: 2_743, maxLengthPlusGirthMm: 4_191, maxWeightG: 68_039 },
    ltl: { maxLongestMm: 3_658, maxWeightG: 907_185, maxCartons: 20 },
  },
  originZip: '95206',
  zip3Zones: { '952': 'Z1', '850': 'Z2', '100': 'Z3' },
  groundPerKgMinorByZone: { Z1: 150, Z2: 250, Z3: 400 },
  groundMinimumMinor: 2_500,
  ltlPerKgMinorByZone: { Z1: 300, Z2: 400, Z3: 600 },
  ltlMinimumMinor: 31_500,
  residentialMinor: 5_000,
  liftgateMinor: 5_000,
  uncertaintyBps: 1_000,
  taxBpsByState: { CA: 825 },
};

async function estimateViaGateway(
  client: Pick<TestConvexForDataModel<DataModel>, 'action'>,
  input: Omit<FunctionArgs<typeof api.dlvTaxActions.estimate>, 'proof'>
) {
  process.env.DELIVERY_REQUEST_SECRET = PERIMETER_SECRET;
  const proof = await signRequest(PERIMETER_SECRET, 'estimate', input, {
    issuedAt: Date.now(),
    nonce: randomBytes(24).toString('hex'),
    rateKey: '4'.repeat(64),
  });
  return client.action(api.dlvTaxActions.estimate, { ...input, proof });
}

async function processPaymentEvents(t: ReturnType<typeof convexTest>) {
  const pending = await t.run((ctx) => ctx.db.query('sysPaymentEvents').collect());
  for (const ev of pending) {
    if (ev.status === 'received') {
      await t.mutation(internal.ordPayments.process, { id: ev._id });
    }
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'], now: NOW });
  process.env.CJ_ADMIN_EMAILS = `${ADMIN},${OPS_STAFF},${FINANCE_STAFF}`;
  process.env.DELIVERY_ADMIN_ROLES = JSON.stringify({
    [ADMIN]: ['owner'],
    [OPS_STAFF]: ['operations'],
    [FINANCE_STAFF]: ['finance'],
  });
  process.env.DELIVERY_AUTOMATION_ENABLED = 'true';
  process.env.RETAIL_ZUO_CHECKOUT_ENABLED = 'true';
  process.env.TRADE_CHECKOUT_V2_ENABLED = 'true';
  process.env.TRADE_CALCULATOR_V2_ENABLED = 'true';
  process.env.CREDIT_V2_ENABLED = 'true';
  process.env.CATALOG_PUBLICATION_V2_ENABLED = 'true';
  process.env.STRIPE_SECRET_KEY = 'sk_test_sandbox_only';
});

afterEach(() => {
  vi.useRealTimers();
  for (const key of [
    'DELIVERY_REQUEST_SECRET',
    'CJ_ADMIN_EMAILS',
    'DELIVERY_ADMIN_ROLES',
    'DELIVERY_AUTOMATION_ENABLED',
    'RETAIL_ZUO_CHECKOUT_ENABLED',
    'TRADE_CHECKOUT_V2_ENABLED',
    'TRADE_CALCULATOR_V2_ENABLED',
    'CREDIT_V2_ENABLED',
    'CATALOG_PUBLICATION_V2_ENABLED',
    'STRIPE_SECRET_KEY',
  ]) {
    delete process.env[key];
  }
});

async function setupSandbox(opts: { approveMixed?: boolean } = {}) {
  const t = convexTest(schema, modules);
  const adminId = await t.run((ctx) => ctx.db.insert('users', { email: ADMIN }));
  const admin = t.withIdentity({ subject: `${adminId}|s`, email: ADMIN });

  await t.mutation(internal.sysConfig.seed, {});
  const serviceId = await admin.mutation(api.sysConfig.propose, {
    kind: 'serviceLevel',
    key: 'delivery-curbside',
    value: {
      code: 'curbside',
      modes: {
        ground: { label: 'Parcel delivery', details: ['Standard parcel placement.'], evidenceRef: 'sandbox' },
        ltl: { label: 'Curbside freight', details: ['Curbside only.'], evidenceRef: 'sandbox' },
        per_item: { label: 'Supplier standard delivery', details: ['Per-item supplier delivery.'], evidenceRef: 'sandbox' },
      },
    },
    note: 'Sandbox service terms',
  });
  await admin.mutation(api.sysConfig.approve, { id: serviceId });

  const taxId = await admin.mutation(api.sysConfig.propose, {
    kind: 'taxProviderPolicy',
    key: 'delivery-tax',
    value: {
      provider: 'stripe',
      validityMinutes: 15,
      categoryCodes: { furniture: 'txcd_99999999', decor: 'txcd_99999999', clothing: 'txcd_99999999' },
      shippingTaxCode: 'txcd_92010001',
    },
    note: 'Sandbox tax policy',
  });
  await admin.mutation(api.sysConfig.approve, { id: taxId });

  const controlId = await admin.mutation(api.sysConfig.propose, {
    kind: 'deliveryControls',
    key: 'delivery-controls',
    value: {
      automaticEnabled: true,
      suppliers: ['zuo'],
      origins: ['95206'],
      services: ['curbside'],
      zip3Allowlist: ['952', '850', '100'],
      blockedZip5: [],
    },
    note: 'Sandbox lane allowlist',
  });
  await admin.mutation(api.sysConfig.approve, { id: controlId });

  await admin.mutation(api.sysConfig.propose, {
    kind: 'carrierRule',
    key: 'zuo-freight',
    value: FREIGHT,
    note: 'Sandbox carrier matrix',
    decision: 'D-03',
  });

  const { records } = await admin.query(api.sysConfig.list, { status: 'proposed' });
  const mixedSeed = records.find((r) => r.key === 'mixed-zuo-ashcroft');
  expect(mixedSeed?.status).toBe('proposed'); // Seed keeps D-12 proposed for owner approval.

  const approveKeys = [
    'freshness-default',
    'delivery-ladder',
    'zuo-95206-curbside',
    'estimate-policy',
    'project-discount',
    ...(opts.approveMixed ? ['mixed-zuo-ashcroft'] : []),
  ];
  for (const r of records.filter((x) => approveKeys.includes(x.key) || (x.key === 'zuo-freight' && x.createdBy === ADMIN))) {
    await admin.mutation(api.sysConfig.approve, { id: r._id });
  }

  const catalog = await t.run(async (ctx) => {
    const supplierId = await ctx.db.insert('catSuppliers', {
      code: 'zuo',
      name: 'Zuo',
      publicAttributionAllowed: false,
      fulfillmentRoute: 'manual_dealer_zuo',
      freshnessKey: 'freshness-default',
      createdAt: 1,
    });
    await ctx.db.insert('catSupplierPolicies', {
      supplierId,
      kind: 'store_credit',
      summary: 'Sandbox allows store credit',
      evidenceRefs: ['sandbox-credit-policy'],
      scope: { all: true },
      status: 'documented',
      createdAt: 1,
      createdBy: ADMIN,
      effectiveFrom: 0,
      source: 'sandbox',
    });
    await ctx.db.insert('catSupplierPolicies', {
      supplierId,
      kind: 'trade',
      summary: 'Sandbox allows trade pricing',
      evidenceRefs: ['sandbox-trade-policy'],
      scope: { all: true },
      status: 'documented',
      createdAt: 1,
      createdBy: ADMIN,
      effectiveFrom: 0,
      source: 'sandbox',
    });

    const zuoProductId = await ctx.db.insert('commerceProducts', {
      provider: 'zuo',
      sourceKey: 'zuo:111182',
      draft: {
        name: 'Mara dining chair',
        description: 'Oak',
        category: 'Dining chair',
        images: [],
        referenceImages: [],
        sourceUrl: '',
        supplierName: 'Zuo',
        supplierContact: '',
        facts: '',
        packaging: '',
        currency: 'USD',
        usdRate: 1,
        variants: [],
        conflicts: [],
        factsApproved: true,
        imagesApproved: true,
        referencePermission: true,
      },
      revision: 1,
      updatedAt: 1,
    });
    await ctx.db.insert('catProductMeta', {
      productId: zuoProductId,
      supplierId,
      commissionCategory: 'furniture',
      navCategory: 'Dining chair',
      louieMaeName: 'Mara dining chair',
      slug: 'mara-dining-chair',
      slugHistory: [],
      supplierName: 'Zuo Chair',
      holds: [],
      stage: 'published',
      createdAt: 1,
      updatedAt: 1,
    });
    const warehouseId = await ctx.db.insert('catWarehouses', {
      supplierId,
      code: 'stockton',
      evidenceRef: 'Sandbox warehouse',
      verifiedAt: NOW - 3600000,
      validUntil: NOW + 86400000,
      timezone: 'America/Los_Angeles',
      cutoffLocal: '14:00',
      services: ['ground', 'ltl'],
      originZip: '95206',
      state: 'CA',
      active: true,
    });
    const zuoVariantId = await ctx.db.insert('catVariants', {
      productId: zuoProductId,
      warehouseId,
      supplierId,
      supplierSku: '111182',
      packId: '1',
      optionKey: 'oak',
      supplierVariantName: 'Oak',
      louieMaeVariantName: 'Oak',
      sizeClass: 'MEDIUM',
      piecesPerPack: 2,
      orderMinimumPacks: 1,
      orderIncrementPacks: 1,
      availability: 'in_stock',
      fulfillmentRoute: 'manual_dealer_zuo',
      marginPolicyKey: 'zuo-approved-5',
      cohort: 'approved_306',
      holds: [],
      referralEligible: true,
      createdAt: 1,
      updatedAt: 1,
    });
    const stockRevisionId = await ctx.db.insert('catStockRevisions', {
      variantId: zuoVariantId,
      warehouseId,
      warehouseFingerprint: await digest(await ctx.db.get(warehouseId)),
      quantity: '100',
      unitBasis: 'pack',
      kind: 'available_to_sell',
      availability: 'in_stock',
      confirmed: true,
      piecesPerPack: 2,
      source: 'Sandbox Zuo stock',
      note: 'Sandbox',
      observedAt: NOW - 3600000,
      createdAt: 1,
      createdBy: 'sandbox',
    });
    const costId = await ctx.db.insert('catCostRevisions', {
      variantId: zuoVariantId,
      wholesaleMinor: 11_500,
      currency: 'USD',
      dutiesMinor: null,
      dutiesConfirmedZero: true,
      inboundFreightMinor: null,
      inboundConfirmedZero: true,
      supplierFeesMinor: null,
      feesConfirmedZero: true,
      mapMinor: null,
      mapUnitBasis: 'pack',
      mapSource: 'none',
      mapApplicability: 'not_applicable',
      costSource: 'sandbox',
      verifiedAt: NOW - 3600000,
      observationIds: [],
      createdAt: 1,
      createdBy: 'sandbox',
      effectiveFrom: 0,
      source: 'sandbox',
    });
    await ctx.db.insert('catCartons', {
      variantId: zuoVariantId,
      index: 0,
      cartonsPerPack: 1,
      lengthMm: 610,
      widthMm: 508,
      heightMm: 914,
      grossWeightG: 13_608,
      supplierMethod: 'ground',
      createdAt: 1,
    });
    const retailPriceId = await ctx.db.insert('catPriceRevisions', {
      variantId: zuoVariantId,
      channel: 'retail',
      packPriceMinor: 45_806,
      piecePriceMinorInfo: 22_903,
      marginPolicyKey: 'zuo-approved-5',
      marginPolicyVersion: 1,
      roundingPolicyVersion: 1,
      status: 'approved',
      origin: 'import_approved',
      createdAt: 1,
      createdBy: 'sandbox',
      effectiveFrom: 0,
      source: 'sandbox',
    });
    const tradePriceId = await ctx.db.insert('catPriceRevisions', {
      variantId: zuoVariantId,
      channel: 'trade',
      packPriceMinor: 41_226,
      piecePriceMinorInfo: 20_613,
      marginPolicyKey: 'zuo-approved-5',
      marginPolicyVersion: 1,
      roundingPolicyVersion: 1,
      status: 'approved',
      origin: 'import_approved',
      createdAt: 1,
      createdBy: 'sandbox',
      effectiveFrom: 0,
      source: 'sandbox',
    });
    await ctx.db.patch(zuoVariantId, {
      currentStockRevisionId: stockRevisionId,
      currentCostRevisionId: costId,
      retailPriceRevisionId: retailPriceId,
      tradePriceRevisionId: tradePriceId,
    });
    await ctx.db.insert('commerceListings', {
      productId: zuoProductId,
      channel: 'retail',
      published: true,
      revision: 1,
      updatedAt: 1,
      snapshot: {
        name: 'Mara dining chair',
        description: 'Oak',
        category: 'Dining chair',
        images: [],
        facts: '',
        variants: [{ id: zuoVariantId, name: 'Oak', minimum: 1, increment: 1, price: 45_806 }],
      },
    });
    await ctx.db.insert('commerceListings', {
      productId: zuoProductId,
      channel: 'house',
      published: true,
      revision: 1,
      updatedAt: 1,
      snapshot: {
        name: 'Mara dining chair',
        description: 'Oak',
        category: 'Dining chair',
        images: [],
        facts: '',
        variants: [{ id: zuoVariantId, name: 'Oak', minimum: 1, increment: 1, price: 41_226 }],
      },
    });

    await ctx.db.insert('ashcroftInventoryFeeds', {
      source: 'Sandbox Ashcroft feed',
      sha256: 'b'.repeat(64),
      observedAt: NOW - 1000,
      validUntil: NOW + 72 * 3600000,
      importedAt: NOW,
      rows: [{ sku: 'BEN123', quantity: 50 }],
    });
    const ashProductId = await ctx.db.insert('commerceProducts', {
      provider: 'ashcroft',
      sourceKey: 'ashcroft:bench-journey',
      draft: {
        name: 'Beckett bench',
        description: '',
        category: 'bench',
        images: [],
        referenceImages: [],
        sourceUrl: '',
        supplierName: '',
        supplierContact: '',
        facts: '',
        packaging: '',
        currency: 'USD',
        usdRate: 1,
        variants: [],
        conflicts: [],
        factsApproved: true,
        imagesApproved: true,
        referencePermission: true,
      },
      revision: 1,
      updatedAt: 1,
    });
    await ctx.db.insert('commerceListings', {
      productId: ashProductId,
      channel: 'retail',
      published: true,
      revision: 1,
      updatedAt: 1,
      snapshot: {
        name: 'Beckett bench',
        description: '',
        category: 'bench',
        images: [],
        facts: '',
        variants: [{ id: 'b1', name: 'Default Title', minimum: 1, increment: 1, price: 60_000 }],
      },
      fulfillment: [
        { id: 'b1', name: 'Default Title', sku: 'BEN123', cost: 300, minimum: 1, increment: 1, retail: 60_000, commercial: 0 },
      ],
    });
    const ashVariant = await ensureAshcroftIdentity(
      ctx,
      { productId: ashProductId, variantId: 'b1', sku: 'BEN123', name: 'Beckett bench', minimum: 1, increment: 1 },
      'sandbox'
    );
    return { zuoProductId, zuoVariantId, ashProductId, ashVariantId: ashVariant._id };
  });

  return { t, admin, ...catalog };
}

describe('authenticated checkout and staff review journeys (sandbox mode)', () => {
  it('completes a retail guest mixed Zuo + Ashcroft checkout with single delivery total, group breakdown, and split fulfillment', async () => {
    const s = await setupSandbox({ approveMixed: true });
    const lines = [
      { productId: s.zuoProductId, variantId: s.zuoVariantId, packs: 1 },
      { productId: s.ashProductId, variantId: 'b1', packs: 1 },
    ];

    const est = await estimateViaGateway(s.t, {
      lines,
      channel: 'retail',
      zip: '95206',
      address: ADDRESS,
      visitorKey: 'guest-mixed-visitor-1',
    });
    expect(est.status).toBe('ok');
    expect(est.splitKnown).toBe(true);
    expect(est.deliveryChargeMinor).toBe(2900 + 4999);
    expect(est.shipmentGroups).toHaveLength(2);
    expect(est.shipmentGroups.map((g) => g.chargeMinor).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([2900, 4999]);
    expect(est.shipmentGroups.reduce((sum, g) => sum + (g.chargeMinor ?? 0), 0)).toBe(est.deliveryChargeMinor);
    // Internal supplier names never appear in customer-facing shipment groups.
    expect(JSON.stringify(est.shipmentGroups)).not.toMatch(/zuo|ashcroft/i);

    const intent = await s.t.mutation(internal.ordCheckout.createIntent, {
      idempotencyKey: 'guest-mixed-key-123456',
      estimateId: est.estimateId,
      guestCapability: est.guestCapability,
      lines,
      address: ADDRESS,
      service: 'curbside',
      acceptTotalMinor: est.totalMinor!,
      email: 'guest@example.com',
    });
    if (intent.status !== 'created') throw new Error('Expected created intent');
    await s.t.mutation(internal.ordCheckout.attachSession, {
      intentId: intent.intentId,
      sessionId: 'cs_test_guest_mixed_1',
    });

    const payload = {
      id: 'cs_test_guest_mixed_1',
      intentId: intent.intentId,
      payment_status: 'paid',
      amount_total: intent.totalMinor,
      currency: 'usd',
      payment_intent: 'pi_test_guest_mixed_1',
      email: 'guest@example.com',
      shipping: ADDRESS,
    };
    await s.t.mutation(internal.ordPayments.receive, {
      eventId: 'evt_test_guest_1',
      type: 'checkout.session.completed',
      livemode: false,
      payloadHash: 'hash1',
      payload,
    });
    // Replay safety
    await s.t.mutation(internal.ordPayments.receive, {
      eventId: 'evt_test_guest_1',
      type: 'checkout.session.completed',
      livemode: false,
      payloadHash: 'hash1',
      payload,
    });
    await processPaymentEvents(s.t);

    // Guest reads verified receipt with guestCapability; unauthorized caller is blocked.
    const denied = await s.t.query(api.ordReceipts.receipt, { sessionId: 'cs_test_guest_mixed_1' });
    expect(denied).toEqual({ state: 'unavailable' });

    const receipt = await s.t.query(api.ordReceipts.receipt, {
      sessionId: 'cs_test_guest_mixed_1',
      guestCapability: est.guestCapability,
    });
    expect(receipt.state).toBe('confirmed');
    if (receipt.state !== 'confirmed') throw new Error('Expected confirmed receipt');
    expect(receipt.order.disclosure).toBe(SPLIT_WILL);
    expect(receipt.order.totals.delivery).toBe(2900 + 4999);
    expect(receipt.order.shipments).toHaveLength(2);
    expect(
      receipt.order.shipments.reduce((sum, g) => sum + g.deliveryMinor, 0)
    ).toBe(receipt.order.totals.delivery);

    // Order status accessible with guestCapability only.
    expect(await s.t.query(api.ordFulfillment.orderStatus, { number: receipt.order.number })).toBeNull();
    const status = await s.t.query(api.ordFulfillment.orderStatus, {
      number: receipt.order.number,
      guestCapability: est.guestCapability,
    });
    expect(status?.number).toBe(receipt.order.number);

    // Confirmation email includes single delivery total + group breakdown + split disclosure.
    const confirmation = await s.t.run((ctx) => ctx.db.query('sysNotifications').first());
    expect(confirmation?.to).toBe('guest@example.com');
    expect(confirmation?.text).toContain('$78.99');
    expect(confirmation?.text).toContain('Shipment group 1');
    expect(confirmation?.text).toContain('Shipment group 2');
    expect(confirmation?.text).toContain(SPLIT_WILL);

    // Supplier fulfillment split cleanly into Zuo and Ashcroft queues.
    const children = await s.t.run((ctx) => ctx.db.query('ordSupplierOrders').collect());
    expect(children.map((c) => c.route).sort()).toEqual(['manual_dealer_ashcroft', 'manual_dealer_zuo']);
  }, 15_000);

  it('completes a signed-in retail checkout with store credit and enforces account ownership on receipts', async () => {
    const s = await setupSandbox();
    const { buyerId, otherId } = await s.t.run(async (ctx) => {
      const buyerId = await ctx.db.insert('users', { email: 'member@example.com' });
      const otherId = await ctx.db.insert('users', { email: 'other@example.com' });
      await applyCreditEvent(ctx, {
        eventKey: 'sandbox-credit-open',
        userId: buyerId,
        type: 'opening_balance',
        amountMinor: 5_000,
        actor: 'sandbox',
      });
      return { buyerId, otherId };
    });
    const buyer = s.t.withIdentity({ subject: `${buyerId}|s`, email: 'member@example.com' });
    const other = s.t.withIdentity({ subject: `${otherId}|s`, email: 'other@example.com' });
    const lines = [{ productId: s.zuoProductId, variantId: s.zuoVariantId, packs: 1 }];

    const est = await estimateViaGateway(buyer, {
      lines,
      channel: 'retail',
      zip: '95206',
      address: ADDRESS,
      visitorKey: 'member-visitor-1',
      useCredit: true,
    });
    expect(est.status).toBe('ok');
    expect(est.guestCapability).toBeUndefined();
    expect(est.creditMinor).toBe(5_000);
    expect(est.totalMinor).toBe(est.merchandiseMinor - 5_000 + est.deliveryChargeMinor! + est.taxMinor!);

    const intent = await buyer.mutation(internal.ordCheckout.createIntent, {
      idempotencyKey: 'member-checkout-123456',
      estimateId: est.estimateId,
      lines,
      address: ADDRESS,
      service: 'curbside',
      acceptTotalMinor: est.totalMinor!,
      email: 'member@example.com',
      useCredit: true,
    });
    if (intent.status !== 'created') throw new Error('Expected created intent');
    await s.t.mutation(internal.ordCheckout.attachSession, {
      intentId: intent.intentId,
      sessionId: 'cs_test_member_1',
    });
    await s.t.mutation(internal.ordPayments.receive, {
      eventId: 'evt_test_member_1',
      type: 'checkout.session.completed',
      livemode: false,
      payloadHash: 'hash-member',
      payload: {
        id: 'cs_test_member_1',
        intentId: intent.intentId,
        payment_status: 'paid',
        amount_total: intent.totalMinor,
        currency: 'usd',
        payment_intent: 'pi_test_member_1',
        email: 'member@example.com',
        shipping: ADDRESS,
      },
    });
    await processPaymentEvents(s.t);

    // Credit redeemed; buyer reads receipt without guestCapability; other user is rejected.
    const account = await s.t.run((ctx) => ctx.db.query('ldgCreditAccounts').first());
    expect(account).toMatchObject({ availableMinor: 0, reservedMinor: 0 });
    const receipt = await buyer.query(api.ordReceipts.receipt, { sessionId: 'cs_test_member_1' });
    expect(receipt.state).toBe('confirmed');
    if (receipt.state !== 'confirmed') throw new Error('Expected confirmed receipt');
    expect(receipt.order.totals.credit).toBe(5_000);
    expect(await other.query(api.ordReceipts.receipt, { sessionId: 'cs_test_member_1' })).toEqual({
      state: 'unavailable',
    });
    expect(await buyer.query(api.ordFulfillment.orderStatus, { number: receipt.order.number })).not.toBeNull();
    expect(await other.query(api.ordFulfillment.orderStatus, { number: receipt.order.number })).toBeNull();
  }, 15_000);

  it('completes an approved House trade checkout and blocks unapproved users', async () => {
    const s = await setupSandbox();
    const { unapprovedId, tradeId } = await s.t.run(async (ctx) => {
      const unapprovedId = await ctx.db.insert('users', { email: 'pending-trade@example.com' });
      const tradeId = await ctx.db.insert('users', { email: 'studio@example.com' });
      await ctx.db.insert('holmProfiles', {
        userId: unapprovedId,
        displayName: 'Pending Designer',
        tradeStatus: 'pending',
        createdAt: NOW,
        updatedAt: NOW,
      });
      await ctx.db.insert('holmProfiles', {
        userId: tradeId,
        displayName: 'Approved Studio',
        tradeStatus: 'approved',
        createdAt: NOW,
        updatedAt: NOW,
      });
      return { unapprovedId, tradeId };
    });

    const unapproved = s.t.withIdentity({ subject: `${unapprovedId}|s`, email: 'pending-trade@example.com' });
    const tradeMember = s.t.withIdentity({ subject: `${tradeId}|s`, email: 'studio@example.com' });
    const lines = [{ productId: s.zuoProductId, variantId: s.zuoVariantId, packs: 2 }];

    await expect(
      estimateViaGateway(unapproved, {
        lines,
        channel: 'trade',
        zip: '95206',
        address: ADDRESS,
        visitorKey: 'unapproved-trade-1',
      })
    ).rejects.toSatisfy((e) => isCommerceError(e, 'TRADE_APPROVAL_REQUIRED'));

    const calc = await tradeMember.query(api.dlvTradeCalculator.calculate, { lines });
    expect(calc.tradeSubtotalMinor).toBe(41_226 * 2);

    const est = await estimateViaGateway(tradeMember, {
      lines,
      channel: 'trade',
      zip: '95206',
      address: ADDRESS,
      visitorKey: 'approved-trade-1',
    });
    expect(est.status).toBe('ok');
    expect(est.merchandiseMinor).toBe(41_226 * 2);

    const intent = await tradeMember.mutation(internal.ordCheckout.createIntent, {
      idempotencyKey: 'trade-checkout-123456',
      estimateId: est.estimateId,
      lines,
      address: ADDRESS,
      service: 'curbside',
      acceptTotalMinor: est.totalMinor!,
      email: 'studio@example.com',
    });
    if (intent.status !== 'created') throw new Error('Expected created intent');
    await s.t.mutation(internal.ordCheckout.attachSession, {
      intentId: intent.intentId,
      sessionId: 'cs_test_trade_1',
    });
    await s.t.mutation(internal.ordPayments.receive, {
      eventId: 'evt_test_trade_1',
      type: 'checkout.session.completed',
      livemode: false,
      payloadHash: 'hash-trade',
      payload: {
        id: 'cs_test_trade_1',
        intentId: intent.intentId,
        payment_status: 'paid',
        amount_total: intent.totalMinor,
        currency: 'usd',
        payment_intent: 'pi_test_trade_1',
        email: 'studio@example.com',
        shipping: ADDRESS,
      },
    });
    await processPaymentEvents(s.t);

    const order = await s.t.run((ctx) => ctx.db.query('ordOrders').first());
    expect(order?.channel).toBe('trade');
    expect(order?.totals.merchandise).toBe(41_226 * 2);
    const receipt = await tradeMember.query(api.ordReceipts.receipt, { sessionId: 'cs_test_trade_1' });
    expect(receipt.state).toBe('confirmed');
  }, 15_000);

  it('completes staff order review, split supplier fulfillment, tracking rollup, and paid-exception visibility', async () => {
    const s = await setupSandbox({ approveMixed: true });
    const { opsId, financeId, customerId } = await s.t.run(async (ctx) => {
      const opsId = await ctx.db.insert('users', { email: OPS_STAFF });
      const financeId = await ctx.db.insert('users', { email: FINANCE_STAFF });
      const customerId = await ctx.db.insert('users', { email: 'customer@example.com' });
      return { opsId, financeId, customerId };
    });
    const ops = s.t.withIdentity({ subject: `${opsId}|s`, email: OPS_STAFF });
    const finance = s.t.withIdentity({ subject: `${financeId}|s`, email: FINANCE_STAFF });
    const customer = s.t.withIdentity({ subject: `${customerId}|s`, email: 'customer@example.com' });

    // Create a paid mixed order for customer.
    const lines = [
      { productId: s.zuoProductId, variantId: s.zuoVariantId, packs: 1 },
      { productId: s.ashProductId, variantId: 'b1', packs: 1 },
    ];
    const est = await estimateViaGateway(customer, {
      lines,
      channel: 'retail',
      zip: '95206',
      address: ADDRESS,
      visitorKey: 'staff-review-visitor-1',
    });
    const intent = await customer.mutation(internal.ordCheckout.createIntent, {
      idempotencyKey: 'staff-review-key-123456',
      estimateId: est.estimateId,
      lines,
      address: ADDRESS,
      service: 'curbside',
      acceptTotalMinor: est.totalMinor!,
      email: 'customer@example.com',
    });
    if (intent.status !== 'created') throw new Error('Expected created intent');
    await s.t.mutation(internal.ordCheckout.attachSession, {
      intentId: intent.intentId,
      sessionId: 'cs_test_staff_review',
    });
    await s.t.mutation(internal.ordPayments.receive, {
      eventId: 'evt_test_staff_review',
      type: 'checkout.session.completed',
      livemode: false,
      payloadHash: 'hash-staff',
      payload: {
        id: 'cs_test_staff_review',
        intentId: intent.intentId,
        payment_status: 'paid',
        amount_total: intent.totalMinor,
        currency: 'usd',
        payment_intent: 'pi_test_staff_review',
        email: 'customer@example.com',
        shipping: ADDRESS,
      },
    });
    await processPaymentEvents(s.t);

    // Regular customers cannot access staff order review queues or health endpoints.
    await expect(customer.query(api.ordFulfillment.dealerQueue, { route: 'manual_dealer_zuo' })).rejects.toThrow();
    await expect(customer.query(api.v2Admin.paidExceptions, {})).rejects.toThrow();
    await expect(customer.query(api.sysAlerts.health, {})).rejects.toThrow();

    // Operations staff reviews both supplier queues independently.
    const zuoQueue = await ops.query(api.ordFulfillment.dealerQueue, { route: 'manual_dealer_zuo' });
    const ashQueue = await ops.query(api.ordFulfillment.dealerQueue, { route: 'manual_dealer_ashcroft' });
    expect(zuoQueue).toHaveLength(1);
    expect(ashQueue).toHaveLength(1);
    const orderNumber = zuoQueue[0].orderNumber!;

    // Submit, acknowledge, ship, and deliver Zuo first -> parent becomes partially_shipped -> partially_delivered.
    await ops.mutation(api.ordFulfillment.markSubmitted, {
      supplierOrderId: zuoQueue[0]._id,
      supplierPo: 'PO-ZUO-100',
      acceptedCostMinor: 23_000,
    });
    await ops.mutation(api.ordFulfillment.acknowledge, {
      supplierOrderId: zuoQueue[0]._id,
      confirmation: 'ACK-ZUO-100',
      invoicedCostMinor: 23_000,
    });
    const zuoDetail = await ops.query(api.ordFulfillment.shipmentDetail, { supplierOrderId: zuoQueue[0]._id });
    const zuoShipId = await ops.mutation(api.ordFulfillment.recordShipment, {
      supplierOrderId: zuoQueue[0]._id,
      requestKey: 'ship-zuo-sandbox-001',
      items: [{ allocationId: zuoDetail.items[0].allocationId, pieces: zuoDetail.items[0].pieces }],
      carrier: 'FedEx',
      trackingNumber: '1ZTESTZUO',
      trackingUrl: 'https://www.fedex.com/fedextrack/?trknbr=1ZTESTZUO',
    });
    let customerView = await customer.query(api.ordFulfillment.orderStatus, { number: orderNumber });
    expect(customerView?.status).toBe('partially_shipped');

    await ops.mutation(api.ordFulfillment.markDelivered, { shipmentId: zuoShipId });
    customerView = await customer.query(api.ordFulfillment.orderStatus, { number: orderNumber });
    expect(customerView?.status).toBe('partially_delivered');

    // Submit, ship, and deliver Ashcroft -> parent rolls up to delivered.
    await ops.mutation(api.ordFulfillment.markSubmitted, {
      supplierOrderId: ashQueue[0]._id,
      supplierPo: 'PO-ASH-100',
      acceptedCostMinor: 30_000,
    });
    const ashDetail = await ops.query(api.ordFulfillment.shipmentDetail, { supplierOrderId: ashQueue[0]._id });
    const ashShipId = await ops.mutation(api.ordFulfillment.recordShipment, {
      supplierOrderId: ashQueue[0]._id,
      requestKey: 'ship-ash-sandbox-001',
      items: [{ allocationId: ashDetail.items[0].allocationId, pieces: ashDetail.items[0].pieces }],
      carrier: 'UPS',
      trackingNumber: '1ZTESTASH',
      trackingUrl: 'https://www.ups.com/track?tracknum=1ZTESTASH',
    });
    await ops.mutation(api.ordFulfillment.markDelivered, { shipmentId: ashShipId });

    customerView = await customer.query(api.ordFulfillment.orderStatus, { number: orderNumber });
    expect(customerView?.status).toBe('delivered');
    expect(customerView?.shipments.flatMap((g) => g.tracking).map((tr) => tr.carrier).sort()).toEqual(['FedEx', 'UPS']);

    // Finance staff reviews paid exceptions and health alerts; ops-only cannot read paid exceptions.
    await s.t.run((ctx) =>
      ctx.db.insert('ordPaidExceptions', {
        stripeSessionId: 'cs_test_exc_1',
        reason: 'stock_failed',
        evidence: { note: 'sandbox exception' },
        status: 'open',
        createdAt: NOW,
      })
    );
    await expect(ops.query(api.v2Admin.paidExceptions, {})).rejects.toThrow();
    const exceptions = await finance.query(api.v2Admin.paidExceptions, {});
    expect(exceptions).toHaveLength(1);
    const health = await finance.query(api.sysAlerts.health, {});
    expect(health.alerts.some((a) => a.key === 'paid_exceptions_open')).toBe(true);
  }, 15_000);
});
