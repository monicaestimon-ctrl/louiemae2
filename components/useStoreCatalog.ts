import { useEffect, useMemo } from 'react';
import { usePaginatedQuery } from 'convex/react';
import { api } from '../convex/_generated/api';
import { buildCatalogCategoryFilter, matchesCatalogCategoryFilter, getCategoryLabel } from '../lib/productCategories';
import type { CollectionConfig, Product } from '../types';
import { usePendingTimeout } from '../contexts/usePendingTimeout';

export type StoreCardProduct = Pick<Product, 'id' | 'name' | 'images' | 'imageMedia' | 'price' | 'category' | 'isNew' | 'inStock'> & { variantCount: number };
export type StoreSort = 'newest' | 'price-asc' | 'price-desc' | 'featured';

/** Read bounded storefront pages, retaining loaded cards if a later page stalls. */
export function useStoreCatalog(config: CollectionConfig, category: string, ready: boolean, sort?: StoreSort, previewLimit?: number) {
  const categoryFilter = useMemo(() => category === 'All' ? undefined : buildCatalogCategoryFilter(category, config), [category, config]);
  const page = usePaginatedQuery(api.catalog.storefrontPage,
    ready ? { collection: config.id, categoryFilter, sort } : 'skip', { initialNumItems: previewLimit ?? 25 });
  const retailEnabled = ready && ['furniture', 'decor'].includes(config.id);
  const retailArgs = retailEnabled
    ? previewLimit
      ? { collection: config.id, limit: previewLimit }
      : { collection: config.id }
    : 'skip';
  const retail = usePaginatedQuery(api.retailLaunch.storefrontPage, retailArgs, { initialNumItems: previewLimit ?? 100 });
  const { status: retailStatus, loadMore: loadMoreRetail } = retail;
  useEffect(() => {
    // Bounded previews (e.g. homepage 6-card rail) stop after 1 bounded query; full grids load remaining retail pages.
    if (retailEnabled && !previewLimit && retailStatus === 'CanLoadMore') loadMoreRetail(100);
  }, [retailEnabled, previewLimit, retailStatus, loadMoreRetail]);
  const { status, loadMore } = page;
  const count = page.results.length;
  const eligible = retailEnabled ? retail.results.filter(p => p.collection === config.id && (!categoryFilter || matchesCatalogCategoryFilter(p, categoryFilter)))
    .map(p => ({ id: p._id, name: p.name, images: p.images, imageMedia: p.imageMedia, price: p.price, category: p.category, isNew: p.isNew, variantCount: p.variantCount, inStock: p.inStock })) : [];
  const loadedCount = eligible.length + count;
  // Preview cards fill short filtered pages; full grids advance only on request.
  useEffect(() => {
    if (ready && previewLimit && loadedCount < previewLimit && status === 'CanLoadMore') loadMore(previewLimit - loadedCount);
  }, [ready, previewLimit, loadedCount, status, loadMore]);
  const rows = previewLimit ? page.results.slice(0, previewLimit) : page.results;
  const legacy: StoreCardProduct[] = ready ? rows.map(row => ({
    id: row._id, name: row.name, images: row.images, price: row.price,
    category: row.category, isNew: row.isNew, variantCount: row.variantCount, inStock: false,
  })) : [];
  let products = [...eligible, ...legacy];
  if (sort === 'price-asc') products.sort((a, b) => a.price - b.price);
  if (sort === 'price-desc') products.sort((a, b) => b.price - a.price);
  if (previewLimit) products = products.slice(0, previewLimit);
  const previewShort = Boolean(previewLimit && loadedCount < previewLimit && status !== 'Exhausted');
  const retailDone = !retailEnabled || retail.status === 'Exhausted' || Boolean(previewLimit && retail.status !== 'LoadingFirstPage');
  const pending = ready && ((retailEnabled && retail.status === 'LoadingFirstPage') || status === 'LoadingFirstPage' || status === 'LoadingMore' || previewShort);
  const timedOut = usePendingTimeout(pending, `${config.id}:${category}:${sort}:${previewLimit}`);
  const unavailable = timedOut && products.length === 0;
  return { products, unavailable, loading: !timedOut && ready && ((retailEnabled && retail.status === 'LoadingFirstPage') || status === 'LoadingFirstPage' || previewShort),
    complete: ready && (Boolean(previewLimit && products.length >= previewLimit) || (status === 'Exhausted' && retailDone)), canLoadMore: ready && status === 'CanLoadMore',
    additionalLoadingFailed: timedOut && products.length > 0, loadingMore: !timedOut && ready && status === 'LoadingMore', loadMore: () => loadMore(25) };
}

/** Combine configured categories with explicitly paged legacy category names. */
export function useStoreCategoryOptions(config: CollectionConfig, selected: string, ready: boolean) {
  const page = usePaginatedQuery(api.catalog.categoryOptionsPage, ready ? { collection: config.id } : 'skip', { initialNumItems: 25 });
  const categories = Array.from(new Set([...config.subcategories.map(category => category.title),
    ...(config.id === 'furniture' ? ['Sofas', 'Sectionals', 'Benches', 'Accent Chairs', 'Dining Chairs', 'Dining Tables', 'Barstools', 'Counterstools', 'Stools', 'Ottomans'] : config.id === 'decor' ? ['Lighting'] : []),
    ...(ready ? page.results : []), ...(selected === 'All' ? [] : [selected])].map(value => getCategoryLabel(config, value)))).filter(category => category && category !== 'All').sort();
  return { categories: ['All', ...categories], canLoadMore: ready && page.status === 'CanLoadMore',
    loading: ready && (page.status === 'LoadingFirstPage' || page.status === 'LoadingMore'), loadMore: () => page.loadMore(25) };
}
