import { paginationOptsValidator } from 'convex/server';
import { convexToJson, v } from 'convex/values';
import { internal } from './_generated/api';
import { action, internalMutation, internalQuery, query, type QueryCtx } from './_generated/server';
import type { Doc, Id } from './_generated/dataModel';
import { verifiedImageMatches } from './catMediaEligibility';
import { specification, type UseEvidence } from '../lib/specSheet';

// Add only reviewed, public use evidence for the exact published revision.
// An empty register means unconfirmed. Neither price nor account type is evidence.
const reviewedUse: UseEvidence[] = [];

function listing(ctx: QueryCtx, productId: Id<'commerceProducts'>, channel: 'house' | 'retail') {
  return ctx.db
    .query('commerceListings')
    .withIndex('by_product_channel', (q) => q.eq('productId', productId).eq('channel', channel))
    .unique();
}

export async function resolveSheet(ctx: QueryCtx, house: Doc<'commerceListings'>, variantId: string) {
  if (!house.published || house.channel !== 'house') return null;
  const { productId, snapshot, revision, updatedAt } = house;
  const matches = snapshot.variants.filter((o) => o.id === variantId);
  if (matches.length !== 1) return null;
  const [option] = matches;
  const product = await ctx.db.get(productId);
  if (!product) return null;
  const media = snapshot.imageMedia?.filter((m) => m.variantIds.includes(variantId));
  const image =
    option.image || media?.[0]?.url || (snapshot.variants.length === 1 ? snapshot.images[0] : '');
  if (
    !image ||
    (media && !media.some((m) => m.url === image)) ||
    !/^https:\/\/(?:[a-z0-9-]+\.)*(?:convex\.cloud|convex\.site|louiemae\.com)\//i.test(image)
  )
    return null;

  // Selling holds and stock changes do not change approved specifications.
  // A revoked photograph, discontinued option or changed pack must fail closed.
  let piecesPerPack = product.provider === 'ashcroft' ? 1 : null;
  if (
    product.provider === 'zuo' ||
    (product.provider === 'ashcroft' && house.pricingMode === 'approved_v2')
  ) {
    const variants = await ctx.db
      .query('catVariants')
      .withIndex('by_product', (q) => q.eq('productId', productId))
      .collect();
    const exact = variants.filter(
      (cv) => (product.provider === 'zuo' ? cv._id : cv.legacyVariantId) === variantId
    );
    const [cv] = exact;
    if (
      exact.length !== 1 ||
      cv.availability === 'discontinued' ||
      !media ||
      cv.orderMinimumPacks !== option.minimum ||
      cv.orderIncrementPacks !== option.increment
    )
      return null;
    const assets = await ctx.db
      .query('catMediaAssets')
      .withIndex('by_product', (q) => q.eq('productId', productId))
      .collect();
    const publicIds = assets
      .filter((a) => verifiedImageMatches(a, cv))
      .flatMap((a) =>
        a.derivatives.length
          ? a.derivatives.map((d) => d.storageId)
          : !a.rights.privateOriginal && a.storageId
            ? [a.storageId]
            : []
      );
    const urls = await Promise.all(publicIds.map((id) => ctx.storage.getUrl(id)));
    if (!urls.includes(image)) return null;
    piecesPerPack = cv.piecesPerPack;
  }
  const store = await listing(ctx, productId, 'retail');
  const retail = Boolean(
    store?.published && store.snapshot.variants.some((o) => o.id === variantId)
  );
  // Ashcroft's sell unit may itself be a set of chairs.
  if (product.provider === 'ashcroft') {
    const counts = new Set(
      Array.from(
        (snapshot.name + '\n' + snapshot.facts).matchAll(
          /\b(?:set of |number of chairs:\s*)(\d+)\b/gi
        ),
        (m) => Number(m[1])
      )
    );
    if (counts.size) piecesPerPack = counts.size === 1 ? [...counts][0] : null;
  }
  return specification(
    {
      productId,
      variantId,
      revision,
      updatedAt,
      retail,
      name: snapshot.name,
      category: snapshot.category,
      option: option.name,
      image,
      minimum: option.minimum,
      increment: option.increment,
      piecesPerPack,
      facts: snapshot.facts,
    },
    reviewedUse.find(
      (r) => r.productId === productId && r.variantId === variantId && r.revision === revision
    )
  );
}

// Public projection only. No draft, fulfillment route, quote, price or unfiltered facts.
export const get = query({
  args: { productId: v.string(), variantId: v.string() },
  handler: async (ctx, { productId, variantId }) => {
    const id = ctx.db.normalizeId('commerceProducts', productId);
    if (!id || id !== productId) return null;
    const house = await listing(ctx, id, 'house');
    return house ? resolveSheet(ctx, house, variantId) : null;
  },
});

