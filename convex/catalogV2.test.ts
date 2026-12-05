// @vitest-environment node
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { assertSellable, evaluate, refreshVariant } from './catCore';
import { currentZuoStorefrontListing, retailDetail } from './retailStorefront';
import { publicSearchCard } from './publicSearch';
import { computeScenarios, recordScenarios } from './catPricing';
import { assertLineMechanism } from './catPolicies';
import { normalizePackage, parseJsonPackage } from '../lib/zuoImport';
import { isCommerceError } from '../lib/errors';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { blankCommerceDraft } from '../lib/commerce';
import type { ZuoStagingRow } from '../lib/zuoStaging';

const modules = import.meta.glob(['./**/*.ts', './_generated/*.js']);
const ADMIN = 'owner@louiemae.com';
const NOW = Date.now();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  process.env.CJ_ADMIN_EMAILS = ADMIN;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete process.env.CJ_ADMIN_EMAILS;
  delete process.env.DELIVERY_ADMIN_ROLES;
  delete process.env.CATALOG_PUBLICATION_V2_ENABLED;
  delete process.env.RETAIL_ZUO_CHECKOUT_ENABLED;
  delete process.env.TRADE_CHECKOUT_V2_ENABLED;
  delete process.env.DELIVERY_PLANNING_ENABLED;
});

describe('cost evidence authoring', () => {
  it('corrects recorded zero inventory without replaying source import or enabling sales, and refresh keeps the constraint', async () => {
    const { t, admin } = await setup();
    await approve(t, admin, 'freshness-default');
    await importPackage(admin, [row('ZERO-SOURCE')], 'dry_run');
    await importPackage(admin, [row('ZERO-SOURCE')], 'commit');
    const cv = (await t.run(ctx => ctx.db.query('catVariants').first()))!;
    const observationId = await t.run(async ctx => {
      await ctx.db.patch(cv._id, { availability: 'in_stock' });
      return ctx.db.insert('catSourceObservations', { supplierId: cv.supplierId, variantId: cv._id,
        supplierSku: cv.supplierSku, field: 'supplier_inventory_on_hand',
        extractedValue: JSON.stringify({ CA_QTY: 0, FL_QTY: 0, kind: 'on_hand', unitBasis: 'unknown' }),
        observedAt: NOW, confidence: 'confirmed', contentHash: 'zero-source-fixture', verifier: 'fixture', createdAt: NOW });
    });
    const args = { dryRun: true, rows: [{ variantId: cv._id, expectedObservationId: observationId,
      expectedStockRevisionId: cv.currentStockRevisionId ?? null }] };
    expect((await t.mutation(internal.catEvidence.reconcileZuoAvailability, args)).results[0].status).toBe('ready');
    expect((await t.run(ctx => ctx.db.get(cv._id)))?.availability).toBe('in_stock');
    const auditCount = () => t.run(async ctx => (await ctx.db.query('sysAuditEvents').collect()).length);
    const before = await auditCount();
    expect((await t.mutation(internal.catEvidence.reconcileZuoAvailability, { ...args, dryRun: false })).results[0].status).toBe('applied');
    expect(await auditCount()).toBe(before + 1);
    expect((await t.mutation(internal.catEvidence.reconcileZuoAvailability, { ...args, dryRun: false })).results[0].status).toBe('unchanged');
    expect(await auditCount()).toBe(before + 1);
    const updated = (await t.run(ctx => ctx.db.get(cv._id)))!;
    expect(updated).toMatchObject({ availability: 'out_of_stock', currentCostRevisionId: cv.currentCostRevisionId,
      retailPriceRevisionId: cv.retailPriceRevisionId, tradePriceRevisionId: cv.tradePriceRevisionId });
    expect((await t.run(ctx => evaluate(ctx, updated, NOW, { simulate: true }))).availability).toBe('out_of_stock');
    await t.run(ctx => refreshVariant(ctx, cv._id, 'fixture', NOW));
    expect((await t.run(ctx => ctx.db.get(cv._id)))?.availability).toBe('out_of_stock');
    await expect(t.run(ctx => assertSellable(ctx, cv._id, 'purchase', NOW))).rejects.toSatisfy(e => isCommerceError(e, 'STOCK_UNAVAILABLE'));
    await t.run(ctx => ctx.db.patch(cv._id, { availability: 'discontinued' }));
    await t.mutation(internal.catEvidence.reconcileZuoAvailability, { ...args, dryRun: false });
    expect((await t.run(ctx => ctx.db.get(cv._id)))?.availability).toBe('discontinued');
  });
  it('restores packet delivery allowances without changing approved prices or other publication gates', async () => {
    const { t, admin } = await setup();
    await importPackage(admin, [row('ALLOWANCE')], 'dry_run');
    await importPackage(admin, [row('ALLOWANCE')], 'commit');
    const cv = (await t.run(ctx => ctx.db.query('catVariants').first()))!;
    const sourceEvidence = JSON.stringify({ deliveryAllowanceEach: 60 });
    await t.run(async ctx => {
      await ctx.db.patch(cv._id, { sizeClass: 'UNKNOWN' });
      await ctx.db.patch(cv.productId, { zuoStaging: { sku: cv.supplierSku, pack: cv.piecesPerPack,
        unitsPerSellUnit: cv.piecesPerPack, runId: 'fixture', manifestSha256: 'a'.repeat(64),
        payload: 'fixture', excluded: false, exclusionReasons: [], holdReasons: [],
        status: 'staged_not_orderable', sourceEvidence } });
    });
    const payload = { dryRun: true, rows: [{ variantId: cv._id, expectedSizeClass: 'UNKNOWN',
      sourceSha256: createHash('sha256').update(JSON.stringify(sourceEvidence)).digest('hex') }] };
    expect((await t.mutation(internal.catEvidence.restoreStagedAllowances, payload)).results[0]).toMatchObject({ status: 'ready', sizeClass: 'OVERSIZE', allowanceMinor: 6000 });
    expect((await t.run(ctx => ctx.db.get(cv._id)))!.sizeClass).toBe('UNKNOWN');
    await expect(t.mutation(internal.catEvidence.restoreStagedAllowances, { ...payload,
      rows: [{ ...payload.rows[0], sourceSha256: 'b'.repeat(64) }] })).rejects.toThrow(/identity changed/);
    await t.mutation(internal.catEvidence.restoreStagedAllowances, { ...payload, dryRun: false });
    const updated = (await t.run(ctx => ctx.db.get(cv._id)))!;
    expect(updated).toMatchObject({ sizeClass: 'OVERSIZE', retailPriceRevisionId: cv.retailPriceRevisionId,
      tradePriceRevisionId: cv.tradePriceRevisionId, currentCostRevisionId: cv.currentCostRevisionId });
    expect(updated.holds).toEqual(expect.arrayContaining(cv.holds));
    expect((await t.mutation(internal.catEvidence.restoreStagedAllowances, { ...payload, dryRun: false })).results[0].status).toBe('already_restored');
    await t.run(ctx => ctx.db.patch(cv._id, { sizeClass: 'LARGE' }));
    await expect(t.mutation(internal.catEvidence.restoreStagedAllowances, payload)).rejects.toThrow(/must not be overwritten/);
  });
  it('reconciles current supplier evidence with dry-run, exact identity and safe retry without activating sales', async () => {
    const { t, admin } = await setup();
    await importPackage(admin, [row('SOURCE-REFRESH')], 'dry_run');
    await importPackage(admin, [row('SOURCE-REFRESH')], 'commit');
    const cv = (await t.run(ctx => ctx.db.query('catVariants').first()))!;
    const [sourceSnapshot] = await t.query(internal.catEvidence.supplierSourceSnapshot, { variantIds: [cv._id] });
    const payload = {
      dryRun: true, sourceSha256: 'a'.repeat(64), inventorySha256: 'b'.repeat(64),
      sourceName: 'Supplier fixture install sheet', sourceObservedAt: NOW - 3600000, inventoryObservedAt: NOW - 1000,
      rows: [{ variantId: cv._id, sku: cv.supplierSku, piecesPerPack: cv.piecesPerPack, sourceRow: 2,
        expectedCostRevisionId: cv.currentCostRevisionId ?? null, wholesaleUsd: '115.125', mapPackMinor: 30000,
        expectedCartonFingerprint: sourceSnapshot.cartonFingerprint,
        status: 'ACTIVE' as const, caOnHand: 20, flOnHand: 0,
        cartons: [{ length: '20', width: '15', height: '10', weight: '12.5', supplierMethod: 'ground' as const }] }],
    };
    const counts = () => t.run(async ctx => ({ costs: (await ctx.db.query('catCostRevisions').collect()).length,
      observations: (await ctx.db.query('catSourceObservations').collect()).length }));
    const before = await counts();
    expect((await t.mutation(internal.catEvidence.reconcileZuoSource, payload)).results[0].status).toBe('ready');
    expect(await counts()).toEqual(before);
    await expect(t.mutation(internal.catEvidence.reconcileZuoSource, { ...payload, dryRun: false,
      rows: [{ ...payload.rows[0], piecesPerPack: cv.piecesPerPack + 1 }] })).rejects.toThrow(/mismatch/);
    const result = await t.mutation(internal.catEvidence.reconcileZuoSource, { ...payload, dryRun: false });
    expect(result.results[0].status).toBe('applied');
    const updated = (await t.run(ctx => ctx.db.get(cv._id)))!;
    expect(updated).toMatchObject({ retailPriceRevisionId: cv.retailPriceRevisionId, tradePriceRevisionId: cv.tradePriceRevisionId });
    expect(updated.availability).toBe('unknown');
    expect(updated.currentStockRevisionId).toBe(cv.currentStockRevisionId);
    expect(updated.holds).toEqual(expect.arrayContaining(['MANUAL', 'STOCK_UNVERIFIED']));
    const cost = (await t.run(ctx => ctx.db.get(updated.currentCostRevisionId!)))!;
    expect(cost).toMatchObject({ wholesalePrecise: '115.125', verifiedAt: payload.sourceObservedAt,
      mapMinor: 30000, mapUnitBasis: 'pack', dutiesConfirmedZero: false, inboundConfirmedZero: false, feesConfirmedZero: false });
    expect((await t.run(ctx => ctx.db.get(cv.currentCostRevisionId!)))?.effectiveTo).toBeTypeOf('number');
    const after = await counts();
    expect((await t.mutation(internal.catEvidence.reconcileZuoSource, { ...payload, dryRun: false })).results[0].status).toBe('already_applied');
    expect(await counts()).toEqual(after);
    await expect(t.mutation(internal.catEvidence.reconcileZuoSource, { ...payload, dryRun: false,
      rows: [{ ...payload.rows[0], caOnHand: 19 }] })).rejects.toThrow(/retry differs/);
    const [updatedSnapshot] = await t.query(internal.catEvidence.supplierSourceSnapshot, { variantIds: [cv._id] });
    const second = { ...payload, dryRun: false, sourceSha256: 'c'.repeat(64), inventoryObservedAt: NOW, rows: [{ ...payload.rows[0],
      expectedCartonFingerprint: updatedSnapshot.cartonFingerprint,
      expectedCostRevisionId: updated.currentCostRevisionId ?? null, caOnHand: 0, flOnHand: 0 }] };
    await expect(t.mutation(internal.catEvidence.reconcileZuoSource, { ...second, inventoryObservedAt: payload.inventoryObservedAt - 1 })).rejects.toThrow(/older supplier/);
    await expect(t.mutation(internal.catEvidence.reconcileZuoSource, { ...second, sourceObservedAt: payload.sourceObservedAt - 1 })).rejects.toThrow(/older supplier/);
    await t.mutation(internal.catEvidence.reconcileZuoSource, second);
    expect((await t.run(ctx => ctx.db.get(cv._id)))?.availability).toBe('out_of_stock');
    const [zeroSnapshot] = await t.query(internal.catEvidence.supplierSourceSnapshot, { variantIds: [cv._id] });
    await t.mutation(internal.catEvidence.reconcileZuoSource, { ...second, sourceSha256: 'd'.repeat(64), rows: [{ ...second.rows[0],
      expectedCartonFingerprint: zeroSnapshot.cartonFingerprint, expectedCostRevisionId: zeroSnapshot.costRevisionId,
      mapPackMinor: 0, status: 'DISC' as const }] });
    const discontinued = (await t.run(ctx => ctx.db.get(cv._id)))!;
    expect(discontinued.availability).toBe('discontinued');
    expect(await t.run(ctx => ctx.db.get(discontinued.currentCostRevisionId!))).toMatchObject({ mapMinor: null, mapApplicability: 'unknown' });
    expect(await t.run(ctx => ctx.db.query('commerceListings').collect())).toHaveLength(0);
  });
  async function fixture() {
    const { t, admin } = await setup();
    await importPackage(admin, [row('EVIDENCE')], 'dry_run');
    await importPackage(admin, [row('EVIDENCE')], 'commit');
    const variant = (await t.run(ctx => ctx.db.query('catVariants').first()))!;
    const args = {
      variantId: variant._id, expectedRevisionId: variant.currentCostRevisionId ?? null,
      requestKey: 'cost-evidence-fixture', wholesaleUsd: '115.125', verified: true,
      observedAt: NOW - 3600000, evidence: 'Supplier fixture revision / SKU EVIDENCE', note: 'Reviewed source; duties included in supplier price.',
      duties: { state: 'confirmed_zero' as const }, inbound: { state: 'unknown' as const }, fees: { state: 'amount' as const, minor: 125 },
      map: { state: 'explicit_sku' as const, minor: 30000, basis: 'pack' as const },
    };
    return { t, admin, variant, args };
  }
  it('appends evidence, preserves prices/history and retains unknown versus documented zero', async () => {
    const { t, admin, variant, args } = await fixture();
    const old = await admin.query(api.catEvidence.detail, { variantId: variant._id });
    const id = await admin.mutation(api.catEvidence.recordCost, args);
    expect(await admin.mutation(api.catEvidence.recordCost, args)).toBe(id);
    const updated = await admin.query(api.catEvidence.detail, { variantId: variant._id });
    expect(updated.history).toHaveLength(2);
    expect(updated.current).toMatchObject({ wholesalePrecise: '115.125', wholesaleMinor: 11513, verifiedAt: args.observedAt, dutiesMinor: null, dutiesConfirmedZero: true, inboundFreightMinor: null, inboundConfirmedZero: false, supplierFeesMinor: 125, feesConfirmedZero: false, mapMinor: 30000, mapUnitBasis: 'pack' });
    expect(updated.variant).toMatchObject({ retailPriceRevisionId: variant.retailPriceRevisionId, tradePriceRevisionId: variant.tradePriceRevisionId });
    expect(updated.variant.holds).toEqual(expect.arrayContaining([...variant.holds, 'MANUAL']));
    expect(updated.history.find(r => r._id === old.current!._id)).toMatchObject({ wholesaleMinor: old.current!.wholesaleMinor, effectiveTo: expect.any(Number) });
    expect(await t.run(ctx => ctx.db.query('sysAuditEvents').filter(q => q.eq(q.field('action'), 'cost.evidence')).collect())).toHaveLength(1);
    await expect(admin.mutation(api.catEvidence.recordCost, { ...args, note: 'Changed retry' })).rejects.toThrow(/Retry differs/);
    await expect(admin.mutation(api.catEvidence.recordCost, { ...args, requestKey: 'new-request-stale' })).rejects.toThrow(/Reload/);
  });
  it('rejects invalid source dates, ambiguous zeros and unauthorized exemptions', async () => {
    const { t, admin, args } = await fixture();
    await expect(admin.mutation(api.catEvidence.recordCost, { ...args,
      fees: { state: 'owner_estimate', minor: 0, approvalRef: 'Owner memo' } })).rejects.toThrow(/Ashcroft/);
    for (const over of [
      { observedAt: Date.now() + 100000 }, { evidence: ' ' }, { wholesaleUsd: null },
      { fees: { state: 'amount' as const, minor: 0 } },
      { map: { state: 'explicit_sku' as const, minor: 0, basis: 'piece' as const } },
    ]) await expect(admin.mutation(api.catEvidence.recordCost, { ...args, ...over })).rejects.toThrow();
    process.env.DELIVERY_ADMIN_ROLES = JSON.stringify({ [ADMIN]: ['finance'] });
    await expect(admin.mutation(api.catEvidence.recordCost, { ...args, map: { state: 'not_applicable' } })).rejects.toThrow(/approver/);
    process.env.DELIVERY_ADMIN_ROLES = JSON.stringify({ [ADMIN]: ['support'] });
    await expect(admin.query(api.catEvidence.detail, { variantId: args.variantId })).rejects.toThrow();
    await expect(admin.mutation(api.catEvidence.recordCost, args)).rejects.toThrow();
    delete process.env.DELIVERY_ADMIN_ROLES;
    const id = await admin.mutation(api.catEvidence.recordCost, { ...args, wholesaleUsd: null, verified: false, map: { state: 'unknown' } });
    expect(await t.run(ctx => ctx.db.get(id))).toMatchObject({ wholesaleMinor: null, mapApplicability: 'unknown' });
    expect((await t.run(ctx => ctx.db.get(id)))!.verifiedAt).toBeUndefined();
  });
});

