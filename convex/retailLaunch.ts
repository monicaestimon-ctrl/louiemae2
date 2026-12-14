import { approvedAshcroftOffer } from './catAshcroftOffer';
import { legacySupplierCostMinor } from '../lib/legacySupplierCost';
import { CommerceError, isCommerceError } from '../lib/errors';
import { ashcroftQuantity } from '../lib/ashcroftInventory';
import { ashcroftAvailable, ashcroftAvailableFromFeed, latestFeed } from './ashcroftInventory';
import { currentInventory, availableAfterCommitments, availableAshcroftSkuAfterCommitments } from './ordInventory';
import { applyLegacyInventoryEvent, holdLegacyAshcroftUnits, inventoryEvent, unitsBySku } from './legacyAshcroftInventory';
import { MAX_ORDER_QUANTITY, publicQuantityRules } from '../lib/orderQuantity';
import { v } from 'convex/values';
import { viewer } from './holmAccess';
import { reserveCredit } from './holmCredit';
import { internalMutation, internalQuery, query, type MutationCtx, type QueryCtx } from './_generated/server';
import { internalMutation as catalogInternalMutation } from './functions';
import type { Doc } from './_generated/dataModel';
import { catalogCategoryFilter } from './catalog';
import { matchesCatalogCategoryFilter } from '../lib/productCategories';
import { paginationOptsValidator } from 'convex/server';
import { checkQuantity } from '../lib/commerce';
import { launchPrice, retailDelivery, retailDescription } from '../lib/retailLaunch';
import {
  isRetailCollection,
  retailCollectionFor,
  type RetailCollection,
  type RetailListingCollection,
} from './retailCollection';
import { retailDetail, storefrontListing, currentZuoStorefrontListing, zuoListingEnabled } from './retailStorefront';
import { resolveAttribution } from './holmPartners';

type StorefrontEvidence = NonNullable<Parameters<typeof storefrontListing>[2]>;
type PreloadedListingContext = {
  product?: Doc<'commerceProducts'> | null;
  meta?: Doc<'catProductMeta'> | null;
};

/** One published retail listing as a storefront card, or null while its supplier is not sellable. */
async function storefrontCard(
  ctx: QueryCtx,
  listing: Doc<'commerceListings'>,
  evidence: StorefrontEvidence,
  preloaded?: PreloadedListingContext
) {
  const product = preloaded?.product !== undefined ? preloaded.product : await ctx.db.get(listing.productId);
  if (product?.provider === 'ashcroft') {
    return storefrontListing(ctx, listing, evidence, { product, meta: preloaded?.meta });
  }
  // v2 Zuo listings appear only when the flag matching this listing's mode is switched on.
  if (product?.provider === 'zuo' && zuoListingEnabled(listing)) {
    const meta =
      preloaded?.meta !== undefined
        ? preloaded.meta
        : await ctx.db.query('catProductMeta').withIndex('by_product', q => q.eq('productId', product._id)).first();
    const collection = retailCollectionFor(product, meta, listing.snapshot);
    return currentZuoStorefrontListing(ctx, listing, isRetailCollection(collection) ? collection : 'furniture', evidence.now);
  }
  return null;
}

export const storefrontPage = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const batch = await ctx.db.query('commerceListings').withIndex('by_channel_published', q => q.eq('channel', 'retail').eq('published', true)).paginate(args.paginationOpts);
    const evidence = { feed: await latestFeed(ctx), now: Date.now() };
    const page = await Promise.all(batch.page.map(listing => storefrontCard(ctx, listing, evidence)));
    return { ...batch, page: page.filter(p => p !== null) };
  },
});

const RELATED_SCAN_LIMIT = 48;
const RELATED_RESULT_LIMIT = 4;

