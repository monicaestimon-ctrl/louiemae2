import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useStoreCatalog, useStoreCategoryOptions } from '../useStoreCatalog';
import type { CollectionConfig } from '../../types';

const mocks = vi.hoisted(() => ({ query: vi.fn(), loadMore: vi.fn(), rows: [] as unknown[], status: 'LoadingFirstPage' }));
vi.mock('convex/react', () => ({ usePaginatedQuery: (...args: unknown[]) => {
  mocks.query(...args); return { results: mocks.rows, status: mocks.status, loadMore: mocks.loadMore };
} }));
const config: CollectionConfig = { id: 'kids', title: 'Kids', subtitle: '', heroImage: '', subcategories: [
  { id: 'girls', title: 'Girls', image: '', isMainCategory: true },
  { id: 'dresses', title: 'Dresses', image: '', parentCategory: 'Girls' },
] };
const row = (id: string) => ({ _id: id, name: id, images: ['image'], price: 12, category: 'Dresses', isNew: true, variantCount: 150, variants: [{ id: 'partial' }] });
beforeEach(() => { vi.clearAllMocks(); mocks.rows = []; mocks.status = 'LoadingFirstPage'; });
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

it('bounds retailLaunch homepage previews with previewLimit: 6 and never triggers loadMoreRetail loop', () => {
  const furnitureConfig: CollectionConfig = { id: 'furniture', title: 'Furniture', subtitle: '', heroImage: '', subcategories: [] };
  const retailRows = Array.from({ length: 6 }, (_, i) => ({
    _id: `retail-${i}`,
    name: `Chair ${i}`,
    images: ['chair.jpg'],
    price: 499,
    category: 'Chairs',
    collection: 'furniture',
    isNew: false,
    variantCount: 2,
    inStock: true,
  }));
  mocks.rows = retailRows;
  mocks.status = 'CanLoadMore';
  const view = renderHook(() => useStoreCatalog(furnitureConfig, 'All', true, 'featured', 6));

  // Second usePaginatedQuery call is api.retailLaunch.storefrontPage.
  const retailCall = mocks.query.mock.calls.at(-1);
  expect(retailCall?.[1]).toEqual({ collection: 'furniture', limit: 6 });
  expect(retailCall?.[2]).toEqual({ initialNumItems: 6 });
  expect(mocks.loadMore).not.toHaveBeenCalled();
  expect(view.result.current.products).toHaveLength(6);
  expect(view.result.current.complete).toBe(true);
  expect(view.result.current.loading).toBe(false);
});