describe('shipping evidence authoring', () => {
  async function fixture() {
    const { t, admin } = await setup();
    await importPackage(admin, [row('SHIP')], 'dry_run');
    await importPackage(admin, [row('SHIP')], 'commit');
    const variant = (await t.run(ctx => ctx.db.query('catVariants').first()))!;
    const warehouseArgs = { supplierId: variant.supplierId, warehouseId: null, expectedUpdatedAt: null, requestKey: 'warehouse-test-create', code: 'stockton', originZip: '95206', state: 'CA', active: true, evidence: 'Supplier fixture warehouse source', observedAt: NOW - 1000, validUntil: NOW + 86400000, timezone: 'America/Los_Angeles', cutoffLocal: '14:00', services: ['ground' as const, 'ltl' as const] };
    return { t, admin, variant, warehouseArgs };
  }
  it('preserves prices and source history while replacing current cartons, with safe retries', async () => {
    const { t, admin, variant, warehouseArgs } = await fixture();
    const warehouseId = await admin.mutation(api.catShipping.saveWarehouse, warehouseArgs);
    expect(await admin.mutation(api.catShipping.saveWarehouse, warehouseArgs)).toBe(warehouseId);
    const before = await admin.query(api.catShipping.detail, { variantId: variant._id });
    const args = { variantId: variant._id, expectedFingerprint: before.fingerprint, requestKey: 'shipping-test-create', warehouseId, cartons: [{ count: 1, length: '24', width: '20', height: '36', weight: '30', dimensionsUnit: 'in' as const, weightUnit: 'lb' as const, supplierMethod: 'ltl' as const }], evidence: 'Supplier fixture shipping sheet', observedAt: NOW - 1000, note: 'Verified packaged dimensions and required LTL' };
    const id = await admin.mutation(api.catShipping.saveCartons, args);
    expect(await admin.mutation(api.catShipping.saveCartons, args)).toBe(id);
    const after = await admin.query(api.catShipping.detail, { variantId: variant._id });
    expect(after.history).toHaveLength(1);
    expect(after.history[0].extractedValue).toContain('carton-evidence-v1-ceil-mm-g');
    expect(after.variant).not.toHaveProperty('currentCostRevisionId');
    expect(after.cartons).toHaveLength(1);
    expect(after.cartons[0]).toMatchObject({ lengthMm: 915, widthMm: 610, heightMm: 508, grossWeightG: 13608, supplierMethod: 'ltl', sourceObservationId: id });
    const current = (await t.run(ctx => ctx.db.query('catVariants').first()))!;
    expect(current).toMatchObject({ retailPriceRevisionId: variant.retailPriceRevisionId, tradePriceRevisionId: variant.tradePriceRevisionId, warehouseId });
    expect(current.holds).toEqual(expect.arrayContaining(['MANUAL', 'METHOD_CHANGED']));
    const audit = (await t.run(ctx => ctx.db.query('sysAuditEvents').filter(q => q.eq(q.field('action'), 'shipping.evidence')).collect()))[0];
    expect(audit.before).toMatchObject({ cartons: before.cartons });
    await expect(admin.mutation(api.catShipping.saveCartons, { ...args, note: 'Changed retry' })).rejects.toThrow(/Retry differs/);
    await expect(admin.mutation(api.catShipping.saveCartons, { ...args, requestKey: 'shipping-new-request' })).rejects.toThrow(/Reload/);
  });
  it('enforces approver/operations separation and warehouse concurrency', async () => {
    const { t, admin, variant, warehouseArgs } = await fixture();
    process.env.DELIVERY_ADMIN_ROLES = JSON.stringify({ [ADMIN]: ['operations'] });
    expect((await admin.query(api.catShipping.detail, { variantId: variant._id })).canApprove).toBe(false);
    await expect(admin.mutation(api.catShipping.saveWarehouse, warehouseArgs)).rejects.toThrow();
    process.env.DELIVERY_ADMIN_ROLES = JSON.stringify({ [ADMIN]: ['support'] });
    await expect(admin.query(api.catShipping.detail, { variantId: variant._id })).rejects.toThrow();
    delete process.env.DELIVERY_ADMIN_ROLES;
    const id = await admin.mutation(api.catShipping.saveWarehouse, warehouseArgs);
    const w = (await t.run(ctx => ctx.db.get(id)))!;
    const update = { ...warehouseArgs, warehouseId: id, expectedUpdatedAt: w.updatedAt!, requestKey: 'warehouse-test-edit', cutoffLocal: '15:00' };
    await admin.mutation(api.catShipping.saveWarehouse, update);
    await expect(admin.mutation(api.catShipping.saveWarehouse, { ...update, requestKey: 'warehouse-stale-edit' })).rejects.toThrow(/Reload/);
    await expect(admin.mutation(api.catShipping.saveWarehouse, { ...warehouseArgs, requestKey: 'warehouse-duplicate' })).rejects.toThrow(/already exists/);
    await expect(admin.mutation(api.catShipping.saveWarehouse, { ...warehouseArgs, validUntil: NOW - 1, requestKey: 'warehouse-expired' })).rejects.toThrow();
  });
});

describe('stock evidence authoring', () => {
  it('binds owner-provisional Zuo pieces to the source and withdraws on newer evidence', async () => {
    const { t, admin, cv, args } = await fixture();
    await approve(t, admin, 'freshness-default');
    const sourceObservationId = await t.run(ctx => ctx.db.insert('catSourceObservations', {
      supplierId: cv.supplierId, variantId: cv._id, field: 'supplier_inventory_on_hand',
      extractedValue: JSON.stringify({ kind: 'on_hand', CA_QTY: 5, FL_QTY: 99 }),
      observedAt: args.observedAt, confidence: 'confirmed', contentHash: 'owner-source', verifier: 'fixture', createdAt: NOW,
    }));
    const provisional = { ...args, confirmed: false, provisionalAcceptance: { sourceObservationId, authorizationRef: 'Owner instruction: provisional available-to-order pieces, November 27' } };
    await expect(t.mutation(api.catStock.recordEvidence, provisional)).rejects.toThrow();
    process.env.DELIVERY_ADMIN_ROLES = JSON.stringify({ [ADMIN]: ['operations'] });
    await expect(admin.mutation(api.catStock.recordEvidence, provisional)).rejects.toThrow(/Provisional/);
    delete process.env.DELIVERY_ADMIN_ROLES;
    for (const change of [{ quantity: '99' }, { confirmed: true }, { unitBasis: 'pack' as const }, { observedAt: NOW }])
      await expect(admin.mutation(api.catStock.recordEvidence, { ...provisional, ...change })).rejects.toThrow(/Provisional/);
    const id = await admin.mutation(api.catStock.recordEvidence, provisional);
    expect(await t.run(ctx => ctx.db.get(id))).toMatchObject({ confirmed: false, kind: 'on_hand', provisionalAcceptance: provisional.provisionalAcceptance });
    expect((await t.run(async ctx => evaluate(ctx, (await ctx.db.get(cv._id))!, NOW))).availability).toBe('in_stock');
    expect((await t.run(async ctx => evaluate(ctx, (await ctx.db.get(cv._id))!, NOW + 2 * 86400000))).availability).toBe('unknown');
    await t.run(ctx => ctx.db.insert('catSourceObservations', {
      supplierId: cv.supplierId, variantId: cv._id, field: 'supplier_inventory_on_hand',
      extractedValue: JSON.stringify({ kind: 'on_hand', CA_QTY: 0, FL_QTY: 0 }),
      observedAt: NOW, confidence: 'confirmed', contentHash: 'new-zero', verifier: 'fixture', createdAt: NOW,
    }));
    expect((await t.run(async ctx => evaluate(ctx, (await ctx.db.get(cv._id))!, NOW))).availability).toBe('out_of_stock');
  });
  async function fixture() {
    const { t, admin } = await setup();
    await importPackage(admin, [row('STOCK')], 'dry_run');
    await importPackage(admin, [row('STOCK')], 'commit');
    const cv = (await t.run(ctx => ctx.db.query('catVariants').first()))!;
    const warehouseId = await t.run(ctx => ctx.db.insert('catWarehouses', { supplierId: cv.supplierId, code: 'CA', originZip: '95206', state: 'CA', active: true }));
    await t.run(ctx => ctx.db.patch(cv._id, { warehouseId }));
    const warehouseFingerprint = (await admin.query(api.catStock.detail, { variantId: cv._id })).warehouseFingerprint;
    const args = { variantId: cv._id, expectedRevisionId: null, expectedWarehouseId: warehouseId, expectedWarehouseFingerprint: warehouseFingerprint, expectedPiecesPerPack: 2, requestKey: 'stock-evidence-fixture', quantity: '5.000000000', unitBasis: 'piece' as const, kind: 'on_hand' as const, availability: 'in_stock' as const, confirmed: true, observedAt: NOW - 1000, source: 'CA_QTY fixture column', note: 'California only; excludes transit and Florida. Physical on-hand, not supplier allocation.' };
    return { t, admin, cv, args };
  }
  it('a newer source vetoes older verified stock until a strictly newer stock check is recorded', async () => {
    const { t, admin, cv, args } = await fixture();
    await approve(t, admin, 'freshness-default');
    const oldId = await admin.mutation(api.catStock.recordEvidence, { ...args, kind: 'available_to_sell' });
    const observationId = await t.run(ctx => ctx.db.insert('catSourceObservations', {
      supplierId: cv.supplierId, variantId: cv._id, field: 'supplier_inventory_on_hand',
      extractedValue: JSON.stringify({ CA_QTY: 0, FL_QTY: 0, kind: 'on_hand' }),
      observedAt: NOW - 500, confidence: 'confirmed', contentHash: 'new-zero-fixture', verifier: 'fixture', createdAt: NOW,
    }));
    const view = () => t.run(async ctx => evaluate(ctx, (await ctx.db.get(cv._id))!, Date.now()));
    expect(await view()).toMatchObject({ availability: 'out_of_stock', holds: expect.arrayContaining(['STOCK_UNVERIFIED']) });
    await expect(t.mutation(internal.catEvidence.reconcileZuoAvailability, { dryRun: false, rows: [{ variantId: cv._id,
      expectedObservationId: observationId, expectedStockRevisionId: null }] })).rejects.toThrow(/changed/);
    const newId = await admin.mutation(api.catStock.recordEvidence, { ...args, expectedRevisionId: oldId,
      requestKey: 'newer-verified-stock', kind: 'available_to_sell', observedAt: NOW });
    expect((await view()).availability).toBe('in_stock');
    expect((await t.mutation(internal.catEvidence.reconcileZuoAvailability, { dryRun: false, rows: [{ variantId: cv._id,
      expectedObservationId: observationId, expectedStockRevisionId: newId }] })).results[0].status).toBe('unchanged');
    expect((await view()).holds).not.toContain('STOCK_UNVERIFIED');
  });
  it.each(['warehouse', 'pack', 'expired', 'unconfirmed', 'unknown-kind'] as const)('does not let a newer invalid %s stock revision suppress confirmed zero inventory', async invalid => {
    const { t, admin, cv, args } = await fixture();
    await approve(t, admin, 'freshness-default');
    const stockId = await admin.mutation(api.catStock.recordEvidence, { ...args, kind: 'available_to_sell', observedAt: NOW });
    const observationId = await t.run(async ctx => {
      await ctx.db.patch(cv._id, { availability: 'in_stock' });
      if (invalid === 'warehouse') await ctx.db.patch(args.expectedWarehouseId, { originZip: '90012' });
      if (invalid === 'pack') await ctx.db.patch(cv._id, { piecesPerPack: 3 });
      if (invalid === 'expired') await ctx.db.patch(stockId, { validUntil: NOW - 1 });
      if (invalid === 'unconfirmed') await ctx.db.patch(stockId, { confirmed: false });
      if (invalid === 'unknown-kind') await ctx.db.patch(stockId, { kind: 'unknown' });
      return ctx.db.insert('catSourceObservations', { supplierId: cv.supplierId, variantId: cv._id,
        field: 'supplier_inventory_on_hand', extractedValue: JSON.stringify({ CA_QTY: 0, FL_QTY: 0, kind: 'on_hand' }),
        observedAt: NOW - 500, confidence: 'confirmed', contentHash: `zero-${invalid}`, verifier: 'fixture', createdAt: NOW });
    });
    const reconcile = { dryRun: true, rows: [{ variantId: cv._id, expectedObservationId: observationId, expectedStockRevisionId: stockId }] };
    expect((await t.run(async ctx => evaluate(ctx, (await ctx.db.get(cv._id))!, Date.now()))).availability).toBe('out_of_stock');
    expect((await t.mutation(internal.catEvidence.reconcileZuoAvailability, reconcile)).results[0].status).toBe('ready');
    expect((await t.run(ctx => ctx.db.get(cv._id)))?.availability).toBe('in_stock');
    expect((await t.mutation(internal.catEvidence.reconcileZuoAvailability, { ...reconcile, dryRun: false })).results[0].status).toBe('applied');
    expect(await t.run(ctx => ctx.db.get(cv._id))).toMatchObject({ availability: 'out_of_stock', currentStockRevisionId: stockId });
  });
  it('restores only stock-excluded drafts after fresh available-to-sell evidence, retaining review holds', async () => {
    const { t, admin, cv, args } = await fixture();
    await approve(t, admin, 'freshness-default');
    const staging = { sku: cv.supplierSku, pack: cv.piecesPerPack, unitsPerSellUnit: cv.piecesPerPack,
      runId: 'fixture', manifestSha256: 'a'.repeat(64), payload: 'fixture', sourceEvidence: '{}',
      excluded: true, exclusionReasons: ['CURRENTLY_UNAVAILABLE'], holdReasons: [], status: 'staged_not_orderable' as const };
    await t.run(ctx => ctx.db.patch(cv.productId, { zuoStaging: staging }));
    const restore = { productId: cv.productId, variantIds: [cv._id], reason: 'Reviewed current warehouse available-to-sell source' };
    await expect(t.mutation(api.catPublication.restoreStockExcludedDraft, restore)).rejects.toThrow();
    await expect(admin.mutation(api.catPublication.restoreStockExcludedDraft, restore)).rejects.toThrow(/available-to-sell/);
    const onHand = await admin.mutation(api.catStock.recordEvidence, args);
    await expect(admin.mutation(api.catPublication.restoreStockExcludedDraft, restore)).rejects.toThrow(/available-to-sell/);
    const ats = await admin.mutation(api.catStock.recordEvidence, { ...args, expectedRevisionId: onHand,
      requestKey: 'stock-ats-restoration', kind: 'available_to_sell', unitBasis: 'pack', quantity: '5' });
    await t.run(ctx => ctx.db.patch(ats, { observedAt: NOW - 2 * 86400000 }));
    await expect(admin.mutation(api.catPublication.restoreStockExcludedDraft, restore)).rejects.toThrow(/not current/);
    await t.run(async ctx => {
      await ctx.db.patch(ats, { observedAt: args.observedAt });
      await ctx.db.patch(cv.productId, { zuoStaging: { ...staging, exclusionReasons: ['CURRENTLY_UNAVAILABLE', 'NOT_SELECTED'] } });
    });
    await expect(admin.mutation(api.catPublication.restoreStockExcludedDraft, restore)).rejects.toThrow(/Only an initially/);
    await t.run(ctx => ctx.db.patch(cv.productId, { zuoStaging: staging }));
    await expect(admin.mutation(api.catPublication.restoreStockExcludedDraft, restore)).resolves.toEqual({ restoredVariants: 1 });
    expect(await t.run(ctx => ctx.db.get(cv.productId))).toMatchObject({ zuoStaging: { excluded: false, exclusionReasons: [] } });
    expect(await t.run(ctx => ctx.db.get(cv._id))).toMatchObject({ holds: expect.arrayContaining(['MANUAL']), retailPriceRevisionId: cv.retailPriceRevisionId, tradePriceRevisionId: cv.tradePriceRevisionId });
    expect(await t.run(ctx => ctx.db.query('catProductMeta').first())).toMatchObject({ stage: 'imported_draft', holds: expect.arrayContaining(['MANUAL']) });
    expect(await t.run(ctx => ctx.db.query('commerceListings').collect())).toHaveLength(0);
  });

  it('appends source revisions, binds origin and pack, and retains exclusions and prices', async () => {
    const { t, admin, cv, args } = await fixture();
    const id = await admin.mutation(api.catStock.recordEvidence, args);
    expect(await admin.mutation(api.catStock.recordEvidence, args)).toBe(id);
    const detail = await admin.query(api.catStock.detail, { variantId: cv._id });
    expect(detail.history).toHaveLength(1);
    expect(detail.current).toMatchObject({ quantity: '5.000000000', warehouseId: args.expectedWarehouseId, piecesPerPack: 2, kind: 'on_hand', observedAt: args.observedAt });
    expect(detail.variant).not.toHaveProperty('currentCostRevisionId');
    const updated = (await t.run(ctx => ctx.db.query('catVariants').first()))!;
    expect(updated.holds).toEqual(expect.arrayContaining([...cv.holds, 'MANUAL']));
    expect(updated).toMatchObject({ retailPriceRevisionId: cv.retailPriceRevisionId, tradePriceRevisionId: cv.tradePriceRevisionId });
    await expect(admin.mutation(api.catStock.recordEvidence, { ...args, quantity: '6' })).rejects.toThrow(/Retry differs/);
    await expect(admin.mutation(api.catStock.recordEvidence, { ...args, requestKey: 'stock-stale-edit' })).rejects.toThrow(/Reload/);
    const unknown = await admin.mutation(api.catStock.recordEvidence, { ...args, expectedRevisionId: id, requestKey: 'stock-unknown-basis', unitBasis: 'unknown' });
    expect((await admin.query(api.catStock.detail, { variantId: cv._id })).current!._id).toBe(unknown);
    expect((await t.run(ctx => ctx.db.query('catVariants').first()))!.holds).toContain('STOCK_UNVERIFIED');
  });
  it('rejects bad dates, fractional quantities, legacy binary writes and unauthorized reactivation', async () => {
    const { t, admin, cv, args } = await fixture();
    for (const change of [{ observedAt: Date.now() + 100000 }, { quantity: '0.5' }, { quantity: '0' }, { kind: 'binary' as const }, { source: ' ' }, { expectedPiecesPerPack: 1 }, { expectedWarehouseFingerprint: 'stale-origin-evidence' }]) await expect(admin.mutation(api.catStock.recordEvidence, { ...args, ...change })).rejects.toThrow();
    await expect(admin.mutation(api.catStock.recordStock, { variantId: cv._id, availability: 'in_stock', source: 'old' })).rejects.toThrow(/stock evidence form/);
    await t.run(ctx => ctx.db.patch(cv._id, { availability: 'discontinued' }));
    process.env.DELIVERY_ADMIN_ROLES = JSON.stringify({ [ADMIN]: ['operations'] });
    await expect(admin.mutation(api.catStock.recordEvidence, args)).rejects.toThrow(/approver/);
    process.env.DELIVERY_ADMIN_ROLES = JSON.stringify({ [ADMIN]: ['support'] });
    await expect(admin.query(api.catStock.detail, { variantId: cv._id })).rejects.toThrow();
    await expect(admin.mutation(api.catStock.recordEvidence, args)).rejects.toThrow();
    delete process.env.DELIVERY_ADMIN_ROLES;
    await admin.mutation(api.catStock.recordEvidence, args);
    expect((await t.run(ctx => ctx.db.query('catVariants').first()))!.holds).toContain('MANUAL');
  });
});