export const retailOptions = query({
  args: { productId: v.string() },
  handler: async (ctx, { productId }) => {
    const id = ctx.db.normalizeId('commerceProducts', productId);
    if (!id || id !== productId) return [];
    const [house, store] = await Promise.all([
      listing(ctx, id, 'house'),
      listing(ctx, id, 'retail'),
    ]);
    if (!house?.published || !store?.published) return [];
    const live = new Set(store.snapshot.variants.map((o) => o.id));
    const ids = [];
    for (const option of house.snapshot.variants) {
      if (live.has(option.id) && await resolveSheet(ctx, house, option.id)) ids.push(option.id);
    }
    return ids;
  },
});

function cached(ctx: QueryCtx, productId: Id<'commerceProducts'>, variantId: string) {
  return ctx.db.query('houseSpecFiles')
    .withIndex('by_option', q => q.eq('productId', productId).eq('variantId', variantId)).unique();
}

// Re-evaluate public fields and image rights on every read. Never hand out a
// persistent storage URL that would keep working after an option is withdrawn.
const identity = { productId: v.id('commerceProducts'), variantId: v.string() };
export const currentFile = internalQuery({
  args: identity,
  handler: async (ctx, { productId, variantId }) => {
    const house = await listing(ctx, productId, 'house');
    const sheet = house && await resolveSheet(ctx, house, variantId);
    const file = sheet && await cached(ctx, productId, variantId);
    return file && file.source === JSON.stringify(convexToJson(sheet)) ? file.fileId ?? null : null;
  },
});

export const download = action({
  args: identity,
  handler: async (ctx, args): Promise<ArrayBuffer | null> => {
    const id = await ctx.runQuery(internal.specSheets.currentFile, args);
    const blob = id && await ctx.storage.get(id);
    if (!blob || blob.size > 800_000) return null;
    const data = await blob.arrayBuffer();
    return id === await ctx.runQuery(internal.specSheets.currentFile, args) ? data : null;
  },
});

export const record = internalMutation({
  args: { ...identity, source: v.string(), fileId: v.optional(v.id('_storage')), error: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const house = await listing(ctx, a.productId, 'house');
    const sheet = house && await resolveSheet(ctx, house, a.variantId);
    const old = await cached(ctx, a.productId, a.variantId);
    if (!sheet || JSON.stringify(convexToJson(sheet)) !== a.source || (old?.fileId && old.source === a.source)) {
      if (a.fileId) await ctx.storage.delete(a.fileId);
      return;
    }
    const row = { ...a, revision: sheet.revision, generatedAt: Date.now() };
    if (old) {
      if (old.fileId) await ctx.storage.delete(old.fileId);
      await ctx.db.replace(old._id, row);
    } else await ctx.db.insert('houseSpecFiles', row);
  },
});

export const refresh = internalMutation({
  args: { listingId: v.id('commerceListings') },
  handler: async (ctx, { listingId }) => {
    const house = await ctx.db.get(listingId);
    if (!house?.published || house.channel !== 'house') return;
    for (const option of house.snapshot.variants) {
      const args = { productId: house.productId, variantId: option.id };
      const sheet = await resolveSheet(ctx, house, option.id);
      if (!sheet) continue;
      const file = await cached(ctx, house.productId, option.id);
      if (!file?.fileId || file.source !== JSON.stringify(convexToJson(sheet)))
        await ctx.scheduler.runAfter(0, internal.specRender.generate, args);
    }
  },
});

export const sweep = internalMutation({
  args: { cursor: v.union(v.null(), v.string()) },
  handler: async (ctx, { cursor }) => {
    const batch = await ctx.db.query('commerceListings')
      .withIndex('by_channel_published', q => q.eq('channel', 'house').eq('published', true))
      .paginate({ cursor, numItems: 12 });
    for (const [index, item] of batch.page.entries())
      await ctx.scheduler.runAfter(index * 2000, internal.specSheets.refresh, { listingId: item._id });
    if (!batch.isDone) await ctx.scheduler.runAfter(24_000, internal.specSheets.sweep, { cursor: batch.continueCursor });
  },
});

// The staff audit enumerates even options that fail validation or cannot be sold.
export const reviewPage = internalQuery({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    const result = await ctx.db
      .query('commerceListings')
      .withIndex('by_channel_published', (q) => q.eq('channel', 'house').eq('published', true))
      .paginate(paginationOpts);
    const page = [];
    for (const house of result.page) {
      for (const option of house.snapshot.variants) {
        const sheet = await resolveSheet(ctx, house, option.id);
        const file = await cached(ctx, house.productId, option.id);
        page.push({
          cacheStatus: !sheet || !file ? 'missing' : file.source !== JSON.stringify(convexToJson(sheet)) ? 'stale'
            : file.fileId ? 'generated' : 'failed',
          cacheError: file?.error ?? null,
          productId: house.productId,
          variantId: option.id,
          revision: house.revision,
          sheet,
        });
      }
    }
    return { ...result, page };
  },
});
