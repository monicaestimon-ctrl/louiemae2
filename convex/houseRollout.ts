import { v } from 'convex/values';
import { proposeCategory } from '../lib/catCategory';
import { commitCategories } from './catCategories';
import { mutation, query, type QueryCtx } from './functions';
import type { Doc } from './_generated/dataModel';
import baseline from '../docs/house-trade-catalog-20261226.json';
import { commerceErrorData, CommerceError } from '../lib/errors';
import { flag } from '../lib/flags';
import { assertPackVariant } from '../lib/catUnits';
import { retailDelivery } from '../lib/retailLaunch';
import { requireDeliveryRole } from './dlvAccess';
import { requireCjAdminIdentity } from './cjAdminAccess';
import { digest } from './dlvSecurity';
import { audit } from './sysCore';
import { gates, prepareAshcroftReview, publishReviewed, reconcileCanonicalIdentity } from './catPublication';
import { assertSellable } from './catCore';
import { assertLineMechanism, supplierPolicies } from './catPolicies';
import { verifiedImageMatches, verifyAsset } from './catMedia';
import { ashcroftListingIdentity } from './catAshcroftListingIdentity';
import { currentInventory, currentAshcroftInventory, availableAfterCommitments, availableAshcroftAfterCommitments } from './ordInventory';
import { pricingReview } from './catPricingReview';
import { marginReport } from './houseRolloutMargin';
import { discoveryProjection, sameDiscovery, syncDiscovery } from './holmDiscoveryMaintenance';
import { syncDiscoveryOffers } from './holmDiscoveryOffers';

const itemArgs = { productId: v.string(), variantId: v.string(), zip: v.string() };
type Target = { productId: string; variantId: string; zip: string; packs?: number; creditMinor?: number };
const detail = (e: unknown) => commerceErrorData(e)?.detail ?? (e instanceof Error ? e.message : 'Review required');
const getListing = (ctx: QueryCtx, id: Doc<'commerceProducts'>['_id'], channel: 'house' | 'retail') =>
  ctx.db.query('commerceListings').withIndex('by_product_channel', q => q.eq('productId', id).eq('channel', channel)).unique();

async function inventory(ctx: QueryCtx, cv: Doc<'catVariants'>, zuo: boolean, now: number) {
  if (!zuo) {
    const { feed, availableUnits } = await currentAshcroftInventory(ctx, cv, now, true);
    if (now >= feed.observedAt + 72 * 3600000) throw new Error('Ashcroft observation expired');
    return { revision: feed._id, observedAt: feed.observedAt, basis: 'selling_unit', sourcePacks: availableUnits,
      availablePacks: await availableAshcroftAfterCommitments(ctx, cv, availableUnits, now) };
  }
  const { revision, view } = await currentInventory(ctx, cv, now);
  if (!revision || revision.variantId !== cv._id || !view.current || view.availablePacks === null
    || !revision.confirmed || revision.kind !== 'available_to_sell')
    throw new Error('Current confirmed available-to-sell warehouse count and pack basis required');
  return { revision: revision._id, observedAt: revision.observedAt, basis: revision.unitBasis, sourcePacks: view.availablePacks,
    availablePacks: view.automatic ? await availableAfterCommitments(ctx, cv, view.availablePacks, now) : 0 };
}

function published(listing: Doc<'commerceListings'> | null, cv: Doc<'catVariants'>, variantId: string, price: number | null, revision: number) {
  const option = listing?.snapshot.variants[0];
  return !!listing?.published && !listing.planningOnly && listing.pricingMode === 'approved_v2' && listing.revision === revision
    && listing.snapshot.variants.length === 1 && option?.id === variantId && option.price === price
    && option.minimum === cv.orderMinimumPacks && option.increment === cv.orderIncrementPacks
    && listing.fulfillment?.length === 1 && listing.fulfillment[0].id === variantId && listing.fulfillment[0].sku === cv.supplierSku;
}

async function indexed(ctx: QueryCtx, house: Doc<'commerceListings'>, cv: Doc<'catVariants'>) {
  const index = await ctx.db.query('holmDiscoveryIndex').withIndex('by_listing', q => q.eq('listingId', house._id)).unique();
  const offers = await ctx.db.query('holmDiscoveryOffers').withIndex('by_listing', q => q.eq('listingId', house._id)).take(2);
  return sameDiscovery(index, discoveryProjection(house)) && offers.length === 1 && offers[0].variantId === house.snapshot.variants[0].id
    && offers[0].tradeRevisionId === cv.tradePriceRevisionId && offers[0].retailRevisionId === cv.retailPriceRevisionId;
}