const row = (sku: string, over: Record<string, unknown> = {}) => ({
  sku,
  name: `Zuo dining chair ${sku}`,
  category: 'Dining chair',
  sizeClass: 'MEDIUM',
  piecesPerPack: 2,
  wholesale: '115.00',
  costConfidence: 'corroborated',
  mapApplicability: 'not_applicable',
  cohort: 'approved_306',
  approvedRetail: '458.06',
  approvedTrade: '412.26',
  stock: 'in_stock',
  observedAt: new Date(NOW - 3_600_000).toISOString(),
  cartons: [{ count: 1, lengthIn: '24', widthIn: '20', heightIn: '36', weightLb: '30' }],
  images: ['https://www.zuomod.com/x.jpg'],
  ...over,
});

async function setup() {
  const t = convexTest(schema, modules);
  const userId = await t.run((ctx) => ctx.db.insert('users', { email: ADMIN }));
  const admin = t.withIdentity({ subject: `${userId}|s`, email: ADMIN });
  await t.mutation(internal.sysConfig.seed, {});
  return { t, admin };
}

async function importPackage(admin: Awaited<ReturnType<typeof setup>>['admin'], rows: Record<string, unknown>[], mode: 'dry_run' | 'commit', sourceKey = 'pkg-1') {
  const { records, rejected } = normalizePackage(parseJsonPackage(JSON.stringify(rows)), 'Zuo-Draft-Import.json', NOW);
  const { batchId, alreadyCommitted } = await admin.mutation(api.zuoImport.begin, { mode, sourceKey, files: [{ name: 'Zuo-Draft-Import.json', sha256: 'abc', rows: rows.length }], codeRevision: 'test', expectedRecords: records.length, rejected });
  if (alreadyCommitted) return { batchId, alreadyCommitted, status: 'done', counts: {} as Record<string, number>, mismatches: [] as string[] };
  for (let i = 0; i < records.length; i += 25) await admin.mutation(api.zuoImport.stage, { batchId, records: records.slice(i, i + 25) });
  const done = await admin.mutation(api.zuoImport.finish, { batchId, expectPackageCounts: false });
  return { batchId, alreadyCommitted, ...done };
}

async function approve(t: ReturnType<typeof convexTest>, admin: Awaited<ReturnType<typeof setup>>['admin'], key: string) {
  const { records } = await admin.query(api.sysConfig.list, { status: 'proposed' });
  const rec = records.find((r) => r.key === key)!;
  await admin.mutation(api.sysConfig.approve, { id: rec._id });
}

describe('catalog freshness traversal', () => {
  it('continues across pages after a supplier with no approved policy, retaining its holds', async () => {
    vi.useFakeTimers();
    const { t, admin } = await setup();
    await approve(t, admin, 'freshness-default');
    await importPackage(admin, [row('REFRESH')], 'dry_run');
    await importPackage(admin, [row('REFRESH')], 'commit');
    const { skippedId, lastId, beforeHolds } = await t.run(async ctx => {
      const first = (await ctx.db.query('catVariants').first())!;
      const supplier = (await ctx.db.get(first.supplierId))!;
      const { _id: supplierId, _creationTime: supplierCreated, ...supplierFields } = supplier;
      void supplierId; void supplierCreated;
      const unapproved = await ctx.db.insert('catSuppliers', { ...supplierFields, code: 'unapproved-fixture', freshnessKey: 'missing-fixture-policy' });
      await ctx.db.patch(first._id, { supplierId: unapproved });
      const { _id, _creationTime, ...variantFields } = first;
      void _id; void _creationTime;
      let lastId = first._id;
      for (let i = 0; i < 50; i++) lastId = await ctx.db.insert('catVariants', { ...variantFields, supplierSku: `REFRESH-${i}` });
      await ctx.db.patch(lastId, { holds: [] });
      return { skippedId: first._id, lastId, beforeHolds: first.holds };
    });
    expect(await t.mutation(internal.catStock.refreshPage, {})).toEqual({ processed: 50, refreshed: 49, skipped: 1 });
    expect(await t.run(ctx => ctx.db.query('sysMetrics').withIndex('by_name_bucket', q => q.eq('name', 'catalog.freshness.scan_completed')).first())).toBeNull();
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const state = await t.run(async ctx => ({
      skipped: await ctx.db.get(skippedId), last: await ctx.db.get(lastId),
      metrics: await ctx.db.query('sysMetrics').collect(),
    }));
    expect(state.skipped?.holds).toEqual(beforeHolds);
    expect(state.last?.holds).toContain('STOCK_UNVERIFIED');
    const metric = (name: string) => state.metrics.find(m => m.name === `catalog.freshness.${name}`);
    expect(metric('started')?.count).toBe(1);
    expect(metric('page')).toMatchObject({ count: 2, sum: 50 });
    expect(metric('policy_skipped')).toMatchObject({ count: 1, sum: 1 });
    expect(metric('scan_completed')?.count).toBe(1);
  });

  it('records an empty scan as completed with zero refreshed variants', async () => {
    const { t } = await setup();
    expect(await t.mutation(internal.catStock.refreshPage, {})).toEqual({ processed: 0, refreshed: 0, skipped: 0 });
    const metrics = await t.run(ctx => ctx.db.query('sysMetrics').collect());
    expect(metrics.find(m => m.name === 'catalog.freshness.page')).toMatchObject({ count: 1, sum: 0 });
    expect(metrics.find(m => m.name === 'catalog.freshness.scan_completed')?.count).toBe(1);
    expect(metrics.some(m => m.name === 'catalog.freshness.policy_skipped')).toBe(false);
  });
});

