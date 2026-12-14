import { isLighting } from '../lib/catCategory';
import type { Doc } from './_generated/dataModel';

export type RetailCollection = 'furniture' | 'decor';
export type RetailListingCollection = RetailCollection | 'none';

export const isRetailCollection = (value: string | undefined): value is RetailCollection =>
  value === 'furniture' || value === 'decor';

/**
 * Single authoritative derivation of a retail listing's indexed collection (`furniture` | `decor` | `none`).
 * Used by every listing writer (`commerce.publish`, `catPublication.publish`,
 * `catPublication.publishPlanning`, `catPublication.rollback`), category writers
 * (`catCategories.commit`, `catAshcroftCutover.ensureMeta`), the automatic collection backfill,
 * and live storefront card derivation.
 *
 * Returns `'none'` for non-storefront providers (e.g. `cj`, `owner_managed`) so they leave the
 * legacy `collection === undefined` index range without ever being queried by `storefrontPreview`.
 */
export function retailCollectionFor(
  product: Pick<Doc<'commerceProducts'>, 'provider'>,
  meta: Pick<Doc<'catProductMeta'>, 'commissionCategory'> | null | undefined,
  snapshot: Pick<Doc<'commerceListings'>['snapshot'], 'category' | 'name'>
): RetailListingCollection {
  if (product.provider === 'ashcroft') {
    return meta?.commissionCategory === 'decor' || isLighting(`${snapshot.category} ${snapshot.name}`)
      ? 'decor'
      : 'furniture';
  }
  if (product.provider === 'zuo') {
    return meta?.commissionCategory === 'decor' ? 'decor' : 'furniture';
  }
  return 'none';
}