async function inspect(ctx: QueryCtx, a: Target) {
  const entry = baseline.products.find(row => row.productId === a.productId && row.variantId === a.variantId);
  if (!entry || !/^\d{5}$/.test(a.zip) || !Number.isSafeInteger(a.creditMinor ?? 0) || (a.creditMinor ?? 0) < 0
    || !Number.isSafeInteger(a.packs ?? 1) || (a.packs ?? 1) < 1 || (a.packs ?? 1) > 10000)
    throw new CommerceError('INVALID_INPUT', 'Choose one exact checklist option, ZIP and valid quantity/credit');
  const now = Date.now();
  const zuo = entry.group === 'zuo_planning';
  const monitored = !zuo && entry.group !== 'ashcroft_original';
  const base = { ...entry, baselineStatus: entry.status, zip: a.zip, checkedAt: now, owner: 'Monica',
    nextReviewAt: now + 86400000, monitored, status: 'blocked', reviewHash: null };
  const productId = ctx.db.normalizeId('commerceProducts', a.productId);
  const product = productId && await ctx.db.get(productId);
  if (!product || product.provider !== (zuo ? 'zuo' : 'ashcroft'))
    return { ...base, reasons: ['Checklist product missing or supplier changed'] };
  // Publication replaces a whole channel snapshot. Never drop or add an unreviewed sibling.
  const variants = await ctx.db.query('catVariants').withIndex('by_product', q => q.eq('productId', product._id)).take(2);
  const cv = variants[0];
  if (variants.length !== 1 || (zuo ? cv._id : cv.legacyVariantId) !== a.variantId)
    return { ...base, reasons: ['Missing, changed or ambiguous canonical identity. Reconcile before publication.'] };
  const issues: string[] = [], stockReasons: string[] = [], quoteReasons: string[] = [];
  const packs = a.packs ?? cv.orderMinimumPacks;
  const [retail, house, review, policies, media, mappings] = await Promise.all([
    getListing(ctx, product._id, 'retail'), getListing(ctx, product._id, 'house'), pricingReview(ctx, cv._id),
    supplierPolicies(ctx, cv.supplierId, now),
    ctx.db.query('catMediaAssets').withIndex('by_product', q => q.eq('productId', product._id)).collect(),
    ctx.db.query('catRetailMappings').withIndex('by_holm_variant', q => q.eq('holmProductId', product._id)
      .eq('holmVariantId', a.variantId).eq('status', 'active')).take(2),
  ]);
  const flags = ['CATALOG_PUBLICATION_V2_ENABLED', 'HOLM_TRADE_ONLY_ENABLED', 'DELIVERY_AUTOMATION_ENABLED',
    'TRADE_CHECKOUT_V2_ENABLED', ...(!zuo ? ['RETAIL_ZUO_CHECKOUT_ENABLED' as const] : [])] as const;
  for (const name of flags) if (!flag(name)) issues.push(`${name} disabled`);
  if (monitored) issues.push('Additional Ashcroft option for monitoring only');
  if (zuo && flag('EDI_ZUO_ENABLED')) issues.push('Manual Zuo ordering required. EDI enabled');
  if (review.supplierCode !== product.provider || cv.fulfillmentRoute !== `manual_dealer_${product.provider}`)
    issues.push('Supplier or manual fulfillment route mismatch');
  if (mappings.length !== 1 || mappings[0].retailProductId !== product._id || mappings[0].retailVariantId !== a.variantId
    || mappings[0].effectiveFrom > now || (mappings[0].effectiveTo ?? Infinity) <= now) issues.push('Verify exact active canonical mapping');
  if (!retail?.published || retail.snapshot.variants.length !== 1 || retail.snapshot.variants[0].id !== a.variantId
    || (house && (house.snapshot.variants.length !== 1 || house.snapshot.variants[0].id !== a.variantId)))
    issues.push('Channel option scope changed or retail source missing');
  const { piecesPerPack, orderMinimumPacks, orderIncrementPacks, supplierSku } = cv;
  try { assertPackVariant({ piecesPerPack, orderMinimumPacks, orderIncrementPacks }); }
  catch (e) { issues.push(detail(e)); }
  if (!supplierSku.trim()) issues.push('SKU missing');
  const skuMatches = await ctx.db.query('catVariants').withIndex('by_identity', q =>
    q.eq('supplierId', cv.supplierId).eq('supplierSku', supplierSku).eq('packId', cv.packId)).take(2);
  if (skuMatches.length !== 1 || skuMatches[0]._id !== cv._id) issues.push('Conflicting supplier SKU and pack identity');
  if (zuo) {
    const staged = product.zuoStaging;
    const draft = product.draft.variants.filter(row => row.id === cv._id);
    const option = retail?.snapshot.variants[0];
    if (!staged || staged.excluded || staged.sku !== supplierSku || staged.pack !== piecesPerPack || staged.unitsPerSellUnit !== piecesPerPack
      || draft.length !== 1 || draft[0].sku !== supplierSku || draft[0].minimum !== orderMinimumPacks || draft[0].increment !== orderIncrementPacks
      || option?.minimum !== orderMinimumPacks || option.increment !== orderIncrementPacks)
      issues.push('Zuo included staging, SKU, pack and order quantities must agree');
  } else {
    for (const listing of [retail, house]) if (listing) {
      try { ashcroftListingIdentity(listing, cv); } catch (e) { issues.push(detail(e)); }
    }
  }
  for (const p of policies) if ((p.scope.all || p.scope.skus?.includes(supplierSku)) &&
    ['media', 'map', 'trade', 'private_label'].includes(p.kind) && p.status !== 'documented')
    issues.push(`Supplier ${p.kind} terms ${p.status}`);
  try { await assertLineMechanism(ctx, cv._id, 'trade'); } catch (e) { issues.push(detail(e)); }
  const images = media.filter(m => m.role === 'hero' && verifiedImageMatches(m, cv));
  const ids = images.flatMap(m => [...m.derivatives.filter(d => d.width > 0).map(d => d.storageId),
    ...(!m.rights.privateOriginal && m.storageId ? [m.storageId] : [])]);
  if (!(await Promise.all(ids.map(id => ctx.storage.getUrl(id)))).some(Boolean)) issues.push('No usable verified hero for this option');
  let stage = null;
  try {
    const g = await gates(ctx, product._id);
    stage = g.meta.stage;
    if (stage !== 'ready' && stage !== 'published') issues.push(`Publication stage ${stage} requires review`);
    if (g.meta.supplierId !== cv.supplierId) issues.push('Catalog supplier mismatch');
    if (!zuo && review.economics.ok && 'basketBasis' in review.economics.result) {
      const next = retailDelivery(g.meta.navCategory, g.meta.louieMaeName);
      const basis = review.economics.result.basketBasis;
      if (next?.freight !== basis.freightMinor || next.delivery !== basis.deliveryMinor) issues.push('Reviewed content changes delivery economics');
    }
    issues.push(...Object.values(g.gates).flat());
  } catch (e) { issues.push(detail(e)); }
  let stock = null;
  try {
    stock = await inventory(ctx, cv, zuo, now);
    if (stock.availablePacks < packs) stockReasons.push('Available quantity below requested packs after commitments');
    if (!zuo && !['unknown', 'in_stock'].includes(cv.availability)) stockReasons.push('Refresh recorded Ashcroft availability');
  } catch (e) { stockReasons.push(detail(e)); }
  for (const channel of (zuo ? ['trade'] : ['retail', 'trade']) as ('retail' | 'trade')[]) {
    try { await assertSellable(ctx, cv._id, 'publish', now, channel); }
    catch (e) {
      const code = commerceErrorData(e)?.code;
      (code === 'STOCK_UNAVAILABLE' ? stockReasons : code === 'DELIVERY_QUOTE_REQUIRED' ? quoteReasons : issues).push(detail(e));
    }
  }
  const retailMinor = review.prices.retail?.packPriceMinor ?? null, tradeMinor = review.prices.trade?.packPriceMinor ?? null;
  if (!retailMinor) issues.push('Current approved retail price missing');
  if (!tradeMinor) issues.push('Current approved trade price missing');
  let margin = null;
  try {
    margin = await marginReport(ctx, review, a.zip, packs, a.creditMinor ?? 0);
    issues.push(...margin.problems);
    quoteReasons.push(...margin.quoteReasons);
  } catch (e) { issues.push(detail(e)); }
  const current = published(house, cv, a.variantId, tradeMinor, product.revision)
    && (zuo || published(retail, cv, a.variantId, retailMinor, product.revision));
  const discovered = !!(current && house && await indexed(ctx, house, cv));
  const status = issues.length ? 'blocked' : stockReasons.length ? 'stock-held' : quoteReasons.length ? 'quote-required'
    : discovered ? 'live' : 'ready';
  const reasons = [...new Set([...issues, ...stockReasons, ...quoteReasons])];
  const action = current ? 'reindex' : zuo ? 'publish-house' : 'publish-both';
  const reviewHash = status === 'ready' && a.packs === undefined && !a.creditMinor
    ? await digest({ action, product, pricing: review.reviewHash, policies, media, mappings, stock, margin, service: await ctx.db.query('sysConfig')
      .withIndex('by_kind_key_version', q => q.eq('kind', 'serviceLevel').eq('key', 'delivery-curbside')).order('desc').take(50) }) : null;
  return { ...base, status, reasons, stage, reviewHash, action: reviewHash ? action : null, productRevision: product.revision,
    canonicalId: cv._id, supplierSku, piecesPerPack, orderMinimumPacks, orderIncrementPacks, stock,
    currentlyPublished: !!house?.published, discovered, retailPlanningOnly: !!retail?.planningOnly,
    availability: stock === null ? 'unverified' : stock.availablePacks < packs ? 'below_quantity' : 'sufficient',
    pricingBasis: zuo ? 'pack' : 'selling_unit', mapApplicability: review.cost?.mapApplicability ?? 'unknown',
    mapMinor: review.cost?.mapMinor ?? null, mapUnitBasis: review.cost?.mapUnitBasis ?? null,
    retailMinor, tradeMinor, reductionMinor: retailMinor && tradeMinor ? retailMinor - tradeMinor : null,
    reductionBps: retailMinor && tradeMinor ? Math.round((retailMinor - tradeMinor) * 10000 / retailMinor) : null,
    margin, policyIds: policies.map(p => p._id), costId: cv.currentCostRevisionId ?? null,
    retailPriceId: review.prices.retail?._id ?? null, tradePriceId: review.prices.trade?._id ?? null };
}