/** Scan a bounded window of live public listings for one collection, preferring the same category. */
export const relatedPieces = query({
  args: { id: v.string(), collection: v.union(v.literal('furniture'), v.literal('decor')), category: v.string() },
  handler: async (ctx, { id, collection, category }) => {
    const candidates = await ctx.db.query('commerceListings')
      .withIndex('by_channel_published', q => q.eq('channel', 'retail').eq('published', true))
      .take(RELATED_SCAN_LIMIT);
    const evidence = { feed: await latestFeed(ctx), now: Date.now() };
    type RelatedCard = {
      _id: Doc<'commerceListings'>['productId'];
      name: string;
      images: string[];
      imageMedia: Doc<'commerceListings'>['snapshot']['imageMedia'];
      price: number;
    };
    const sameCategory: RelatedCard[] = [];
    const sameCollection: RelatedCard[] = [];
    for (const listing of candidates) {
      if (listing.productId === id) continue;
      const sameCategoryCandidate = listing.snapshot.category === category;
      if (!sameCategoryCandidate && sameCategory.length + sameCollection.length >= RELATED_RESULT_LIMIT)
        continue;
      // Backfilled rows carry their collection; skip mismatches before any reads.
      if (listing.collection !== undefined && listing.collection !== collection) continue;
      const product = await ctx.db.get(listing.productId);
      if (!product) continue;
      if (product.provider !== 'ashcroft' && !(product.provider === 'zuo' && zuoListingEnabled(listing))) continue;
      let meta: Doc<'catProductMeta'> | null | undefined;
      if (listing.collection === undefined) {
        meta = await ctx.db.query('catProductMeta').withIndex('by_product', q => q.eq('productId', product._id)).first();
        if (retailCollectionFor(product, meta, listing.snapshot) !== collection) continue;
      }
      const row = await storefrontCard(ctx, listing, evidence, { product, meta });
      if (!row || row.collection !== collection) continue;
      const card: RelatedCard = { _id: row._id, name: row.name, images: row.images, imageMedia: row.imageMedia, price: row.price };
      if (row.category === category) sameCategory.push(card);
      else sameCollection.push(card);
      if (sameCategory.length >= RELATED_RESULT_LIMIT) break;
    }
    return [...sameCategory, ...sameCollection].slice(0, RELATED_RESULT_LIMIT);
  },
});

/** Published listing rows one preview may inspect cheaply before hydrating matching candidates. */
export const PREVIEW_SCAN_BUDGET = 1000;
/** Maximum legacy (unbackfilled) retail listings inspected during the deploy-skew fallback pass. */
export const PREVIEW_LEGACY_SCAN_BUDGET = 150;
/** Maximum candidate listings a single preview will hydrate (offer/stock resolution). */
export const PREVIEW_HYDRATION_BUDGET = 48;
/** Maximum legacy retail listings patched per automatic collection backfill page. */
export const RETAIL_COLLECTION_BACKFILL_PAGE_SIZE = 50;
const PREVIEW_CHUNK = 12;

type PreviewCandidate = {
  listing: Doc<'commerceListings'>;
  product: Doc<'commerceProducts'>;
  meta?: Doc<'catProductMeta'> | null;
};

/** Cheap pre-hydration candidate filter: checks category, provider/flag, and collection without offer/stock resolution. */
async function previewCandidate(
  ctx: QueryCtx,
  listing: Doc<'commerceListings'>,
  collection: RetailCollection,
  categoryFilter: Parameters<typeof matchesCatalogCategoryFilter>[1] | undefined
): Promise<PreviewCandidate | null> {
  if (categoryFilter && !matchesCatalogCategoryFilter({ category: listing.snapshot.category }, categoryFilter)) {
    return null;
  }
  if (listing.collection !== undefined && listing.collection !== collection) return null;
  const product = await ctx.db.get(listing.productId);
  if (!product) return null;
  if (product.provider === 'zuo') {
    if (!zuoListingEnabled(listing)) return null;
  } else if (product.provider !== 'ashcroft') {
    return null;
  }
  let meta: Doc<'catProductMeta'> | null | undefined;
  if (listing.collection === undefined) {
    meta = await ctx.db.query('catProductMeta').withIndex('by_product', (q) => q.eq('productId', listing.productId)).first();
    if (retailCollectionFor(product, meta, listing.snapshot) !== collection) return null;
  }
  return { listing, product, meta };
}

