import { renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { holmLegacyId } from '../lib/holmProductIdentity';
import { liveProducts, type HolmProduct } from './catalog';
import { checkoutGroups, projectLines } from './projectLines';
import { projectResolutionMessage, useProjectCatalog } from './useProjectCatalog';
const responses = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('convex/react', () => ({ useQueries: () => responses.value }));
const source = 'saved-source'; const pid = holmLegacyId(source);
const item = { id: source, name: 'Saved Chair', description: '', category: 'Chairs', images: [], facts: '', inStock: true, variants: [{ id: 'oak', name: 'Oak', minimum: 2, increment: 2, retail: 10000, trade: 9000 }] };
beforeEach(() => { responses.value = {}; });
it.each(['below_minimum', 'unconfirmed'] as const)('preserves a %s project option and blocks checkout', stockStatus => {
  const identity = { pid, lid: source, vid: 'oak', qty: 2 };
  const held = { ...item, inStock: false, checkoutMode: 'v2', variants: [{ ...item.variants[0], stockStatus, retail: null, trade: null }] };
  responses.value = { 'source:0': [{ productId: source, item: held }] };
  const view = renderHook(() => useProjectCatalog([identity], new Map()));
  const { products } = view.result.current;
  expect(products.get(pid)).toMatchObject({ vid: 'oak', oos: true, stockStatus, trade: null });
  expect(projectLines([identity], products).lines).toEqual([]);
  expect(checkoutGroups([identity], products)).toEqual({ checkout: [], review: [identity] });
});
it.each([undefined, ''])('isolates legacy verification from a verified source sharing its numeric id (%s)', lid => {
  const [product] = liveProducts([item]);
  const verified = { pid, lid: source, vid: 'oak', qty: 2 };
  const legacy = { pid, lid, vid: 'oak', qty: 2, zone: 'Main room' };
  const view = renderHook(() => useProjectCatalog([verified, legacy], new Map([[pid, product]])));
  for (const response of [undefined, { ready: true, items: [{ legacyId: pid, status: 'conflict', item: null }] }]) {
    responses.value = { 'legacy:0': response }; view.rerender();
    expect(projectLines([verified], view.result.current.products).lines).toHaveLength(1);
    expect(projectLines([legacy], view.result.current.products).lines).toEqual([]);
  }
});
it('requires independent verification for legacy rows even when their numeric ID is in browse', () => {
  const [product] = liveProducts([item]);
  const catalog = new Map([[pid, product]]);
  const identity = { pid, vid: 'oak', qty: 2 };
  const view = renderHook(() => useProjectCatalog([identity], catalog));
  expect(projectLines([identity], view.result.current.products).lines).toEqual([]);
  expect(projectLines([identity], view.result.current.products).lines).toEqual([]);
  responses.value = { 'legacy:0': { ready: false, items: [] } }; view.rerender();
  expect(projectLines([identity], view.result.current.products).lines).toEqual([]);
  responses.value = { 'legacy:0': { ready: true, items: [{ legacyId: pid, status: 'resolved', item }] } }; view.rerender();
  expect(projectLines([identity], view.result.current.products).lines).toHaveLength(1);
  responses.value = { 'legacy:0': { ready: true, items: [{ legacyId: pid, status: 'conflict', item: null }] } }; view.rerender();
  expect(projectLines([identity], view.result.current.products).lines).toEqual([]);
  expect(catalog.get(pid)).toBe(product);
});
it('resolves an unloaded project item without adding it to the browse catalog', () => {
  const catalog = new Map<number, HolmProduct>();
  const identity = { pid, lid: source, vid: 'oak', qty: 2 };
  const view = renderHook(() => useProjectCatalog([identity], catalog));
  expect(projectResolutionMessage(identity, view.result.current.states)).toContain('being checked');
  expect(projectLines([identity], view.result.current.products).lines).toEqual([]);
  responses.value = { 'source:0': [{ productId: source, item }] }; view.rerender();
  expect(projectLines([identity], view.result.current.products)).toEqual({ lines: [{ productId: source, variantId: 'oak', packs: 2 }], errors: [] });
  expect(catalog.size).toBe(0);
  responses.value = { 'source:0': [{ productId: source, item: null }] }; view.rerender();
  expect(view.result.current.products.size).toBe(0);
  expect(projectResolutionMessage(identity, view.result.current.states)).toContain('no longer available');
});
it('never overwrites a browse product with a conflicting saved source', () => {
  const existing = { id: pid, lid: 'different-source' } as HolmProduct;
  responses.value = { 'source:0': [{ productId: source, item }] };
  const identity = { pid, lid: source };
  const view = renderHook(() => useProjectCatalog([identity], new Map([[pid, existing]])));
  expect(view.result.current.products.get(pid)).toBe(existing);
  expect(projectResolutionMessage(identity, view.result.current.states)).toContain('conflicting');
});
it('keeps transport failures and index preparation distinct from unavailable stock', () => {
  const identity = { pid };
  const view = renderHook(() => useProjectCatalog([identity], new Map()));
  responses.value = { 'legacy:0': { ready: false, items: [] } }; view.rerender();
  expect(projectResolutionMessage(identity, view.result.current.states)).toContain('cannot be verified yet');
  responses.value = { 'legacy:0': new Error('private failure') }; view.rerender();
  expect(projectResolutionMessage(identity, view.result.current.states)).toContain('could not be checked');
  expect(projectResolutionMessage(identity, view.result.current.states)).not.toContain('private failure');
});
