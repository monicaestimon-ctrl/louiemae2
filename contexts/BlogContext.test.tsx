import { convexToJson } from 'convex/values';
import React from 'react';
import { cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getFunctionName } from 'convex/server';
import { SiteProvider, useCustomPagesDemand, useEditorialDemand, useSite } from './BlogContext';
import { useAdminCatalog, useStorefrontCatalog } from './AdminCatalogDemand';
import { BlogPage } from '../components/BlogPage';

const mocks = vi.hoisted(() => ({ authenticated: true, owner: true, query: vi.fn(), mutation: vi.fn(), initial: undefined as unknown }));
vi.mock('../lib/publicInitialData', () => ({ readPublicInitialData: () => mocks.initial }));
vi.mock('./NewsletterContext', () => ({ useNewsletter: () => ({ addSubscriber: vi.fn() }) }));
vi.mock('convex/react', () => ({
  useConvexAuth: () => ({ isAuthenticated: mocks.authenticated, isLoading: false }),
  useQuery: (reference: Parameters<typeof getFunctionName>[0], args: unknown) => mocks.query(getFunctionName(reference), args),
  useQueries: (queries: Record<string, { query: Parameters<typeof getFunctionName>[0]; args: unknown }>) =>
    Object.fromEntries(Object.entries(queries).map(([key, { query, args }]) => [key, mocks.query(getFunctionName(query), args)])),
  useMutation: () => mocks.mutation,
}));
vi.mock('@convex-dev/auth/react', () => ({ useAuthActions: () => ({ signIn: vi.fn(), signOut: vi.fn() }) }));

function View({ admin, storefront = true }: { admin: boolean; storefront?: boolean }) {
  useAdminCatalog(admin);
  useStorefrontCatalog(storefront);
  const { products, isCatalogLoading, catalogStatus } = useSite();
  return <output data-loading={isCatalogLoading} data-catalog-status={catalogStatus}>{products.map(product => product.name).join(',')}</output>;
}

beforeEach(() => {
  mocks.authenticated = true; mocks.owner = true;
  mocks.query.mockReset();
  mocks.mutation.mockReset();
  mocks.query.mockImplementation((name: string, args: unknown) => {
    if (args === 'skip') return undefined;
    if (name === 'cjAdminAccess:session') return { owner: mocks.owner, delivery: !mocks.owner };
    if (name === 'products:list') return [{ _id: 'private', name: 'Private product' }];
    if (name === 'products:listForStorefront') return [{ _id: 'public', name: 'Published product' }];
    if (name === 'siteContent:get') return {};
    if (name === 'blogPosts:listAdmin') return [{ _id: 'post', title: 'Post' }];
    return [];
  });
});
afterEach(() => { cleanup(); mocks.initial = undefined; window.history.replaceState(null, '', '/'); });