/**
 * Homepage and category previews: select matching candidates cheaply via the additive
 * collection index (plus a small deploy-skew pass over legacy rows without `collection`) and
 * snapshot category before hydrating offers, stopping as soon as `limit` cards match.
 */
export const storefrontPreview = query({
  args: { collection: v.string(), limit: v.number(), categoryFilter: v.optional(catalogCategoryFilter) },
  handler: async (ctx, args) => {
    if (!isRetailCollection(args.collection)) return [];
    const collection = args.collection;
    const limit = Math.min(Math.max(Math.floor(args.limit) || 1, 1), 24);
    const evidence = { feed: await latestFeed(ctx), now: Date.now() };
    const cards: NonNullable<Awaited<ReturnType<typeof storefrontCard>>>[] = [];
    const chunkSize = Math.min(PREVIEW_CHUNK, Math.max(limit * 2, 6));
    let chunk: PreviewCandidate[] = [];
    let scanned = 0;
    let legacyScanned = 0;
    let hydrated = 0;

    const flush = async () => {
      if (!chunk.length) return;
      const batch = chunk;
      chunk = [];
      hydrated += batch.length;
      const resolved = await Promise.all(
        batch.map(({ listing, product, meta }) => storefrontCard(ctx, listing, evidence, { product, meta }))
      );
      for (const card of resolved) {
        if (card && card.collection === collection && (!args.categoryFilter || matchesCatalogCategoryFilter(card, args.categoryFilter)) && cards.length < limit) {
          cards.push(card);
        }
      }
    };

    for (const targetCollection of [collection, undefined] as const) {
      if (cards.length >= limit || scanned >= PREVIEW_SCAN_BUDGET || hydrated >= PREVIEW_HYDRATION_BUDGET) break;
      for await (const listing of ctx.db
        .query('commerceListings')
        .withIndex('by_channel_published_collection', (q) =>
          q.eq('channel', 'retail').eq('published', true).eq('collection', targetCollection)
        )) {
        if (targetCollection === undefined && ++legacyScanned > PREVIEW_LEGACY_SCAN_BUDGET) break;
        if (++scanned > PREVIEW_SCAN_BUDGET) break;
        const candidate = await previewCandidate(ctx, listing, collection, args.categoryFilter);
        if (!candidate) continue;
        chunk.push(candidate);
        if (chunk.length >= chunkSize || hydrated + chunk.length >= PREVIEW_HYDRATION_BUDGET) {
          await flush();
          if (cards.length >= limit || hydrated >= PREVIEW_HYDRATION_BUDGET) break;
        }
      }
      await flush();
    }
    return cards;
  },
});

export type RetailCollectionBackfillCursor = {
  afterCreationTime: number;
  skipIds: string[];
};

/**
 * Backfills `collection` on one bounded page of legacy published retail listings whose
 * `collection` is still `undefined`, using the shared `retailCollectionFor` helper.
 * Every scanned listing is patched (`'furniture' | 'decor' | 'none'`), so patched rows
 * immediately leave the `collection === undefined` index range and progress persists
 * naturally across continuations and cron runs without needing a stored cursor.
 * Uses index range `.take(limit + 1)` instead of `.paginate()` so it composes safely
 * inside existing scheduled mutations without adding cron invocations.
 */
