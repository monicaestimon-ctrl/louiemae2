// @vitest-environment node
/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { blankCommerceDraft, listingSnapshot } from '../lib/commerce';
import { api, internal } from './_generated/api';
import { retailCollectionFor } from './retailCollection';
import {
  PREVIEW_HYDRATION_BUDGET,
  PREVIEW_LEGACY_SCAN_BUDGET,
  type RetailCollectionBackfillCursor,
} from './retailLaunch';

const modules = import.meta.glob(['./**/*.ts', './_generated/*.js']);
const ADMIN = 'owner@louiemae.com';

afterEach(() => {
  vi.useRealTimers();
  for (const key of [
    'RETAIL_ZUO_CHECKOUT_ENABLED',
    'DELIVERY_PLANNING_ENABLED',
    'COMMERCE_PUBLISHING_ENABLED',
    'CJ_ADMIN_EMAILS',
  ]) {
    delete process.env[key];
  }
});

type SeedItem = {
  name: string;
  category: string;
  provider?: 'ashcroft' | 'zuo' | 'cj' | 'owner_managed';
  planningOnly?: boolean;
  commissionCategory?: 'furniture' | 'decor' | 'review_required';
};

async function seed(
  t: ReturnType<typeof convexTest>,
  items: SeedItem[],
  options: { withCollectionIndex?: boolean } = {}
) {
  return t.run(async (ctx) => {
    const ids = [];
    for (const [i, item] of items.entries()) {
      const provider = item.provider ?? 'ashcroft';
      const draft = {
        ...blankCommerceDraft(),
        name: item.name,
        category: item.category,
        description: 'Fixture.',
        images: ['https://example.com/item.jpg'],
        factsApproved: true,
        imagesApproved: true,
        variants: [
          {
            id: 'v',
            name: 'Default',
            sku: `SKU${i}`,
            cost: 100,
            minimum: 1,
            increment: 1,
            retail: 50000,
            commercial: 40000,
          },
        ],
      };
      const productId = await ctx.db.insert('commerceProducts', {
        provider,
        sourceKey: `${provider}:${i}:${item.name}`,
        draft,
        revision: 1,
        updatedAt: 1,
      });
      if (item.commissionCategory) {
        await ctx.db.insert('catProductMeta', {
          productId,
          commissionCategory: item.commissionCategory,
          navCategory: item.category,
          louieMaeName: item.name,
          slug: `slug-${i}`,
          slugHistory: [],
          supplierName: provider,
          holds: [],
          stage: 'published',
          createdAt: 1,
          updatedAt: 1,
        });
      }
      const snapshot = listingSnapshot(draft, 'ashcroft', 'retail');
      const collection = retailCollectionFor(
        { provider },
        item.commissionCategory ? { commissionCategory: item.commissionCategory } : null,
        snapshot
      );
      const listingId = await ctx.db.insert('commerceListings', {
        productId,
        channel: 'retail',
        published: true,
        revision: 1,
        ...(item.planningOnly !== undefined ? { planningOnly: item.planningOnly } : {}),
        ...(options.withCollectionIndex ? { collection } : {}),
        snapshot,
        fulfillment: draft.variants,
        updatedAt: 1,
      });
      ids.push({ productId, listingId });
    }
    return ids;
  });
}

const lamps = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `Table Lamp ${i}`, category: 'Lighting' }));
const sofas = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `Sofa ${i}`, category: 'Sofas' }));