export const review = query({
  args: { ...itemArgs, packs: v.optional(v.number()), creditMinor: v.optional(v.number()) },
  handler: async (ctx, a) => {
    await requireDeliveryRole(ctx, 'finance');
    return inspect(ctx, a);
  },
});

// An owner reviews the actual stored photos before any approval. Only unchanged
// originals with a single selling unit and existing public image rights qualify.
async function originalReview(ctx: QueryCtx, id: string) {
  const entry = baseline.products.find(p => p.group === 'ashcroft_original' && p.productId === id);
  const productId = ctx.db.normalizeId('commerceProducts', id);
  if (!entry || !productId) return null;
  const product = await ctx.db.get(productId);
  if (!product || product.provider !== 'ashcroft') return null;
  const d = product.draft;
  if (entry.name !== d.name || !d.imagesApproved || !d.referencePermission || !d.factsApproved ||
      !d.images.length || d.images.length > 12 || d.variants.length !== 1) return null;
  const [cv, other] = await ctx.db.query('catVariants').withIndex('by_product', q => q.eq('productId', productId)).take(2);
  if (!cv || other || cv.availability === 'discontinued' || cv.legacyVariantId !== entry.variantId ||
      d.variants[0].id !== entry.variantId || cv.supplierSku !== d.variants[0].sku) return null;
  for (const channel of ['house', 'retail'] as const) {
    const listing = await getListing(ctx, productId, channel);
    if (!listing?.published || listing.pricingMode || listing.snapshot.variants.length !== 1 ||
        JSON.stringify(listing.snapshot.images) !== JSON.stringify(d.images)) return null;
    try { ashcroftListingIdentity(listing, cv); } catch { return null; }
  }
  const { category } = proposeCategory(d.category + ' ' + d.name);
  if (category !== 'furniture' && category !== 'decor') return null;
  const meta = await ctx.db.query('catProductMeta').withIndex('by_product', q => q.eq('productId', productId)).unique();
  if (meta && (meta.stage !== 'imported_draft' || !['review_required', category].includes(meta.commissionCategory))) return null;
  const assets = await ctx.db.query('catMediaAssets').withIndex('by_product', q => q.eq('productId', productId)).collect();
  const photos = [];
  for (const [i, source] of d.images.entries()) {
    const matches = assets.filter(a => a.variantId === cv._id && a.sourceUrl === source && a.storageId &&
      a.role === (i === 0 ? 'hero' : 'gallery') && a.status !== 'rejected');
    const a = matches[0];
    if (matches.length !== 1 || !a.storageId || d.referenceImages.includes(source) || a.rights.privateOriginal ||
        a.rights.attributionRequired || !a.rights.evidenceRef || !a.rights.basis.trim() ||
        (a.status === 'verified' && !verifiedImageMatches(a, cv))) return null;
    const url = await ctx.storage.getUrl(a.storageId);
    if (!url) return null;
    photos.push({ id: a._id, url, hash: a.contentHash, rights: a.rights, verified: a.status === 'verified',
      alt: a.altText || (i ? d.name + ' — view ' + (i + 1) : d.name) });
  }
  if (photos.every(p => p.verified)) return null;
  const review = { productId, revision: product.revision, variantId: cv._id, sku: cv.supplierSku, pack: cv.packId,
    color: cv.color ?? d.variants[0].name, name: d.name, category, photos };
  return { ...review, hash: await digest(review) };
}

