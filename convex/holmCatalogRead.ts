import { approvedAshcroftOffer } from './catAshcroftOffer';
import type { Doc } from './_generated/dataModel';
import type { MutationCtx, QueryCtx } from './_generated/server';
import { ashcroftAvailable, latestFeed } from './ashcroftInventory';
import { ashcroftQuantity } from '../lib/ashcroftInventory';
import baseline from '../docs/house-trade-catalog-20261226.json';
import { ashcroftListingIdentity } from './catAshcroftListingIdentity';
import { availableAshcroftAfterCommitments, currentAshcroftInventory } from './ordInventory';
import { resolveSheet } from './specSheets';
import { listingReady } from './commerceReadiness';
import { assertSellable, isCurrentPrice } from './catCore';
import { isCommerceError } from '../lib/errors';
import { flag } from '../lib/flags';
import { assetsFor, publicAssets } from './holmAssets';
import { freightFor } from '../lib/holmDelivery';
import { launchPrice, retailDelivery } from '../lib/retailLaunch';
import { tradeCents, floorCents } from '../lib/holmPricing';

type Ctx = QueryCtx | MutationCtx;

type FulfillmentVariant = NonNullable<Doc<'commerceListings'>['fulfillment']>[number];

// The checklist identifies public options only. Its historical stock is never evidence.
export const ashcroftEntry = (productId: string) => baseline.products.find(row => row.productId === productId && row.group.startsWith('ashcroft_'));

async function unavailableStock(ctx: QueryCtx, listing: Doc<'commerceListings'>, id: string, now: number) {
  if (listing.pricingMode !== 'approved_v2') {
    const routes = listing.fulfillment?.filter(r => r.id === id);
    return ashcroftQuantity(await latestFeed(ctx), routes?.length === 1 ? routes[0].sku : undefined, now);
  }
  // Use the same selling units and reservations as checkout, even on a stock hold.
  const candidates = await ctx.db.query('catVariants').withIndex('by_product', q => q.eq('productId', listing.productId)).take(201);
  const matches = candidates.filter(cv => cv.legacyVariantId === id);
  if (candidates.length > 200 || matches.length !== 1) return null;
  const [cv] = matches;
  try {
    ashcroftListingIdentity(listing, cv);
    const stock = await currentAshcroftInventory(ctx, cv, now, true);
    return await availableAshcroftAfterCommitments(ctx, cv, stock.availableUnits, now);
  } catch (error) {
    if (!isCommerceError(error)) throw error;
    return null;
  }
}

/**
 * Landed cost of one unit in USD cents: supplier cost, or CJ's landed cost when higher.
 * Ashcroft bills freight separately, so its freight allowance is part of the landed cost.
 */
export function costCents(
  product: Doc<'commerceProducts'>,
  variant: FulfillmentVariant,
  linked: Doc<'products'> | null,
  freight: number
) {
  const supplier = Math.round(variant.cost * (product.draft.usdRate || 1) * 100);
  if (product.provider === 'ashcroft') return supplier > 0 ? supplier + freight : 0;
  const landed = linked?.confirmedLandedCost ?? linked?.estimatedLandedCost;
  return Math.max(supplier, landed ? Math.round(landed * 100) : 0);
}
/** Retail unit price in cents. House-only pieces fall back to the House estimate grossed up. */
function retailCents(variant: FulfillmentVariant) {
  if (variant.retail > 0) return variant.retail;
  return Math.round(variant.commercial / 0.75);
}

/** What pricing a House listing needs besides the listing itself: the CJ product and, for
 * Ashcroft, the louiemae.com listing and its freight/delivery rate. */
export async function pricingParts(ctx: Ctx, product: Doc<'commerceProducts'>, listing: Doc<'commerceListings'>) {
  const linked = product.cjProductId ? await ctx.db.get(product.cjProductId) : null;
  // Ashcroft pieces use the louiemae.com price as retail: the storefront builds the freight
  // allowance into it (see storefrontListing), so trade at 25% off carries freight too.
  const store =
    product.provider === 'ashcroft'
      ? await ctx.db
          .query('commerceListings')
          .withIndex('by_product_channel', (q) => q.eq('productId', product._id).eq('channel', 'retail'))
          .unique()
      : null;
  const named = store?.snapshot ?? listing.snapshot;
  const rate = product.provider === 'ashcroft' ? retailDelivery(named.category, named.name) : null;
  return { linked, store, rate };
}