describe('media identity and review', () => {
  async function fixture() {
    const { t, admin } = await setup();
    await importPackage(admin, [row('PHOTO')], 'dry_run');
    await importPackage(admin, [row('PHOTO')], 'commit');
    const cv = (await t.run(ctx => ctx.db.query('catVariants').first()))!;
    const otherId = await t.run(async ctx => {
      const { _id, _creationTime, ...copy } = cv;
      void _id; void _creationTime;
      return ctx.db.insert('catVariants', { ...copy, supplierSku: 'PHOTO-B', color: 'Blue' });
    });
    const storageId = await t.run(ctx => ctx.storage.store(new Blob(['image fixture'])));
    const args = { productId: cv.productId, variantId: cv._id, role: 'hero' as const, storageId,
      contentHash: 'fixture-photo-hash', mime: 'image/jpeg', width: 1200, height: 1200, bytes: 13,
      sourceUrl: 'https://www.zuomod.com/fixture.jpg', status: 'pending' as const,
      rights: { basis: 'fixture license', evidenceRef: 'fixture evidence', attributionRequired: false, privateOriginal: true } };
    return { t, admin, cv, otherId, args };
  }
  it('applies hash-bound external reviews without publishing or clearing unrelated holds', async () => {
    const { t, cv, args } = await fixture();
    const contentHash = 'c'.repeat(64);
    const { id } = await t.mutation(internal.catMedia.record, { ...args, contentHash });
    const payload = { dryRun: true, reviewSha256: 'a'.repeat(64), sourceSha256: 'b'.repeat(64),
      rows: [{ variantId: cv._id, sku: cv.supplierSku, piecesPerPack: cv.piecesPerPack,
        contentHash, sourceUrl: args.sourceUrl, altText: 'Oak dining chair, supplier product photograph',
        reviewNote: 'Visually reviewed exact supplier image and SKU description.' }] };
    expect((await t.mutation(internal.catMedia.applyReviewedZuoPhotos, payload)).results[0].status).toBe('ready');
    expect((await t.run(ctx => ctx.db.get(id)))!.status).toBe('pending');
    await expect(t.mutation(internal.catMedia.applyReviewedZuoPhotos, { ...payload,
      rows: [{ ...payload.rows[0], contentHash: 'd'.repeat(64) }] })).rejects.toThrow(/association/);
    await expect(t.mutation(internal.catMedia.applyReviewedZuoPhotos, { ...payload,
      rows: [{ ...payload.rows[0], piecesPerPack: cv.piecesPerPack + 1 }] })).rejects.toThrow(/mismatch/);
    expect((await t.mutation(internal.catMedia.applyReviewedZuoPhotos, { ...payload, dryRun: false })).results[0].status).toBe('verified');
    const updated = (await t.run(ctx => ctx.db.get(cv._id)))!;
    expect(updated.holds).toEqual(cv.holds.filter(h => h !== 'MEDIA_MISSING'));
    expect(await t.run(ctx => ctx.db.query('commerceListings').collect())).toHaveLength(0);
    expect((await t.mutation(internal.catMedia.applyReviewedZuoPhotos, { ...payload, dryRun: false })).results[0].status).toBe('already_verified');
    await t.run(ctx => ctx.db.patch(id, { status: 'rejected' }));
    await expect(t.mutation(internal.catMedia.applyReviewedZuoPhotos, payload)).rejects.toThrow(/rejected/);
  });
  it('deduplicates exact associations, retaining separate roles, variants and rights evidence', async () => {
    const { t, cv, otherId, args } = await fixture();
    const first = await t.mutation(internal.catMedia.record, args);
    expect(await t.mutation(internal.catMedia.record, args)).toEqual({ id: first.id, duplicate: true });
    for (const change of [{ role: 'gallery' as const }, { variantId: otherId }, { rights: { ...args.rights, evidenceRef: 'new evidence' } }]) {
      expect(await t.mutation(internal.catMedia.record, { ...args, ...change })).toMatchObject({ duplicate: false });
    }
    const otherProduct = await t.run(async ctx => {
      const { _id, _creationTime, ...copy } = (await ctx.db.get(cv.productId))!;
      void _id; void _creationTime;
      return ctx.db.insert('commerceProducts', copy);
    });
    await expect(t.mutation(internal.catMedia.record, { ...args, productId: otherProduct })).rejects.toThrow(/does not belong/);
    expect(await t.run(ctx => ctx.db.query('catMediaAssets').collect())).toHaveLength(4);
  });
  it('requires exact SKU, pack and color and never clears another variant from a hero approval', async () => {
    const { t, admin, cv, otherId, args } = await fixture();
    const { id } = await t.mutation(internal.catMedia.record, args);
    const review = { assetId: id, approve: true, sku: cv.supplierSku, pack: cv.packId, altText: 'Fixture dining chair in oak' };
    await expect(t.mutation(api.catMedia.verify, review)).rejects.toThrow();
    await expect(admin.mutation(api.catMedia.verify, { ...review, sku: 'PHOTO-B' })).rejects.toThrow(/exact SKU/);
    await expect(admin.mutation(api.catMedia.verify, { ...review, pack: 'wrong-pack' })).rejects.toThrow(/exact SKU/);
    await admin.mutation(api.catMedia.verify, review);
    expect((await t.run(ctx => ctx.db.get(cv._id)))!.holds).not.toContain('MEDIA_MISSING');
    expect((await t.run(ctx => ctx.db.get(otherId)))!.holds).toContain('MEDIA_MISSING');
    const blue = await t.mutation(internal.catMedia.record, { ...args, variantId: otherId });
    await expect(admin.mutation(api.catMedia.verify, { ...review, assetId: blue.id, sku: 'PHOTO-B' })).rejects.toThrow(/exact SKU/);
    await admin.mutation(api.catMedia.verify, { ...review, assetId: blue.id, sku: 'PHOTO-B', color: 'Blue' });
    await admin.mutation(api.catMedia.verify, { ...review, approve: false, reason: 'Wrong furniture shown' });
    expect((await t.run(ctx => ctx.db.get(cv._id)))!.holds).toContain('MEDIA_MISSING');
    expect((await t.run(ctx => ctx.db.get(otherId)))!.holds).not.toContain('MEDIA_MISSING');
    const status = await admin.query(api.catPublication.status, { productId: cv.productId });
    // Clearing an image hold manually is not an alternate publication approval.
    await t.run(ctx => ctx.db.patch(cv._id, { holds: [] }));
    const after = await admin.query(api.catPublication.status, { productId: cv.productId });
    expect(after.gates.ready.some(r => r.includes('PHOTO/') && r.includes('no image verified'))).toBe(true);
    expect(status.stage).toBe('imported_draft');
  });
  it('does not use swatches or assembly media to qualify a product photo', async () => {
    const { t, admin, cv, args } = await fixture();
    for (const role of ['assembly', 'swatch'] as const) {
      const { id } = await t.mutation(internal.catMedia.record, { ...args, role });
      await admin.mutation(api.catMedia.verify, { assetId: id, sku: cv.supplierSku, pack: cv.packId, approve: true, altText: 'Fixture assembly information' });
    }
    expect((await t.run(ctx => ctx.db.get(cv._id)))!.holds).toContain('MEDIA_MISSING');
  });
  it('cannot retarget a reviewed product-level photo and leave the original SKU qualified', async () => {
    const { t, admin, cv, otherId, args } = await fixture();
    const { variantId, ...productPhoto } = args;
    void variantId;
    const { id } = await t.mutation(internal.catMedia.record, productPhoto);
    const review = { assetId: id, approve: true, sku: cv.supplierSku, pack: cv.packId, altText: 'Oak fixture dining chair' };
    await admin.mutation(api.catMedia.verify, review);
    await expect(admin.mutation(api.catMedia.verify, { ...review, sku: 'PHOTO-B', color: 'Blue' })).rejects.toThrow(/separate media association/);
    expect((await t.run(ctx => ctx.db.get(id)))!.verifiedAgainst?.sku).toBe(cv.supplierSku);
    expect((await t.run(ctx => ctx.db.get(otherId)))!.holds).toContain('MEDIA_MISSING');
  });
  it('prepares a hash-bound supplier source without granting publication or rights, and reuses it on retry', async () => {
    const {t,cv}=await fixture();
    const bytes=await sharp({create:{width:1000,height:1000,channels:3,background:'white'}}).png().toBuffer();
    const fetch=vi.fn(async()=>new Response(bytes,{headers:{'content-type':'image/png'}}));vi.stubGlobal('fetch',fetch);
    const input={variantId:cv._id,sku:cv.supplierSku,piecesPerPack:cv.piecesPerPack,sourceUrl:'https://images.salsify.com/reviewed.png',contentHash:createHash('sha256').update(bytes).digest('hex'),sourceWorkbookSha256:'a'.repeat(64),reviewSha256:'b'.repeat(64)};
    const before=await t.run(ctx=>ctx.db.get(cv._id));
    const result=await t.action(internal.catMediaProcessing.prepareReviewedSource,input);
    expect(result.widths).toEqual([640,1000]);
    const asset=await t.run(ctx=>ctx.db.get(result.assetId));
    expect(asset).toMatchObject({status:'pending',variantId:cv._id,contentHash:input.contentHash,sourceUrl:input.sourceUrl});
    expect(asset?.rights.basis).toContain('publication rights require separate review');
    expect(asset?.rights.evidenceRef).toContain(input.sourceWorkbookSha256);
    expect(await t.run(ctx=>ctx.db.get(cv._id))).toEqual(before);
    expect(await t.action(internal.catMediaProcessing.prepareReviewedSource,input)).toMatchObject({assetId:result.assetId,duplicate:true});
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('prepares draft photography for stock-excluded products without releasing their exclusion', async () => {
    const { t, cv } = await fixture();
    const staging = { sku: cv.supplierSku, pack: cv.piecesPerPack, unitsPerSellUnit: cv.piecesPerPack,
      runId: 'fixture', manifestSha256: 'a'.repeat(64), payload: 'fixture', excluded: true,
      exclusionReasons: ['CURRENTLY_UNAVAILABLE'], holdReasons: ['STOCK_UNVERIFIED'],
      status: 'staged_not_orderable' as const, sourceEvidence: '{}' };
    await t.run(async ctx => {
      await ctx.db.patch(cv.productId, { zuoStaging: staging });
      await ctx.db.patch(cv._id, { availability: 'out_of_stock' });
    });
    const bytes = await sharp({ create: { width: 1000, height: 1000, channels: 3, background: 'white' } }).png().toBuffer();
    const fetch = vi.fn(async () => new Response(bytes)); vi.stubGlobal('fetch', fetch);
    const input = { variantId: cv._id, sku: cv.supplierSku, piecesPerPack: cv.piecesPerPack,
      sourceUrl: 'https://images.salsify.com/reviewed.png', contentHash: createHash('sha256').update(bytes).digest('hex'),
      sourceWorkbookSha256: 'a'.repeat(64), reviewSha256: 'b'.repeat(64) };
    const result = await t.action(internal.catMediaProcessing.prepareReviewedSource, input);
    expect(await t.run(ctx => ctx.db.get(result.assetId))).toMatchObject({ status: 'pending' });
    expect(await t.run(ctx => ctx.db.get(cv.productId))).toMatchObject({ zuoStaging: staging });
    expect(await t.run(ctx => ctx.db.get(cv._id))).toMatchObject({ availability: 'out_of_stock', holds: cv.holds });
    expect(await t.run(ctx => ctx.db.query('commerceListings').collect())).toHaveLength(0);
    for (const reasons of [[], ['DISCONTINUED'], ['CURRENTLY_UNAVAILABLE', 'NOT_SELECTED']]) {
      await t.run(ctx => ctx.db.patch(cv.productId, { zuoStaging: { ...staging, exclusionReasons: reasons } }));
      await expect(t.action(internal.catMediaProcessing.prepareReviewedSource, input)).rejects.toThrow(/SKU and pack/);
    }
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('resumes an interrupted source import without duplicating its original or replacing rights evidence', async () => {
    const { t, cv, args } = await fixture();
    const bytes = await sharp({ create: { width: 1000, height: 1000, channels: 3, background: 'white' } }).png().toBuffer();
    const contentHash = createHash('sha256').update(bytes).digest('hex');
    const sourceUrl = 'https://images.salsify.com/reviewed.png';
    const storageId = await t.run(ctx => ctx.storage.store(new Blob([bytes], { type: 'image/png' })));
    const saved = await t.mutation(internal.catMedia.record, { ...args, storageId, contentHash, sourceUrl });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(bytes)));
    const result = await t.action(internal.catMediaProcessing.prepareReviewedSource, {
      variantId: cv._id, sku: cv.supplierSku, piecesPerPack: cv.piecesPerPack,
      sourceUrl, contentHash, sourceWorkbookSha256: 'a'.repeat(64), reviewSha256: 'b'.repeat(64),
    });
    expect(result).toEqual({ assetId: saved.id, duplicate: true, widths: [640, 1000] });
    const assets = await t.run(ctx => ctx.db.query('catMediaAssets').collect());
    expect(assets).toHaveLength(1);
    expect(assets[0]).toMatchObject({ storageId, rights: args.rights, status: 'pending' });
  });

  it('rejects changed bytes, wrong identities, discontinued variants and unapproved image hosts',async()=>{
    const {t,cv}=await fixture();
    const fetch=vi.fn(async()=>new Response('changed bytes'));vi.stubGlobal('fetch',fetch);
    const input={variantId:cv._id,sku:cv.supplierSku,piecesPerPack:cv.piecesPerPack,sourceUrl:'https://images.salsify.com/reviewed.png',contentHash:'c'.repeat(64),sourceWorkbookSha256:'a'.repeat(64),reviewSha256:'b'.repeat(64)};
    await expect(t.action(internal.catMediaProcessing.prepareReviewedSource,input)).rejects.toThrow(/bytes changed/);
    const rejectionCases = [
      { change: { sku: 'OTHER' }, message: /SKU and pack/ },
      { change: { piecesPerPack: cv.piecesPerPack + 1 }, message: /SKU and pack/ },
      { change: { sourceUrl: 'https://example.com/photo.jpg' }, message: /supplier image host/ },
      { change: { contentHash: 'invalid' }, message: /Valid reviewed hashes/ },
    ];
    for (const { change, message } of rejectionCases)
      await expect(t.action(internal.catMediaProcessing.prepareReviewedSource, { ...input, ...change })).rejects.toThrow(message);
    await t.run(ctx=>ctx.db.patch(cv._id,{availability:'discontinued'}));
    await expect(t.action(internal.catMediaProcessing.prepareReviewedSource,input)).rejects.toThrow(/SKU and pack/);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await t.run(ctx=>ctx.db.query('catMediaAssets').collect())).toHaveLength(0);
  });

  it('rechecks the selected SKU when bytes arrive before recording the media',async()=>{
    const {t,cv}=await fixture();
    const bytes=await sharp({create:{width:1000,height:1000,channels:3,background:'white'}}).png().toBuffer();
    vi.stubGlobal('fetch',vi.fn(async()=>{await t.run(ctx=>ctx.db.patch(cv._id,{piecesPerPack:cv.piecesPerPack+1}));return new Response(bytes)}));
    const input={variantId:cv._id,sku:cv.supplierSku,piecesPerPack:cv.piecesPerPack,sourceUrl:'https://images.salsify.com/reviewed.png',contentHash:createHash('sha256').update(bytes).digest('hex'),sourceWorkbookSha256:'a'.repeat(64),reviewSha256:'b'.repeat(64)};
    await expect(t.action(internal.catMediaProcessing.prepareReviewedSource,input)).rejects.toThrow(/SKU and pack/);
    expect(await t.run(ctx=>ctx.db.query('catMediaAssets').collect())).toHaveLength(0);
  });

  it('prepares only the manifest-bound stored photo, with idempotent derivatives and no automatic approval', async () => {
    const { t, admin, cv } = await fixture();
    const image = await sharp({ create: { width: 1000, height: 1000, channels: 3, background: 'white' } }).png().toBuffer();
    const storageId = await t.run(ctx => ctx.storage.store(new Blob([image], { type: 'image/png' })));
    const sha256 = createHash('sha256').update(image).digest('hex');
    const sourceURL = 'https://images.salsify.com/fixture-photo.png';
    await t.run(async ctx => {
      const product = (await ctx.db.get(cv.productId))!;
      const url = (await ctx.storage.getUrl(storageId))!;
      await ctx.db.patch(product._id, { draft: { ...product.draft, images: [url] },
        zuoStaging: { sku: cv.supplierSku, pack: cv.piecesPerPack, unitsPerSellUnit: cv.piecesPerPack,
          runId: 'fixture', manifestSha256: 'a'.repeat(64), payload: 'fixture', excluded: false,
          exclusionReasons: [], holdReasons: [], status: 'staged_not_orderable',
          sourceEvidence: JSON.stringify({ sourceImageUrls: [sourceURL], primaryMedia: { storageId, sha256, sourceURL, url } }) } });
    });
    await expect(t.action(api.catMediaProcessing.prepareStagedPrimary, { variantId: cv._id })).rejects.toThrow();
    const prepared = await admin.action(api.catMediaProcessing.prepareStagedPrimary, { variantId: cv._id });
    expect(prepared.widths).toEqual([640, 1000]);
    const saved = (await t.run(ctx => ctx.db.get(prepared.assetId)))!;
    expect(saved).toMatchObject({ storageId, contentHash: sha256, status: 'pending' });
    expect(saved.derivatives).toHaveLength(2);
    expect(saved.derivatives.every(d => d.storageId !== storageId)).toBe(true);
    expect((await t.run(ctx => ctx.db.get(cv._id)))!.holds).toContain('MEDIA_MISSING');
    expect(await admin.action(api.catMediaProcessing.prepareStagedPrimary, { variantId: cv._id })).toMatchObject({ assetId: prepared.assetId, duplicate: true });
    expect((await t.run(ctx => ctx.db.get(prepared.assetId)))!.derivatives).toEqual(saved.derivatives);
    const queue = await admin.query(api.catMedia.reviewQueue, { paginationOpts: { cursor: null, numItems: 20 } });
    expect(queue.page.find(r => r.variantId === cv._id)?.assets[0].widths).toEqual([640, 1000]);
    await t.run(async ctx => {
      const product = (await ctx.db.get(cv.productId))!;
      const evidence = JSON.parse(product.zuoStaging!.sourceEvidence);
      evidence.primaryMedia.sha256 = 'b'.repeat(64);
      await ctx.db.patch(product._id, { zuoStaging: { ...product.zuoStaging!, sourceEvidence: JSON.stringify(evidence) } });
    });
    await expect(admin.action(api.catMediaProcessing.prepareStagedPrimary, { variantId: cv._id })).rejects.toThrow(/does not match/);
    await t.run(async ctx => {
      const product = (await ctx.db.get(cv.productId))!;
      await ctx.db.patch(product._id, { draft: { ...product.draft, images: [] } });
    });
    await expect(admin.action(api.catMediaProcessing.prepareStagedPrimary, { variantId: cv._id })).rejects.toThrow(/not mapped/);
  });
});

describe('Zuo import (CAT01, PRI01)', () => {
  it.each(['approved_306', 'map_135', 'original_296', 'reconciled_66'])(
    'preserves both prices and the existing image for %s',
    async (cohort) => {
      const { t, admin } = await setup();
      const draft = {
        ...blankCommerceDraft(),
        name: 'Existing name',
        supplierName: 'Zuo',
        sourceUrl: 'https://www.zuomod.com/',
        variants: [
          {
            id: 'A',
            sku: 'A',
            name: 'Default',
            cost: 230,
            minimum: 1,
            increment: 1,
            retail: 45806,
            commercial: 41226,
            image: 'https://storage.example/primary.jpg',
          },
        ],
      };
      await admin.mutation(api.zuoStaging.importBatch, {
        runId: 'test',
        manifestSha256: 'a'.repeat(64),
        rows: [
          {
            sku: 'A',
            pack: 2,
            draft,
            sourceEvidence: '{}',
            excluded: false,
            exclusionReasons: [],
            holdReasons: ['MANUAL'],
          },
        ],
      });
      const rows = [row('A', { cohort })];
      await importPackage(admin, rows, 'dry_run');
      await importPackage(admin, rows, 'commit');
      const p = (await t.run((ctx) => ctx.db.query('commerceProducts').first()))!;
      expect(p.draft.name).toBe('Existing name');
      expect(p.draft.variants[0]).toMatchObject({
        retail: 45806,
        commercial: 41226,
        cost: 230,
        minimum: 1,
        increment: 1,
        image: 'https://storage.example/primary.jpg',
      });
      const variant = (await t.run((ctx) => ctx.db.query('catVariants').first()))!;
      expect(variant.marginPolicyKey).toBe(
        cohort === 'approved_306'
          ? 'zuo-approved-5'
          : cohort === 'map_135'
            ? 'zuo-map-floor-pending'
            : 'zuo-standard-20'
      );
      if (cohort === 'map_135') expect(variant.holds).toContain('MAP_FLOOR_UNAPPROVED');
      await importPackage(admin, rows, 'dry_run', 'repeat');
      await importPackage(admin, rows, 'commit', 'repeat');
      expect(await t.run((ctx) => ctx.db.query('catPriceRevisions').collect())).toHaveLength(2);
    }
  );

  it('rejects missing prices and changed pack quantities before mutating staged records', async () => {
    const { t, admin } = await setup();
    const draft = {
      ...blankCommerceDraft(),
      name: 'Existing name',
      supplierName: 'Zuo',
      sourceUrl: 'https://www.zuomod.com/',
      variants: [
        {
          id: 'A',
          sku: 'A',
          name: 'Default',
          cost: 230,
          minimum: 1,
          increment: 1,
          retail: 45806,
          commercial: 41226,
        },
      ],
    };
    await admin.mutation(api.zuoStaging.importBatch, {
      runId: 'test',
      manifestSha256: 'a'.repeat(64),
      rows: [
        {
          sku: 'A',
          pack: 2,
          draft,
          sourceEvidence: '{}',
          excluded: false,
          exclusionReasons: [],
          holdReasons: ['MANUAL'],
        },
      ],
    });
    await expect(
      importPackage(admin, [row('A', { approvedRetail: '', approvedTrade: '' })], 'dry_run')
    ).rejects.toThrow(/Missing approved prices/);
    await expect(
      importPackage(admin, [row('A', { piecesPerPack: 1 })], 'dry_run', 'pack')
    ).rejects.toThrow(/pack quantity differs/);
    await expect(
      importPackage(admin, [row('A', { approvedRetail: '500.00' })], 'dry_run', 'changed-price')
    ).rejects.toThrow(/staged prices differ/);
    expect(await t.run((ctx) => ctx.db.query('catVariants').collect())).toHaveLength(0);
    expect((await t.run((ctx) => ctx.db.query('commerceProducts').first()))!.draft).toEqual(draft);
  });

  it.each(['0', '-1', '10.001', 'NaN'])(
    'rejects invalid approved pack price %s server-side',
    async (price) => {
      const { admin } = await setup();
      const { records } = normalizePackage(
        parseJsonPackage(JSON.stringify([row('A')])),
        'test',
        NOW
      );
      records[0].record.approvedRetailPack = price;
      const { batchId } = await admin.mutation(api.zuoImport.begin, {
        mode: 'dry_run',
        sourceKey: 'invalid',
        expectedRecords: 1,
        files: [],
        codeRevision: 'test',
        rejected: [],
      });
      await expect(admin.mutation(api.zuoImport.stage, { batchId, records })).rejects.toThrow(
        /positive exact cents/
      );
    }
  );

  it('retains unpriced records as held variants without creating zero-price draft variants', async () => {
    const { t, admin } = await setup();
    const rows = [row('A', { cohort: 'unpriced_62', approvedRetail: '', approvedTrade: '' })];
    await importPackage(admin, rows, 'dry_run');
    await importPackage(admin, rows, 'commit');
    expect(
      (await t.run((ctx) => ctx.db.query('commerceProducts').first()))!.draft.variants
    ).toEqual([]);
    expect((await t.run((ctx) => ctx.db.query('catVariants').first()))!.holds).toContain('MANUAL');
  });

  it.skipIf(!process.env.ZUO_PARITY_MANIFEST)(
    'replays all 803 actual staged products through migration without price, image or pack loss',
    async () => {
      const manifest = JSON.parse(readFileSync(process.env.ZUO_PARITY_MANIFEST!, 'utf8')) as {
        runId: string;
        manifestSha256: string;
        rows: ZuoStagingRow[];
      };
      expect(manifest.rows).toHaveLength(803);
      // Bound the in-memory Convex test database while exercising every real row.
      for (let offset = 0; offset < manifest.rows.length; offset += 25) {
      const batchRows = manifest.rows.slice(offset, offset + 25);
      const { t, admin } = await setup();
      for (let i = 0; i < batchRows.length; i += 10)
        await admin.mutation(api.zuoStaging.importBatch, {
          ...manifest,
          rows: batchRows.slice(i, i + 10),
        });
      for (const mode of ['dry_run', 'commit'] as const) {
        const migration = await t.mutation(internal.zuoImport.beginStagedMigration, {
          mode, runId: manifest.runId, manifestSha256: manifest.manifestSha256,
          expectedRecords: batchRows.length, observedAt: NOW - 3_600_000,
        });
        for (let i = 0; i < batchRows.length; i += 10) {
          const skus = batchRows.slice(i, i + 10).map(r => r.sku);
          await t.mutation(internal.zuoImport.stageStoredMigration, { batchId: migration.batchId, skus });
          // A lost response must not change prices or fail after draft variant IDs migrate.
          await t.mutation(internal.zuoImport.stageStoredMigration, { batchId: migration.batchId, skus });
        }
        expect(await t.mutation(internal.zuoImport.finishStagedMigration, { batchId: migration.batchId })).toMatchObject({ status: 'done' });
      }
      const products = await t.run((ctx) => ctx.db.query('commerceProducts').collect());
      expect(products).toHaveLength(batchRows.length);
      for (const r of batchRows) {
        const p = products.find((p) => p.sourceKey === `zuo:${r.sku}`)!;
        const v = p.draft.variants[0];
        const expected = r.draft.variants[0];
        expect({
          sku: r.sku,
          name: v.name,
          retail: v.retail,
          commercial: v.commercial,
          cost: v.cost,
          image: v.image,
          minimum: v.minimum,
          increment: v.increment,
        }).toEqual({
          sku: r.sku,
          name: expected.name,
          retail: expected.retail,
          commercial: expected.commercial,
          cost: expected.cost,
          image: expected.image,
          minimum: expected.minimum,
          increment: expected.increment,
        });
        expect(p.draft.images).toEqual(r.draft.images);
        expect(p.draft.name).toBe(r.draft.name);
        expect(p.zuoStaging?.excluded).toBe(r.excluded);
      }
      expect(await t.run((ctx) => ctx.db.query('catPriceRevisions').collect())).toHaveLength(batchRows.length * 2);
      expect(await t.run((ctx) => ctx.db.query('commerceListings').collect())).toHaveLength(0);
      }
    },
    120000
  );

  it('binds committed rows and holds to the completed dry run', async () => {
    const { t, admin } = await setup();
    const { records } = normalizePackage(parseJsonPackage(JSON.stringify([row('A')])), 'test', NOW);
    const args = { sourceKey: 'bound', files: [{ name: 'test', sha256: 'a', rows: 1 }], codeRevision: 'test', expectedRecords: 1, rejected: [] };
    const dry = await admin.mutation(api.zuoImport.begin, { ...args, mode: 'dry_run' });
    await admin.mutation(api.zuoImport.stage, { batchId: dry.batchId, records });
    await admin.mutation(api.zuoImport.finish, { batchId: dry.batchId, expectPackageCounts: false });
    for (const changed of [{ files: [{ name: 'test', sha256: 'b', rows: 1 }] }, { expectedRecords: 2 }, { codeRevision: 'changed' }])
      await expect(admin.mutation(api.zuoImport.begin, { ...args, ...changed, mode: 'commit' })).rejects.toThrow(/dry run/);
    const commit = await admin.mutation(api.zuoImport.begin, { ...args, mode: 'commit' });
    for (const changed of [
      { ...records[0], record: { ...records[0].record, approvedRetailPack: '999.00' } },
      { ...records[0], holdReasons: [...records[0].holdReasons, 'MANUAL'] },
      { ...records[0], record: { ...records[0].record, observedAt: NOW + 1 } },
      { ...records[0], record: { ...records[0].record, sku: 'B' } },
    ]) await expect(admin.mutation(api.zuoImport.stage, { batchId: commit.batchId, records: [changed] })).rejects.toThrow(/reviewed dry run/);
    expect(await t.run((ctx) => ctx.db.query('catVariants').collect())).toHaveLength(0);
    await admin.mutation(api.zuoImport.stage, { batchId: commit.batchId, records });
    await admin.mutation(api.zuoImport.stage, { batchId: commit.batchId, records });
    await expect(admin.mutation(api.zuoImport.stage, { batchId: commit.batchId, records: [{ ...records[0], holdReasons: ['MANUAL'] }] })).rejects.toThrow(/retried row differs/);
    const done = await admin.mutation(api.zuoImport.finish, { batchId: commit.batchId, expectPackageCounts: false });
    expect(done).toMatchObject({ status: 'done', counts: { total: 1 } });
    expect(await t.run((ctx) => ctx.db.query('commerceListings').collect())).toHaveLength(0);
    await expect(admin.mutation(api.zuoImport.begin, { ...args, mode: 'commit', codeRevision: 'changed' })).rejects.toThrow(/different or legacy package/);
  });

  it('fails incomplete dry runs and refuses undeclared extra rows', async () => {
    const { admin } = await setup();
    const { records } = normalizePackage(parseJsonPackage(JSON.stringify([row('A'), row('B')])), 'test', NOW);
    const args = { sourceKey: 'partial', files: [], codeRevision: 'test', expectedRecords: 2, rejected: [] };
    const dry = await admin.mutation(api.zuoImport.begin, { ...args, mode: 'dry_run' });
    await admin.mutation(api.zuoImport.stage, { batchId: dry.batchId, records: records.slice(0, 1) });
    expect(await admin.mutation(api.zuoImport.finish, { batchId: dry.batchId, expectPackageCounts: false })).toMatchObject({ status: 'failed', mismatches: ['Reviewed record count: expected 2, got 1'] });
    await expect(admin.mutation(api.zuoImport.begin, { ...args, mode: 'commit' })).rejects.toThrow(/dry run/);
    const small = await admin.mutation(api.zuoImport.begin, { ...args, expectedRecords: 1, mode: 'dry_run' });
    await expect(admin.mutation(api.zuoImport.stage, { batchId: small.batchId, records })).rejects.toThrow(/declared record count/);
    expect(await admin.query(api.zuoImport.batchRecords, { batchId: small.batchId })).toHaveLength(0);
  });

  it('keeps newly reviewed holds on unchanged variants and fails a partial commit', async () => {
    const { t, admin } = await setup();
    await importPackage(admin, [row('A')], 'dry_run');
    await importPackage(admin, [row('A')], 'commit');
    const { records } = normalizePackage(parseJsonPackage(JSON.stringify([row('A'), row('B')])), 'Zuo-Draft-Import.json', NOW);
    records[0].holdReasons.push('MANUAL');
    const args = { sourceKey: 'new-hold', files: [], codeRevision: 'test', expectedRecords: 2, rejected: [] };
    const dry = await admin.mutation(api.zuoImport.begin, { ...args, mode: 'dry_run' });
    await admin.mutation(api.zuoImport.stage, { batchId: dry.batchId, records });
    await admin.mutation(api.zuoImport.finish, { batchId: dry.batchId, expectPackageCounts: false });
    const commit = await admin.mutation(api.zuoImport.begin, { ...args, mode: 'commit' });
    await admin.mutation(api.zuoImport.stage, { batchId: commit.batchId, records: records.slice(0, 1) });
    expect((await t.run((ctx) => ctx.db.query('catVariants').first()))!.holds).toContain('MANUAL');
    expect(await admin.mutation(api.zuoImport.finish, { batchId: commit.batchId, expectPackageCounts: false })).toMatchObject({ status: 'failed' });
    expect(await t.run((ctx) => ctx.db.query('commerceListings').collect())).toHaveLength(0);
  });

  it('requires a dry run, then commits idempotently with stable identities', async () => {
    const { t, admin } = await setup();
    const rows = [row('111182'), row('111183', { cohort: 'original_296', approvedRetail: '', approvedTrade: '' }), row('110799')];
    await expect(importPackage(admin, rows, 'commit')).rejects.toThrow(/dry run/);
    const dry = await importPackage(admin, rows, 'dry_run');
    expect(dry.status).toBe('done');
    expect(await t.run((ctx) => ctx.db.query('catVariants').collect())).toHaveLength(0);
    const first = await importPackage(admin, rows, 'commit');
    expect(first.counts).toMatchObject({ total: 3, approved_306: 2, original_296: 1 });
    const again = await importPackage(admin, rows, 'commit');
    expect(again.alreadyCommitted).toBe(true);
    // A new package with the same records changes nothing (unchanged), and creates no duplicates.
    const repeat = await importPackage(admin, rows, 'dry_run', 'pkg-2');
    const recs = await admin.query(api.zuoImport.batchRecords, { batchId: repeat.batchId });
    expect(recs.map((r) => r.action)).toEqual(['unchanged', 'unchanged', 'unchanged']);
    await importPackage(admin, rows, 'commit', 'pkg-2');
    const variants = await t.run((ctx) => ctx.db.query('catVariants').collect());
    expect(variants).toHaveLength(3);
    expect(await t.run((ctx) => ctx.db.query('commerceProducts').collect())).toHaveLength(3);
    expect(await t.run((ctx) => ctx.db.query('catCostRevisions').collect())).toHaveLength(3);
    // Approved pack prices preserved exactly
    const v1 = variants.find((x) => x.supplierSku === '111182')!;
    const retail = await t.run((ctx) => ctx.db.get(v1.retailPriceRevisionId!));
    const trade = await t.run((ctx) => ctx.db.get(v1.tradePriceRevisionId!));
    expect([retail?.packPriceMinor, trade?.packPriceMinor, retail?.origin]).toEqual([45_806, 41_226, 'import_approved']);
    expect(v1.marginPolicyKey).toBe('zuo-approved-5');
    // Every Zuo product starts as a draft; named SKU hold applied
    const metas = await t.run((ctx) => ctx.db.query('catProductMeta').collect());
    expect(metas.every((m) => m.stage === 'imported_draft')).toBe(true);
    expect(variants.find((x) => x.supplierSku === '110799')!.holds).toContain('METHOD_CHANGED');
  });

  it('refreshes method-only carton changes, precise costs and revised verification evidence', async () => {
    const { t, admin } = await setup();
    const first = [row('A', { method: 'Ground', wholesale: '115.001' })];
    await importPackage(admin, first, 'dry_run');
    await importPackage(admin, first, 'commit');
    const changed = [row('A', { method: 'LTL', wholesale: '115.002' })];
    await importPackage(admin, changed, 'dry_run', 'method');
    await importPackage(admin, changed, 'commit', 'method');
    expect((await t.run(ctx => ctx.db.query('catCartons').first()))!.supplierMethod).toBe('ltl');
    const variant = (await t.run(ctx => ctx.db.query('catVariants').first()))!;
    expect((await t.run(ctx => ctx.db.get(variant.currentCostRevisionId!)))!.wholesalePrecise).toBe('115.002');
    const newer = [row('A', { method: 'LTL', wholesale: '115.002', observedAt: new Date(NOW - 1000).toISOString() })];
    const dry = await importPackage(admin, newer, 'dry_run', 'fresh-evidence');
    expect(dry.counts.total).toBe(1);
    expect((await admin.query(api.zuoImport.batchRecords, { batchId: dry.batchId }))[0].action).toBe('update');
    await importPackage(admin, newer, 'commit', 'fresh-evidence');
    const latest = (await t.run(ctx => ctx.db.query('catVariants').first()))!;
    expect((await t.run(ctx => ctx.db.get(latest.currentCostRevisionId!)))!.verifiedAt).toBe(NOW - 1000);
    expect(await t.run(ctx => ctx.db.query('catCostRevisions').collect())).toHaveLength(3);
  });

  it('migrates stored evidence only after a matching dry run and rejects source changes', async () => {
    const { t, admin } = await setup();
    const packet = { runId: 'stored-fixture', manifestSha256: 'b'.repeat(64) };
    const staged = {
      sku: 'A', pack: 2, excluded: false, exclusionReasons: [], holdReasons: ['Original hold'],
      draft: { ...blankCommerceDraft(), name: 'Willow', supplierName: 'Zuo', sourceUrl: 'https://www.zuomod.com/fixture',
        packaging: JSON.stringify({ unitsPerSellUnit: 2, shippingMethod: 'Ground', cartons: [{ dimensionOrder: 'W,L,H', dims: [20, 24, 36], weight: 30 }] }),
        variants: [{ id: 'A', sku: 'A', name: 'Default', cost: 230, minimum: 1, increment: 1, retail: 45806, commercial: 41226 }],
      },
      sourceEvidence: JSON.stringify({ pricingRegime: 'APPROVED_5_PERCENT', originalSupplierName: 'Original chair', deliveryAllowanceEach: 60,
        freshObservation: { currentInstallRow: 2, currentPack: 2, currentCostEach: 115, currentMapEach: 180, currentAvailability: 'IN_STOCK', currentShip: 'Ground' } }),
    };
    await admin.mutation(api.zuoStaging.importBatch, { ...packet, rows: [staged] });
    const args = { ...packet, expectedRecords: 1, observedAt: NOW - 1000 };
    await expect(t.mutation(internal.zuoImport.beginStagedMigration, { ...args, mode: 'commit' })).rejects.toThrow(/dry run/);
    const before = await t.query(internal.zuoImport.stagedSnapshot, { ...packet, skus: ['A'] });
    expect(before[0].catalog).toEqual([]);
    await expect(t.query(internal.zuoImport.stagedSnapshot, { ...packet, manifestSha256: 'c'.repeat(64), skus: ['A'] })).rejects.toThrow(/identity differs/);
    const dry = await t.mutation(internal.zuoImport.beginStagedMigration, { ...args, mode: 'dry_run' });
    await t.mutation(internal.zuoImport.stageStoredMigration, { batchId: dry.batchId, skus: ['A'] });
    await t.mutation(internal.zuoImport.finishStagedMigration, { batchId: dry.batchId });
    const commit = await t.mutation(internal.zuoImport.beginStagedMigration, { ...args, mode: 'commit' });
    const product = (await t.run(ctx => ctx.db.get(before[0].productId as Id<'commerceProducts'>)))!;
    await t.run(ctx => ctx.db.patch(product._id, { zuoStaging: { ...product.zuoStaging!, sourceEvidence: staged.sourceEvidence.replace('60', '70') } }));
    await expect(t.mutation(internal.zuoImport.stageStoredMigration, { batchId: commit.batchId, skus: ['A'] })).rejects.toThrow(/reviewed dry run/);
    expect(await t.run(ctx => ctx.db.query('catVariants').collect())).toHaveLength(0);
    await t.run(ctx => ctx.db.patch(product._id, { zuoStaging: product.zuoStaging }));
    await t.mutation(internal.zuoImport.stageStoredMigration, { batchId: commit.batchId, skus: ['A'] });
    await t.mutation(internal.zuoImport.stageStoredMigration, { batchId: commit.batchId, skus: ['A'] });
    expect(await t.mutation(internal.zuoImport.finishStagedMigration, { batchId: commit.batchId })).toMatchObject({ status: 'done', counts: { total: 1 } });
    const after = await t.query(internal.zuoImport.stagedSnapshot, { ...packet, skus: ['A'] });
    expect(after[0].catalog[0].retail?.packPriceMinor).toBe(45806);
    expect(after[0].catalog[0].trade?.packPriceMinor).toBe(41226);
    expect(after[0].catalog[0].variant.holds).toEqual(expect.arrayContaining(['MANUAL', 'MEDIA_RIGHTS']));
    expect(after[0].catalog[0].cost).toMatchObject({ dutiesMinor: null, inboundFreightMinor: null, supplierFeesMinor: null });
    expect(after[0].row.sourceEvidence).toBe(staged.sourceEvidence);
    expect(after[0].row.draft.variants[0].name).toBe('Default');
    expect(await t.run(ctx => ctx.db.query('commerceListings').collect())).toHaveLength(0);
    const meta = (await t.run(ctx => ctx.db.query('catProductMeta').first()))!;
    await t.run(ctx => ctx.db.patch(meta._id, { stage: 'evidence_review' }));
    await expect(t.query(internal.zuoImport.stagedSnapshot, { ...packet, skus: ['A'] })).rejects.toThrow(/advanced beyond/);
  });

  it('never extends the 5% policy and requires a document for 18%', async () => {
    const { t, admin } = await setup();
    await importPackage(admin, [row('A'), row('B', { cohort: 'reconciled_66', approvedRetail: '', approvedTrade: '' })], 'dry_run');
    await importPackage(admin, [row('A'), row('B', { cohort: 'reconciled_66', approvedRetail: '', approvedTrade: '' })], 'commit');
    const b = (await t.run((ctx) => ctx.db.query('catVariants').collect())).find((x) => x.supplierSku === 'B')!;
    await expect(admin.mutation(api.catPricing.assignPolicy, { variantId: b._id, expectedReviewHash: (await admin.query(api.catPricing.review, { variantId: b._id })).reviewHash, policyKey: 'zuo-approved-5', reason: 'try' })).rejects.toSatisfy((e) => isCommerceError(e, 'FORBIDDEN'));
    await expect(admin.mutation(api.catPricing.assignPolicy, { variantId: b._id, expectedReviewHash: (await admin.query(api.catPricing.review, { variantId: b._id })).reviewHash, policyKey: 'zuo-legacy-18', reason: 'try' })).rejects.toThrow();
    await admin.mutation(api.catPricing.assignPolicy, { variantId: b._id, expectedReviewHash: (await admin.query(api.catPricing.review, { variantId: b._id })).reviewHash, policyKey: 'zuo-legacy-18', documentRef: 'doc-18-B', reason: 'documented' });
    expect((await t.run((ctx) => ctx.db.get(b._id)))!.marginPolicyKey).toBe('zuo-legacy-18');
  });

  it("keeps the owner's edited price when a later package differs, and reports the conflict", async () => {
    const { t, admin } = await setup();
    await importPackage(admin, [row('A')], 'dry_run');
    await importPackage(admin, [row('A')], 'commit');
    const v = (await t.run((ctx) => ctx.db.query('catVariants').first()))!;
    await t.run((ctx) => ctx.db.patch(v.retailPriceRevisionId!, { origin: 'manual', packPriceMinor: 49_900 }));
    await importPackage(admin, [row('A', { approvedRetail: '470.00', wholesale: '116.00' })], 'dry_run', 'pkg-3');
    const res = await importPackage(admin, [row('A', { approvedRetail: '470.00', wholesale: '116.00' })], 'commit', 'pkg-3');
    const recs = await admin.query(api.zuoImport.batchRecords, { batchId: res.batchId });
    expect(recs[0].conflicts?.[0]).toMatch(/owner/);
    const after = (await t.run((ctx) => ctx.db.get(v._id)))!;
    expect((await t.run((ctx) => ctx.db.get(after.retailPriceRevisionId!)))!.packPriceMinor).toBe(49_900);
  });
});

describe('sellability gates and publication (CAT02, OPS01)', () => {
  it('resolves published Ashcroft selling-unit profiles without canonical variant IDs', async () => {
    const t = convexTest(schema, modules);
    const ids = await t.run(async ctx => {
      const productId = await ctx.db.insert('commerceProducts', { provider: 'ashcroft', sourceKey: 'fixture-profile', draft: blankCommerceDraft(), revision: 1, updatedAt: NOW });
      const listingId = await ctx.db.insert('commerceListings', { productId, channel: 'retail', published: true, revision: 1, updatedAt: NOW,
        snapshot: { name: 'Fixture chair', description: '', category: 'Chairs', images: [], facts: '', variants: [{ id: 'supplier-variant-1', name: 'Chair', minimum: 2, increment: 2, price: 10000 }] } });
      return { productId, listingId };
    });
    const args = { productId: ids.productId, variantId: 'supplier-variant-1', channel: 'retail' as const };
    vi.stubEnv('DELIVERY_PLANNING_ENABLED', 'true');
    vi.stubEnv('DELIVERY_AUTOMATION_ENABLED', 'false');
    try {
      expect(await t.query(api.dlvEstimates.enabled, { productId: ids.productId })).toBe(false);
      vi.stubEnv('DELIVERY_AUTOMATION_ENABLED', 'true');
      expect(await t.query(api.dlvEstimates.enabled, { productId: ids.productId })).toBe(true);
    } finally { vi.unstubAllEnvs(); }

    expect(await t.query(api.dlvEstimates.productProfile, args)).toEqual({ piecesPerPack: 1, minimumPacks: 2, incrementPacks: 2 });
    expect(await t.query(api.dlvEstimates.productProfile, { ...args, variantId: 'missing' })).toBeNull();
    await expect(t.query(api.dlvEstimates.productProfile, { ...args, channel: 'trade' })).rejects.toThrow();
    const userId = await t.run(async ctx => {
      const userId = await ctx.db.insert('users', { email: 'profile-trade@example.com' });
      await ctx.db.insert('holmProfiles', { userId, displayName: 'Studio', tradeStatus: 'approved', createdAt: NOW, updatedAt: NOW });
      const listing = (await ctx.db.get(ids.listingId))!;
      await ctx.db.insert('commerceListings', { productId: ids.productId, channel: 'house', published: true, revision: 1, updatedAt: NOW, snapshot: listing.snapshot });
      return userId;
    });
    const trade = t.withIdentity({ subject: `${userId}|s` });
    expect(await trade.query(api.dlvEstimates.productProfile, { ...args, channel: 'trade' })).toEqual({ piecesPerPack: 1, minimumPacks: 2, incrementPacks: 2, requiresProjectQuote: true });
    await t.run(ctx => ctx.db.patch(ids.listingId, { published: false }));
    expect(await t.query(api.dlvEstimates.productProfile, args)).toBeNull();
  });
  async function readyProduct() {
    const { t, admin } = await setup();
    await approve(t, admin, 'freshness-default');
    await importPackage(admin, [row('111182')], 'dry_run');
    await importPackage(admin, [row('111182')], 'commit');
    const cv = (await t.run((ctx) => ctx.db.query('catVariants').first()))!;
    return { t, admin, cv, productId: cv.productId };
  }

  it('publishes approved content for planning without making held products purchasable', async () => {
    const { t, admin, cv, productId } = await readyProduct();
    process.env.DELIVERY_PLANNING_ENABLED = 'true';
    const revision = await t.run(async ctx => {
      const product = (await ctx.db.get(productId))!;
      await ctx.db.patch(productId, { zuoStaging: { sku: cv.supplierSku, pack: cv.piecesPerPack, unitsPerSellUnit: cv.piecesPerPack, runId: 'planning-fixture', manifestSha256: 'a'.repeat(64), payload: 'fixture', sourceEvidence: '{}', excluded: false, exclusionReasons: [], holdReasons: [], status: 'staged_not_orderable' } });
      await ctx.db.patch(cv._id, { holds: ['MANUAL', 'MEDIA_RIGHTS', 'STOCK_UNVERIFIED', 'COST_MISSING'] });
      const storageId = await ctx.storage.store(new Blob(['fixture-image']));
      await ctx.db.insert('catMediaAssets', { productId, variantId: cv._id, role: 'hero', storageId, derivatives: [], contentHash: 'fixture', mime: 'image/jpeg', width: 1200, height: 1200, bytes: 13, sourceUrl: 'https://example.com/photo.jpg', rights: { basis: 'supplier source; website review pending', attributionRequired: false, privateOriginal: false }, altText: 'Oak dining chair pair', verifiedAgainst: { sku: cv.supplierSku, pack: cv.packId }, status: 'verified', createdAt: NOW });
      return product.revision;
    });
    const input = { productId, expectedRevision: revision, variantIds: [cv._id], websiteMediaEvidence: 'Fixture written supplier website image authorization', reason: 'Review exact product and image for planning only' };
    await expect(t.mutation(api.catPublication.publishPlanning, input)).rejects.toThrow();
    await expect(admin.mutation(api.catPublication.publishPlanning, { ...input, expectedRevision: revision + 1 })).rejects.toThrow();
    expect(await admin.mutation(api.catPublication.publishPlanning, input)).toMatchObject({ payable: false, publishedVariants: 1 });
    const listing = (await t.run(ctx => ctx.db.query('commerceListings').first()))!;
    expect(listing.planningOnly).toBe(true);
    expect(listing.fulfillment).toEqual([]);
    const detail = await t.run(ctx => retailDetail(ctx, productId));
    expect(detail).toMatchObject({ inStock: false, fulfillmentProvider: 'zuo' });
    expect(detail?.variants[0].inStock).toBe(false);
    const oldCost = (await t.run(ctx => ctx.db.get(cv.currentCostRevisionId!)))!;
    await t.run(ctx => ctx.db.patch(cv.currentCostRevisionId!, { mapApplicability: 'applies', mapUnitBasis: 'pack', mapMinor: 99999999 }));
    expect(await t.run(ctx => retailDetail(ctx, productId))).toBeNull();
    await t.run(ctx => ctx.db.patch(cv.currentCostRevisionId!, { mapApplicability: oldCost.mapApplicability, mapUnitBasis: oldCost.mapUnitBasis, mapMinor: oldCost.mapMinor }));

    expect((await t.run(ctx => ctx.db.get(cv._id)))?.holds).toContain('STOCK_UNVERIFIED');
    for (const purpose of ['purchase', 'estimate', 'link'] as const) await expect(t.run(ctx => assertSellable(ctx, cv._id, purpose))).rejects.toThrow(/Planning-only/);
    await t.run(async ctx => { const asset = (await ctx.db.query('catMediaAssets').first())!; await ctx.db.patch(asset._id, { status: 'rejected' }); });
    expect(await t.run(ctx => retailDetail(ctx, productId))).toBeNull();
  });

  it('rechecks live economics without a background hold refresh and never substitutes a candidate price', async () => {
    const { t, cv } = await readyProduct();
    await t.run(async ctx => {
      await ctx.db.patch(cv.currentCostRevisionId!, { dutiesConfirmedZero: true, inboundConfirmedZero: true, feesConfirmedZero: true });
      await ctx.db.patch(cv._id, { holds: [], referralEligible: true });
    });
    await expect(t.run(ctx => assertSellable(ctx, cv._id, 'purchase', NOW))).resolves.toBeTruthy();
    const cost = (await t.run(ctx => ctx.db.get(cv.currentCostRevisionId!)))!;
    await t.run(ctx => ctx.db.patch(cost._id, { wholesaleMinor: 30000, wholesalePrecise: '300', mapMinor: 80000 }));
    for (const purpose of ['publish', 'purchase', 'link', 'estimate'] as const)
      await expect(t.run(ctx => assertSellable(ctx, cv._id, purpose, NOW))).rejects.toThrow(/does not fund/);
    expect((await t.run(ctx => ctx.db.get(cv._id)))?.holds).toEqual([]);
    await t.run(ctx => ctx.db.patch(cost._id, { wholesaleMinor: cost.wholesaleMinor, wholesalePrecise: cost.wholesalePrecise, mapMinor: cost.mapMinor }));
    await t.run(ctx => ctx.db.patch(cv.retailPriceRevisionId!, { status: 'candidate' }));
    const preview = await t.run(async ctx => computeScenarios(ctx, (await ctx.db.get(cv._id))!));
    expect(preview.retailApproved).toBe(false);
    expect(preview.referralQualified).toBe(false);
    expect(preview.retailMinor).toBe(preview.minimumRetailMinor);
    await expect(t.run(ctx => assertSellable(ctx, cv._id, 'publish', NOW))).rejects.toThrow(/No current approved/);
  });

  it('rejects foreign, future, malformed and inconsistent costs even after holds are cleared', async () => {
    const { t, cv } = await readyProduct();
    await t.run(async ctx => {
      await ctx.db.patch(cv.currentCostRevisionId!, { dutiesConfirmedZero: true, inboundConfirmedZero: true, feesConfirmedZero: true });
      await ctx.db.patch(cv._id, { holds: [], referralEligible: true });
    });
    const cost = (await t.run(ctx => ctx.db.get(cv.currentCostRevisionId!)))!;
    const other = await t.run(async ctx => {
      const { _id: _id, _creationTime: _time, ...copy } = cv;
      void _id; void _time;
      return ctx.db.insert('catVariants', { ...copy, supplierSku: 'OTHER' });
    });
    for (const change of [{ variantId: other }, { effectiveFrom: NOW + 1 }, { supplierFeesMinor: -1 },
      { wholesaleUnitBasis: 'selling_unit' as const }, { wholesaleMinor: 1.5 }, { wholesalePrecise: '1' }, { wholesalePrecise: '-115' }, { mapMinor: -1 }]) {
      await t.run(ctx => ctx.db.patch(cost._id, change));
      await expect(t.run(ctx => assertSellable(ctx, cv._id, 'purchase', NOW))).rejects.toSatisfy(e => isCommerceError(e, 'COST_REVIEW_REQUIRED'));
      const { _id, _creationTime, ...original } = cost; void _id; void _creationTime;
      await t.run(ctx => ctx.db.replace(cost._id, original));
    }
    await t.run(ctx => ctx.db.patch(cv._id, { cohort: 'not-approved' }));
    await expect(t.run(ctx => assertSellable(ctx, cv._id, 'purchase', NOW))).rejects.toThrow(/cohort/);
  });

  it('keeps a foreign channel price intact and records documented margin exception authority', async () => {
    const { t, admin, cv } = await readyProduct();
    await t.run(ctx => ctx.db.patch(cv.currentCostRevisionId!, { dutiesConfirmedZero: true, inboundConfirmedZero: true, feesConfirmedZero: true }));
    await t.run(ctx => ctx.db.patch(cv._id, { retailPriceRevisionId: cv.tradePriceRevisionId }));
    await expect(admin.mutation(api.catPricing.approvePrice, { variantId: cv._id, expectedReviewHash: (await admin.query(api.catPricing.review, { variantId: cv._id })).reviewHash, channel: 'retail', packPriceMinor: 99999, reason: 'Attempt to replace mismatched pointer' })).rejects.toThrow(/does not belong/);
    expect((await t.run(ctx => ctx.db.get(cv.tradePriceRevisionId!)))?.status).toBe('approved');
    await t.run(ctx => ctx.db.patch(cv._id, { retailPriceRevisionId: cv.retailPriceRevisionId }));
    await expect(admin.mutation(api.catPricing.assignPolicy, { variantId: cv._id, expectedReviewHash: (await admin.query(api.catPricing.review, { variantId: cv._id })).reviewHash, policyKey: 'zuo-legacy-18', reason: 'Document required' })).rejects.toThrow(/document/);
    await admin.mutation(api.catPricing.assignPolicy, { variantId: cv._id, expectedReviewHash: (await admin.query(api.catPricing.review, { variantId: cv._id })).reviewHash, policyKey: 'zuo-legacy-18', documentRef: 'fixture:approved-exception', reason: 'Synthetic documented exception' });
    expect((await t.run(ctx => ctx.db.get(cv._id)))?.marginPolicyDocumentRef).toBe('fixture:approved-exception');
    await t.run(ctx => ctx.db.patch(cv._id, { marginPolicyDocumentRef: undefined }));
    await expect(t.run(async ctx => computeScenarios(ctx, (await ctx.db.get(cv._id))!))).rejects.toThrow(/approval document/);
  });

  it('withdraws an unfunded referral offer when the approved commission schedule rises', async () => {
    const { t, cv } = await readyProduct();
    await t.run(async ctx => {
      await ctx.db.patch(cv.currentCostRevisionId!, { dutiesConfirmedZero: true, inboundConfirmedZero: true, feesConfirmedZero: true });
      await ctx.db.patch(cv._id, { holds: [], referralEligible: true });
    });
    await expect(t.run(ctx => assertSellable(ctx, cv._id, 'link', NOW))).resolves.toBeTruthy();
    await t.run(async ctx => {
      const config = (await ctx.db.query('sysConfig').withIndex('by_kind_key_version', q => q.eq('kind', 'commissionSchedule').eq('key', 'commission-schedule')).first())!;
      const value = config.value as { tiers: { rates: { furniture: number } }[] };
      value.tiers.at(-1)!.rates.furniture = 2000;
      await ctx.db.patch(config._id, { value });
    });
    await expect(t.run(ctx => assertSellable(ctx, cv._id, 'link', NOW))).rejects.toThrow(/does not fund/);
    expect((await t.run(ctx => ctx.db.get(cv._id)))?.referralEligible).toBe(true); // Read checks cannot rewrite earned terms or admin records.
  });

  it('qualifies trade independently of unavailable retail commission configuration', async () => {
    const { t, cv } = await readyProduct();
    await t.run(async ctx => {
      await ctx.db.patch(cv.currentCostRevisionId!, { dutiesConfirmedZero: true, inboundConfirmedZero: true, feesConfirmedZero: true });
      await ctx.db.patch(cv._id, { holds: [], referralEligible: true });
      const configs = await ctx.db.query('sysConfig').withIndex('by_kind_key_version', q => q.eq('kind', 'commissionSchedule')).collect();
      for (const config of configs) await ctx.db.patch(config._id, { status: 'retired' });
    });
    await expect(t.run(ctx => assertSellable(ctx, cv._id, 'purchase', NOW, 'trade'))).resolves.toBeTruthy();
    await expect(t.run(ctx => assertSellable(ctx, cv._id, 'link', NOW))).rejects.toThrow(/no approved version/);
  });

  it('keeps unfunded commission promises blocked across repeated recomputation', async () => {
    const { t, cv } = await readyProduct();
    await t.run(async ctx => {
      await ctx.db.patch(cv.currentCostRevisionId!, { dutiesConfirmedZero: true, inboundConfirmedZero: true, feesConfirmedZero: true });
      await ctx.db.patch(cv._id, { holds: [], referralEligible: true });
      await ctx.db.patch(cv.retailPriceRevisionId!, { packPriceMinor: 44000 });
    });
    for (let attempt = 0; attempt < 3; attempt++) {
      await t.run(ctx => recordScenarios(ctx, cv._id, 'fixture'));
      expect(await t.run(ctx => ctx.db.get(cv._id))).toMatchObject({ referralEligible: true,
        holds: expect.arrayContaining(['COMMISSION_UNQUALIFIED', 'MARGIN_BELOW_POLICY']) });
      await expect(t.run(ctx => assertSellable(ctx, cv._id, 'purchase', NOW))).rejects.toThrow();
    }
  });

  it('keeps funded trade purchasable after retail approval expires, without bypassing other holds', async () => {
    const { t, cv } = await readyProduct();
    await t.run(async ctx => {
      await ctx.db.patch(cv.currentCostRevisionId!, { dutiesConfirmedZero: true, inboundConfirmedZero: true, feesConfirmedZero: true });
      await ctx.db.patch(cv._id, { holds: [], referralEligible: true });
      await ctx.db.patch(cv.retailPriceRevisionId!, { effectiveTo: NOW });
    });
    await t.run(ctx => recordScenarios(ctx, cv._id, 'fixture'));
    await expect(t.run(ctx => assertSellable(ctx, cv._id, 'purchase', NOW, 'trade'))).resolves.toBeTruthy();
    await expect(t.run(ctx => assertSellable(ctx, cv._id, 'purchase', NOW, 'retail'))).rejects.toThrow();
    await t.run(ctx => ctx.db.patch(cv._id, { holds: ['MANUAL'] }));
    await expect(t.run(ctx => assertSellable(ctx, cv._id, 'purchase', NOW, 'trade'))).rejects.toThrow(/MANUAL/);
  });

  it('fails strict referral qualification without recording success when approval or costs are invalid', async () => {
    const { t, admin, cv } = await readyProduct();
    await t.run(async ctx => {
      await ctx.db.patch(cv.currentCostRevisionId!, { dutiesConfirmedZero: true, inboundConfirmedZero: true, feesConfirmedZero: true });
      await ctx.db.patch(cv._id, { holds: [], referralEligible: false });
      await ctx.db.patch(cv.retailPriceRevisionId!, { effectiveTo: NOW });
    });
    await expect(t.run(ctx => recordScenarios(ctx, cv._id, 'fixture', { requireReferralQualification: true }))).rejects.toThrow(/does not fund/);
    expect(await t.run(ctx => ctx.db.query('catScenarioResults').collect())).toHaveLength(0);
    await t.run(async ctx => {
      await ctx.db.patch(cv.retailPriceRevisionId!, { effectiveTo: undefined });
      await ctx.db.patch(cv.currentCostRevisionId!, { feesConfirmedZero: false });
    });
    await expect(admin.mutation(api.prgLinks.setReferralEligibility, { variantId: cv._id, expectedReviewHash: (await admin.query(api.catPricing.review, { variantId: cv._id })).reviewHash, eligible: true, reason: 'Cannot activate unknown expenses' })).rejects.toThrow();
    expect((await t.run(ctx => ctx.db.get(cv._id)))?.referralEligible).toBe(false);
    expect(await t.run(ctx => ctx.db.query('catScenarioResults').collect())).toHaveLength(0);
    expect((await t.run(ctx => ctx.db.query('sysAuditEvents').collect())).filter(e => e.action === 'referral.enable')).toHaveLength(0);
  });

  it('funds explicitly non-referral retail offers without silently qualifying them for commissions', async () => {
    const { t, admin, cv, productId } = await readyProduct();
    await t.run(async ctx => {
      await ctx.db.patch(cv.currentCostRevisionId!, { dutiesConfirmedZero: true, inboundConfirmedZero: true, feesConfirmedZero: true });
      await ctx.db.patch(cv._id, { holds: [], referralEligible: true });
      await ctx.db.patch(cv.retailPriceRevisionId!, { packPriceMinor: 44000 });
    });
    await expect(t.run(ctx => assertSellable(ctx, cv._id, 'purchase', NOW))).rejects.toThrow(/does not fund/);
    await admin.mutation(api.prgLinks.setReferralEligibility, { variantId: cv._id, expectedReviewHash: (await admin.query(api.catPricing.review, { variantId: cv._id })).reviewHash, eligible: false, reason: 'Offer as explicitly non-referral merchandise' });
    await expect(t.run(ctx => assertSellable(ctx, cv._id, 'purchase', NOW))).resolves.toBeTruthy();
    await expect(t.run(ctx => assertSellable(ctx, cv._id, 'link', NOW))).rejects.toSatisfy(e => isCommerceError(e, 'REFERRAL_INELIGIBLE'));
    expect((await admin.query(api.catPublication.status, { productId })).gates.economics_review).toEqual([]);
    await admin.mutation(api.catPricing.approvePrice, { variantId: cv._id, expectedReviewHash: (await admin.query(api.catPricing.review, { variantId: cv._id })).reviewHash, channel: 'retail', packPriceMinor: 44000, reason: 'Direct sale price funds approved margin' });
    await expect(admin.mutation(api.prgLinks.setReferralEligibility, { variantId: cv._id, expectedReviewHash: (await admin.query(api.catPricing.review, { variantId: cv._id })).reviewHash, eligible: true, reason: 'Attempt unfunded commission eligibility' })).rejects.toThrow(/does not fund/);
    await admin.mutation(api.catPricing.approvePrice, { variantId: cv._id, expectedReviewHash: (await admin.query(api.catPricing.review, { variantId: cv._id })).reviewHash, channel: 'retail', packPriceMinor: 50000, reason: 'New price funds commission qualification' });
    await admin.mutation(api.prgLinks.setReferralEligibility, { variantId: cv._id, expectedReviewHash: (await admin.query(api.catPricing.review, { variantId: cv._id })).reviewHash, eligible: true, reason: 'Current price supports the full advertised schedule' });
    await expect(t.run(ctx => assertSellable(ctx, cv._id, 'link', NOW))).resolves.toBeTruthy();
  });

  it('verifies canonical identity without publishing or resolving unrelated holds, and rejects conflicting mappings', async () => {
    const { t, admin, cv, productId } = await readyProduct();
    await t.run(async ctx => {
      const product = (await ctx.db.get(productId))!;
      await ctx.db.patch(productId, { draft: { ...product.draft, variants: product.draft.variants.map(v => ({ ...v, id: cv._id, sku: cv.supplierSku })) },
        zuoStaging: { sku: cv.supplierSku, pack: cv.piecesPerPack, unitsPerSellUnit: cv.piecesPerPack,
          runId: 'identity-fixture', manifestSha256: 'a'.repeat(64), payload: 'fixture', sourceEvidence: '{}',
          excluded: false, exclusionReasons: [], holdReasons: [], status: 'staged_not_orderable' } });
      await ctx.db.patch(cv._id, { holds: ['MAPPING_MISSING', 'MANUAL', 'COST_MISSING'] });
    });
    const args = { productId, variantIds: [cv._id] };
    const before = await t.run(async ctx => ({ variant: await ctx.db.get(cv._id), events: await ctx.db.query('sysAuditEvents').collect() }));
    const preview = await t.mutation(internal.catPublication.reconcileStagedIdentity, args);
    expect(preview).toMatchObject({ verifiedVariants: 1, mappingsToCreate: 1 });
    expect(await t.run(ctx => ctx.db.query('catRetailMappings').collect())).toHaveLength(0);
    expect(await t.run(ctx => ctx.db.get(cv._id))).toEqual(before.variant);
    expect(await t.run(ctx => ctx.db.query('sysAuditEvents').collect())).toEqual(before.events);
    await expect(t.mutation(internal.catPublication.reconcileStagedIdentity, { ...args, commit: true })).rejects.toThrow(/revision/);
    await expect(t.mutation(internal.catPublication.reconcileStagedIdentity, { ...args, commit: true, expectedRevision: preview.productRevision + 1 })).rejects.toThrow(/revision/);
    await expect(t.mutation(api.catPublication.verifyCanonicalIdentity, args)).rejects.toThrow();
    await expect(admin.mutation(api.catPublication.verifyCanonicalIdentity, { ...args, variantIds: [cv._id, cv._id] })).rejects.toThrow(/distinct/);
    await expect(t.mutation(internal.catPublication.reconcileStagedIdentity, { ...args, commit: true, expectedRevision: preview.productRevision })).resolves.toMatchObject({ verifiedVariants: 1, mappingsToCreate: 1 });
    await expect(admin.mutation(api.catPublication.verifyCanonicalIdentity, args)).resolves.toEqual({ verifiedVariants: 1 });
    await t.mutation(internal.catPublication.reconcileStagedIdentity, { ...args, commit: true, expectedRevision: preview.productRevision });
    const maps = await t.run(ctx => ctx.db.query('catRetailMappings').collect());
    expect(maps).toHaveLength(1);
    expect(maps[0]).toMatchObject({ holmProductId: productId, retailProductId: productId, holmVariantId: cv._id, retailVariantId: cv._id });
    expect((await t.run(ctx => ctx.db.get(cv._id)))?.holds).toEqual(['MANUAL', 'COST_MISSING']);
    expect(await t.run(ctx => ctx.db.query('commerceListings').collect())).toHaveLength(0);
    await t.run(async ctx => {
      await ctx.db.patch(maps[0]._id, { retailVariantId: 'conflicting-variant' });
      await ctx.db.patch(cv._id, { holds: ['MAPPING_MISSING', 'MANUAL'] });
    });
    await expect(t.mutation(internal.catPublication.reconcileStagedIdentity, args)).rejects.toThrow(/conflict/);
    await expect(admin.mutation(api.catPublication.verifyCanonicalIdentity, args)).rejects.toThrow(/conflict/);
    expect((await t.run(ctx => ctx.db.get(cv._id)))?.holds).toContain('MAPPING_MISSING');
    await t.run(ctx => ctx.db.patch(cv._id, { piecesPerPack: cv.piecesPerPack + 1 }));
    await expect(admin.mutation(api.catPublication.verifyCanonicalIdentity, args)).rejects.toThrow(/must match/);
  });

  it('releases product and variant manual review atomically only after current readiness passes', async () => {
    const { t, admin, cv, productId } = await readyProduct();
    const metaId = await t.run(async ctx => {
      const meta = (await ctx.db.query('catProductMeta').first())!;
      await ctx.db.patch(productId, { zuoStaging: { sku: cv.supplierSku, pack: cv.piecesPerPack,
        unitsPerSellUnit: cv.piecesPerPack, runId: 'review-fixture', manifestSha256: 'a'.repeat(64),
        payload: 'fixture', sourceEvidence: '{}', excluded: false, exclusionReasons: [], holdReasons: [], status: 'staged_not_orderable' } });
      await ctx.db.patch(meta._id, { holds: ['MANUAL'] });
      await ctx.db.patch(cv._id, { holds: ['MANUAL'], referralEligible: true });
      return meta._id;
    });
    const input = { productId, variantIds: [cv._id], reason: 'Reviewed current source records and product qualification.' };
    await expect(t.query(api.catPublication.reviewQueue, { paginationOpts: { cursor: null, numItems: 25 } })).rejects.toThrow();
    const queue = await admin.query(api.catPublication.reviewQueue, { paginationOpts: { cursor: null, numItems: 25 } });
    expect(queue.page[0]).toMatchObject({ productId, included: true, stage: 'imported_draft' });
    process.env.DELIVERY_ADMIN_ROLES = JSON.stringify({ [ADMIN]: ['approver'] });
    expect((await admin.query(api.catPublication.reviewQueue, { paginationOpts: { cursor: null, numItems: 25 } })).page).toHaveLength(1);
    expect((await admin.query(api.catPublication.status, { productId })).stage).toBe('imported_draft');
    process.env.DELIVERY_ADMIN_ROLES = JSON.stringify({ [ADMIN]: ['operations'] });
    await expect(admin.query(api.catPublication.reviewQueue, { paginationOpts: { cursor: null, numItems: 25 } })).rejects.toThrow();
    await expect(admin.query(api.catPublication.status, { productId })).rejects.toThrow();
    delete process.env.DELIVERY_ADMIN_ROLES;

    await expect(admin.query(api.catPublication.reviewQueue, { paginationOpts: { cursor: null, numItems: 26 } })).rejects.toThrow();
    await expect(t.mutation(api.catPublication.releaseManualReview, input)).rejects.toThrow();
    await expect(admin.mutation(api.catPublication.releaseManualReview, input)).rejects.toThrow();
    expect((await t.run(ctx => ctx.db.get(metaId)))?.holds).toEqual(['MANUAL']);
    expect((await t.run(ctx => ctx.db.get(cv._id)))?.holds).toEqual(['MANUAL']);
    await t.run(async ctx => {
      const storageId = await ctx.storage.store(new Blob(['image']));
      const derivative = await ctx.storage.store(new Blob(['web image'], { type: 'image/webp' }));
      await ctx.db.insert('catMediaAssets', { productId, variantId: cv._id, role: 'hero', storageId,
        derivatives: [{ width: 1200, format: 'webp', storageId: derivative }], contentHash: 'review-fixture',
        mime: 'image/jpeg', width: 1200, height: 1200, bytes: 5, sourceUrl: 'https://www.zuomod.com/fixture.jpg',
        rights: { basis: 'fixture media permission', attributionRequired: false, privateOriginal: true },
        altText: 'Oak dining chair supplier photograph', verifiedAgainst: { sku: cv.supplierSku, pack: cv.packId }, status: 'verified', createdAt: NOW });
      await ctx.db.patch(cv.currentCostRevisionId!, { verifiedAt: NOW - 3600000, dutiesConfirmedZero: true, inboundConfirmedZero: true, feesConfirmedZero: true });
    });
    await expect(admin.mutation(api.catPublication.releaseManualReview, { ...input, variantIds: [] })).rejects.toThrow(/distinct/);
    await expect(admin.mutation(api.catPublication.releaseManualReview, { ...input, variantIds: [cv._id, cv._id] })).rejects.toThrow(/distinct/);
    await t.run(ctx => ctx.db.patch(cv.retailPriceRevisionId!, { effectiveTo: NOW - 1 }));
    await expect(admin.mutation(api.catPublication.releaseManualReview, input)).rejects.toThrow(/current approved retail/);
    expect((await t.run(ctx => ctx.db.get(metaId)))?.holds).toEqual(['MANUAL']);
    await t.run(ctx => ctx.db.patch(cv.retailPriceRevisionId!, { effectiveTo: undefined }));
    const result = await admin.mutation(api.catPublication.releaseManualReview, input);
    expect(result).toMatchObject({ reviewedVariants: 1, stage: 'imported_draft' });
    expect((await t.run(ctx => ctx.db.get(metaId)))?.holds).toEqual([]);
    expect((await t.run(ctx => ctx.db.get(cv._id)))?.holds).toEqual([]);
    expect(await t.run(ctx => ctx.db.query('commerceListings').collect())).toHaveLength(0);
    expect((await t.run(ctx => ctx.db.query('sysAuditEvents').collect())).some(e => e.action === 'publication.manual_review')).toBe(true);
    await t.run(async ctx => {
      const product = (await ctx.db.get(productId))!;
      await ctx.db.patch(productId, { zuoStaging: { ...product.zuoStaging!, excluded: true } });
    });
    await expect(admin.mutation(api.catPublication.releaseManualReview, input)).rejects.toThrow(/included/);
    await t.run(async ctx => {
      const product = (await ctx.db.get(productId))!;
      await ctx.db.patch(productId, { zuoStaging: { ...product.zuoStaging!, excluded: false } });
    });
    await t.run(ctx => ctx.db.patch(cv._id, { availability: 'discontinued', holds: ['MANUAL'] }));
    await expect(admin.mutation(api.catPublication.releaseManualReview, input)).rejects.toThrow(/belong/);
    expect((await t.run(ctx => ctx.db.get(cv._id)))?.holds).toEqual(['MANUAL']);
  });

  it('exports staged images and complete expenses without disguising unknown economics', async () => {
    const { t, admin, cv, productId } = await readyProduct();
    const args = { paginationOpts: { cursor: null, numItems: 20 } };
    await expect(t.query(api.dlvAdmin.records, args)).rejects.toThrow();
    await t.run(async ctx => {
      const product = (await ctx.db.get(productId))!;
      await ctx.db.patch(productId, { draft: { ...product.draft, images: ['https://www.zuomod.com/fixture-source.jpg'] } });
    });
    const blocked = (await admin.query(api.dlvAdmin.records, args)).page[0];
    expect(blocked).toMatchObject({
      recordVersion: 2, imageSource: 'staged_source', images: ['https://www.zuomod.com/fixture-source.jpg'], publishedImages: [],
      publication: { published: false }, marginPolicyVersion: 1,
      expensesPerPack: { duties: { amountMinor: null, confirmedZero: false, resolvedMinor: null, state: 'unknown' } },
      economics: { status: 'review_required' }, commission: { bps: 1800 },
    });
    await t.run(ctx => ctx.db.patch(cv.currentCostRevisionId!, { dutiesConfirmedZero: true, inboundConfirmedZero: true, feesConfirmedZero: true }));
    const complete = (await admin.query(api.dlvAdmin.records, args)).page[0];
    expect(complete.expensesPerPack.duties).toMatchObject({ resolvedMinor: 0, state: 'confirmed_zero' });
    expect(complete.economics.status).toBe('computed');
    if (complete.economics.status === 'computed') {
      expect(complete.economics.result.scenarios.find(s => s.name === 'trade_approved')).toMatchObject({ priceMinor: 41226, passes: true });
      expect(complete.economics.result.scenarios.find(s => s.name === 'retail_max_commission')?.contributionBps).toBeTypeOf('number');
    }
    expect(complete.publication.published).toBe(false);
    expect((await t.run(ctx => ctx.db.get(cv._id)))?.holds).toEqual(cv.holds); // Export is read-only.
  });

  it('repairs cached pricing holds, uses actual trade prices and never enables an unfunded referral', async () => {
    const { t, admin, cv, productId } = await readyProduct();
    await t.run(ctx => ctx.db.patch(cv.currentCostRevisionId!, { dutiesConfirmedZero: true, inboundConfirmedZero: true, feesConfirmedZero: true }));
    await t.run(ctx => recordScenarios(ctx, cv._id, 'fixture'));
    const start = await t.run(async ctx => computeScenarios(ctx, (await ctx.db.get(cv._id))!));
    expect(start.scenarios.find(x => x.name === 'trade_approved')?.priceMinor).toBe(41226);
    expect(start.belowTradeMinimum).toBe(false); // 10% trade still funds its own costs without a retail commission.
    await t.run(ctx => ctx.db.patch(cv.retailPriceRevisionId!, { packPriceMinor: 10000 }));
    const scenarioId = await t.run(ctx => recordScenarios(ctx, cv._id, 'fixture'));
    await t.run(async ctx => {
      const current = (await ctx.db.get(cv._id))!;
      await ctx.db.patch(cv._id, { holds: current.holds.filter(h => h !== 'MARGIN_BELOW_POLICY' && h !== 'COMMISSION_UNQUALIFIED'), referralEligible: true });
    });
    expect(await t.run(ctx => recordScenarios(ctx, cv._id, 'fixture'))).toBe(scenarioId);
    expect(await t.run(ctx => ctx.db.get(cv._id))).toMatchObject({ referralEligible: true, holds: expect.arrayContaining(['MARGIN_BELOW_POLICY', 'COMMISSION_UNQUALIFIED']) });
    await expect(admin.mutation(api.prgLinks.setReferralEligibility, { variantId: cv._id, expectedReviewHash: (await admin.query(api.catPricing.review, { variantId: cv._id })).reviewHash, eligible: true, reason: 'Attempt to override qualification' })).rejects.toThrow();
    await admin.mutation(api.catPricing.approvePrice, { variantId: cv._id, expectedReviewHash: (await admin.query(api.catPricing.review, { variantId: cv._id })).reviewHash, channel: 'trade', packPriceMinor: 42000, reason: 'Trade price reviewed' });
    expect((await t.run(ctx => ctx.db.get(cv._id)))?.holds).toContain('MARGIN_BELOW_POLICY');
    const simulation = await t.run(async ctx => computeScenarios(ctx, (await ctx.db.get(cv._id))!));
    const { records } = await admin.query(api.sysConfig.list, { status: 'approved' });
    for (const key of ['zuo-approved-5', 'rounding-pack-up-cents']) {
      const current = records.find(r => r.key === key)!;
      const id = await admin.mutation(api.sysConfig.propose, { kind: current.kind as 'marginPolicy' | 'roundingPolicy', key, value: current.value, note: 'Fixture new policy version with unchanged commercial terms' });
      await admin.mutation(api.sysConfig.approve, { id });
    }
    const priceId = await admin.mutation(api.catPricing.approvePrice, { variantId: cv._id, expectedReviewHash: (await admin.query(api.catPricing.review, { variantId: cv._id })).reviewHash, channel: 'retail', packPriceMinor: simulation.minimumRetailMinor, reason: 'Retail funds full schedule' });
    expect(await t.run(ctx => ctx.db.get(priceId))).toMatchObject({ marginPolicyVersion: 2, roundingPolicyVersion: 2 });
    await admin.mutation(api.prgLinks.setReferralEligibility, { variantId: cv._id, expectedReviewHash: (await admin.query(api.catPricing.review, { variantId: cv._id })).reviewHash, eligible: true, reason: 'Fresh qualification supports full schedule' });
    expect((await t.run(ctx => ctx.db.get(cv._id)))?.holds).not.toContain('MARGIN_BELOW_POLICY');
    // A later cost gap cannot reuse an old successful qualification.
    await t.run(ctx => ctx.db.patch(cv.currentCostRevisionId!, { feesConfirmedZero: false }));
    expect(await t.run(ctx => recordScenarios(ctx, cv._id, 'fixture'))).toBeNull();
    expect((await t.run(ctx => ctx.db.get(cv._id)))?.holds).toContain('PRICING_UNVERIFIED');
    const status = await admin.query(api.catPublication.status, { productId });
    expect(status.gates.economics_review.join(' ')).toContain('unknown');
    await expect(admin.mutation(api.prgLinks.setReferralEligibility, { variantId: cv._id, expectedReviewHash: (await admin.query(api.catPricing.review, { variantId: cv._id })).reviewHash, eligible: true, reason: 'Missing expense cannot be overridden' })).rejects.toThrow();
  });

  it('revalidates actual approved trade economics even when stored holds were cleared', async () => {
    const { t, admin, cv, productId } = await readyProduct();
    await t.run(async ctx => {
      await ctx.db.patch(cv.currentCostRevisionId!, { dutiesConfirmedZero: true, inboundConfirmedZero: true, feesConfirmedZero: true });
      await ctx.db.patch(cv.tradePriceRevisionId!, { packPriceMinor: 1000 });
      await ctx.db.patch(cv._id, { holds: [], referralEligible: true });
    });
    const status = await admin.query(api.catPublication.status, { productId });
    expect(status.gates.economics_review).toContain('111182/1: trade price is below the current minimum');
    await t.run(ctx => recordScenarios(ctx, cv._id, 'fixture'));
    expect((await t.run(ctx => ctx.db.get(cv._id)))?.holds).toContain('MARGIN_BELOW_POLICY');
  });

  it('refuses publish and purchase while holds or stale evidence exist, through any path', async () => {
    const { t, admin, cv, productId } = await readyProduct();
    // Media is unverified and the cost was never verified for MAP: both hold.
    await expect(t.run((ctx) => assertSellable(ctx, cv._id, 'purchase'))).rejects.toSatisfy((e) => isCommerceError(e, 'COST_REVIEW_REQUIRED'));
    await expect(admin.mutation(api.catPublication.advance, { productId, to: 'evidence_review' })).resolves.toBeNull();
    await expect(admin.mutation(api.catPublication.advance, { productId, to: 'economics_review' })).rejects.toThrow(/MEDIA_MISSING/);
    process.env.CATALOG_PUBLICATION_V2_ENABLED = 'true';
    await expect(admin.mutation(api.catPublication.publish, { productIds: [productId], channels: ['retail'] })).rejects.toThrow();
    // Stale stock: an observation older than 24h makes it unavailable even with no holds.
    await t.run(async (ctx) => {
      const holds = await ctx.db.query('catHolds').collect();
      for (const h of holds) await ctx.db.patch(h._id, { resolvedAt: NOW });
      await ctx.db.patch(cv._id, { holds: [], referralEligible: true });
    });
    await expect(t.run((ctx) => assertSellable(ctx, cv._id, 'purchase', NOW + 2 * 86_400_000))).rejects.toSatisfy((e) => isCommerceError(e, 'STOCK_UNAVAILABLE'));
    // Removing a hold does not turn unknown expenses into verified zero costs.
    await expect(t.run((ctx) => assertSellable(ctx, cv._id, 'purchase', NOW))).rejects.toThrow(/COST_MISSING/);
    await t.run(ctx => ctx.db.patch(cv.currentCostRevisionId!, { dutiesConfirmedZero: true, inboundConfirmedZero: true, feesConfirmedZero: true }));
    await t.run(ctx => ctx.db.patch(cv.retailPriceRevisionId!, { effectiveFrom: NOW - 1 }));
    await expect(t.run((ctx) => assertSellable(ctx, cv._id, 'purchase', NOW))).resolves.toBeTruthy();
    const price = (await t.run(ctx => ctx.db.get(cv.retailPriceRevisionId!)))!;
    for (const change of [
      { effectiveTo: NOW }, { effectiveFrom: NOW + 1 },
      { channel: 'trade' as const }, { packPriceMinor: 0 },
    ]) {
      await t.run(ctx => ctx.db.patch(price._id, change));
      for (const purpose of ['purchase', 'link', 'estimate'] as const)
        await expect(t.run(ctx => assertSellable(ctx, cv._id, purpose, NOW))).rejects.toThrow(/No current approved retail price/);
      await t.run(ctx => ctx.db.patch(price._id, {
        effectiveFrom: price.effectiveFrom, effectiveTo: price.effectiveTo,
        channel: price.channel, packPriceMinor: price.packPriceMinor,
      }));
    }

  });

  it('publishes only named, ready products atomically and unpublishes without touching orders', async () => {
    const { t, admin, cv, productId } = await readyProduct();
    await t.run(ctx => ctx.db.patch(cv.currentCostRevisionId!, { wholesaleMinor: 11413, wholesalePrecise: '114.125' }));
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob(['img'])));
    const publicImageId = await t.run(ctx => ctx.storage.store(new Blob(['web image'], { type: 'image/webp' })));
    await t.run(async (ctx) => {
      await ctx.db.insert('catMediaAssets', { productId, role: 'hero', storageId, derivatives: [{ width: 1200, format: 'webp', storageId: publicImageId }], contentHash: 'h', mime: 'image/jpeg', width: 1200, height: 1200, bytes: 3, sourceUrl: 'https://www.zuomod.com/x.jpg', rights: { basis: 'dealer media license', attributionRequired: false, privateOriginal: true }, altText: 'Oak dining chair, pair', verifiedAgainst: { sku: cv.supplierSku, pack: cv.packId }, status: 'verified', createdAt: NOW });
      for (const h of await ctx.db.query('catHolds').collect()) await ctx.db.patch(h._id, { resolvedAt: NOW });
      await ctx.db.patch(cv._id, { holds: [], referralEligible: true });
      await ctx.db.patch(cv.currentCostRevisionId!, { verifiedAt: NOW - 3_600_000, dutiesConfirmedZero: true, inboundConfirmedZero: true, feesConfirmedZero: true });
    });
    for (const to of ['evidence_review', 'economics_review', 'content_review', 'ready'] as const) await admin.mutation(api.catPublication.advance, { productId, to });
    await expect(admin.mutation(api.catPublication.publish, { productIds: [productId], channels: ['retail', 'house'] })).rejects.toSatisfy((e) => isCommerceError(e, 'FEATURE_DISABLED'));
    process.env.CATALOG_PUBLICATION_V2_ENABLED = 'true';
    // A valid retail revision cannot make an expired trade destination publishable.
    await t.run(ctx => ctx.db.patch(cv.tradePriceRevisionId!, { effectiveTo: NOW - 1 }));
    await expect(admin.mutation(api.catPublication.publish, { productIds: [productId], channels: ['retail', 'house'] })).rejects.toThrow(/current approved trade/);
    expect(await t.run(ctx => ctx.db.query('commerceListings').collect())).toHaveLength(0);
    await t.run(ctx => ctx.db.patch(cv.tradePriceRevisionId!, { effectiveTo: undefined }));
    const res = await admin.mutation(api.catPublication.publish, { productIds: [productId], channels: ['retail', 'house'] });
    expect(res[0].variants).toBe(1);
    const listings = await t.run((ctx) => ctx.db.query('commerceListings').collect());
    const publicUrl = await t.run(ctx => ctx.storage.getUrl(publicImageId));
    expect(listings.every(l => l.snapshot.images[0] === publicUrl && l.snapshot.variants[0].image === publicUrl)).toBe(true);
    expect(listings.every(l => l.snapshot.imageMedia?.[0].altText === 'Oak dining chair, pair')).toBe(true);
    expect(listings[0].snapshot.imageMedia).toEqual([{ url: publicUrl, altText: 'Oak dining chair, pair', variantIds: [cv._id], renditions: [{ url: publicUrl, width: 1200 }] }]);
    const privateUrl = await t.run(ctx => ctx.storage.getUrl(storageId));
    expect(JSON.stringify(listings.map(l => l.snapshot))).not.toContain(privateUrl);
    expect(listings.every(l => l.fulfillment?.[0].cost === 228.25)).toBe(true);
    expect(listings.map((l) => [l.channel, l.published, l.snapshot.variants[0].price]).sort()).toEqual([
      ['house', true, 41_226],
      ['retail', true, 45_806],
    ]);
    process.env.RETAIL_ZUO_CHECKOUT_ENABLED = 'true';
    const retail = listings.find(l => l.channel === 'retail')!;
    const read = () => t.run(async ctx => {
      const detail = await retailDetail(ctx, productId);
      const row = await ctx.db.query('publicSearch').withIndex('by_source', q => q.eq('sourceKey', `listing:${retail._id}`)).unique();
      const card = row ? await publicSearchCard(ctx, row) : null;
      expect(Boolean(card)).toBe(Boolean(detail));
      if (card) {
        expect(card.price).toBe(detail!.price);
        expect(card.image).toBe(publicUrl);
        expect(card.alt).toBe('Oak dining chair, pair');
        expect(card).not.toHaveProperty('fulfillment');
        expect(card).not.toHaveProperty('cost');
      }
      return detail;
    });
    const page = () => t.query(api.retailLaunch.storefrontPage, { paginationOpts: { cursor: null, numItems: 20 } });
    expect(await read()).toMatchObject({ inStock: true, price: 458.06 });
    expect(await read()).toMatchObject({ imageMedia: retail.snapshot.imageMedia });
    expect(await read()).toMatchObject({variants:[{id:cv._id,quantityRules:{minimum:cv.orderMinimumPacks,increment:cv.orderIncrementPacks,piecesPerPack:cv.piecesPerPack}}]});
    const stalePacking = {...retail,snapshot:{...retail.snapshot,variants:retail.snapshot.variants.map(option=>({...option,minimum:99,increment:99}))}};
    expect(await t.run(ctx=>currentZuoStorefrontListing(ctx,stalePacking,'furniture'))).toMatchObject({variants:[{id:cv._id,quantityRules:{minimum:cv.orderMinimumPacks,increment:cv.orderIncrementPacks,piecesPerPack:cv.piecesPerPack}}]});

    expect((await page()).page).toHaveLength(1);
    const housePage = async () => {
      const page = await t.query(api.holm.catalogPage, { paginationOpts: { cursor: null, numItems: 50 } });
      const resolved = await t.query(api.holm.catalogItems, { productIds: [productId, productId] });
      expect(resolved).toHaveLength(1);
      expect(resolved[0]).toEqual({ productId, item: page.page.find(p => p.id === productId) ?? null });
      return page;
    };
    expect((await housePage()).page).toHaveLength(0);
    process.env.TRADE_CHECKOUT_V2_ENABLED = 'true';
    expect((await housePage()).page).toMatchObject([{ id: productId, checkoutMode: 'v2', variants: [{ id: cv._id, retail: 45806, trade: null }] }]);
    const approvedTradePrice = (await t.run(ctx => ctx.db.get(cv.tradePriceRevisionId!)))!;
    const identity = await t.run(async ctx => {
      const userId = await ctx.db.insert('users', { email: 'catalog-resolution@example.com' });
      const profileId = await ctx.db.insert('holmProfiles', { userId, displayName: 'Studio', tradeStatus: 'approved', createdAt: NOW, updatedAt: NOW });
      return { userId, profileId };
    });
    const partner = t.withIdentity({ subject: `${identity.userId}|s` });
    expect((await partner.query(api.holm.catalogItems, { productIds: [productId] }))[0].item?.variants[0].trade).toBe(approvedTradePrice.packPriceMinor);

    const retailRevision = (await t.run(ctx => ctx.db.get(cv.retailPriceRevisionId!)))!;
    await t.run(ctx => ctx.db.patch(retailRevision._id, { effectiveTo: Date.now() - 1000 }));
    expect((await housePage()).page).toMatchObject([{ id: productId, variants: [{ retail: null, trade: null }] }]);
    expect((await partner.query(api.holm.catalogItems, { productIds: [productId] }))[0].item?.variants).toMatchObject([{ id: cv._id, retail: null, trade: approvedTradePrice.packPriceMinor }]);
    expect((await partner.query(api.holm.catalogPage, { paginationOpts: { cursor: null, numItems: 50 } })).page).toHaveLength(1);
    await expect(t.run(ctx => assertSellable(ctx, cv._id, 'purchase', Date.now(), 'trade'))).resolves.toBeTruthy();
    expect(await read()).toBeNull();
    await t.run(ctx => ctx.db.patch(retailRevision._id, { effectiveTo: retailRevision.effectiveTo }));
    await t.run(ctx => ctx.db.patch(identity.profileId, { tradeStatus: 'pending' }));
    expect((await partner.query(api.holm.catalogItems, { productIds: [productId] }))[0].item?.variants[0].trade).toBeNull();
    await expect(t.query(api.holm.catalogItems, { productIds: Array(25).fill(productId) })).rejects.toThrow();
    await t.run(ctx => ctx.db.patch(approvedTradePrice._id, { effectiveTo: Date.now() - 1000 }));
    expect((await housePage()).page).toHaveLength(0);
    await t.run(ctx => ctx.db.patch(approvedTradePrice._id, { effectiveTo: approvedTradePrice.effectiveTo }));
    const withStaleSibling = { ...retail, snapshot: { ...retail.snapshot, variants: [
      { ...retail.snapshot.variants[0], id: 'removed-variant', price: 100 }, ...retail.snapshot.variants,
    ], images: [...retail.snapshot.images, 'https://example.com/removed.webp'], imageMedia: [
      ...retail.snapshot.imageMedia!, { url: 'https://example.com/removed.webp', altText: 'Removed variant', variantIds: ['removed-variant'], renditions: [] },
    ] } };
    expect(await t.run(ctx => currentZuoStorefrontListing(ctx, withStaleSibling, 'furniture'))).toMatchObject({ variantCount: 1, price: 458.06 });
    expect(await t.run(ctx => currentZuoStorefrontListing(ctx, withStaleSibling, 'furniture'))).toMatchObject({ images: [publicUrl], imageMedia: retail.snapshot.imageMedia });
    await t.run(ctx => ctx.db.patch(cv._id, { holds: ['MANUAL'] }));
    expect((await housePage()).page).toHaveLength(0);
    expect(await read()).toBeNull();
    expect((await page()).page).toHaveLength(0);
    await t.run(ctx => ctx.db.patch(cv._id, { holds: [] }));
    await t.run(ctx => ctx.db.patch(cv.currentCostRevisionId!, { feesConfirmedZero: false }));
    expect(await read()).toBeNull();
    await t.run(ctx => ctx.db.patch(cv.currentCostRevisionId!, { feesConfirmedZero: true }));
    expect(await t.run(ctx => currentZuoStorefrontListing(ctx, retail, 'furniture', NOW + 2 * 86400000))).toBeNull();
    const originalPrice = (await t.run(ctx => ctx.db.get(cv.retailPriceRevisionId!)))!;
    for (const patch of [{ packPriceMinor: 45807 }, { effectiveFrom: Date.now() + 86400000 }, { effectiveTo: Date.now() - 1000 }]) {
      await t.run(ctx => ctx.db.patch(originalPrice._id, patch));
      expect(await read()).toBeNull();
      await t.run(ctx => ctx.db.patch(originalPrice._id, { packPriceMinor: originalPrice.packPriceMinor, effectiveFrom: originalPrice.effectiveFrom, effectiveTo: originalPrice.effectiveTo }));
    }
    expect(await read()).toMatchObject({ inStock: true, price: 458.06 });
    expect((await t.run(ctx => ctx.db.get(retail._id)))!.snapshot).toEqual(retail.snapshot);
    // A paid order exists; unpublish stops new sales but the order is untouched.
    const orderId = await t.run((ctx) => ctx.db.insert('orders', { customerEmail: 'c@x.com', items: [], subtotal: 1, total: 1, currency: 'usd', status: 'paid', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }));
    await admin.mutation(api.catPublication.unpublish, { productIds: [productId], channels: ['retail'], reason: 'test' });
    const after = await t.run((ctx) => ctx.db.query('commerceListings').collect());
    expect(after.find((l) => l.channel === 'retail')!.published).toBe(false);
    expect(after.find((l) => l.channel === 'house')!.published).toBe(true);
    expect((await t.run((ctx) => ctx.db.get(orderId)))!.status).toBe('paid');
  });

  it('rejects publishing by count and products that are not catalog-reviewed', async () => {
    const { admin } = await setup();
    process.env.CATALOG_PUBLICATION_V2_ENABLED = 'true';
    await expect(admin.mutation(api.catPublication.publish, { productIds: [], channels: ['retail'] })).rejects.toThrow(/named products/);
  });
});