export async function backfillRetailListingCollectionsPage(
  ctx: Pick<MutationCtx, 'db'>,
  opts: { cursor?: RetailCollectionBackfillCursor | null; limit?: number } = {}
) {
  const limit = Math.min(Math.max(Math.floor(opts.limit ?? RETAIL_COLLECTION_BACKFILL_PAGE_SIZE), 1), 100);
  const fetched = await ctx.db
    .query('commerceListings')
    .withIndex('by_channel_published_collection', (q) =>
      q.eq('channel', 'retail').eq('published', true).eq('collection', undefined)
    )
    .take(limit + 1);
  const page = fetched.slice(0, limit);
  const isDone = fetched.length <= limit;
  let patched = 0;

  for (const listing of page) {
    const product = await ctx.db.get(listing.productId);
    const meta =
      product && (product.provider === 'ashcroft' || product.provider === 'zuo')
        ? await ctx.db.query('catProductMeta').withIndex('by_product', (q) => q.eq('productId', product._id)).first()
        : null;
    const collection: RetailListingCollection = product
      ? retailCollectionFor(product, meta, listing.snapshot)
      : 'none';
    await ctx.db.patch(listing._id, { collection });
    patched++;
  }

  return {
    scanned: page.length,
    patched,
    isDone,
    nextCursor: null as RetailCollectionBackfillCursor | null,
  };
}

const backfillCursorValidator = v.object({
  afterCreationTime: v.number(),
  skipIds: v.array(v.string()),
});

/** Paged internal backfill for legacy retail listing collections. */
export const backfillRetailCollections = catalogInternalMutation({
  args: {
    cursor: v.optional(v.union(backfillCursorValidator, v.null())),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => backfillRetailListingCollectionsPage(ctx, args),
});

export const catalog = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query('commerceListings')
      .withIndex('by_channel_published', (q) => q.eq('channel', 'retail').eq('published', true))
      .paginate(args.paginationOpts);
    const products = await Promise.all(
      page.page.map(async (listing) => {
        const product = await ctx.db.get(listing.productId);
        if (!product || product.provider !== 'ashcroft') return null;
        if (listing.pricingMode === 'approved_v2') {
          const detail = await storefrontListing(ctx, listing);
          return { id: product._id, ...listing.snapshot, description: detail.description,
            checkoutMode: 'v2' as const, deliveryFee: detail.deliveryFee,
            variants: listing.snapshot.variants.map(option => ({ ...option,
              purchasable: detail.variants.some(v => v.id === option.id && v.inStock) })) };
        }
        const rate = retailDelivery(listing.snapshot.category, listing.snapshot.name);
        return {
          id: product._id,
          ...listing.snapshot,
          description: retailDescription(listing.snapshot.description),
          deliveryFee: rate ? rate.delivery / 100 : null,
          variants: await Promise.all(listing.snapshot.variants.map(async (option) => ({
            ...option,
            price: rate ? launchPrice(option.price, rate.freight, rate.delivery) : option.price,
            purchasable:
              !!publicQuantityRules(option.minimum, option.increment) && !!rate &&
              legacySupplierCostMinor(listing.fulfillment?.find(x => x.id === option.id)?.cost, product.draft.currency, product.draft.usdRate) !== null &&
              await ashcroftAvailable(ctx, listing.fulfillment?.find((x) => x.id === option.id)?.sku, listing.snapshot.description, option.minimum),
          }))),
        };
      })
    );
    return { ...page, page: products.filter((p) => p !== null) };
  },
});