export const originalReviews = query({
  args: { offset: v.number() },
  handler: async (ctx, { offset }) => {
    await requireCjAdminIdentity(ctx);
    const originals = baseline.products.filter(p => p.group === 'ashcroft_original');
    if (!Number.isInteger(offset) || offset < 0 || offset >= originals.length) throw new CommerceError('INVALID_INPUT');
    const page = originals.slice(offset, offset + 8);
    const rows = await Promise.all(page.map(p => originalReview(ctx, p.productId)));
    return { total: originals.length, rows: rows.filter(r => r !== null) };
  },
});

// One transaction per product. Reuse the ordinary audited staff mutations.
// No cost, price, manual release or publication decisions are made here.
export const approveOriginalContent = mutation({
  args: { productId: v.id('commerceProducts'), hash: v.string(), alt: v.array(v.string()) },
  handler: async (ctx, args): Promise<void> => {
    const actor = await requireCjAdminIdentity(ctx);
    const row = await originalReview(ctx, args.productId);
    if (!row || row.hash !== args.hash || args.alt.length !== row.photos.length)
      throw new CommerceError('INVALID_INPUT', 'The product changed. Review the current photos again.');
    const { productId, variantId } = row;
    const reason = 'Owner reviewed original House selling unit, category and approved listing photos';
    const approver = await requireDeliveryRole(ctx, 'approver');
    await prepareAshcroftReview(ctx, { productId, expectedRevision: row.revision, reason }, approver);
    await reconcileCanonicalIdentity(ctx, { productId, variantIds: [variantId] }, actor, true);
    await commitCategories(ctx, { productIds: [productId], category: row.category, reason }, actor);
    for (const [i, photo] of row.photos.entries()) {
      if (photo.verified) continue;
      await verifyAsset(ctx, { assetId: photo.id, altText: args.alt[i], sku: row.sku,
        color: row.color, pack: row.pack, approve: true }, actor);
    }
  },
});