describe('categories and mechanisms (CAT04, PRI03)', () => {
  it('moves lighting to décor going forward without changing earned commission', async () => {
    const { t, admin } = await setup();
    const { productId, commissionId } = await t.run(async (ctx) => {
      const partner = await ctx.db.insert('users', { email: 'p@x.com' });
      const productId = await ctx.db.insert('commerceProducts', { provider: 'ashcroft', sourceKey: 'ashcroft:lamp', draft: { name: 'Halden floor lamp', description: '', category: 'lighting', images: [], referenceImages: [], sourceUrl: '', supplierName: '', supplierContact: '', facts: '', packaging: '', currency: 'USD', usdRate: 1, variants: [], conflicts: [], factsApproved: true, imagesApproved: true, referencePermission: true }, revision: 1, updatedAt: 1 });
      const commissionId = await ctx.db.insert('holmCommissions', { partnerId: partner, source: 'storefront_order', baseCents: 10_000, rateBps: 1000, amountCents: 1_000, tier: 'base', lines: [{ key: `0:${productId}:v`, type: 'furniture', baseCents: 10_000, rateBps: 1000, amountCents: 1_000, capped: false, costKnown: true }], status: 'cleared', clearsAt: 1, createdAt: 1 });
      return { productId, commissionId };
    });
    const preview = await admin.query(api.catCategories.preview, {});
    const row0 = preview.rows.find((r) => r.productId === productId)!;
    expect(row0).toMatchObject({ legacyType: 'decor', current: null, proposed: 'decor', lighting: true, changes: true });
    await admin.mutation(api.catCategories.commit, { productIds: [productId], category: 'decor', reason: 'All lighting is décor (v2 §5)' });
    const meta = await t.run((ctx) => ctx.db.query('catProductMeta').first());
    expect(meta!.commissionCategory).toBe('decor');
    const c = (await t.run((ctx) => ctx.db.get(commissionId)))!;
    expect([c.lines![0].type, c.rateBps, c.amountCents]).toEqual(['furniture', 1000, 1_000]);
  });

  it('refuses Zuo coupons and project stacking on the server, and allows them once documented', async () => {
    const { t, admin } = await setup();
    await importPackage(admin, [row('A')], 'dry_run');
    await importPackage(admin, [row('A')], 'commit');
    const cv = (await t.run((ctx) => ctx.db.query('catVariants').first()))!;
    for (const m of ['coupon', 'project', 'automatic'] as const) await expect(t.run((ctx) => assertLineMechanism(ctx, cv._id as Id<'catVariants'>, m))).rejects.toSatisfy((e) => isCommerceError(e, 'MAP_POLICY_REVIEW'));
    await expect(admin.mutation(api.catPolicies.savePolicy, { supplierCode: 'zuo', kind: 'coupon', summary: 'x', evidenceRefs: [], scope: { all: true }, status: 'documented' })).rejects.toThrow(/evidence/);
    await admin.mutation(api.catPolicies.savePolicy, { supplierCode: 'zuo', kind: 'coupon', summary: 'Coupon allowed per dealer letter', evidenceRefs: ['zuo-letter-2026-11'], scope: { skus: ['A'] }, status: 'documented' });
    await expect(t.run((ctx) => assertLineMechanism(ctx, cv._id, 'coupon'))).resolves.toBeFalsy();
    await expect(t.run((ctx) => assertLineMechanism(ctx, cv._id, 'project'))).rejects.toThrow();
  });

  it('records market reviews and refuses MSRP as a comparison', async () => {
    const { t, admin } = await setup();
    await importPackage(admin, [row('A')], 'dry_run');
    await importPackage(admin, [row('A')], 'commit');
    const cv = (await t.run((ctx) => ctx.db.query('catVariants').first()))!;
    const o = (retailer: string, total: number) => ({ retailer, url: 'https://x', observedAt: NOW, merchandiseMinor: total, inStock: true, deliveryMinor: 0, serviceLevel: 'curbside', totalBeforeTaxMinor: total, zip: '95206', exactMatch: true });
    const r = await admin.mutation(api.catPolicies.recordMarketReview, { variantId: cv._id, ourDeliveredMinor: 60_000, observations: [o('a', 50_000), o('b', 50_000), o('c', 50_000)] });
    expect(r.flag).toBe('above_median_10pct');
    expect(await t.run((ctx) => ctx.db.query('sysReviewItems').collect())).toHaveLength(1);
    await expect(admin.mutation(api.catPolicies.recordMarketReview, { variantId: cv._id, ourDeliveredMinor: 1, observations: [o('MSRP', 1)] })).rejects.toThrow(/MSRP/);
  });
});