/** Current source quantity and price for a saved option. This read does not reserve inventory. */
export const cartReview = query({
  args: { id: v.string(), variantId: v.string(), quantity: v.number(), attempt: v.number() },
  handler: async (ctx, args) => {
    if (args.id.length > 128 || args.variantId.length > 200 ||
      !Number.isSafeInteger(args.quantity) || args.quantity < 1 || args.quantity > MAX_ORDER_QUANTITY ||
      !Number.isSafeInteger(args.attempt) || args.attempt < 0 || args.attempt > 1_000_000)
      throw new CommerceError('INVALID_INPUT');
    const id = ctx.db.normalizeId('commerceProducts', args.id);
    if (!id) return null;
    const now = Date.now();
    const product = await ctx.db.get(id);
    const evidence = product?.provider === 'ashcroft' ? { feed: await latestFeed(ctx), now } : undefined;
    const detail = await retailDetail(ctx, id, evidence);
    if (!detail) return null;
    const option = detail.variants.find(v => v.id === args.variantId);
    let maximum = 0;
    let expiresAt = evidence?.feed?.validUntil ?? null;
    if (option?.inStock) {
      if (detail.fulfillmentProvider === 'ashcroft') {
        const listing = await ctx.db.query('commerceListings')
          .withIndex('by_product_channel', q => q.eq('productId', id).eq('channel', 'retail')).unique();
        if (listing?.pricingMode === 'approved_v2') {
          try { const offer = await approvedAshcroftOffer(ctx, listing, args.variantId, 'retail', now); maximum = Math.min(20, offer.capacity); expiresAt = Math.min(offer.stock.feed.validUntil, offer.economics.validUntil); }
          catch (error) { if (!isCommerceError(error)) throw error; }
        } else {
          const sku = listing?.fulfillment?.find(v => v.id === args.variantId)?.sku;
          const available = ashcroftQuantity(evidence?.feed ?? null, sku, now);
          if (sku && available !== null) {
            try { maximum = Math.min(20, await availableAshcroftSkuAfterCommitments(ctx, sku, available, now)); }
            catch (error) { if (!isCommerceError(error)) throw error; }
          }
        }
      } else {
        const variantId = ctx.db.normalizeId('catVariants', args.variantId);
        const variant = variantId ? await ctx.db.get(variantId) : null;
        if (variant?.productId === id) {
          try {
            const { view } = await currentInventory(ctx, variant, Date.now());
            maximum = view.automatic && view.availablePacks !== null ? Math.min(MAX_ORDER_QUANTITY, await availableAfterCommitments(ctx, variant, view.availablePacks, now)) : 0;
          } catch (error) { if (!isCommerceError(error)) throw error; }
        }
      }
    }
    // Counts are in the existing selling basis. Supplier identity, costs and warehouse evidence stay private.
    return { product: detail, variantId: args.variantId, quantity: args.quantity, maximum, expiresAt };
  },
});