describe('retailLaunch.storefrontPreview', () => {
  it('keeps scanning past other collections until the requested number of cards match', async () => {
    const t = convexTest(schema, modules);
    await seed(t, [...lamps(10), ...sofas(8)]);
    const furniture = await t.query(api.retailLaunch.storefrontPreview, { collection: 'furniture', limit: 6 });
    expect(furniture.map((card) => card.name)).toEqual(['Sofa 0', 'Sofa 1', 'Sofa 2', 'Sofa 3', 'Sofa 4', 'Sofa 5']);
    const decor = await t.query(api.retailLaunch.storefrontPreview, { collection: 'decor', limit: 4 });
    expect(decor).toHaveLength(4);
    expect(decor.every((card) => card.collection === 'decor')).toBe(true);
  });

  it('finds furniture behind 200 indexed decor items, caps legacy unbackfilled scans at 150, and recovers once backfilled', async () => {
    const tIndexed = convexTest(schema, modules);
    await seed(tIndexed, [...lamps(200), ...sofas(2)], { withCollectionIndex: true });
    const indexedFurniture = await tIndexed.query(api.retailLaunch.storefrontPreview, { collection: 'furniture', limit: 6 });
    expect(indexedFurniture.map((card) => card.name)).toEqual(['Sofa 0', 'Sofa 1']);

    // Within the small deploy-skew legacy scan budget (150), unbackfilled rows still match.
    const tLegacySmall = convexTest(schema, modules);
    await seed(tLegacySmall, [...lamps(100), ...sofas(2)], { withCollectionIndex: false });
    const legacySmall = await tLegacySmall.query(api.retailLaunch.storefrontPreview, { collection: 'furniture', limit: 6 });
    expect(legacySmall.map((card) => card.name)).toEqual(['Sofa 0', 'Sofa 1']);

    // Past PREVIEW_LEGACY_SCAN_BUDGET (150), the legacy pass stops cleanly — and once backfilled,
    // the indexed pass finds those sofas immediately.
    const tLegacyLarge = convexTest(schema, modules);
    await seed(tLegacyLarge, [...lamps(PREVIEW_LEGACY_SCAN_BUDGET + 50), ...sofas(2)], { withCollectionIndex: false });
    expect(await tLegacyLarge.query(api.retailLaunch.storefrontPreview, { collection: 'furniture', limit: 6 })).toEqual([]);

    let cursor: RetailCollectionBackfillCursor | null = null;
    for (let guard = 0; guard < 20; guard++) {
      const page: { isDone: boolean; nextCursor: RetailCollectionBackfillCursor | null } = await tLegacyLarge.mutation(
        internal.retailLaunch.backfillRetailCollections,
        { cursor, limit: 50 }
      );
      if (page.isDone) break;
      cursor = page.nextCursor;
    }
    const afterBackfill = await tLegacyLarge.query(api.retailLaunch.storefrontPreview, { collection: 'furniture', limit: 6 });
    expect(afterBackfill.map((card) => card.name)).toEqual(['Sofa 0', 'Sofa 1']);
  });

  it('applies the category filter cheaply before hydration even behind 200 non-matching items in the same collection', async () => {
    const t = convexTest(schema, modules);
    await seed(t, [...sofas(200), { name: 'Oak Bench', category: 'Benches' }, ...sofas(2)], { withCollectionIndex: true });
    const benches = await t.query(api.retailLaunch.storefrontPreview, {
      collection: 'furniture',
      limit: 4,
      categoryFilter: { requested: 'Benches', hierarchy: false, validIds: [], descendantIds: [], legacyValues: [] },
    });
    expect(benches.map((card) => card.name)).toEqual(['Oak Bench']);
  });

  it('skips disabled Zuo rows (both flags off and non-planning Zuo when only planning is on) without starving Ashcroft sofas', async () => {
    const tFlagsOff = convexTest(schema, modules);
    await seed(
      tFlagsOff,
      [
        ...Array.from({ length: PREVIEW_HYDRATION_BUDGET + 10 }, (_, i) => ({
          name: `Zuo Chair ${i}`,
          category: 'Chairs',
          provider: 'zuo' as const,
          planningOnly: false,
        })),
        ...sofas(2),
      ],
      { withCollectionIndex: true }
    );
    const withFlagsOff = await tFlagsOff.query(api.retailLaunch.storefrontPreview, { collection: 'furniture', limit: 6 });
    expect(withFlagsOff.map((card) => card.name)).toEqual(['Sofa 0', 'Sofa 1']);

    // When DELIVERY_PLANNING_ENABLED is true but RETAIL_ZUO_CHECKOUT_ENABLED is off,
    // non-planningOnly Zuo rows are still skipped before hydration and do not starve Ashcroft.
    process.env.DELIVERY_PLANNING_ENABLED = 'true';
    const withPlanningOnly = await tFlagsOff.query(api.retailLaunch.storefrontPreview, { collection: 'furniture', limit: 6 });
    expect(withPlanningOnly.map((card) => card.name)).toEqual(['Sofa 0', 'Sofa 1']);
  });

  it('enforces the hydration cap on genuinely hydrated unrenderable rows and returns empty for non-retail collections', async () => {
    process.env.RETAIL_ZUO_CHECKOUT_ENABLED = 'true';
    const t = convexTest(schema, modules);
    // With Zuo retail checkout enabled, these non-planning Zuo listings pass candidate filtering,
    // undergo full variant hydration in currentZuoStorefrontListing, and return null because their
    // snapshot variants have no sellable catVariants — legitimately exhausting PREVIEW_HYDRATION_BUDGET.
    await seed(
      t,
      [
        ...Array.from({ length: PREVIEW_HYDRATION_BUDGET }, (_, i) => ({
          name: `Unrenderable Zuo ${i}`,
          category: 'Chairs',
          provider: 'zuo' as const,
          planningOnly: false,
        })),
        ...sofas(2),
      ],
      { withCollectionIndex: true }
    );
    expect(await t.query(api.retailLaunch.storefrontPreview, { collection: 'furniture', limit: 6 })).toEqual([]);
    expect(await t.query(api.retailLaunch.storefrontPreview, { collection: 'fashion', limit: 6 })).toEqual([]);
    expect(await t.query(api.retailLaunch.storefrontPreview, { collection: 'none', limit: 6 })).toEqual([]);
  });

  it('updates listing.collection on recategorize-after-publish and honors meta decor in commerce.publish while marking CJ/owner_managed as none', async () => {
    process.env.COMMERCE_PUBLISHING_ENABLED = 'true';
    process.env.CJ_ADMIN_EMAILS = ADMIN;
    const t = convexTest(schema, modules);
    const { adminId, ashcroftId, ashcroftDecorId, cjId, ownerManagedId } = await t.run(async (ctx) => {
      const adminId = await ctx.db.insert('users', { email: ADMIN });
      const makeDraft = (name: string, category: string) => ({
        ...blankCommerceDraft(),
        name,
        category,
        description: 'Hand-finished piece.',
        images: ['https://example.com/item.jpg'],
        referenceImages: ['https://example.com/ref.jpg'],
        factsApproved: true,
        imagesApproved: true,
        variants: [
          {
            id: 'v1',
            name: 'Default',
            sku: `SKU-${name}`,
            cost: 100,
            minimum: 1,
            increment: 1,
            retail: 50000,
            commercial: 40000,
          },
        ],
      });
      const ashcroftId = await ctx.db.insert('commerceProducts', {
        provider: 'ashcroft',
        sourceKey: 'ashcroft:mirror',
        draft: makeDraft('Arched Accent Piece', 'Accents'),
        revision: 1,
        updatedAt: 1,
      });
      const ashcroftDecorId = await ctx.db.insert('commerceProducts', {
        provider: 'ashcroft',
        sourceKey: 'ashcroft:vase',
        draft: makeDraft('Sculptural Stone Vase', 'Accents'),
        revision: 1,
        updatedAt: 1,
      });
      await ctx.db.insert('catProductMeta', {
        productId: ashcroftDecorId,
        commissionCategory: 'decor',
        navCategory: 'Accents',
        louieMaeName: 'Sculptural Stone Vase',
        slug: 'sculptural-stone-vase',
        slugHistory: [],
        supplierName: 'ashcroft',
        holds: [],
        stage: 'published',
        createdAt: 1,
        updatedAt: 1,
      });
      // Linked CJ product to verify commerce.publish does not index CJ retail listings under collection.
      const cjRetailId = await ctx.db.insert('products', {
        name: 'CJ Retail Chair',
        price: 500,
        description: 'CJ item.',
        images: ['https://example.com/cj.jpg'],
        category: 'Chairs',
        collection: 'furniture',
        cjProductId: 'cj-p-1',
        cjVariantId: 'cj-v-1',
        cjSku: 'CJ-SKU-1',
        cjSourcingStatus: 'approved',
        cjSourcingState: 'fulfillment_ready',
        cjFulfillmentReadiness: 'ready',
        cjPricingReview: {
          cjProductId: 'cj-p-1',
          checkedAt: Date.now(),
          destination: 'US',
          quantity: 1,
          quotes: [
            {
              vid: 'cj-v-1',
              sku: 'CJ-SKU-1',
              name: 'Standard',
              itemCost: 100,
              shippingCost: 20,
              logisticsName: 'CJ Packet',
              origin: 'CN',
            },
          ],
        },
        inStock: true,
      });
      const cjJobId = await ctx.db.insert('cjSourcingJobs', {
        productId: cjRetailId,
        state: 'fulfillment_ready',
        generation: 1,
        sourceSnapshot: { productName: 'CJ Retail Chair', productUrl: 'https://example.com/cj' },
        sourceSnapshotHash: 'hash',
        attemptCount: 1,
        transientFailureCount: 0,
        createdAt: 1,
        updatedAt: 1,
        version: 1,
      });
      await ctx.db.patch(cjRetailId, { cjSourcingJobId: cjJobId });
      const cjDraft = {
        ...makeDraft('CJ Retail Chair', 'Chairs'),
        description: 'CJ item.',
        images: ['https://example.com/cj.jpg'],
        referenceImages: ['https://example.com/cj.jpg'],
        variants: [
          {
            id: 'standard',
            name: 'Standard',
            sku: 'CJ-SKU-1',
            cost: 100,
            minimum: 1,
            increment: 1,
            retail: 50000,
            commercial: 40000,
            cjVariantId: 'cj-v-1',
            cjSku: 'CJ-SKU-1',
          },
        ],
      };
      const cjId = await ctx.db.insert('commerceProducts', {
        provider: 'cj',
        sourceKey: `cj:${cjRetailId}`,
        cjProductId: cjRetailId,
        draft: cjDraft,
        revision: 1,
        updatedAt: 1,
      });
      const ownerManagedId = await ctx.db.insert('commerceProducts', {
        provider: 'owner_managed',
        sourceKey: 'owner_managed:console',
        draft: makeDraft('Owner Managed Console', 'Consoles'),
        revision: 1,
        updatedAt: 1,
      });
      return { adminId, ashcroftId, ashcroftDecorId, cjId, ownerManagedId };
    });

    const admin = t.withIdentity({ subject: `${adminId}|s`, email: ADMIN });
    await admin.mutation(api.commerce.publish, { id: ashcroftId, revision: 1, channels: ['retail'] });
    await admin.mutation(api.commerce.publish, { id: ashcroftDecorId, revision: 1, channels: ['retail'] });
    await admin.mutation(api.commerce.publish, { id: cjId, revision: 1, channels: ['retail', 'house'] });
    await admin.mutation(api.commerce.publish, { id: ownerManagedId, revision: 1, channels: ['house'] });

    // Pre-existing meta decor on Ashcroft non-lighting item is honored at publish; CJ gets 'none' on retail and undefined on house.
    const listingsAfterPublish = await t.run(async (ctx) => ({
      ashcroft: await ctx.db
        .query('commerceListings')
        .withIndex('by_product_channel', (q) => q.eq('productId', ashcroftId).eq('channel', 'retail'))
        .unique(),
      ashcroftDecor: await ctx.db
        .query('commerceListings')
        .withIndex('by_product_channel', (q) => q.eq('productId', ashcroftDecorId).eq('channel', 'retail'))
        .unique(),
      cjRetail: await ctx.db
        .query('commerceListings')
        .withIndex('by_product_channel', (q) => q.eq('productId', cjId).eq('channel', 'retail'))
        .unique(),
      cjHouse: await ctx.db
        .query('commerceListings')
        .withIndex('by_product_channel', (q) => q.eq('productId', cjId).eq('channel', 'house'))
        .unique(),
      ownerManagedHouse: await ctx.db
        .query('commerceListings')
        .withIndex('by_product_channel', (q) => q.eq('productId', ownerManagedId).eq('channel', 'house'))
        .unique(),
    }));
    expect(listingsAfterPublish.ashcroft?.collection).toBe('furniture');
    expect(listingsAfterPublish.ashcroftDecor?.collection).toBe('decor');
    expect(listingsAfterPublish.cjRetail?.collection).toBe('none');
    expect(listingsAfterPublish.cjHouse?.collection).toBeUndefined();
    expect(listingsAfterPublish.ownerManagedHouse?.collection).toBeUndefined();

    expect(
      (await t.query(api.retailLaunch.storefrontPreview, { collection: 'furniture', limit: 6 })).map((c) => c.name)
    ).toEqual(['Arched Accent Piece']);
    expect(
      (await t.query(api.retailLaunch.storefrontPreview, { collection: 'decor', limit: 6 })).map((c) => c.name)
    ).toEqual(['Sculptural Stone Vase']);

    // Recategorize the published Ashcroft product from furniture -> decor via catCategories.commit.
    await admin.mutation(api.catCategories.commit, {
      productIds: [ashcroftId],
      category: 'decor',
      reason: 'Reclassify accent piece into decor collection',
    });

    expect(
      (await t.query(api.retailLaunch.storefrontPreview, { collection: 'furniture', limit: 6 })).map((c) => c.name)
    ).toEqual([]);
    expect(
      (await t.query(api.retailLaunch.storefrontPreview, { collection: 'decor', limit: 6 })).map((c) => c.name)
    ).toEqual(expect.arrayContaining(['Arched Accent Piece', 'Sculptural Stone Vase']));

    // Recategorizing back to furniture moves it back immediately.
    await admin.mutation(api.catCategories.commit, {
      productIds: [ashcroftId],
      category: 'furniture',
      reason: 'Return accent piece to furniture collection',
    });
    expect(
      (await t.query(api.retailLaunch.storefrontPreview, { collection: 'furniture', limit: 6 })).map((c) => c.name)
    ).toEqual(['Arched Accent Piece']);
    expect(
      (await t.query(api.retailLaunch.storefrontPreview, { collection: 'decor', limit: 6 })).map((c) => c.name)
    ).toEqual(['Sculptural Stone Vase']);
  });
});