// Exactly one reviewed product in a serializable transaction. The shared
// publication handler checks flags and every publication gate after owner auth.
export const activate = mutation({
  args: { ...itemArgs, expectedHash: v.string(), reason: v.string() },
  handler: async (ctx, a): Promise<{ productId: string; action: string; listingId: string }> => {
    const actor = await requireCjAdminIdentity(ctx);
    if (a.reason.trim().length < 10 || a.reason.length > 1000) throw new CommerceError('INVALID_INPUT', 'Document the reviewed release decision');
    const row = await inspect(ctx, a);
    if (!row.reviewHash || row.reviewHash !== a.expectedHash || !('action' in row) || !row.action)
      throw new CommerceError('PRICE_CHANGED', 'Review changed or blocked. Refresh the read-only report.');
    const cv = await ctx.db.get(row.canonicalId);
    if (!cv) throw new CommerceError('INVALID_INPUT');
    const productId = cv.productId;
    if (row.action !== 'reindex') {
      const [result] = await publishReviewed(ctx, {
        productIds: [productId], channels: row.action === 'publish-house' ? ['house'] : ['retail', 'house'],
      }, actor);
      if (result.variants !== 1 || result.skipped.length) throw new CommerceError('INVALID_INPUT', 'Publication scope changed');
    }
    const listing = await getListing(ctx, productId, 'house');
    if (!listing || !published(listing, cv, a.variantId, row.tradeMinor, row.productRevision))
      throw new CommerceError('PRICE_CHANGED', 'Published option differs from review');
    await syncDiscovery(ctx, listing._id, discoveryProjection(listing));
    await syncDiscoveryOffers(ctx, listing._id);
    if (!await indexed(ctx, listing, cv)) throw new CommerceError('INVALID_INPUT', 'Discovery verification failed');
    await audit(ctx, { actor: actor.email, action: `house.rollout.${row.action}`, entityTable: 'commerceProducts', entityId: productId,
      reason: a.reason.trim(), after: { variantId: a.variantId, reviewHash: row.reviewHash, listingId: listing._id, zip: a.zip } });
    return { productId, action: row.action, listingId: listing._id };
  },
});
