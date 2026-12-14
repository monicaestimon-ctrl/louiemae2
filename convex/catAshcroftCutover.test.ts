// @vitest-environment node
/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';
import { convexTest } from 'convex-test';
import { makeFunctionReference } from 'convex/server';
import type { GenericMutationCtx } from 'convex/server';
import schema from './schema';
import type { DataModel } from './_generated/dataModel';
import { blankCommerceDraft } from '../lib/commerce';
import { CONFIG_SEED } from '../lib/config/seed';
import { ensureAshcroftIdentity } from './catAshcroft';

type Ctx = GenericMutationCtx<DataModel>;

const modules = import.meta.glob(['./**/*.ts', './_generated/*.js']);
const step = makeFunctionReference<'mutation'>('catAshcroftCutover:step');

type Page = {
  apply: boolean;
  continueCursor: string;
  isDone: boolean;
  eligible: number;
  excluded: number;
  failing: number;
  rows: { productId: string; legacyVariantId: string; sku: string; outcome: string; reason: string; blockedOnApproval: boolean }[];
};

async function seedApproved(ctx: Ctx, now: number) {
  const revision = { createdAt: now - 60_000, createdBy: 'fixture', effectiveFrom: now - 60_000, source: 'fixture' };
  for (const seed of CONFIG_SEED) {
    await ctx.db.insert('sysConfig', {
      kind: seed.kind, key: seed.key, version: seed.version, status: 'approved', value: seed.value,
      note: 'Fixture only', decision: seed.decision, approvedAt: now - 60_000, approvedBy: 'fixture', ...revision,
    });
  }
}

async function listing(ctx: Ctx, input: {
  sku: string; name: string; category: string; cost: number; retail: number; provider?: 'ashcroft' | 'zuo'; now: number;
}) {
  const provider = input.provider ?? 'ashcroft';
  const draft = {
    ...blankCommerceDraft(), name: input.name, category: input.category,
    variants: [{ id: 'legacy', name: 'Default Title', sku: input.sku, cost: input.cost, minimum: 1, increment: 1, retail: input.retail, commercial: input.retail }],
  };
  const productId = await ctx.db.insert('commerceProducts', {
    provider, sourceKey: `${provider}:${input.sku}`, draft, revision: 1, updatedAt: input.now,
  });
  await ctx.db.insert('commerceListings', {
    productId, channel: 'retail', published: true, revision: 1, updatedAt: input.now,
    snapshot: {
      name: input.name, description: '', category: input.category, images: [], facts: '',
      variants: [{ id: 'legacy', name: 'Default Title', price: input.retail, minimum: 1, increment: 1 }],
    },
    fulfillment: [{ id: 'legacy', name: input.name, sku: input.sku, cost: input.cost, minimum: 1, increment: 1, retail: input.retail, commercial: input.retail }],
  });
  return productId;
}

async function feed(ctx: Ctx, skus: string[], now: number) {
  await ctx.db.insert('ashcroftInventoryFeeds', {
    source: 'Fixture selling-unit inventory', sha256: 'a'.repeat(64),
    observedAt: now - 1000, validUntil: now + 86_400_000, importedAt: now,
    rows: skus.map((sku) => ({ sku, quantity: 5 })),
  });
}

async function pages(t: { mutation: (ref: typeof step, args: { cursor: string | null; limit: number; apply: boolean }) => Promise<Page> }, apply = false, limit = 10) {
  const rows: Page['rows'] = [];
  let cursor: string | null = null;
  let isDone = false;
  for (let guard = 0; !isDone && guard < 20; guard++) {
    const page = await t.mutation(step, { cursor, limit, apply }) as Page;
    rows.push(...page.rows);
    cursor = page.continueCursor;
    isDone = page.isDone;
  }
  return rows;
}

