import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useStoreCatalog } from '../useStoreCatalog';
import { useStoreCategoryOptions } from '../useStoreCategoryOptions';
import type { CollectionConfig } from '../../types';

const mocks = vi.hoisted(() => ({ query: vi.fn(), queries: vi.fn(), loadMore: vi.fn(), rows: [] as unknown[], retailRows: undefined as unknown[] | undefined, status: 'LoadingFirstPage', preview: undefined as unknown }));
vi.mock('convex/react', () => ({ usePaginatedQuery: (...args: unknown[]) => {
  mocks.query(...args);
  const retail = Boolean(args[1]) && typeof args[1] === 'object' && Object.keys(args[1] as object).length === 0;
  return { results: retail ? mocks.retailRows ?? mocks.rows : mocks.rows, status: mocks.status, loadMore: mocks.loadMore };
}, useQueries: (queries: Record<string, { args: unknown }>) => {
  mocks.queries(queries); return 'preview' in queries ? { preview: mocks.preview } : {};
} }));
const config: CollectionConfig = { id: 'kids', title: 'Kids', subtitle: '', heroImage: '', subcategories: [
  { id: 'girls', title: 'Girls', image: '', isMainCategory: true },
  { id: 'dresses', title: 'Dresses', image: '', parentCategory: 'Girls' },
] };
const row = (id: string) => ({ _id: id, name: id, images: ['image'], price: 12, category: 'Dresses', isNew: true, variantCount: 150, variants: [{ id: 'partial' }] });
beforeEach(() => { vi.clearAllMocks(); mocks.rows = []; mocks.status = 'LoadingFirstPage'; mocks.preview = undefined; mocks.retailRows = undefined; });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('bounded store readers', () => {
  it('bounds stalled pages without treating them as empty, resets on filter changes and recovers', () => {
    vi.useFakeTimers();
    const view = renderHook(({ category }) => useStoreCatalog(config, category, true), { initialProps: { category: 'Girls' } });
    act(() => vi.advanceTimersByTime(10_000));
    expect(view.result.current).toMatchObject({ unavailable: true, loading: false, complete: false });
    view.rerender({ category: 'Dresses' });
    expect(view.result.current).toMatchObject({ unavailable: false, loading: true });
    mocks.status = 'Exhausted'; mocks.rows = [row('verified')]; view.rerender({ category: 'Dresses' });
    expect(view.result.current.unavailable).toBe(false);
    expect(view.result.current.products[0].id).toBe('verified');
  });
  it('keeps loaded products visible when an additional page times out', () => {
    vi.useFakeTimers(); mocks.status = 'LoadingMore'; mocks.rows = [row('already-loaded')];
    const view = renderHook(() => useStoreCatalog(config, 'All', true));
    act(() => vi.advanceTimersByTime(10_000));
    expect(view.result.current).toMatchObject({ unavailable: false, additionalLoadingFailed: true, loadingMore: false });
    expect(view.result.current.products[0].id).toBe('already-loaded');
    mocks.status = 'Exhausted'; view.rerender();
    expect(view.result.current.additionalLoadingFailed).toBe(false);
  });
  it('skips inactive readers and forwards exact hierarchical filters and server sorting', () => {
    const view = renderHook(({ ready }) => useStoreCatalog(config, 'Girls', ready, 'price-asc'), { initialProps: { ready: false } });
    expect(mocks.query.mock.lastCall?.[1]).toBe('skip');
    view.rerender({ ready: true });
    expect(mocks.query.mock.calls.at(-2)?.[1]).toMatchObject({ collection: 'kids', sort: 'price-asc', categoryFilter: { hierarchy: true, descendantIds: ['girls', 'dresses'] } });
    expect(mocks.query.mock.calls.at(-2)?.[2]).toEqual({ initialNumItems: 25 });
    expect(view.result.current.loading).toBe(true);
  });
  it('keeps empty filtered pages incomplete, only advances grids on demand and preserves full variant counts', () => {
    mocks.status = 'CanLoadMore';
    const view = renderHook(() => useStoreCatalog(config, 'All', true, 'newest'));
    expect(view.result.current.complete).toBe(false);
    expect(mocks.loadMore).not.toHaveBeenCalled();
    view.result.current.loadMore(); expect(mocks.loadMore).toHaveBeenCalledWith(25);
    mocks.rows = [row('later-than-500')]; mocks.status = 'Exhausted'; view.rerender();
    expect(view.result.current.products[0]).toMatchObject({ id: 'later-than-500', variantCount: 150 });
    expect(view.result.current.products[0]).not.toHaveProperty('variants');
    expect(view.result.current.complete).toBe(true);
  });
  it('fills short previews, stops at the requested size and clears stale rows when disabled', () => {
    mocks.status = 'CanLoadMore';
    const view = renderHook(({ ready }) => useStoreCatalog(config, 'Girls', ready, 'featured', 4), { initialProps: { ready: true } });
    expect(mocks.loadMore).toHaveBeenLastCalledWith(4);
    mocks.rows = [row('one')]; view.rerender({ ready: true });
    expect(mocks.loadMore).toHaveBeenLastCalledWith(3);
    mocks.loadMore.mockClear(); mocks.rows = Array.from({ length: 6 }, (_, i) => row(String(i))); view.rerender({ ready: true });
    expect(view.result.current.products).toHaveLength(4); expect(mocks.loadMore).not.toHaveBeenCalled();
    view.rerender({ ready: false }); expect(view.result.current.products).toEqual([]);
  });
  it('unions configured, selected and paginated legacy categories without scanning all pages automatically', () => {
    mocks.rows = ['Vintage', 'Dresses', 'Vintage']; mocks.status = 'CanLoadMore';
    const view = renderHook(() => useStoreCategoryOptions(config, 'Saved category', true));
    expect(view.result.current.categories).toEqual(['All', 'Dresses', 'Girls', 'Saved category', 'Vintage']);
    expect(mocks.loadMore).not.toHaveBeenCalled();
    view.result.current.loadMore(); expect(mocks.loadMore).toHaveBeenCalledWith(25);
    mocks.rows = [...mocks.rows, 'Late legacy']; mocks.status = 'Exhausted'; view.rerender();
    expect(view.result.current.categories).toContain('Late legacy'); expect(view.result.current.canLoadMore).toBe(false);
  });
});

