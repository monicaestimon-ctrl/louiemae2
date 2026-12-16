import { isCollectionId } from './collectionId.js';
import { isComingSoonProduct } from './purchasePolicy.js';

export const STOREFRONT_ORIGIN = 'https://www.louiemae.com';
/** Gallery width on the product page; the server preload uses the same candidates. */
export const PRODUCT_IMAGE_SIZES =
  '(min-width: 1280px) 720px, (min-width: 768px) 56vw, calc(100vw - 40px)';
export const canonicalProductUrl = (id: string) => `${STOREFRONT_ORIGIN}/products/${encodeURIComponent(id)}`;

export function publicProductImage(value: string) {
  try {
    if (/^https:\/\//.test(value)) return new URL(value).protocol === 'https:' ? value : '';
    if (!/^\/(?!\/)/.test(value)) return '';
    return new URL(value, STOREFRONT_ORIGIN).origin === STOREFRONT_ORIGIN ? value : '';
  } catch { return ''; }
}

type MetadataProduct = {
  name: string; description: string; price: number; images: string[]; inStock?: boolean; collection?: string;
  variants?: { id: string; image?: string; priceAdjustment?: number; inStock?: boolean }[];
};

/** Same public metadata contract for the initial document and current client result. */
export function productStructuredData(id: string, product: MetadataProduct, variantId?: string) {
  const selected = variantId ? product.variants?.find(variant => variant.id === variantId)
    : product.variants?.length === 1 ? product.variants[0] : undefined;
  if (variantId && !selected) return null;
  const price = product.price + (selected?.priceAdjustment ?? 0);
  if (!Number.isFinite(price) || price < 0) return null;
  const image = publicProductImage(selected?.image || product.images[0] || '');
  const url = canonicalProductUrl(id);
  return {
    '@context': 'https://schema.org', '@type': 'Product', name: product.name,
    description: product.description, image: image ? [image] : [], url,
    ...(!product.variants?.length || selected ? { offers: {
      '@type': 'Offer', priceCurrency: 'USD', price,
      availability: product.inStock === true && selected?.inStock !== false && !isComingSoonProduct(product) ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock', url,
    } } : {}),
  };
}

const COLLECTION_LABELS: Record<string, string> = {
  furniture: 'Furniture',
  decor: 'Home Decor',
  fashion: 'The Mae Collective',
  kids: 'Louie Kids & Co.',
};
export type ProductCrumb = { name: string; path: string };

/** Home / Collection / Category / Product, as crawlable storefront paths. */
export function productBreadcrumbs(
  id: string,
  product: { name: string; category?: string; collection?: string },
): ProductCrumb[] {
  const crumbs: ProductCrumb[] = [{ name: 'Home', path: '/' }];
  const collection =
    product.collection && isCollectionId(product.collection) ? product.collection : '';
  if (collection) {
    const label = collection.replace(/[-_]+/g, ' ').trim();
    const name = COLLECTION_LABELS[collection] || label[0].toUpperCase() + label.slice(1);
    crumbs.push({ name, path: `/collection/${collection}` });
    if (product.category)
      crumbs.push({
        name: product.category,
        path: `/collection/${collection}?cat=${encodeURIComponent(product.category)}`,
      });
  }
  crumbs.push({ name: product.name, path: `/products/${encodeURIComponent(id)}` });
  return crumbs;
}

/** The schema.org trail for the same visible breadcrumbs. */
export const breadcrumbStructuredData = (crumbs: ProductCrumb[]) => ({
  '@context': 'https://schema.org',
  '@type': 'BreadcrumbList',
  itemListElement: crumbs.map((crumb, index) => ({
    '@type': 'ListItem',
    position: index + 1,
    name: crumb.name,
    item: STOREFRONT_ORIGIN + crumb.path,
  })),
});