describe('retail collection automatic backfill', () => {
  it('marks >= 51 CJ and owner_managed rows as none so they leave collection===undefined and backfill terminates cleanly', async () => {
    vi.useFakeTimers();
    const t = convexTest(schema, modules);
    await seed(
      t,
      [
        // 60 CJ rows (> 50-row backfill page size) + 10 owner_managed rows must leave collection===undefined.
        ...Array.from({ length: 60 }, (_, i) => ({
          name: `CJ Item ${i}`,
          category: 'Chairs',
          provider: 'cj' as const,
        })),
        ...Array.from({ length: 10 }, (_, i) => ({
          name: `Owner Item ${i}`,
          category: 'Tables',
          provider: 'owner_managed' as const,
        })),
        ...sofas(20),
        ...lamps(15),
        { name: 'Ashcroft Meta Vase', category: 'Accents', provider: 'ashcroft', commissionCategory: 'decor' },
        { name: 'Zuo Meta Mirror', category: 'Mirrors', provider: 'zuo', commissionCategory: 'decor' },
      ],
      { withCollectionIndex: false }
    );

    let pages = 0;
    let totalPatched = 0;
    while (pages < 20) {
      const res: {
        scanned: number;
        patched: number;
        isDone: boolean;
        nextCursor: RetailCollectionBackfillCursor | null;
      } = await t.mutation(internal.retailLaunch.backfillRetailCollections, { limit: 50 });
      pages++;
      totalPatched += res.patched;
      if (res.isDone) {
        expect(res.nextCursor).toBeNull();
        break;
      }
    }

    expect(pages).toBe(3); // 50 + 50 + 7 = 107
    expect(totalPatched).toBe(107);

    const listings = await t.run((ctx) => ctx.db.query('commerceListings').collect());
    const byName = new Map(listings.map((l) => [l.snapshot.name, l.collection]));
    expect(byName.get('CJ Item 0')).toBe('none');
    expect(byName.get('CJ Item 59')).toBe('none');
    expect(byName.get('Owner Item 0')).toBe('none');
    expect(byName.get('Owner Item 9')).toBe('none');
    expect(byName.get('Sofa 0')).toBe('furniture');
    expect(byName.get('Table Lamp 0')).toBe('decor');
    expect(byName.get('Ashcroft Meta Vase')).toBe('decor');
    expect(byName.get('Zuo Meta Mirror')).toBe('decor');

    // Legacy undefined range is completely empty (0 rows).
    const remainingUnindexed = await t.run((ctx) =>
      ctx.db
        .query('commerceListings')
        .withIndex('by_channel_published_collection', (q) =>
          q.eq('channel', 'retail').eq('published', true).eq('collection', undefined)
        )
        .collect()
    );
    expect(remainingUnindexed).toHaveLength(0);

    // Re-running after completion scans 0 rows and is a clean idempotent no-op.
    const rerun = await t.mutation(internal.retailLaunch.backfillRetailCollections, { limit: 50 });
    expect(rerun).toEqual({ scanned: 0, patched: 0, isDone: true, nextCursor: null });
  });

  it('drains >= 51 CJ rows inside dataLifecycle.cleanupExpiredScheduled, stops continuations, and empties the legacy preview pass', async () => {
    vi.useFakeTimers();
    const t = convexTest(schema, modules);
    // 160 CJ rows (> 50 backfill page AND > 150 PREVIEW_LEGACY_SCAN_BUDGET) + 10 owner_managed + sofas + lamps.
    await seed(
      t,
      [
        ...Array.from({ length: 160 }, (_, i) => ({
          name: `CJ Bulk ${i}`,
          category: 'Chairs',
          provider: 'cj' as const,
        })),
        ...Array.from({ length: 10 }, (_, i) => ({
          name: `Owner Bulk ${i}`,
          category: 'Consoles',
          provider: 'owner_managed' as const,
        })),
        ...lamps(15),
        ...sofas(15),
      ],
      { withCollectionIndex: false }
    );

    // Before backfill, 160 unbackfilled CJ rows exceed PREVIEW_LEGACY_SCAN_BUDGET (150), hiding sofas.
    expect(await t.query(api.retailLaunch.storefrontPreview, { collection: 'furniture', limit: 6 })).toEqual([]);

    await t.mutation(internal.dataLifecycle.cleanupExpiredScheduled, { now: Date.now(), limit: 100 });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const remainingUnindexed = await t.run((ctx) =>
      ctx.db
        .query('commerceListings')
        .withIndex('by_channel_published_collection', (q) =>
          q.eq('channel', 'retail').eq('published', true).eq('collection', undefined)
        )
        .collect()
    );
    expect(remainingUnindexed).toHaveLength(0);

    const noneCount = await t.run((ctx) =>
      ctx.db
        .query('commerceListings')
        .withIndex('by_channel_published_collection', (q) =>
          q.eq('channel', 'retail').eq('published', true).eq('collection', 'none')
        )
        .collect()
    );
    expect(noneCount).toHaveLength(170);

    // Subsequent 6h cron run schedules ZERO continuations (steady-state idle).
    const scheduledBefore = await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect());
    await t.mutation(internal.dataLifecycle.cleanupExpiredScheduled, { now: Date.now() + 6 * 3600_000, limit: 100 });
    const scheduledAfter = await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect());
    expect(scheduledAfter).toHaveLength(scheduledBefore.length);

    // Storefront previews find furniture & decor immediately, never return CJ/owner_managed, and reject 'none'.
    const furniture = await t.query(api.retailLaunch.storefrontPreview, { collection: 'furniture', limit: 6 });
    expect(furniture.map((c) => c.name)).toEqual(['Sofa 0', 'Sofa 1', 'Sofa 2', 'Sofa 3', 'Sofa 4', 'Sofa 5']);
    const decor = await t.query(api.retailLaunch.storefrontPreview, { collection: 'decor', limit: 6 });
    expect(decor.map((c) => c.name)).toEqual(['Table Lamp 0', 'Table Lamp 1', 'Table Lamp 2', 'Table Lamp 3', 'Table Lamp 4', 'Table Lamp 5']);
    expect(await t.query(api.retailLaunch.storefrontPreview, { collection: 'none', limit: 6 })).toEqual([]);
  });
});