export const createSnapshot = internalMutation({
  args: {
    items: v.array(
      v.object({ productId: v.string(), variantId: v.string(), quantity: v.number(),
        reviewed: v.optional(v.object({ merchandiseMinor: v.number(), deliveryMinor: v.number() })) })
    ),
    refCode: v.optional(v.string()),
    visitorId: v.optional(v.string()),
    useCredit: v.optional(v.boolean()),
  },
  handler: async (ctx, { items, refCode, visitorId, useCredit }) => {
    // Signed in (the cart sends the member's token): their credit can be used, and their own
    // partner link never counts.
    const me = await viewer(ctx);
    if (!items.length || items.length > 30) throw new Error('Choose between 1 and 30 items.');
    const now = Date.now();
    const feed = await latestFeed(ctx);
    const lines = [];
    const seen = new Set<string>();
    let shipping = 0;
    for (const item of items) {
      const key = `${item.productId}:${item.variantId}`;
      if (seen.has(key)) throw new Error('Combine duplicate cart items before checkout.');
      seen.add(key);
      const id = ctx.db.normalizeId('commerceProducts', item.productId);
      const product = id ? await ctx.db.get(id) : null;
      if (!product || product.provider !== 'ashcroft') throw new Error('This item is Coming Soon.');
      const listing = await ctx.db
        .query('commerceListings')
        .withIndex('by_product_channel', (q) =>
          q.eq('productId', product._id).eq('channel', 'retail')
        )
        .unique();
      if (!listing?.published) throw new Error('This item is no longer available.');
      if (listing.pricingMode === 'approved_v2') throw new CommerceError('PRICE_CHANGED', 'This offer requires the current checkout; refresh your cart.');
      const option = listing.snapshot.variants.find((x) => x.id === item.variantId);
      const supplier = listing.fulfillment?.find((x) => x.id === item.variantId);
      const rate = retailDelivery(listing.snapshot.category, listing.snapshot.name);
      if (!option || !supplier?.sku || !ashcroftAvailableFromFeed(feed, supplier.sku, listing.snapshot.description, item.quantity, now) || !rate)
        throw new Error('This item is Coming Soon.');
      if (legacySupplierCostMinor(supplier.cost, product.draft.currency, product.draft.usdRate) === null)
        throw new CommerceError('COST_REVIEW_REQUIRED');
      checkQuantity(item.quantity, option);
      if (item.quantity > 20) throw new Error('Please contact us for orders above 20 units.');
      const unitPrice = launchPrice(option.price, rate.freight, rate.delivery);
      if (item.reviewed && (!Number.isSafeInteger(item.reviewed.merchandiseMinor) ||
        !Number.isSafeInteger(item.reviewed.deliveryMinor) ||
        item.reviewed.merchandiseMinor !== unitPrice || item.reviewed.deliveryMinor !== rate.delivery))
        throw new CommerceError('PRICE_CHANGED');
      shipping += rate.delivery * item.quantity;
      lines.push({
        productId: product._id,
        variantId: option.id,
        variantName: option.name,
        name:
          option.name === 'Default Title'
            ? listing.snapshot.name
            : `${listing.snapshot.name} — ${option.name}`,
        price: unitPrice / 100,
        quantity: item.quantity,
        image: option.image || listing.snapshot.images[0],
        supplierSku: supplier.sku,
        fulfillmentProvider: 'ashcroft' as const,
      });
    }
    const basket = unitsBySku(lines);
    for (const [sku, units] of basket) {
      // Before the first feed, preserve the legacy eligibility check with a single
      // outstanding checkout per SKU. A dated feed supplies the actual quantity.
      const sourceUnits = ashcroftQuantity(feed, sku, now) ?? units;
      if (units > await availableAshcroftSkuAfterCommitments(ctx, sku, sourceUnits, now))
        throw new CommerceError('STOCK_UNAVAILABLE', 'Ashcroft supplier quantity is committed to other checkouts or paid orders');
    }
    const subtotal = Math.round(lines.reduce((sum, l) => sum + l.price * l.quantity * 100, 0));
    // A partner link this visitor followed in the last 30 days. The buyer's email isn't known
    // yet, so self-referral is checked again when the payment completes.
    const attr = await resolveAttribution(ctx, refCode, visitorId, { userId: me?.userId, email: me?.email.toLowerCase() ?? '' });
    const id = await ctx.db.insert('retailCheckouts', {
      items: lines,
      subtotal,
      shipping,
      createdAt: now,
      ...(attr && visitorId
        ? { partner: { partnerId: attr.partnerId, refCode: attr.refCode, visitorId, channel: attr.channel, ...(attr.board ? { board: attr.board } : {}) } }
        : {}),
    });
    await holdLegacyAshcroftUnits(ctx, id, basket, now, feed?._id);
    // Credit comes off merchandise only, never delivery or tax.
    const creditCents = me && useCredit ? await reserveCredit(ctx, me.userId, subtotal, `checkout:${id}`) : 0;
    if (creditCents > 0) await ctx.db.patch(id, { creditCents, creditUserId: me!.userId });
    return { id, items: lines, subtotal, shipping, creditCents };
  },
});
export const updateInventory = internalMutation({
  args: { id: v.id('retailCheckouts'), event: inventoryEvent },
  handler: (ctx, { id, event }) => applyLegacyInventoryEvent(ctx, id, event),
});
export const snapshot = internalQuery({
  args: { id: v.id('retailCheckouts') },
  handler: (ctx, { id }) => ctx.db.get(id),
});
