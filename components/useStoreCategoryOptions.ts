import { usePaginatedQuery } from 'convex/react';
import { api } from '../convex/_generated/api';
import { getCategoryLabel } from '../lib/productCategories';
import type { CollectionConfig } from '../types';

/** Combine configured categories with explicitly paged legacy category names. */
export function useStoreCategoryOptions(config: CollectionConfig, selected: string, ready: boolean) {
  const page = usePaginatedQuery(api.catalog.categoryOptionsPage, ready ? { collection: config.id } : 'skip', { initialNumItems: 25 });
  const categories = Array.from(new Set([...config.subcategories.map(category => category.title),
    ...(config.id === 'furniture' ? ['Sofas', 'Sectionals', 'Benches', 'Accent Chairs', 'Dining Chairs', 'Dining Tables', 'Barstools', 'Counterstools', 'Stools', 'Ottomans'] : config.id === 'decor' ? ['Lighting'] : []),
    ...(ready ? page.results : []), ...(selected === 'All' ? [] : [selected])].map(value => getCategoryLabel(config, value)))).filter(category => category && category !== 'All').sort();
  return { categories: ['All', ...categories], canLoadMore: ready && page.status === 'CanLoadMore',
    loading: ready && (page.status === 'LoadingFirstPage' || page.status === 'LoadingMore'), loadMore: () => page.loadMore(25) };
}
