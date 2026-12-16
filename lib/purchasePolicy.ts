/**
 * Launch purchase policy, shared by every storefront surface.
 *
 * Only Ashcroft and Zuo home furniture and decor can be bought. Clothing (The Mae Collective and
 * Louie Kids & Co.) is Coming Soon: those collections show Coming Soon cards and nothing in them
 * can be added to the cart. The server enforces the same rule independently at checkout
 * (`retailLaunch.createSnapshot` accepts only published, priced Ashcroft listings, and Zuo checkout
 * requires a current approved price), so this module keeps the UI honest rather than being the
 * only guard.
 */
export const COMING_SOON_COLLECTIONS: ReadonlySet<string> = new Set(['fashion', 'kids']);

export const isComingSoonCollection = (collection: string | undefined): boolean =>
  !!collection && COMING_SOON_COLLECTIONS.has(collection);

type PurchaseCandidate = {
  fulfillmentProvider?: string;
  collection?: string;
  variants?: ReadonlyArray<{ id: string }>;
};

/** Clothing at launch: a Coming Soon collection, or Trendsi variants whatever collection a listing claims. */
export function isComingSoonProduct(product: Omit<PurchaseCandidate, 'fulfillmentProvider'>): boolean {
  return (
    isComingSoonCollection(product.collection) ||
    !!product.variants?.some((variant) => variant.id.startsWith('trendsi-'))
  );
}

/** True only for Ashcroft or Zuo items that are not Coming Soon clothing. */
export function isPurchasableProduct(product: PurchaseCandidate | null | undefined): boolean {
  if (!product) return false;
  if (product.fulfillmentProvider !== 'ashcroft' && product.fulfillmentProvider !== 'zuo')
    return false;
  return !isComingSoonProduct(product);
}
