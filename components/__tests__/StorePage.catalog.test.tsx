import React from 'react';
import { fireEvent, render, screen, cleanup, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StorePage } from '../StorePage';
import { getFunctionName } from 'convex/server';
import type { Product } from '../../types';
import { CATALOG_VERSION } from '../../lib/catalogVersion';
const mocks = vi.hoisted(() => ({ comingSoon: new Set<string>(), detailProduct: null as Product | null, detailFailed: false, previewFailed: false, previewVersion: 0, addToCart: vi.fn(), ready: true as boolean | undefined, complete: false, products: [] as unknown[], load: vi.fn(), detail: vi.fn(), query: vi.fn() }));
vi.mock('../../contexts/useRecoverableQuery', () => ({ useRecoverableQuery: (...args: unknown[]) => { mocks.query(...args); const preview = getFunctionName(args[0] as Parameters<typeof getFunctionName>[0]) === 'catalog:kidsRootPreview'; return preview && mocks.previewFailed && args[1] !== 'skip' ? { status: 'unavailable', data: undefined } : args[1] === 'skip' ? { status: 'idle', data: undefined } : { status: mocks.ready === undefined ? 'loading' : 'ready', data: mocks.ready === undefined ? undefined : { ready: mocks.ready, version: mocks.previewVersion, products: mocks.products.map(p => { const { id, ...rest } = p as Product; return { ...rest, _id: id }; }) } }; } }));
// The catalog machinery stays in place for when clothing launches; these tests exercise it with an
// empty Coming Soon set, and the Coming Soon suite below uses the launch policy.
vi.mock('../../lib/purchasePolicy', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../lib/purchasePolicy')>()), isComingSoonCollection: (collection: string) => mocks.comingSoon.has(collection) }));
vi.mock('../../contexts/BlogContext', () => ({ useSite: () => ({ isLoading: false, siteContentStatus: 'ready', siteContent: { collections: ['kids', 'furniture', 'decor', 'fashion'].map(id => ({
  id, title: id === 'kids' ? 'Kids' : id, subtitle: '', heroImage: '', subcategories: [{ id: 'dresses', title: 'Dresses', image: '' }, { id: 'girls', title: 'Girls', image: '' }, { id: 'girls-tops', title: 'Girls Tops', image: '', parentCategory: 'Girls' }],
})) } }) }));
vi.mock('../../contexts/NewsletterContext', () => ({ useNewsletter: () => ({ addSubscriberWithTags: vi.fn() }) }));
vi.mock('../FadeIn', () => ({ FadeIn: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('../SafeImage', () => ({ SafeImage: ({ src, alt }: { src: string; alt: string }) => <img src={src} alt={alt} /> }));
vi.mock('../../contexts/CartContext', () => ({ useCart: () => ({ addToCart: mocks.addToCart }) }));
vi.mock('../useStorefrontProductDetail', () => ({ useStorefrontProductDetail: (id: string | null) => { mocks.detail(id); return { product: id ? mocks.detailProduct : null, loading: Boolean(id) && !mocks.detailProduct && !mocks.detailFailed, unavailable: false, failed: Boolean(id) && mocks.detailFailed, retry: vi.fn() }; } }));
vi.mock('../useStoreCatalog', () => ({
  useStoreCatalog: (_config: unknown, _category: string, ready: boolean) => ({ products: ready ? mocks.products : [], loading: false,
    complete: ready && mocks.complete, canLoadMore: ready && !mocks.complete, loadingMore: false, loadMore: mocks.load }),
}));
vi.mock('../useStoreCategoryOptions', () => ({
  useStoreCategoryOptions: () => ({ categories: ['All', 'Dresses', 'Legacy beyond first page'], canLoadMore: true, loading: false, loadMore: mocks.load }),
}));
beforeEach(() => { vi.clearAllMocks(); mocks.comingSoon = new Set(); mocks.detailProduct = null; mocks.detailFailed = false; mocks.previewFailed = false; mocks.previewVersion = CATALOG_VERSION; mocks.ready = true; mocks.complete = false; mocks.products = []; });
afterEach(cleanup);
describe('store catalog integration', () => {
  it('keeps the Kids document until its atomic preview resolves, then handles withdrawal and recovery', () => {
    const initial = document.createElement('main'); initial.id = 'lm-collection-document'; document.body.append(initial);
    mocks.ready = undefined;
    const view = render(<StorePage collection="kids" />);
    expect(document.getElementById('lm-collection-document')).not.toBeNull();
    expect(document.querySelector('[data-lm-collection-ready]')).toBeNull();
    const active = mocks.query.mock.calls.filter(call => call[1] !== 'skip');
    expect(active).toHaveLength(1);
    expect(getFunctionName(active[0][0])).toBe('catalog:kidsRootPreview');
    mocks.ready = true;
    view.rerender(<StorePage collection="kids" />);
    expect(document.getElementById('lm-collection-document')).toBeNull();
    expect(document.querySelector('[data-lm-collection-ready="kids"]')).not.toBeNull();
    mocks.products = [{ id: 'preview', name: 'Preview dress', images: ['image'], price: 32, category: 'Dresses', variantCount: 150 }];
    view.rerender(<StorePage collection="kids" />);
    expect(screen.getByRole('button', { name: /Preview dress/ })).toBeEnabled();
    mocks.ready = false;
    view.rerender(<StorePage collection="kids" />);
    expect(document.querySelector('[data-lm-collection-ready]')).toBeNull();
    expect(screen.queryByRole('button', { name: /Preview dress/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reload products' })).toBeEnabled();
    mocks.ready = true;
    mocks.previewFailed = true;
    view.rerender(<StorePage collection="kids" />);
    expect(document.querySelector('[data-lm-collection-ready]')).toBeNull();
    mocks.previewFailed = false;
    view.rerender(<StorePage collection="kids" />);
    expect(document.querySelector('[data-lm-collection-ready="kids"]')).not.toBeNull();
    view.rerender(<StorePage collection="furniture" />);
    expect(screen.queryByRole('button', { name: /Preview dress/ })).toBeNull();
  });

  it.each(['furniture', 'decor', 'fashion'] as const)('renders verified %s navigation without querying inventory', (collection) => {
    const initial = document.createElement('main'); initial.id = 'lm-collection-document'; document.body.append(initial);
    mocks.ready = undefined;
    const view = render(<StorePage collection={collection} />);
    expect(document.getElementById('lm-collection-document')).toBeNull();
    expect(document.querySelector(`[data-lm-collection-ready="${collection}"]`)).not.toBeNull();
    expect(mocks.query).toHaveBeenLastCalledWith(expect.anything(), 'skip');
    expect(screen.queryByText(/Products are temporarily unavailable/)).toBeNull();
    view.rerender(<StorePage collection={collection} forceProductView />);
    expect(mocks.query).toHaveBeenLastCalledWith(expect.anything(), {});
    expect(document.querySelector('[data-lm-collection-ready]')).toBeNull();
    mocks.ready = false;
    view.rerender(<StorePage collection={collection} forceProductView />);
    expect(screen.getByText(/Products are temporarily unavailable/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload products' })).toBeEnabled();
  });
  it('rejects an obsolete live preview version without exposing stale cards', () => {
    mocks.previewVersion = CATALOG_VERSION - 1;
    mocks.products = [{ id: 'obsolete', name: 'Obsolete dress', images: ['image'], price: 32, category: 'Dresses', variantCount: 1 }];
    render(<StorePage collection="kids" />);
    expect(document.querySelector('[data-lm-collection-ready]')).toBeNull();
    expect(screen.queryByRole('button', { name: /Obsolete dress/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reload products' })).toBeEnabled();
    const active = mocks.query.mock.calls.filter(call => call[1] !== 'skip');
    expect([...new Set(active.map(call => getFunctionName(call[0])))]).toEqual(['catalog:kidsRootPreview']);
  });
  it('opens Kids preview detail by stable ID without enabling a preview purchase', async () => {
    // Warm the module so assertions measure the click and data request.
    await import('../ProductQuickView');
    mocks.products = [{ id: 'root-preview', name: 'Root dress', images: ['image'], price: 32, category: 'Dresses', variantCount: 150 }];
    render(<StorePage collection="kids" />);
    const card = screen.getByRole('button', { name: /Root dress/ });
    card.focus();
    expect(card).toHaveFocus();
    fireEvent.click(card);
    // The detail chunk is intentionally lazy. A busy full-suite runner can need
    // more than Testing Library's default second to import it.
    expect(await screen.findByText(/Loading product details/, {}, { timeout: 5000 })).toBeInTheDocument();
    expect(mocks.detail).toHaveBeenLastCalledWith('root-preview');
    expect(mocks.addToCart).not.toHaveBeenCalled();
  });
  it('preserves an already-decoded percent sign and supplies a filtered-page heading', async () => {
    render(<StorePage collection="kids" initialCategory="100% cotton" forceProductView />);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('100% cotton — Kids');
  });
  it('distinguishes incomplete filtered pages from true emptiness and exposes continuation', async () => {
    const view = render(<StorePage collection="kids" initialCategory="Dresses" />);
    expect(screen.queryByText('Coming Soon')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Load more products' })); expect(mocks.load).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Legacy beyond first page' })).toBeTruthy();
    mocks.complete = true; view.rerender(<StorePage collection="kids" initialCategory="Dresses" />);
    expect(screen.getByText('Coming Soon')).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('Email Address'), { target: { value: 'kept@example.com' } });
    view.rerender(<StorePage collection="kids" initialCategory="Dresses" />);
    expect(screen.getByPlaceholderText('Email Address')).toHaveValue('kept@example.com');
  });
  it('opens full details by ID and uses the complete option count on compact cards', async () => {
    mocks.products = [{ id: 'late-product', name: 'Late product', images: ['image'], price: 12, category: 'Dresses', isNew: false, variantCount: 150 }];
    render(<StorePage collection="kids" initialCategory="All" forceProductView />);
    expect(screen.getByRole('heading', { level: 2, name: 'Late product' })).toBeInTheDocument();
    expect(screen.getByText('Multiple Options')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Late product' })).toHaveAttribute('href', '/products/late-product');
    fireEvent.click(screen.getByRole('button', { name: 'Quick View Late product' }));
    // Wait for the actual lazy module to mount before inspecting its hook call.
    expect(await screen.findByText('Loading product details…', {}, { timeout: 5000 })).toBeTruthy();
    expect(mocks.detail).toHaveBeenLastCalledWith('late-product');
    fireEvent.click(screen.getByRole('button', { name: 'Close' })); expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('keeps transport failures distinct from missing referral-linked products', async () => {
    mocks.detailFailed = true;
    mocks.products = [{ id: 'single', name: 'One sofa', images: ['image'], price: 2889, category: 'Sofas', variantCount: 1 }];
    render(<StorePage collection="kids" initialCategory="All" forceProductView />);
    fireEvent.click(screen.getByRole('button', { name: 'Quick View One sofa' }));
    expect(await screen.findByText('Product details could not be loaded. Please try again.')).toBeInTheDocument();
    expect(screen.queryByText('This product is no longer available.')).toBeNull();
  });
  it('does not call a single variant multiple options and supports keyboard product opening', async () => {
    mocks.products = [{ id: 'single', name: 'One sofa', images: ['image'], price: 2889, category: 'Sofas', isNew: false, variantCount: 1, inStock: true }];
    render(<StorePage collection="kids" initialCategory="All" forceProductView />);
    expect(screen.queryByText('Multiple Options')).toBeNull();
    expect(screen.getByText('$2,889')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Quick View One sofa' }));
    await waitFor(() => expect(mocks.detail).toHaveBeenLastCalledWith('single'));
  });
  it('shows unavailable state without false Coming Soon or a legacy product subscription', async () => {
    mocks.ready = false;
    render(<StorePage collection="kids" initialCategory="Dresses" />);
    expect(screen.getByText(/Products are temporarily unavailable/)).toBeTruthy();
    expect(screen.queryByText('Coming Soon')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Load more products' })).toBeNull();
    const activeQueries = mocks.query.mock.calls.filter(call => call[1] !== 'skip');
    expect(activeQueries.length).toBeGreaterThan(0);
    expect([...new Set(activeQueries.map(call => getFunctionName(call[0])))]).toEqual(['catalogReadiness:status']);
  });
});

describe('quick view purchasing', () => {
  const open = async (variants: Product['variants']) => {
    mocks.detailProduct = { id: 'sofa', name: 'Test sofa', images: ['image'], price: 2139, category: 'Sofas', collection: 'furniture', description: 'A sofa', inStock: true, fulfillmentProvider: 'ashcroft', variants } as Product;
    mocks.products = [{ ...mocks.detailProduct, variantCount: variants?.length ?? 0 }];
    render(<StorePage collection="kids" initialCategory="All" forceProductView />);
    fireEvent.click(screen.getByRole('button', { name: /Quick View Test sofa$/ }));
    await waitFor(() => expect(screen.queryByText('Opening product details…')).toBeNull());
  };
  it('selects the only variant with its price adjustment and passes it to the cart', async () => {
    const variant = { id: 'one', name: 'Default Title', inStock: true, quantityRules: { minimum: 1, increment: 1 }, priceAdjustment: 100.5 };
    await open([variant]);
    expect(screen.queryByText('Default Title')).toBeNull();
    expect(screen.queryByText('Select Option')).toBeNull();
    expect(screen.getByText('$2,239.50')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add to Cart' }));
    expect(mocks.addToCart).toHaveBeenCalledWith(mocks.detailProduct, 1, variant);
  });
  it('keeps the sole unavailable variant unpurchasable', async () => {
    await open([{ id: 'one', name: 'Default Title', inStock: false, quantityRules: { minimum: 1, increment: 1 }, priceAdjustment: 0 }]);
    expect(screen.getByRole('button', { name: 'Out of Stock' })).toBeDisabled();
    expect(mocks.addToCart).not.toHaveBeenCalled();
  });
  it('still requires a choice for multiple variants', async () => {
    await open([{ id: 'a', name: 'Tan', inStock: true, quantityRules: { minimum: 1, increment: 1 }, priceAdjustment: 0 }, { id: 'b', name: 'Cream', inStock: true, quantityRules: { minimum: 1, increment: 1 }, priceAdjustment: 0 }]);
    expect(screen.getByRole('button', { name: 'Select Option First' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cream' }));
    expect(screen.getByRole('button', { name: 'Add to Cart' })).toBeEnabled();
  });
});

it('uses the configured category title for leaf signup copy while retaining the route identity', async () => {
  mocks.complete=true;
  render(<StorePage collection="kids" initialCategory="dresses" forceProductView />);
  expect(screen.getByText(/Receive 24-hour early access/)).toHaveTextContent('Dresses drops');
  expect(screen.getByRole('heading',{level:1})).toHaveTextContent('Dresses — Kids');
});

it.each([
  { isNew: false, variantCount: 1, label: 'Quick View Test card' },
  { isNew: true, variantCount: 1, label: 'Quick View Test card' },
  { isNew: false, variantCount: 2, label: 'Quick View Test card' },
  { isNew: true, variantCount: 2, label: 'Quick View Test card' },
])('announces the selected filter and visible label with New=$isNew and variants=$variantCount', ({isNew,variantCount,label}) => {
  mocks.products = [{ id: 'test-card', name: 'Test card', images: [], price: 10, category: 'Dresses', variantCount, isNew }];
  render(<StorePage collection="kids" initialCategory="Dresses" forceProductView />);
  expect(screen.getByRole('button', { name: 'Dresses', pressed: true })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'All', pressed: false })).toBeInTheDocument();
  const control = screen.getByRole('button', { name: label });
  expect(control).not.toHaveTextContent('New');
  expect(control).not.toHaveTextContent('Multiple Options');
  if (isNew) expect(screen.getByText('New')).toBeVisible();
  if (variantCount > 1) expect(screen.getByText('Multiple Options')).toBeVisible();
});

it('uses the canonical label for the single selected ID filter', () => {
 render(<StorePage collection="kids" initialCategory="dresses" forceProductView />);
 expect(screen.getByRole('button', {name:'Dresses',pressed:true})).toBeInTheDocument();
 expect(screen.getAllByRole('button',{pressed:true})).toHaveLength(1);
});
it('hands category navigation focus to the destination filter across a route remount', () => {
 window.history.replaceState({}, '', '/');
 const first = render(<StorePage collection="kids" initialCategory="All" forceProductView />);
 screen.getByRole('button',{name:'Dresses'}).focus();
 fireEvent.click(screen.getByRole('button',{name:'Dresses'}));
 first.unmount();
 render(<StorePage collection="kids" initialCategory="Dresses" forceProductView />);
 expect(screen.getByRole('button',{name:'Dresses',pressed:true})).toHaveFocus();
 window.history.replaceState({}, '', '/');
});

describe('Coming Soon clothing collections', () => {
  beforeEach(async () => {
    const { COMING_SOON_COLLECTIONS } = await vi.importActual<typeof import('../../lib/purchasePolicy')>('../../lib/purchasePolicy');
    mocks.comingSoon = new Set(COMING_SOON_COLLECTIONS);
    mocks.products = [{ id: 'dress', name: 'Linen dress', images: ['image'], price: 48, category: 'Dresses', variantCount: 1, inStock: true }];
    mocks.complete = true;
  });
  it.each(['fashion', 'kids'] as const)('shows %s as Coming Soon at every level without loading products', (collection) => {
    const views: React.ReactElement[] = [
      <StorePage key="root" collection={collection} />,
      <StorePage key="category" collection={collection} initialCategory="Girls" />,
      <StorePage key="all" collection={collection} initialCategory="All" forceProductView />,
      <StorePage key="leaf" collection={collection} initialCategory="Dresses" forceProductView />,
    ];
    for (const view of views) {
      const rendered = render(view);
      expect(screen.getAllByTestId('coming-soon-card').length).toBeGreaterThan(0);
      expect(screen.queryByText('Linen dress')).toBeNull();
      expect(screen.queryByRole('button', { name: /Quick View/ })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Load more products' })).toBeNull();
      expect(screen.queryByLabelText('Sort products')).toBeNull();
      rendered.unmount();
    }
    expect(mocks.query.mock.calls.filter(call => call[1] !== 'skip')).toEqual([]);
    expect(mocks.addToCart).not.toHaveBeenCalled();
  });
  it('gives a parent category its heading and a Coming Soon card per section', () => {
    render(<StorePage collection="kids" initialCategory="Girls" />);
    expect(screen.getByRole('heading', { level: 2, name: 'Girls' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: /Girls Tops/ })).toBeInTheDocument();
    expect(screen.getAllByTestId('coming-soon-card')).toHaveLength(1);
  });
});
