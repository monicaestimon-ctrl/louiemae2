// @vitest-environment node
/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import { api, internal } from './_generated/api';
import schema from './schema';
import { ensureSupplier } from './catCore';
import { blankCommerceDraft } from '../lib/commerce';
import { resolveLines } from './dlvEngine';
import { inventoryHealth } from './houseRolloutInventory';
import { digest } from './dlvSecurity';
import baseline from '../docs/house-trade-catalog-20261226.json';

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
  const { userId, buyerId, targets } = await t.run(async ctx => {
    const userId = await ctx.db.insert('users', { email });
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
    const targets = [], rows = [];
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
    return { userId, buyerId, targets };
  });
  baseline.products = entries.map((entry, i) => ({ ...entry, ...targets[i].args }));
  return { t, owner: t.withIdentity({ subject: userId + '|s', email }), buyer: t.withIdentity({ subject: buyerId + '|s' }), targets };
}

const reason = 'Synthetic rollout test only';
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
