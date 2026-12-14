import { useEffect, useMemo } from 'react';
import { usePaginatedQuery, useQueries } from 'convex/react';
import type { FunctionReturnType } from 'convex/server';
import { api } from '../convex/_generated/api';
import { buildCatalogCategoryFilter, matchesCatalogCategoryFilter } from '../lib/productCategories';
import type { CollectionConfig, Product } from '../types';
import { usePendingTimeout } from '../contexts/usePendingTimeout';

export type StoreCardProduct = Pick<Product, 'id' | 'name' | 'images' | 'imageMedia' | 'price' | 'category' | 'isNew' | 'inStock'> & { variantCount: number };
export type StoreSort = 'newest' | 'price-asc' | 'price-desc' | 'featured';

function storeCard(
  { _id, name, images, imageMedia, price, category, isNew, variantCount, inStock }: Omit<StoreCardProduct, 'id'> & { _id: string },
  legacy = false
): StoreCardProduct {
  return { id: _id, name, images, imageMedia, price, category, isNew, variantCount, inStock: legacy ? false : inStock };
}

/** Read bounded storefront pages, retaining loaded cards if a later page stalls. */
export function useStoreCatalog(config: CollectionConfig, category: string, ready: boolean, sort?: StoreSort, previewLimit?: number) {
  const categoryFilter = useMemo(() => category === 'All' ? undefined : buildCatalogCategoryFilter(category, config), [category, config]);
  const page = usePaginatedQuery(api.catalog.storefrontPage,
    ready ? { collection: config.id, categoryFilter, sort } : 'skip', { initialNumItems: previewLimit ?? 25 });
  const retailEnabled = ready && ['furniture', 'decor'].includes(config.id);
  // Previews ask the server for exactly `previewLimit` matching cards (bounded scan). If the deployed
  // backend predates storefrontPreview, its error falls back to one bounded legacy page.
  const previewQueries = useMemo((): Parameters<typeof useQueries>[0] => retailEnabled && previewLimit
    ? { preview: { query: api.retailLaunch.storefrontPreview, args: { collection: config.id, limit: previewLimit, categoryFilter } } }
    : {}, [retailEnabled, previewLimit, config.id, categoryFilter]);
  const preview = useQueries(previewQueries).preview as FunctionReturnType<typeof api.retailLaunch.storefrontPreview> | Error | undefined;
  const usePreview = retailEnabled && previewLimit && !(preview instanceof Error);
  const retail = usePaginatedQuery(api.retailLaunch.storefrontPage, retailEnabled && !usePreview ? {} : 'skip', { initialNumItems: 100 });
  const { status: retailStatus, loadMore: loadMoreRetail } = retail;
  // Full grids load every retail page; previews (including the fallback) stop after one bounded read.
  useEffect(() => { if (retailEnabled && !previewLimit && retailStatus === 'CanLoadMore') loadMoreRetail(100); }, [retailEnabled, previewLimit, retailStatus, loadMoreRetail]);
  const { status, loadMore } = page;
  const retailRows = usePreview
    ? (preview as Exclude<typeof preview, Error>) ?? []
    : retailEnabled
      ? retail.results.filter(p => p.collection === config.id && (!categoryFilter || matchesCatalogCategoryFilter(p, categoryFilter)))
      : [];
  const count = retailRows.length + page.results.length;
  const retailLoading = retailEnabled && (usePreview ? preview === undefined : retailStatus === 'LoadingFirstPage');
  // Preview cards fill short filtered pages; full grids advance only on request.
  useEffect(() => {
    if (ready && previewLimit && !retailLoading && count < previewLimit && status === 'CanLoadMore') loadMore(previewLimit - count);
  }, [ready, previewLimit, retailLoading, count, status, loadMore]);
  const rows = previewLimit ? page.results.slice(0, previewLimit) : page.results;
  const legacy = ready ? rows.map(row => storeCard(row, true)) : [];
  let products = [...retailRows.map(row => storeCard(row)), ...legacy];
  if (sort === 'price-asc') products.sort((a, b) => a.price - b.price);
  if (sort === 'price-desc') products.sort((a, b) => b.price - a.price);
  if (previewLimit) products = products.slice(0, previewLimit);
  const short = !!previewLimit && count < previewLimit && status !== 'Exhausted';
  const loading = ready && (retailLoading || status === 'LoadingFirstPage' || short);
  const timedOut = usePendingTimeout(loading || ready && status === 'LoadingMore', `${config.id}:${category}:${sort}:${previewLimit}`);
  const unavailable = timedOut && products.length === 0;
  return { products, unavailable, loading: loading && !timedOut,
    complete: ready && (previewLimit && products.length >= previewLimit || status === 'Exhausted' && (!retailEnabled || (previewLimit ? !retailLoading : retailStatus === 'Exhausted'))), canLoadMore: ready && status === 'CanLoadMore',
    additionalLoadingFailed: timedOut && products.length > 0, loadingMore: !timedOut && ready && status === 'LoadingMore', loadMore: () => loadMore(25) };
}