export function variantFreight(route: FulfillmentVariant, rate: ReturnType<typeof retailDelivery>) {
  return rate ? { cents: rate.freight, known: true } : freightFor(route.sku);
}

// includeUnfunded is for owner diagnostics and internal index preparation;
// customer reads and quotes omit it. Internal candidates never grant eligibility.
export async function pricedListing(ctx: Ctx, listing: Doc<'commerceListings'>, includeUnfunded = false) {
  const product = await ctx.db.get(listing.productId);
  if (!product || product.provider === 'zuo') return null;
  const entry = product.provider === 'ashcroft' ? ashcroftEntry(product._id) : undefined;
  if (!includeUnfunded && entry?.group === 'ashcroft_additional') return null;
  if (product.provider === 'ashcroft' && listing.pricingMode === 'approved_v2') {
    const variants = [];
    if (!flag('TRADE_CHECKOUT_V2_ENABLED')) return null;
    for (const option of listing.snapshot.variants) {
      try {
        const offer = await approvedAshcroftOffer(ctx, listing, option.id, 'trade');
        if (offer.capacity < option.minimum) continue;
        const cost = offer.cv.currentCostRevisionId ? await ctx.db.get(offer.cv.currentCostRevisionId) : null;
        variants.push({ ...option, offerAvailable: true, retail: offer.economics.retailApproved ? offer.economics.retailMinor : 0,
          cost: cost?.wholesaleMinor ?? 0, sku: offer.cv.supplierSku, freightKnown: true,
          trade: offer.price.packPriceMinor, floor: offer.economics.minimumTradeMinor });
      } catch (error) { if (!isCommerceError(error)) throw error; }
    }
    return variants.length ? { product, listing, variants, inStock: true } : null;
  }
  // The pre-feed legacy fallback cannot confirm inventory for the original House options.
  const ready = await listingReady(ctx, product, listing) &&
    (entry?.group !== 'ashcroft_original' || !!await latestFeed(ctx));
  if (!ready && !includeUnfunded) return null;
  const { linked, store, rate } = await pricingParts(ctx, product, listing);
  const availableOptions = await Promise.all(listing.snapshot.variants.map(async sv => {
    const available = product.provider !== 'ashcroft' || await ashcroftAvailable(ctx, listing.fulfillment?.find(f => f.id === sv.id)?.sku, listing.snapshot.description, sv.minimum);
    return available || includeUnfunded ? { ...sv, offerAvailable: ready && available } : null;
  }));
  const variants = availableOptions.filter(sv => sv !== null).flatMap((sv) => {
    const route = listing.fulfillment?.find((f) => f.id === sv.id);
    if (!route) return [];
    const base = store?.snapshot.variants.find((v) => v.id === sv.id)?.price || retailCents(route);
    if (base <= 0) return [];
    const retail = rate ? launchPrice(base, rate.freight, rate.delivery) : base;
    const freight = variantFreight(route, rate);
    const rateToUsd = product.draft.usdRate;
    const conversionKnown = Number.isFinite(route.cost) && route.cost > 0
      && /^[A-Z]{3}$/.test(product.draft.currency)
      && Number.isFinite(rateToUsd) && rateToUsd > 0
      && (product.draft.currency !== 'USD' || rateToUsd === 1);
    const computedCost = conversionKnown ? costCents(product, route, linked, freight.cents) : 0;
    const cost = Number.isSafeInteger(computedCost) && computedCost > 0 ? computedCost : 0;
    const trade = tradeCents(retail, cost);
    // A displayed/quoted legacy offer must fund its known cost floor. Unknown costs
    // and floors above retail are unavailable, never zero-price or clipped offers.
    if (trade <= 0 && !includeUnfunded) return [];
    return [{ ...sv, retail, cost, sku: route.sku, freightKnown: freight.known, trade, floor: floorCents(cost) }];
  });
  return variants.length ? { product, listing, variants, inStock: linked?.inStock !== false } : null;
}