describe('Ashcroft v2 commission cutover', () => {
  it('dry-runs a funded sofa, then applies once and keeps the same revisions', async () => {
    const t = convexTest(schema, modules);
    const now = Date.now();
    await t.run(async (ctx) => {
      await seedApproved(ctx, now);
      await feed(ctx, ['SOF00303102'], now);
      await listing(ctx, { sku: 'SOF00303102', name: 'Fixture sofa', category: 'Sofas', cost: 100, retail: 200000, now });
    });
    const preview = await pages(t, false);
    expect(preview).toMatchObject([{ sku: 'SOF00303102', outcome: 'eligible', blockedOnApproval: false }]);
    expect(await t.run((ctx) => ctx.db.query('catVariants').collect())).toHaveLength(0);
    const applied = await pages(t, true);
    expect(applied[0]).toMatchObject({ sku: 'SOF00303102', outcome: 'eligible' });
    const first = await t.run(async (ctx) => {
      const cv = (await ctx.db.query('catVariants').unique())!;
      const meta = (await ctx.db.query('catProductMeta').unique())!;
      return { cv, meta, costId: cv.currentCostRevisionId, priceId: cv.retailPriceRevisionId };
    });
    expect(first.cv).toMatchObject({ supplierSku: 'SOF00303102', referralEligible: true, marginPolicyKey: 'ashcroft-standard-20', holds: ['MANUAL'] });
    expect(first.meta.commissionCategory).toBe('furniture');
    expect(await t.run((ctx) => ctx.db.get(first.costId!))).toMatchObject({
      wholesaleUnitBasis: 'selling_unit', wholesalePrecise: '100', dutiesConfirmedZero: true, mapApplicability: 'not_applicable',
    });
    await pages(t, true);
    const second = (await t.run((ctx) => ctx.db.query('catVariants').unique()))!;
    expect(second.currentCostRevisionId).toBe(first.costId);
    expect(second.retailPriceRevisionId).toBe(first.priceId);
    expect(await t.run((ctx) => ctx.db.query('catCostRevisions').collect())).toHaveLength(1);
    expect(await t.run((ctx) => ctx.db.query('catPriceRevisions').collect())).toHaveLength(1);
  });

  it('sets an otherwise funded exclusion to false and does not require stock on a dry-run', async () => {
    const t = convexTest(schema, modules);
    const now = Date.now();
    const productId = await t.run(async (ctx) => listing(ctx, {
      sku: 'SEC02902001', name: 'Osborne sectional', category: 'Sectionals', cost: 500, retail: 500000, now,
    }));
    expect(await pages(t, false)).toMatchObject([{ sku: 'SEC02902001', outcome: 'excluded', blockedOnApproval: false }]);
    expect(await t.run((ctx) => ctx.db.query('catVariants').collect())).toHaveLength(0);
    await t.run(async (ctx) => {
      await seedApproved(ctx, now);
      await feed(ctx, ['SEC02902001'], now);
      const cv = await ensureAshcroftIdentity(ctx, { productId, variantId: 'legacy', sku: 'SEC02902001', name: 'Osborne sectional', minimum: 1, increment: 1 }, 'fixture');
      await ctx.db.patch(cv._id, { referralEligible: true });
    });
    expect(await pages(t, true)).toMatchObject([{ sku: 'SEC02902001', outcome: 'excluded' }]);
    expect((await t.run((ctx) => ctx.db.query('catVariants').unique()))!.referralEligible).toBe(false);
    const disables = await t.run((ctx) => ctx.db.query('sysAuditEvents').collect());
    expect(disables.filter((row) => row.action === 'referral.disable')).toHaveLength(1);
    await pages(t, true);
    expect((await t.run((ctx) => ctx.db.query('sysAuditEvents').collect())).filter((row) => row.action === 'referral.disable')).toHaveLength(1);
  });

  it('does not enable a price under the commission floor and does not revoke an existing true flag', async () => {
    const t = convexTest(schema, modules);
    const now = Date.now();
    const productId = await t.run(async (ctx) => {
      await seedApproved(ctx, now);
      await feed(ctx, ['SOF00408401'], now);
      return listing(ctx, { sku: 'SOF00408401', name: 'Thin sofa', category: 'Sofas', cost: 400, retail: 10000, now });
    });
    await t.run(async (ctx) => {
      const cv = await ensureAshcroftIdentity(ctx, { productId, variantId: 'legacy', sku: 'SOF00408401', name: 'Thin sofa', minimum: 1, increment: 1 }, 'fixture');
      await ctx.db.patch(cv._id, { referralEligible: true });
    });
    const rows = await pages(t, true);
    expect(rows[0].outcome).toBe('failing');
    expect(rows[0].reason).toContain('below');
    expect((await t.run((ctx) => ctx.db.query('catVariants').unique()))!.referralEligible).toBe(true);
  });

  it('records lighting as décor when the published price funds the décor rate', async () => {
    const t = convexTest(schema, modules);
    const now = Date.now();
    await t.run(async (ctx) => {
      await seedApproved(ctx, now);
      await feed(ctx, ['PNL03900501'], now);
      await listing(ctx, { sku: 'PNL03900501', name: 'Fixture table lamp', category: 'Lighting', cost: 39, retail: 29709, now });
    });
    expect(await pages(t, true)).toMatchObject([{ sku: 'PNL03900501', outcome: 'eligible' }]);
    expect((await t.run((ctx) => ctx.db.query('catProductMeta').unique()))!.commissionCategory).toBe('decor');
  });

  it('leaves an unreviewed SKU failing and writes no identity', async () => {
    const t = convexTest(schema, modules);
    const now = Date.now();
    await t.run(async (ctx) => {
      await seedApproved(ctx, now);
      await listing(ctx, { sku: 'ZZZ00000001', name: 'Unreviewed sofa', category: 'Sofas', cost: 100, retail: 200000, now });
    });
    expect(await pages(t, true)).toMatchObject([{ sku: 'ZZZ00000001', outcome: 'failing', reason: 'Outside the December 8 owner review' }]);
    expect(await t.run((ctx) => ctx.db.query('catVariants').collect())).toHaveLength(0);
  });

  it('projects qualification while the December assumptions are still proposed and writes no approved price', async () => {
    const t = convexTest(schema, modules);
    const now = Date.now();
    await t.run(async (ctx) => {
      await seedApproved(ctx, now);
      await feed(ctx, ['SOF00303102'], now);
      await listing(ctx, { sku: 'SOF00303102', name: 'Fixture sofa', category: 'Sofas', cost: 100, retail: 200000, now });
      const rows = await ctx.db.query('sysConfig').withIndex('by_kind_key_version', (q) => q.eq('kind', 'pricingAssumptions').eq('key', 'ashcroft-pricing-assumptions')).take(5);
      for (const row of rows) await ctx.db.patch(row._id, { status: 'proposed' });
    });
    const [row] = await pages(t, true);
    expect(row).toMatchObject({ outcome: 'failing', blockedOnApproval: true });
    expect(row.reason).toContain('Projected to qualify once configs are approved');
    const cv = (await t.run((ctx) => ctx.db.query('catVariants').unique()))!;
    expect(cv.currentCostRevisionId).toBeTruthy();
    expect(cv.retailPriceRevisionId).toBeUndefined();
    expect(cv.referralEligible).not.toBe(true);
  });

  it('skips other suppliers and resumes a one-listing page', async () => {
    const t = convexTest(schema, modules);
    const now = Date.now();
    await t.run(async (ctx) => {
      await seedApproved(ctx, now);
      await feed(ctx, ['SOF00303102', 'PNL03900501'], now);
      await listing(ctx, { sku: 'SOF00303102', name: 'Fixture sofa', category: 'Sofas', cost: 100, retail: 200000, now });
      await listing(ctx, { sku: 'IGNORED', name: 'Other chair', category: 'Chairs', cost: 10, retail: 10000, provider: 'zuo', now });
      await listing(ctx, { sku: 'PNL03900501', name: 'Fixture lamp', category: 'Lighting', cost: 39, retail: 29709, now });
    });
    const first = await t.mutation(step, { cursor: null, limit: 1 }) as Page;
    expect(first.isDone).toBe(false);
    expect(first.rows.map((row) => row.sku)).toEqual(['SOF00303102']);
    const rest: Page['rows'] = [];
    let cursor: string | null = first.continueCursor;
    let isDone = false;
    for (let guard = 0; !isDone && guard < 10; guard++) {
      const page = await t.mutation(step, { cursor, limit: 1 }) as Page;
      rest.push(...page.rows);
      cursor = page.continueCursor;
      isDone = page.isDone;
    }
    expect(rest.map((row) => row.sku)).toEqual(['PNL03900501']);
    expect(isDone).toBe(true);
  });

  it('refuses referral eligibility when the current inventory feed has no quantity', async () => {
    const t = convexTest(schema, modules);
    const now = Date.now();
    await t.run(async (ctx) => {
      await seedApproved(ctx, now);
      await listing(ctx, { sku: 'SOF00303102', name: 'Fixture sofa', category: 'Sofas', cost: 100, retail: 200000, now });
    });
    const [row] = await pages(t, true);
    expect(row.outcome).toBe('failing');
    expect(row.reason).toContain('stock');
    expect((await t.run((ctx) => ctx.db.query('catVariants').unique()))!.referralEligible).not.toBe(true);
  });

  it('recomputes retail listing collection when ensureMeta changes commissionCategory', async () => {
    const t = convexTest(schema, modules);
    const now = Date.now();
    const productId = await t.run(async (ctx) => {
      await seedApproved(ctx, now);
      await feed(ctx, ['SOF00303102'], now);
      const pid = await listing(ctx, { sku: 'SOF00303102', name: 'Fixture sofa', category: 'Sofas', cost: 100, retail: 200000, now });
      const retailListing = (await ctx.db
        .query('commerceListings')
        .withIndex('by_product_channel', (q) => q.eq('productId', pid).eq('channel', 'retail'))
        .unique())!;
      await ctx.db.patch(retailListing._id, { collection: 'decor' });
      await ctx.db.insert('catProductMeta', {
        productId: pid,
        commissionCategory: 'decor',
        navCategory: 'Sofas',
        louieMaeName: 'Fixture sofa',
        slug: 'fixture-sofa',
        slugHistory: [],
        supplierName: 'Ashcroft',
        holds: [],
        stage: 'published',
        createdAt: now,
        updatedAt: now,
      });
      return pid;
    });

    await pages(t, true);

    const updated = await t.run(async (ctx) => ({
      meta: await ctx.db.query('catProductMeta').withIndex('by_product', (q) => q.eq('productId', productId)).unique(),
      retailListing: await ctx.db
        .query('commerceListings')
        .withIndex('by_product_channel', (q) => q.eq('productId', productId).eq('channel', 'retail'))
        .unique(),
    }));
    expect(updated.meta?.commissionCategory).toBe('furniture');
    expect(updated.retailListing?.collection).toBe('furniture');
  });
});
