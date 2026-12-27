// @vitest-environment node
/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import type { FunctionReturnType } from 'convex/server';
import { verifiedStaff } from '../tests/verifiedStaff';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { ensureSupplier } from './catCore';
import { blankCommerceDraft } from '../lib/commerce';
import { resolveLines } from './dlvEngine';
import { inventoryHealth } from './houseRolloutInventory';
import { digest } from './dlvSecurity';
import { STANDARD_ACCESS } from '../lib/delivery/destination';
import baseline from '../docs/house-trade-catalog-20261226.json';
import { holmLegacyId } from '../lib/holmProductIdentity';
import type { DiscoveryRequest } from '../lib/holmDiscoveryFilters';
import { discoveryProjection, HOLM_DISCOVERY_VERSION } from './holmDiscoveryMaintenance';
import { syncDiscoveryOffers } from './holmDiscoveryOffers';

// Convex-test allocates local IDs. Substitute only these IDs in an isolated
// module copy. Preserve every original Ashcroft public option and cohort.
vi.mock('../docs/house-trade-catalog-20261226.json', async importOriginal => {
  const source = await importOriginal<{ default: typeof baseline }>();
  return { default: globalThis.structuredClone(source.default) };
});
const original = globalThis.structuredClone(baseline.products);
const modules = import.meta.glob(['./**/*.ts', './_generated/*.js']);
const now = Date.UTC(2026, 11, 26, 8), hour = 3600000;
const email = 'owner@example.com';
beforeEach(() => {
  vi.useFakeTimers({ now, toFake: ['Date', 'setTimeout', 'setInterval'] });
  vi.stubEnv('CJ_ADMIN_EMAILS', email);
  vi.stubEnv('DELIVERY_ADMIN_ROLES', JSON.stringify({ [email]: ['owner'] }));
  for (const flag of ['CATALOG_PUBLICATION_V2_ENABLED', 'HOLM_TRADE_ONLY_ENABLED', 'DELIVERY_AUTOMATION_ENABLED',
    'TRADE_CHECKOUT_V2_ENABLED', 'RETAIL_ZUO_CHECKOUT_ENABLED']) vi.stubEnv(flag, 'true');
  vi.stubEnv('EDI_ZUO_ENABLED', 'false');
});
afterEach(() => {
  baseline.products = globalThis.structuredClone(original);
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function fixture(entries: typeof original) {
  const t = convexTest(schema, modules);
  await t.mutation(internal.sysConfig.seed, {});
  const { buyerId, targets } = await t.run(async ctx => {
    const buyerId = await ctx.db.insert('users', { email: 'buyer@example.com' });
    await ctx.db.insert('holmProfiles', { userId: buyerId, displayName: 'Fixture', tradeStatus: 'approved', createdAt: now, updatedAt: now });
    for (const config of await ctx.db.query('sysConfig').collect()) {
      if (!['freshness-default','ashcroft-standard-20','ashcroft-pricing-assumptions','trade-discount','delivery-curbside',
        'delivery-controls','delivery-ladder','zuo-95206-curbside','zuo-freight','project-discount'].includes(config.key)) continue;
      const value = config.value;
      if (config.key === 'delivery-curbside') value.modes.per_item = value.modes.ground;
      if (config.key === 'trade-discount' && value.suppliers.ashcroft) value.suppliers.ashcroft.projectStacking = true;
      if (config.key === 'delivery-controls') Object.assign(value, { automaticEnabled: true, zip3Allowlist: ['952'] });
      if (config.key === 'zuo-freight') Object.assign(value, { fixedPaymentMinor: 30, evidenceRef: 'fixture', verifiedAt: now - 10,
        validUntil: now + hour, zip3Zones: { '952': 'Z1' }, groundMinimumMinor: 2500, groundPerKgMinorByZone: { Z1: 100 } });
      await ctx.db.patch(config._id, { value, status: 'approved' });
    }
    const targets: {
      args: { productId: Id<'commerceProducts'>; variantId: string; zip: string };
      id: Id<'catVariants'>;
      metaId: Id<'catProductMeta'>;
      mediaId: Id<'catMediaAssets'>;
      retailId: Id<'commerceListings'>;
    }[] = [], rows = [];
    const storageId = await ctx.storage.store(new Blob(['fixture']));
    for (const entry of entries) {
      const zuo = entry.group === 'zuo_planning';
      const provider = zuo ? 'zuo' : 'ashcroft';
      const supplierId = (await ensureSupplier(ctx, provider))._id;
      const sku: string = 'FIX-' + targets.length;
      const marginPolicyKey = zuo ? 'zuo-standard-20' : 'ashcroft-standard-20';
      const draft = blankCommerceDraft();
      const productId = await ctx.db.insert('commerceProducts', { provider, sourceKey: provider + ':' + sku, draft, revision: 1, updatedAt: now });
      const warehouseId = zuo ? await ctx.db.insert('catWarehouses', { supplierId, code: 'fixture', evidenceRef: 'test',
        verifiedAt: now - hour, validUntil: now + hour, timezone: 'America/Los_Angeles', cutoffLocal: '14:00',
        services: ['ground'], originZip: '95206', state: 'CA', active: true }) : undefined;
      const id = await ctx.db.insert('catVariants', {
        productId, supplierId, supplierSku: sku, packId: '1', optionKey: entry.variantId,
        legacyVariantId: zuo ? undefined : entry.variantId, supplierVariantName: 'Fixture', louieMaeVariantName: 'Fixture',
        piecesPerPack: zuo ? 2 : 1, orderMinimumPacks: 1, orderIncrementPacks: 1, availability: 'in_stock', warehouseId,
        fulfillmentRoute: zuo ? 'manual_dealer_zuo' : 'manual_dealer_ashcroft', referralEligible: false,
        holds: [], marginPolicyKey, sizeClass: 'MEDIUM', createdAt: now, updatedAt: now,
      });
      const variantId = zuo ? String(id) : entry.variantId;
      const option = { id: variantId, name: 'Fixture', minimum: 1, increment: 1 };
      const route = { ...option, sku, cost: 300, retail: 120000, commercial: 100000 };
      if (zuo && warehouseId) {
        await ctx.db.patch(productId, { draft: { ...draft, variants: [route] }, zuoStaging: { sku, pack: 2, unitsPerSellUnit: 2,
          runId: 'test', manifestSha256: 'x', sourceEvidence: 'test', excluded: false, exclusionReasons: [], holdReasons: [],
          payload: 'test', status: 'staged_not_orderable' } });
        await ctx.db.insert('catCartons', { variantId: id, index: 0, cartonsPerPack: 1, lengthMm: 400, widthMm: 300, heightMm: 200,
          grossWeightG: 12000, supplierMethod: 'ground', createdAt: now });
        const stockId = await ctx.db.insert('catStockRevisions', { variantId: id, warehouseId,
          warehouseFingerprint: await digest(await ctx.db.get(warehouseId)), quantity: '9', unitBasis: 'piece',
          kind: 'available_to_sell', availability: 'in_stock', confirmed: true, piecesPerPack: 2, source: 'fixture', note: 'test',
          observedAt: now - 1000, createdAt: now, createdBy: 'test' });
        await ctx.db.patch(id, { currentStockRevisionId: stockId });
        await ctx.db.insert('catSupplierPolicies', { supplierId, kind: 'trade', summary: 'fixture', evidenceRefs: ['test'],
          scope: { skus: [sku] }, status: 'documented', createdAt: now, createdBy: 'test', effectiveFrom: 0, source: 'test' });
      } else rows.push({ sku, quantity: 20 });
      const metaId = await ctx.db.insert('catProductMeta', { productId, supplierId, commissionCategory: 'furniture',
        navCategory: 'bench', louieMaeName: 'Fixture bench', slug: sku, slugHistory: [], supplierName: 'Fixture', holds: [],
        stage: 'ready', createdAt: now, updatedAt: now });
      const revision = { variantId: id, createdBy: 'fixture', source: 'test', createdAt: now, effectiveFrom: now - hour };
      const currentCostRevisionId = await ctx.db.insert('catCostRevisions', { ...revision, wholesaleMinor: 30000, currency: 'USD',
        wholesaleUnitBasis: zuo ? 'piece' : 'selling_unit', dutiesMinor: null, dutiesConfirmedZero: true, inboundFreightMinor: null,
        inboundConfirmedZero: true, supplierFeesMinor: null, feesConfirmedZero: true, mapMinor: null, mapUnitBasis: 'pack',
        mapSource: 'none', mapApplicability: 'not_applicable', costSource: 'test', verifiedAt: now - hour, observationIds: [] });
      await ctx.db.patch(id, { currentCostRevisionId });
      for (const channel of ['retail','trade'] as const) {
        const priceId = await ctx.db.insert('catPriceRevisions', { ...revision, channel, packPriceMinor: channel === 'retail' ? 120000 : zuo ? 108000 : 100000,
          piecePriceMinorInfo: zuo ? (channel === 'retail' ? 60000 : 54000) : (channel === 'retail' ? 120000 : 100000),
          marginPolicyKey, marginPolicyVersion: 1, roundingPolicyVersion: 1, status: 'approved', origin: 'import_approved' });
        await ctx.db.patch(id, channel === 'retail' ? { retailPriceRevisionId: priceId } : { tradePriceRevisionId: priceId });
      }
      const mediaId = await ctx.db.insert('catMediaAssets', { productId, role: 'hero', storageId, derivatives: [], contentHash: sku,
        mime: 'image/jpeg', width: 1200, height: 1200, bytes: 7, sourceUrl: 'https://example.com/fixture.jpg',
        rights: { basis: 'test', attributionRequired: false, privateOriginal: false }, altText: 'Test bench fixture',
        verifiedAgainst: { sku, pack: '1' }, status: 'verified', createdAt: now });
      const retailId = await ctx.db.insert('commerceListings', { productId, channel: 'retail', published: true, planningOnly: zuo,
        revision: 1, updatedAt: now, snapshot: { name: 'Fixture bench', description: '', category: 'bench', images: [], facts: '',
          variants: [{ ...option, price: 120000 }] }, fulfillment: zuo ? [] : [route] });
      await ctx.db.insert('catRetailMappings', { holmProductId: productId, holmVariantId: variantId, retailProductId: productId,
        retailVariantId: variantId, status: 'active', createdAt: now, createdBy: 'test', effectiveFrom: 0, source: 'test' });
      targets.push({ args: { productId, variantId, zip: '95206' }, id, metaId, mediaId, retailId });
    }
    if (rows.length) await ctx.db.insert('ashcroftInventoryFeeds', { source: 'fixture', sha256: 'a'.repeat(64), observedAt: now - hour,
      validUntil: now + 71 * hour, importedAt: now, rows });
    return { buyerId, targets };
  });
  baseline.products = entries.map((entry, i) => ({ ...entry, ...targets[i].args }));
  return { t, owner: await verifiedStaff(t, email), buyer: t.withIdentity({ subject: buyerId + '|s' }), targets };
}

const reason = 'Synthetic rollout test only';
it('binds owner content approval to the reviewed images and leaves financial holds in place', async () => {
  const entry = original.find(p => p.group === 'ashcroft_original')!;
  const { t, owner, buyer, targets: [target] } = await fixture([entry]);
  const { args: { productId }, mediaId, retailId } = target;
  await t.run(async ctx => {
    const product = (await ctx.db.get(productId))!;
    const store = (await ctx.db.get(retailId))!;
    const media = (await ctx.db.get(mediaId))!;
    const source = (await ctx.storage.getUrl(media.storageId!))!;
    const snapshot = { ...store.snapshot, images: [source], name: entry.name };
    await ctx.db.patch(retailId, { snapshot });
    await ctx.db.insert('commerceListings', { productId, channel: 'house', published: true, revision: 1,
      updatedAt: now, fulfillment: store.fulfillment, snapshot });
    await ctx.db.patch(productId, { draft: { ...product.draft, name: entry.name, category: 'Sofas', images: [source],
      imagesApproved: true, referencePermission: true, factsApproved: true, variants: store.fulfillment! } });
    await ctx.db.patch(mediaId, { variantId: target.id, status: 'pending', sourceUrl: source, verifiedAgainst: undefined,
      rights: { ...media.rights, evidenceRef: 'Test owner approval' } });
    await ctx.db.delete(target.metaId);
    await ctx.db.delete((await ctx.db.query('catRetailMappings').unique())!._id);
    await ctx.db.patch(target.id, { holds: ['MANUAL', 'COST_MISSING'], currentCostRevisionId: undefined,
      tradePriceRevisionId: undefined, retailPriceRevisionId: undefined });
  });
  const page = api.houseRollout.originalReviews, approve = api.houseRollout.approveOriginalContent;
  await expect(buyer.query(page, { offset: 0 })).rejects.toThrow();
  const current = async () => (await owner.query(page, { offset: 0 })).rows[0];
  const first = await current();
  expect(first).toMatchObject({ productId, category: 'furniture' });
  const decision = { productId, hash: first.hash, alt: [entry.name] };
  await expect(buyer.mutation(approve, decision)).rejects.toThrow();
  await t.run(ctx => ctx.db.patch(mediaId, { contentHash: 'updated' }));
  await expect(owner.mutation(approve, decision)).rejects.toThrow();
  const hash = (await current()).hash;
  await expect(owner.mutation(approve, { ...decision, hash, alt: [''] })).rejects.toThrow();
  expect(await t.run(ctx => ctx.db.query('catRetailMappings').first())).toBeNull();
  await owner.mutation(approve, { ...decision, hash });
  expect(await current()).toBeUndefined();
  expect(await t.run(ctx => ctx.db.get(mediaId))).toMatchObject({ status: 'verified', altText: entry.name });
  expect(await t.run(ctx => ctx.db.get(target.id))).toMatchObject({ holds: ['MANUAL', 'COST_MISSING'] });
  expect(await t.run(ctx => ctx.db.query('catRetailMappings').unique())).toMatchObject({ status: 'active' });
  expect(await t.run(ctx => ctx.db.query('catProductMeta').unique())).toMatchObject({ stage: 'imported_draft', commissionCategory: 'furniture' });
});
it('keeps all 74 original legacy options visible, including two stock holds, and excludes the 21 monitored options', async () => {
  const entries = original.filter(e => e.group.startsWith('ashcroft_'));
  const { t, buyer, targets } = await fixture(entries);
  const feed = await t.run(async ctx => {
    const feed = (await ctx.db.query('ashcroftInventoryFeeds').first())!;
    await ctx.db.patch(feed._id, { rows: feed.rows.map((row, i) =>
      entries[i].group === 'ashcroft_original' && entries[i].status === 'below_minimum' ? { ...row, quantity: 0 } : row) });
    for (const { retailId } of targets) {
      const store = (await ctx.db.get(retailId))!;
      const productId = store.productId;
      const listingId = await ctx.db.insert('commerceListings', { productId, channel: 'house', published: true, revision: 1,
        updatedAt: now, fulfillment: store.fulfillment, snapshot: { ...store.snapshot, images: ['https://public.convex.cloud/api/storage/bench'] } });
      await ctx.db.insert('holmDiscoveryIndex', discoveryProjection(await ctx.db.get(listingId))!);
      await ctx.db.insert('holmCatalogIdentities', { productId, listingId, legacyId: holmLegacyId(productId) });
      await syncDiscoveryOffers(ctx, listingId);
    }
    const state = { phase: 'verified' as const, cursor: null, checked: targets.length, mismatchIds: [], updatedAt: now };
    await ctx.db.insert('holmIdentityState', { ...state, version: 1, enabled: true });
    await ctx.db.insert('holmDiscoveryState', { ...state, version: HOLM_DISCOVERY_VERSION, generation: 1, readerEnabled: true, readerOfferGeneration: 1 });
    await ctx.db.insert('holmDiscoveryOfferState', { ...state, version: 1, generation: 1 });
    return feed;
  });
  const discover = async (overrides: Partial<DiscoveryRequest>) => {
    const request: DiscoveryRequest = { query: '', type: 'all', materials: [], tones: [], photoPalette: [], maximumMinor: null,
      inStock: false, channel: 'trade', sort: 'relevance', ...overrides };
    const items = [];
    let cursor: string | null = null;
    do {
      const result: FunctionReturnType<typeof api.holmDiscoveryQuery.page> =
        await buyer.query(api.holmDiscoveryQuery.page, { request, cursor, pageSize: 24 });
      items.push(...result.items);
      cursor = result.nextCursor;
    } while (cursor);
    return items;
  };
  const expected = baseline.products.filter(e => e.group === 'ashcroft_original');
  const visible = await discover({});
  expect(visible.map(i => i.defaultVariantId).sort()).toEqual(expected.map(e => e.variantId).sort());
  expect(visible.filter(i => !i.inStock)).toHaveLength(2);
  expect(await discover({ inStock: true })).toHaveLength(72);
  expect(await discover({ maximumMinor: 1000000 })).toHaveLength(72);
  const sorted = await discover({ sort: 'priceDesc' });
  expect(sorted).toHaveLength(74);
  expect(sorted.slice(-2).every(i => !i.inStock)).toBe(true);
  const guest = await t.query(api.holm.catalog, {});
  expect(guest.items).toHaveLength(74);
  expect(guest.items.every(i => i.variants.every(v => v.trade === null))).toBe(true);
  const held = expected.find(e => e.status === 'below_minimum')!;
  const excluded = baseline.products.find(e => e.group === 'ashcroft_additional')!;
  const option = { inStock: false, variants: [{ id: held.variantId, stockStatus: 'below_minimum', retail: null, trade: null }] };
  const saved = () => buyer.query(api.holm.catalogItems, { productIds: [held.productId, excluded.productId] });
  expect(await saved()).toMatchObject([{ item: option }, { item: null }]);
  expect(await buyer.query(api.holm.catalogLegacyItems, { legacyIds: [holmLegacyId(held.productId)] }))
    .toMatchObject({ items: [{ status: 'resolved', item: option }] });
  await t.run(ctx => ctx.db.patch(feed._id, { validUntil: now }));
  expect((await saved())[0].item?.variants[0]).toMatchObject({ stockStatus: 'unconfirmed', trade: null });
  await t.run(ctx => ctx.db.patch(feed._id, { validUntil: now + hour, rows: feed.rows }));
  expect((await saved())[0].item).toMatchObject({ inStock: true, variants: [{ id: held.variantId, trade: expect.any(Number) }] });
}, 30000);

it('keeps an approved original visible when sold out without reopening checkout or revoked media', async () => {
  const { t, buyer, owner, targets: [{ args, mediaId }] } = await fixture([original.find(e => e.group === 'ashcroft_original')!]);
  const row = await owner.query(api.houseRollout.review, args);
  await owner.mutation(api.houseRollout.activate, { ...args, expectedHash: row.reviewHash!, reason });
  const page = async () => (await buyer.query(api.holm.catalogPage, { paginationOpts: { numItems: 24, cursor: null } })).page;
  expect(await page()).toMatchObject([{ inStock: true, variants: [{ trade: 100000 }] }]);
  const feed = await t.run(ctx => ctx.db.query('ashcroftInventoryFeeds').first());
  await t.run(ctx => ctx.db.patch(feed!._id, { rows: [{ sku: 'FIX-0', quantity: 0 }] }));
  const held = { inStock: false, variants: [{ id: args.variantId, stockStatus: 'below_minimum', trade: null, retail: null }] };
  expect(await page()).toMatchObject([held]);
  expect(await t.query(api.holm.catalogItems, { productIds: [args.productId] })).toMatchObject([{ item: held }]);
  await expect(buyer.run(ctx => resolveLines(ctx, [{ ...args, packs: 1 }], 'trade'))).rejects.toThrow();
  await t.run(ctx => ctx.db.patch(feed!._id, { rows: [] }));
  expect(await page()).toMatchObject([{ inStock: false, variants: [{ stockStatus: 'unconfirmed', trade: null }] }]);
  await t.run(ctx => ctx.db.delete(mediaId));
  expect(await page()).toEqual([]);
});

it('publishes and resolves all 74 original options with controlled stock and an approved buyer', async () => {
  const entries = original.filter(row => row.group === 'ashcroft_original');
  expect(entries).toHaveLength(74);
  expect(entries.filter(e => e.status === 'below_minimum')).toHaveLength(2);
  const { t, owner, buyer, targets } = await fixture(entries);
  for (const { args, retailId } of targets) {
    const row = await owner.query(api.houseRollout.review, args);
    expect(row.reasons).toEqual([]);
    expect(row.status).toBe('ready');
    expect(row).toMatchObject({ margin: { order: { freightMinor: 11900, deliveryMinor: 2900, subsidyMinor: 9087 },
      deliveredCostMinor: 40017, contributionMinor: 49983, tradeCommissionMinor: 0 } });
    await owner.mutation(api.houseRollout.activate, { ...args, expectedHash: row.reviewHash!, reason });
    expect(await t.run(ctx => ctx.db.get(retailId))).toMatchObject({ pricingMode: 'approved_v2' });
    const [line] = await buyer.run(ctx => resolveLines(ctx, [{ ...args, packs: 1 }], 'trade'));
    expect(line).toMatchObject({ productId: args.productId, unitPackMinor: 100000, fixedDeliveryMinor: 2900 });
    expect(line.variant.legacyVariantId).toBe(args.variantId);
  }
  expect(await t.run(ctx => ctx.db.query('holmDiscoveryIndex').collect())).toHaveLength(74);
}, 120000);

it('keeps Zuo retail planning intact, uses counted packs, and requires trade and delivery evidence', async () => {
  const { t, owner, buyer, targets: [{ args, retailId }] } = await fixture([original.find(e => e.group === 'zuo_planning')!]);
  const before = await t.run(ctx => ctx.db.get(retailId));
  const row = await owner.query(api.houseRollout.review, args);
  expect(row.reasons).toEqual([]);
  expect(row).toMatchObject({ status: 'ready', stock: { availablePacks: 4 }, margin: { projectReductionMinor: 0 } });
  expect((await owner.query(api.houseRollout.review, { ...args, zip: '99501' })).status).toBe('quote-required');
  await owner.mutation(api.houseRollout.activate, { ...args, expectedHash: row.reviewHash!, reason });
  expect(await t.run(ctx => ctx.db.get(retailId))).toEqual(before);
  const [line] = await buyer.run(ctx => resolveLines(ctx, [{ ...args, packs: 1 }], 'trade'));
  expect(line).toMatchObject({ pieces: 2, unitPackMinor: 108000 });
  expect((await owner.query(api.houseRollout.review, args)).status).toBe('live');
  await t.run(async ctx => ctx.db.patch((await ctx.db.query('catSupplierPolicies').first())!._id, { status: 'denied' }));
  expect((await owner.query(api.houseRollout.review, args)).status).toBe('blocked');
});

it.each([false, true])('validates approved Ashcroft manual freight through trade checkout (mixed: %s)', async mixed => {
  const entries = [original.find(e => e.group === 'ashcroft_original')!];
  if (mixed) entries.push(original.find(e => e.group === 'zuo_planning')!);
  const { t, owner, buyer, targets } = await fixture(entries);
  for (const { args } of targets) {
    const row = await owner.query(api.houseRollout.review, args);
    await owner.mutation(api.houseRollout.activate, { ...args, expectedHash: row.reviewHash!, reason });
  }
  const lines = targets.map(({ args: { productId, variantId } }) => ({ productId, variantId, packs: 1 }));
  const address = { recipientName: 'Fixture customer', phone: '+12095550100', access: STANDARD_ACCESS,
    line1: '1 Main St', city: 'Anchorage', state: 'AK', postalCode: '99501', country: 'US' };
  const { id } = await buyer.mutation(internal.dlvOperations.createRequest, {
    requestKey: 'b'.repeat(64), lines, channel: 'trade', postalCode: address.postalCode, name: 'Fixture customer',
    email: 'buyer@example.com', phone: address.phone, service: 'curbside', notes: 'Test', consent: true,
  });
  // Simulate a price change since the customer's original request.
  await t.run(async ctx => {
    const request = (await ctx.db.get(id))!;
    const project = (await ctx.db.get(request.projectId))!;
    await ctx.db.patch(project._id, { lines: project.lines.map((l, i) => i ? l : { ...l, unitPrice: 95000 }) });
  });
  const detail = (await owner.query(api.dlvOperations.quoteDetail, { id }))!;
  expect(detail.draftUnavailable).toBe(false);
  expect(detail.lines[0].unitPrice).toBe(100000);
  expect(detail.groups).toHaveLength(lines.length);
  expect(detail.groups[0]).toEqual({ supplierCode: 'ashcroft', originZip: '' });
  const quote = {
    projectId: detail.request.projectId, address, service: 'curbside', terms: 'Fixture', validDays: 1,
    lines: lines.map((l, i) => ({ ...l, unitPackMinor: detail.lines[i].unitPrice, discountMinor: 0 })),
    freight: detail.groups.map(g => ({ ...g, freightMinor: g.supplierCode === 'ashcroft' ? 11900 : 1000,
      supplierFeeMinor: 0, evidence: 'Fixture freight' })),
    fixedPaymentMinor: 30, taxMinor: 0, taxEvidence: 'Fixture tax', deliveryMinor: mixed ? 7900 : 2900,
  };
  for (const change of [
    { freight: quote.freight.map(f => ({ ...f, freightMinor: 50000 })) },
    { freight: quote.freight.map(f => ({ ...f, supplierFeeMinor: 50000 })) },
    { lines: quote.lines.map(l => ({ ...l, unitPackMinor: 1 })) },
  ]) {
    const draft = await owner.mutation(api.ordQuotes.saveVersion, { ...quote, ...change });
    await expect(owner.mutation(api.ordQuotes.markSent, { versionId: draft.id })).rejects.toThrow();
  }
  const { id: versionId } = await owner.mutation(api.ordQuotes.saveVersion, quote);
  await owner.mutation(api.ordQuotes.markSent, { versionId });
  await owner.mutation(api.dlvOperations.attachQuote, { id, versionId });
  await buyer.mutation(api.dlvOperations.acceptQuote, { id, versionId });
  const prepared = await buyer.mutation(api.dlvOperations.prepareCheckout, { id });
  const est = (await t.run(ctx => ctx.db.get(prepared.estimateId)))!;
  expect(est.groups[0]).toMatchObject({ groupKey: 'ashcroft', freightMinor: 11900, chargeMinor: 2900 });
  expect(est.totalMinor).toBe(mixed ? 215900 : 102900);
  const pay = () => buyer.mutation(internal.ordCheckout.createIntent, { estimateId: prepared.estimateId,
    lines, address, service: 'curbside', acceptTotalMinor: est.totalMinor!, idempotencyKey: 'fixture-manual-trade' });
  const feed = (await t.run(ctx => ctx.db.query('ashcroftInventoryFeeds').first()))!;
  await t.run(ctx => ctx.db.patch(feed._id, { rows: [{ sku: 'FIX-0', quantity: 0 }] }));
  await expect(pay()).rejects.toThrow();
  await t.run(ctx => ctx.db.patch(feed._id, { rows: feed.rows }));
  expect((await pay()).status).toBe('created');
  expect(await t.run(ctx => ctx.db.query('ordInventoryReservations').collect())).toHaveLength(lines.length);
});

it('requires an exact current FedEx rate and binds its evidence to the rollout decision', async () => {
  const { t, owner, targets: [{ args }] } = await fixture([original.find(e => e.group === 'zuo_planning')!]);
  vi.stubEnv('FEDEX_RATES_ENABLED', 'true');
  vi.stubEnv('FEDEX_ACCOUNT_NUMBER', 'fixture-account');
  const config = await t.run(async ctx => {
    const row = (await ctx.db.query('sysConfig').collect()).find(c => c.key === 'zuo-freight')!;
    await ctx.db.patch(row._id, { value: { ...row.value, rateBasis: 'live_fedex', uncertaintyBps: 1000,
      fedex: { rateType: 'ACCOUNT', validityMinutes: 10 } } });
    return row;
  });
  const review = () => owner.query(api.houseRollout.review, args);
  expect(await review()).toMatchObject({ status: 'quote-required', reviewHash: null });
  const shipment = { originZip: '95206', zip: args.zip, rateType: 'ACCOUNT', rule: config.value.rule,
    cartons: [{ lengthMm: 400, widthMm: 300, heightMm: 200, grossWeightG: 12000, supplierMethod: 'ground' }] };
  const key = await digest({ shipment, configVersion: config.version, account: 'fixture-account' });
  await t.mutation(internal.dlvFedex.record, { key, configVersion: config.version, service: 'GROUND_HOME_DELIVERY',
    rateType: 'ACCOUNT', freightMinor: 2500 });
  const ready = await review();
  expect(ready).toMatchObject({ status: 'ready', margin: { order: { freightMinor: 2750 } } });
  for (const change of [{ zip: '95207' }, { packs: 2 }])
    expect((await owner.query(api.houseRollout.review, { ...args, ...change })).status).toBe('quote-required');
  const rate = (await t.run(ctx => ctx.db.query('dlvCarrierRates').first()))!;
  await t.run(ctx => ctx.db.patch(rate._id, { expiresAt: rate.expiresAt - 1 }));
  expect((await review()).reviewHash).not.toBe(ready.reviewHash);
  await expect(owner.mutation(api.houseRollout.activate, { ...args, expectedHash: ready.reviewHash!, reason })).rejects.toThrow();
  await t.run(ctx => ctx.db.patch(rate._id, { service: 'FEDEX_GROUND' }));
  expect((await review()).status).toBe('quote-required');
  await t.run(ctx => ctx.db.patch(rate._id, { service: rate.service, expiresAt: now }));
  expect(await review()).toMatchObject({ status: 'quote-required', reviewHash: null });
});

it('denies public finance reads and stale or out-of-cohort writes, recalculates funded project reductions and holds insufficient stock', async () => {
  const { t, owner, buyer, targets: [{ args, mediaId }, extra] } = await fixture([
    original.find(e => e.group === 'ashcroft_original')!, original.find(e => e.group === 'ashcroft_additional')!]);
  await expect(t.query(api.houseRollout.review, args)).rejects.toThrow();
  await expect(buyer.query(api.houseRollout.review, args)).rejects.toThrow();
  const row = await owner.query(api.houseRollout.review, args);
  expect(row.status).toBe('ready');
  const activate = { ...args, expectedHash: row.reviewHash!, reason };
  await expect(buyer.mutation(api.houseRollout.activate, activate)).rejects.toThrow();
  await expect(owner.mutation(api.houseRollout.activate, { ...activate, ...extra.args })).rejects.toThrow();
  expect(await owner.query(api.houseRollout.review, { ...args, packs: 10, creditMinor: 1000 })).toMatchObject({
    reviewHash: null, margin: { projectReductionMinor: 3000, netTradeMinor: 96000, contributionMinor: 46383 } });
  await t.run(ctx => ctx.db.patch(mediaId, { altText: 'Different approved photo' }));
  await expect(owner.mutation(api.houseRollout.activate, activate)).rejects.toThrow();
  await t.run(async ctx => ctx.db.patch((await ctx.db.query('ashcroftInventoryFeeds').first())!._id, { rows: [{ sku: 'FIX-0', quantity: 0 }] }));
  expect((await owner.query(api.houseRollout.review, args)).status).toBe('stock-held');
  expect(await t.run(ctx => ctx.db.query('commerceListings').collect())).toHaveLength(2);
  expect(await t.run(ctx => ctx.db.query('sysAuditEvents').collect())).toEqual([]);
});

it('warns once per observation and threshold, leaving expiry to the existing alert', async () => {
  const t = convexTest(schema, modules);
  const feed = { source: 'test', sha256: 'a'.repeat(64), observedAt: now, importedAt: now + hour,
    validUntil: now + 80 * hour, rows: [{ sku: 'TEST', quantity: 1 }] };
  const _id = await t.run(ctx => ctx.db.insert('ashcroftInventoryFeeds', feed));
  expect(inventoryHealth({ ...feed, _id }, now + 72 * hour).state).toBe('expired');
  for (const elapsed of [24, 31, 32, 32, 60, 61, 72]) {
    vi.setSystemTime(now + elapsed * hour);
    await t.mutation(internal.houseRolloutInventory.check, {});
    expect(await t.run(ctx => ctx.db.query('sysNotifications').collect())).toHaveLength(elapsed < 32 ? 0 : elapsed < 60 ? 1 : 2);
  }
});