/** Resolve a House listing through the same current authority for pages and saved identities. */
export async function catalogItem(ctx: QueryCtx, listing: Doc<'commerceListings'>, trade: boolean, now: number, includeUnavailable = false) {
  const product = await ctx.db.get(listing.productId);
  if (!product || !listing.published || listing.channel !== 'house') return null;
  const entry = product.provider === 'ashcroft' ? ashcroftEntry(product._id) : undefined;
  if (entry?.group === 'ashcroft_additional') return null;
  const s = listing.snapshot;
  // A private price revision or the internal legacy pricing basis isn't a public comparison.
  const store = await ctx.db.query('commerceListings')
    .withIndex('by_product_channel', q => q.eq('productId', product._id).eq('channel', 'retail')).unique();
  const publicOption = (id: string) => store?.published && !store.planningOnly
    ? store.snapshot.variants.find(v => v.id === id) : undefined;
  let variants: { id: string; name: string; image?: string; minimum: number; increment: number; piecesPerPack?: number; stockStatus?: 'below_minimum' | 'unconfirmed'; retail: number | null; trade: number | null }[] = [];
  let inStock = true;
  if (product.provider === 'zuo') {
    if (!flag('TRADE_CHECKOUT_V2_ENABLED')) return null;
    for (const option of s.variants) {
      const id = ctx.db.normalizeId('catVariants', option.id);
      if (!id) continue;
      try {
        const cv = await assertSellable(ctx, id, 'estimate', now, 'trade');
        const retail = cv.retailPriceRevisionId ? await ctx.db.get(cv.retailPriceRevisionId) : null;
        const approved = cv.tradePriceRevisionId ? await ctx.db.get(cv.tradePriceRevisionId) : null;
        if (cv.productId !== product._id ||
          !isCurrentPrice(approved, id, 'trade', now) || approved.packPriceMinor !== option.price) continue;
        variants.push({ id, name: option.name, image: option.image, minimum: cv.orderMinimumPacks,
          increment: cv.orderIncrementPacks, piecesPerPack: cv.piecesPerPack, retail: process.env.RETAIL_ZUO_CHECKOUT_ENABLED === 'true' &&
            isCurrentPrice(retail, id, 'retail', now) && publicOption(id)?.price === retail.packPriceMinor
            ? retail.packPriceMinor : null, trade: trade ? approved.packPriceMinor : null });
      } catch (error) {
        if (!isCommerceError(error)) throw error;
      }
    }
  } else {
    const priced = await pricedListing(ctx, listing);
    inStock = priced?.inStock ?? false;
    variants = (priced?.variants ?? []).map(x => {
      const match = publicOption(x.id);
      const rate = match && store && product.provider === 'ashcroft' && store.pricingMode !== 'approved_v2'
        ? retailDelivery(store.snapshot.category, store.snapshot.name) : null;
      const amount = match && rate ? launchPrice(match.price, rate.freight, rate.delivery) : match?.price;
      return { id: x.id, name: x.name, image: x.image,
        minimum: x.minimum, increment: x.increment,
        retail: x.retail > 0 && amount === x.retail && match?.minimum === x.minimum && match.increment === x.increment ? x.retail : null,
        trade: trade ? x.trade : null };
    });
  }
  // Original House options stay discoverable with the same documentary safeguards
  // as saved links. No inventory or pricing hold can turn this into a priced offer.
  if (product.provider === 'ashcroft' && variants.length < s.variants.length) {
    for (const option of s.variants) {
      if (variants.some(v => v.id === option.id)) continue;
      if (!includeUnavailable && (entry?.group !== 'ashcroft_original' || entry.variantId !== option.id)) continue;
      const sheet = await resolveSheet(ctx, listing, option.id);
      if (!sheet) continue;
      const count = await unavailableStock(ctx, listing, option.id, now);
      if (!includeUnavailable && count !== null && count >= option.minimum) continue;
      variants.push({ id: option.id, name: option.name, minimum: option.minimum, increment: option.increment,
        image: sheet.image, retail: null, trade: null,
        stockStatus: count !== null && count < option.minimum ? 'below_minimum' : 'unconfirmed' });
    }
  }
  if (!variants.length) return null;
  const imageMedia = s.imageMedia?.filter(m => m.variantIds.some(id => variants.some(v => v.id === id)));
  return { id: product._id, name: s.name, description: s.description, category: s.category,
    images: imageMedia ? imageMedia.map(m => m.url) : s.images, imageMedia, facts: s.facts,
    assets: await publicAssets(ctx, (await assetsFor(ctx, product._id)) ?? undefined, s.facts), inStock, variants,
    checkoutMode: product.provider === 'zuo' || listing.pricingMode === 'approved_v2' ? 'v2' as const : 'quote' as const };
}