describe('SiteProvider catalog isolation', () => {
  it('skips both catalogs on unrelated screens and restores/releases public demand on navigation', () => {
    const view = render(<SiteProvider><View admin={false} storefront={false} /></SiteProvider>);
    const catalogCalls = () => mocks.query.mock.calls.filter(([name]) => ['products:list', 'products:listForStorefront'].includes(name));
    expect(catalogCalls().every(([, args]) => args === 'skip')).toBe(true);
    expect(screen.getByRole('status')).toHaveTextContent('');
    expect(mocks.mutation).not.toHaveBeenCalled();
    view.rerender(<SiteProvider><View admin={false} storefront /></SiteProvider>);
    expect(screen.getByRole('status')).toHaveTextContent('Published product');
    expect(screen.getByRole('status')).toHaveAttribute('data-loading', 'false');
    mocks.query.mockClear();
    view.rerender(<SiteProvider><View admin={false} storefront={false} /></SiteProvider>);
    expect(screen.getByRole('status')).toHaveAttribute('data-catalog-status', 'idle');
    expect(mocks.mutation).not.toHaveBeenCalled();
  });
  it('keeps public demand while another consumer remains mounted', () => {
    const view = render(<React.StrictMode><SiteProvider><View admin={false} /><View admin={false} /></SiteProvider></React.StrictMode>);
    view.rerender(<React.StrictMode><SiteProvider><View admin={false} storefront={false} /><View admin={false} /></SiteProvider></React.StrictMode>);
    expect(mocks.query.mock.calls.filter(([name]) => name === 'products:listForStorefront').at(-1)?.[1]).toEqual({});
    view.rerender(<React.StrictMode><SiteProvider><View admin={false} storefront={false} /><View admin={false} storefront={false} /></SiteProvider></React.StrictMode>);
    expect(screen.getAllByRole('status')[0]).toHaveAttribute('data-catalog-status', 'idle');
  });
  it('uses public products for authenticated browsing and releases private reads after navigation', () => {
    const view = render(<SiteProvider><View admin={false} /></SiteProvider>);
    expect(screen.getByRole('status')).toHaveTextContent('Published product');
    expect(mocks.query.mock.calls.filter(([name]) => name === 'products:list').every(([, args]) => args === 'skip')).toBe(true);
    view.rerender(<SiteProvider><View admin /></SiteProvider>);
    expect(screen.getByRole('status')).toHaveTextContent('Private product');
    mocks.query.mockClear();
    view.rerender(<SiteProvider><View admin={false} /></SiteProvider>);
    expect(screen.getByRole('status')).toHaveTextContent('Published product');
    expect(screen.getByRole('status')).not.toHaveTextContent('Private product');
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it('keeps signed-in delivery staff on public catalog and blog reads even when private data is requested', () => {
    mocks.owner = false;
    render(<SiteProvider><View admin /></SiteProvider>);
    expect(screen.getByRole('status')).toHaveTextContent('Published product');
    expect(mocks.query.mock.calls.filter(([name]) => ['products:list', 'blogPosts:listAdmin'].includes(name)).every(([, args]) => args === 'skip')).toBe(true);
    expect(mocks.mutation).not.toHaveBeenCalled();
  });
  it('never subscribes to private products without authentication, even with a requesting view', () => {
    mocks.authenticated = false;
    render(<SiteProvider><View admin /></SiteProvider>);
    expect(screen.getByRole('status')).toHaveTextContent('Published product');
    expect(mocks.query.mock.calls.filter(([name]) => name === 'products:list').every(([, args]) => args === 'skip')).toBe(true);
    expect(mocks.mutation).not.toHaveBeenCalled();
  });
});

it('serializes supplier labels at create, batch-create and edit mutation boundaries', async () => {
  const { result } = renderHook(() => useSite(), { wrapper: SiteProvider });
  mocks.mutation.mockImplementation(async args => { convexToJson(args); return 'saved'; });
  const product = { name: 'Imported chair', price: 90, description: '', images: [], category: 'Chairs', collection: 'furniture', sourceProperties: { '材质': '白蜡木' } } as Parameters<ReturnType<typeof useSite>['addProduct']>[0];
  await result.current.addProduct(product);
  await result.current.addProducts([product]);
  await result.current.updateProduct('product-id', { sourceProperties: product.sourceProperties, productRevision: 1 });
  const expected = [{ key: '材质', value: '白蜡木' }];
  expect(mocks.mutation.mock.calls[0][0].sourceProperties).toEqual(expected);
  expect(mocks.mutation.mock.calls[1][0].products[0].sourceProperties).toEqual(expected);
  expect(mocks.mutation.mock.calls[2][0].sourceProperties).toEqual(expected);
});

describe('SiteProvider editorial and custom-page demand gating', () => {
  function DemandView({ editorial, customPages }: { editorial: boolean; customPages: boolean }) {
    useEditorialDemand(editorial);
    useCustomPagesDemand(customPages);
    const { posts, siteContent, editorialStatus, customPagesStatus } = useSite();
    return (
      <output data-editorial={editorialStatus} data-pages={customPagesStatus}>
        {posts.length}:{siteContent.customPages.length}
      </output>
    );
  }

  it('skips blogPosts.publicSummaries and customPages.list until demand hooks are registered', () => {
    mocks.authenticated = false;
    mocks.owner = false;
    mocks.query.mockImplementation((name: string, args: unknown) => {
      if (args === 'skip') return undefined;
      if (name === 'siteContent:get') return {};
      if (name === 'blogPosts:publicSummaries') return [{ _id: 'p1', title: 'Story 1', status: 'published' }];
      if (name === 'customPages:list') return [{ _id: 'cp1', slug: 'lookbook', title: 'Lookbook', sections: [] }];
      return [];
    });

    const view = render(
      <SiteProvider>
        <DemandView editorial={false} customPages={false} />
      </SiteProvider>
    );
    const calledNames = () => mocks.query.mock.calls.filter(([, args]) => args !== 'skip').map(([name]) => name);
    expect(calledNames()).not.toContain('blogPosts:publicSummaries');
    expect(calledNames()).not.toContain('customPages:list');

    mocks.query.mockClear();
    view.rerender(
      <SiteProvider>
        <DemandView editorial customPages={false} />
      </SiteProvider>
    );
    expect(calledNames()).toContain('blogPosts:publicSummaries');
    expect(calledNames()).not.toContain('customPages:list');

    mocks.query.mockClear();
    view.rerender(
      <SiteProvider>
        <DemandView editorial={false} customPages />
      </SiteProvider>
    );
    // Clear the transition render before the previous effect cleanup settled, then rerender in steady state.
    mocks.query.mockClear();
    view.rerender(
      <SiteProvider>
        <DemandView editorial={false} customPages />
      </SiteProvider>
    );
    expect(calledNames()).not.toContain('blogPosts:publicSummaries');
    expect(calledNames()).toContain('customPages:list');
  });
});

describe('journal landing render', () => {
  const ssrPost = { _id: 'ssr-post', _creationTime: 1, title: 'Server rendered story', excerpt: 'From the document', image: '/images/brand/fam2.png', category: 'Home', date: 'Dec 1, 2026', status: 'published', content: '' };
  function Probe({ seen }: { seen: string[] }) {
    const { editorialStatus, posts } = useSite();
    seen.push(`${editorialStatus}:${posts.length}`);
    return null;
  }
  beforeEach(() => {
    mocks.authenticated = false;
    mocks.owner = false;
    // Live subscription still pending: only the server document's data can fill the page.
    mocks.query.mockImplementation((name: string, args: unknown) => args === 'skip' || name === 'blogPosts:publicSummaries' ? undefined : name === 'siteContent:get' ? {} : []);
  });

  it('renders /blog posts from initial SSR data on the very first render', () => {
    window.history.replaceState(null, '', '/blog');
    mocks.initial = { posts: [ssrPost] };
    const seen: string[] = [];
    render(<SiteProvider><Probe seen={seen} /><BlogPage /></SiteProvider>);
    expect(seen[0]).toBe('ready:1');
    expect(seen.some(state => state.startsWith('empty'))).toBe(false);
    expect(screen.getAllByText('Server rendered story').length).toBeGreaterThan(0);
    expect(screen.queryByText('New stories are coming soon.')).toBeNull();
  });

  it('shows loading, never "coming soon", when the journal opens after client navigation', () => {
    const seen: string[] = [];
    render(<SiteProvider><Probe seen={seen} /><BlogPage /></SiteProvider>);
    expect(seen.some(state => state.startsWith('empty'))).toBe(false);
    expect(screen.getByText('Loading stories…')).toBeInTheDocument();
  });
});
