import type { Doc } from './_generated/dataModel';

export function verifiedImageMatches(asset: Doc<'catMediaAssets'>, cv: Doc<'catVariants'>) {
  return asset.productId === cv.productId && (!asset.variantId || asset.variantId === cv._id)
    && asset.status === 'verified' && !!asset.storageId
    && (asset.role === 'hero' || asset.role === 'gallery')
    && !!asset.rights.basis.trim() && asset.altText.trim().length >= 8
    && asset.verifiedAgainst?.sku.trim() === cv.supplierSku
    && asset.verifiedAgainst?.pack?.trim() === cv.packId
    && (!cv.color || asset.verifiedAgainst?.color?.trim().toLowerCase() === cv.color.trim().toLowerCase());
}