it.each(['dresses', 'Dresses'])('deduplicates configured category aliases for %s without changing legacy names', selected => {
 mocks.rows = ['dresses', 'Dresses', 'Vintage', 'vintage']; mocks.status = 'Exhausted';
 const view = renderHook(() => useStoreCategoryOptions(config, selected, true));
 expect(view.result.current.categories).toEqual(['All', 'Dresses', 'Girls', 'Vintage', 'vintage']);
});

describe('retail previews', () => {
  const furniture: CollectionConfig = { id: 'furniture', title: 'Furniture', subtitle: '', heroImage: '', subcategories: [
    { id: 'seating', title: 'Seating', image: '', isMainCategory: true },
    { id: 'chairs', title: 'Chairs', image: '', parentCategory: 'Seating' },
  ] };
  const card = (i: number, collection = 'furniture') => ({ _id: `retail-${i}`, name: `Chair ${i}`, images: ['chair.jpg'], price: 499, category: 'Chairs', collection, isNew: false, variantCount: 2, inStock: true });
  const retailPaginated = () => mocks.query.mock.calls.filter(([, args]) => args !== 'skip' && !(args as { sort?: unknown }).sort && !(args as { collection?: unknown }).collection);

  it('asks the server for exactly six matching homepage cards and never pages retail listings', () => {
    mocks.preview = Array.from({ length: 6 }, (_, i) => card(i)); mocks.status = 'Exhausted';
    const view = renderHook(() => useStoreCatalog(furniture, 'All', true, 'featured', 6));
    expect(mocks.queries.mock.lastCall?.[0].preview.args).toEqual({ collection: 'furniture', limit: 6 });
    expect(retailPaginated()).toHaveLength(0);
    expect(mocks.loadMore).not.toHaveBeenCalled();
    expect(view.result.current).toMatchObject({ complete: true, loading: false });
    expect(view.result.current.products.map(p => p.id)).toEqual(['retail-0', 'retail-1', 'retail-2', 'retail-3', 'retail-4', 'retail-5']);
  });

  it('forwards the category filter so category previews fill server-side', () => {
    mocks.preview = [card(1)];
    renderHook(() => useStoreCatalog(furniture, 'Seating', true, undefined, 4));
    expect(mocks.queries.mock.lastCall?.[0].preview.args).toMatchObject({ collection: 'furniture', limit: 4, categoryFilter: { hierarchy: true, descendantIds: ['seating', 'chairs'] } });
  });

  it('falls back to one bounded legacy page when the deployed backend lacks storefrontPreview', () => {
    mocks.preview = new Error('Could not find public function for retailLaunch:storefrontPreview');
    mocks.retailRows = [card(1, 'decor'), card(2), card(3)]; mocks.status = 'CanLoadMore';
    const view = renderHook(() => useStoreCatalog(furniture, 'All', true, 'featured', 6));
    expect(retailPaginated().at(-1)?.[1]).toEqual({});
    expect(retailPaginated().at(-1)?.[2]).toEqual({ initialNumItems: 100 });
    expect(mocks.loadMore).not.toHaveBeenCalledWith(100);
    expect(view.result.current.products.map(p => p.id)).toContain('retail-2');
    expect(view.result.current.products.map(p => p.id)).not.toContain('retail-1');
  });
});
