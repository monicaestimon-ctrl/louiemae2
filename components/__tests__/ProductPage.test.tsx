import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Product } from '../../types';
const state = vi.hoisted(() => ({
  product: null as Product | null,
  loading: false,
  failed: false,
  retry: vi.fn(),
  add: vi.fn(),
  failLightbox: false,
}));
vi.mock('../ProductLightbox', () => ({
  default: () => {
    if (state.failLightbox) throw new Error('Lightbox load failure');
    return <p>Lightbox open</p>;
  },
}));
vi.mock('../RelatedPieces', () => ({
  default: () => <section aria-label="Related Pieces">Related mock</section>,
}));
vi.mock('../useStorefrontProductDetail', () => ({ useStorefrontProductDetail: () => state }));
vi.mock('../../contexts/CartContext', () => ({ useCart: () => ({ addToCart: state.add }) }));
vi.mock('../TrendsiRequestButton', () => ({
  TrendsiRequestButton: ({ option }: { option?: { id: string } }) => (
    <button type="button">{option ? 'Request availability' : 'Select a size and color'}</button>
  ),
}));
vi.mock('../delivery/ProductDeliveryEstimate', () => ({
  default: ({
    variantId,
    selectedPacks,
    disabledMessage,
  }: {
    variantId?: string;
    selectedPacks?: number;
    disabledMessage?: string;
  }) => <p>{disabledMessage ?? `Estimate option: ${variantId ?? 'none'} packs:${selectedPacks ?? 'none'}`}</p>,
}));
import { ProductPage } from '../ProductPage';
const product: Product = {
  id: 'stable-id',
  name: 'Rowan Chair',
  category: 'Chair',
  collection: 'furniture',
  description: 'A comfortable chair.',
  price: 100,
  images: [],
  fulfillmentProvider: 'zuo',
  inStock: true,
  variants: [
    { id: 'one', name: 'Ivory', inStock: true, quantityRules: { minimum: 1, increment: 1 }, priceAdjustment: 0 },
    { id: 'two', name: 'Walnut', inStock: true, quantityRules: { minimum: 1, increment: 1 }, priceAdjustment: 20 },
    { id: 'sold', name: 'Slate', inStock: false, priceAdjustment: 30 },
  ],
};
beforeEach(() => {
  state.product = product;
  state.loading = false;
  state.failed = false;
  state.failLightbox = false;
  vi.clearAllMocks();
  window.history.replaceState(null, '', '/products/stable-id');
});
afterEach(() => { cleanup(); document.querySelectorAll('[data-test-product-meta]').forEach(node => node.remove()); });

it('keeps canonical metadata stable across origins and replaces schema when options or eligibility change', () => {
  const canonical = document.createElement('link'); canonical.rel = 'canonical'; canonical.dataset.testProductMeta = '';
  const social = document.createElement('meta'); social.setAttribute('property', 'og:url'); social.dataset.testProductMeta = '';
  document.head.append(canonical, social);
  const view = render(<ProductPage id="stable-id" variantId="two" />);
  const url = 'https://www.louiemae.com/products/stable-id';
  expect(canonical.href).toBe(url);
  expect(social.content).toBe(url);
  const read = () => JSON.parse(document.getElementById('lm-live-product-structured-data')!.textContent!);
  expect(read()).toMatchObject({ url, offers: { price: 120, url, availability: 'https://schema.org/InStock' } });
  view.rerender(<ProductPage id="stable-id" variantId="sold" />);
  expect(document.querySelectorAll('#lm-live-product-structured-data')).toHaveLength(1);
  expect(read().offers).toMatchObject({ price: 130, availability: 'https://schema.org/OutOfStock' });
  view.rerender(<ProductPage id="stable-id" variantId="missing" />);
  expect(document.getElementById('lm-live-product-structured-data')).toBeNull();
  view.rerender(<ProductPage id="stable-id" />);
  expect(read().offers).toBeUndefined();
  state.product = null; state.failed = true;
  view.rerender(<ProductPage id="stable-id" />);
  expect(document.getElementById('lm-live-product-structured-data')).toBeNull();
});

it('retains the matching read-only server document only while the live detail is pending', () => {
  const initial = document.createElement('main');
  initial.id = 'lm-product-document';
  initial.dataset.productId = 'stable-id';
  initial.dataset.variantId = '';
  initial.textContent = 'Server product';
  document.body.append(initial);
  state.product = null;
  state.loading = true;
  const view = render(<ProductPage id="stable-id" />);
  expect(initial.isConnected).toBe(true);
  expect(screen.queryByRole('button', { name: 'Add to Cart' })).toBeNull();
  state.loading = false;
  state.failed = true;
  view.rerender(<ProductPage id="stable-id" />);
  expect(initial.isConnected).toBe(false);
  expect(screen.getByRole('heading')).toHaveTextContent('temporarily unavailable');
});

it('uses the URL option and current price for a cart selection', () => {
  render(<ProductPage id="stable-id" variantId="two" />);
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Rowan Chair');
  expect(screen.getByText('$120')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Walnut' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'Add to Cart' }));
  expect(state.add).toHaveBeenCalledWith(product, 1, product.variants![1]);
});
it('does not silently substitute an invalid or unavailable linked option', () => {
  const view = render(<ProductPage id="stable-id" variantId="wrong" />);
  expect(screen.getByText(/linked option is no longer available/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Select Option First' })).toBeDisabled();
  view.rerender(<ProductPage id="stable-id" variantId="sold" />);
  expect(screen.getByRole('button', { name: 'Out of Stock' })).toBeDisabled();
  expect(state.add).not.toHaveBeenCalled();
});
it('requires a selection before advertising ordering or delivery availability', () => {
  render(<ProductPage id="stable-id" />);
  expect(screen.getByRole('button', { name: 'Select Option First' })).toBeDisabled();
  expect(screen.queryByText('Available to order')).not.toBeInTheDocument();
  expect(screen.getByText('Select an available option to estimate delivery.')).toBeInTheDocument();
});
it('distinguishes outage, loading and confirmed absence without a purchase control', () => {
  state.product = null;
  state.failed = true;
  const view = render(<ProductPage id="stable-id" />);
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(state.retry).toHaveBeenCalledOnce();
  expect(screen.queryByText('Add to Cart')).not.toBeInTheDocument();
  state.failed = false;
  state.loading = true;
  view.rerender(<ProductPage id="stable-id" />);
  expect(screen.getByRole('main')).toHaveAttribute('aria-busy', 'true');
  state.loading = false;
  view.rerender(<ProductPage id="stable-id" />);
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Product unavailable');
});

it('does not show fallback style group as pressed before selection and treats a sole in-stock option as selected without rewriting the URL', () => {
  state.product = {
    ...product,
    variants: [
      { id: 'natural', name: 'Natural linen', inStock: true, quantityRules: { minimum: 1, increment: 1 }, priceAdjustment: 0 },
      { id: 'walnut', name: 'Walnut', image: '/walnut.jpg', inStock: true, quantityRules: { minimum: 1, increment: 1 }, priceAdjustment: 20 },
    ],
  };
  const view = render(<ProductPage id="stable-id" />);
  expect(screen.getByRole('button', { name: 'Style: Natural linen' })).toHaveAttribute('aria-pressed', 'false');
  expect(screen.getByRole('button', { name: 'Style: Walnut' })).toHaveAttribute('aria-pressed', 'false');
  expect(screen.getByRole('button', { name: 'Select Option First' })).toBeDisabled();
  expect(window.location.search).toBe('');

  state.product = {
    ...product,
    variants: [
      { id: 'natural', name: 'Natural linen', inStock: true, quantityRules: { minimum: 1, increment: 1 }, priceAdjustment: 0 },
      { id: 'walnut', name: 'Walnut', image: '/walnut.jpg', inStock: false, quantityRules: { minimum: 1, increment: 1 }, priceAdjustment: 20 },
    ],
  };
  view.rerender(<ProductPage id="stable-id" />);
  expect(screen.getByRole('button', { name: 'Style: Natural linen' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('button', { name: 'Add to Cart' })).toBeEnabled();
  expect(window.location.search).toBe('');
});

it('shows the mobile sticky bar only after the inline CTA scrolls above the viewport and hides it at the footer', () => {
  const footer = document.createElement('footer');
  document.body.append(footer);
  let buyBottom = 900;
  let footerTop = 1800;
  const origRect = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this === footer) return { top: footerTop, bottom: footerTop + 200, height: 200, left: 0, right: 390, width: 390, x: 0, y: footerTop, toJSON: () => ({}) };
    if (this.getAttribute('class')?.includes('items-stretch') && this.textContent?.includes('Add to Cart')) {
      return { top: buyBottom - 48, bottom: buyBottom, height: 48, left: 0, right: 390, width: 390, x: 0, y: buyBottom - 48, toJSON: () => ({}) };
    }
    return origRect.call(this);
  });
  try {
    render(<ProductPage id="stable-id" variantId="two" />);
    expect(screen.getAllByRole('button', { name: 'Add to Cart' })).toHaveLength(1);
    buyBottom = -20;
    fireEvent.scroll(window);
    expect(screen.getAllByRole('button', { name: 'Add to Cart' })).toHaveLength(2);
    footerTop = 400;
    fireEvent.scroll(window);
    expect(screen.getAllByRole('button', { name: 'Add to Cart' })).toHaveLength(1);
  } finally {
    vi.restoreAllMocks();
    footer.remove();
  }
});

it('shows clothing (Trendsi) items as Coming Soon with no way to request or buy them', () => {
  state.product = {
    ...product,
    collection: 'fashion',
    fulfillmentProvider: undefined,
    variants: [{ id: 'trendsi-1', name: 'Ivory / S', inStock: true, priceAdjustment: 0 }],
  };
  render(<ProductPage id="stable-id" />);
  expect(screen.getAllByText('Coming Soon').length).toBeGreaterThan(0);
  expect(screen.queryByText('Availability confirmed by our team')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Request availability' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Add to Cart/ })).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Related Pieces')).not.toBeInTheDocument();
});

it('keeps an Ashcroft-labelled item in a clothing collection Coming Soon', () => {
  state.product = {
    ...product,
    collection: 'kids',
    fulfillmentProvider: 'ashcroft',
    variants: [
      { id: 'ash-1', name: 'Natural', inStock: true, quantityRules: { minimum: 1, increment: 1 }, priceAdjustment: 0 },
    ],
  };
  render(<ProductPage id="stable-id" />);
  expect(screen.queryByRole('button', { name: /Add to Cart/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getAllByRole('button', { name: 'Coming Soon' })[0]);
  expect(state.add).not.toHaveBeenCalled();
});

it('caps Ashcroft quantity at 20, validates stored quantity against live rules, and syncs delivery packs', async () => {
  state.product = {
    ...product,
    fulfillmentProvider: 'ashcroft',
    variants: [
      { id: 'ash-1', name: 'Natural', inStock: true, quantityRules: { minimum: 18, increment: 1 }, priceAdjustment: 0 },
    ],
  };
  const view = render(<ProductPage id="stable-id" />);
  const inc = screen.getByRole('button', { name: 'Increase quantity' });
  fireEvent.click(inc);
  fireEvent.click(inc);
  expect(screen.getByRole('status', { name: 'Quantity 20' })).toHaveTextContent('20');
  expect(inc).toBeDisabled();

  state.product = {
    ...product,
    fulfillmentProvider: 'zuo',
    variants: [
      { id: 'ash-1', name: 'Natural', inStock: true, quantityRules: { minimum: 2, increment: 4 }, priceAdjustment: 0 },
    ],
  };
  view.rerender(<ProductPage id="stable-id" />);
  expect(screen.getByRole('status', { name: 'Quantity 2' })).toHaveTextContent('2');
  expect(await screen.findByText('Estimate option: ash-1 packs:2')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Increase quantity' }));
  expect(screen.getByText('Estimate option: ash-1 packs:6')).toBeInTheDocument();
});

it('clears Link copied after 3s and announces gallery moves in an sr-only live region', async () => {
  vi.useFakeTimers();
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  state.product = { ...product, images: ['/img-1.jpg', '/img-2.jpg', '/img-3.jpg'] };
  try {
    render(<ProductPage id="stable-id" variantId="two" />);
    fireEvent.click(screen.getByRole('button', { name: 'Next image' }));
    expect(screen.getByText('Image 2 of 3')).toHaveClass('sr-only');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
      await Promise.resolve();
    });
    expect(screen.getByText('Link copied')).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(screen.queryByText('Link copied')).not.toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

it('preserves a newly chosen multi-size style and keeps focus on the option control when ?variant= clears', () => {
  state.product = {
    ...product,
    variants: [
      { id: 'blue-s', name: 'Blue / S', image: '/blue.jpg', inStock: true, quantityRules: { minimum: 1, increment: 1 }, priceAdjustment: 0 },
      { id: 'red-s', name: 'Red / S', image: '/red.jpg', inStock: true, quantityRules: { minimum: 1, increment: 1 }, priceAdjustment: 0 },
      { id: 'red-m', name: 'Red / M', image: '/red.jpg', inStock: true, quantityRules: { minimum: 1, increment: 1 }, priceAdjustment: 10 },
    ],
  };
  const view = render(<ProductPage id="stable-id" variantId="blue-s" />);
  const redStyle = screen.getByRole('button', { name: 'Style: Red / S' });
  redStyle.focus();
  fireEvent.click(redStyle);
  view.rerender(<ProductPage id="stable-id" />);
  expect(redStyle).toHaveAttribute('aria-pressed', 'true');
  expect(document.activeElement).toBe(redStyle);
  expect(screen.getByRole('button', { name: 'Red / S' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Red / M' })).toBeInTheDocument();
});

it('lets Zuo delivery planning decide eligibility for planning-only listings while keeping Add to Cart gated', async () => {
  state.product = {
    ...product,
    inStock: false,
    fulfillmentProvider: 'zuo',
    variants: [
      { id: 'plan-1', name: 'Natural', inStock: false, quantityRules: { minimum: 2, increment: 2 }, priceAdjustment: 0 },
    ],
  };
  render(<ProductPage id="stable-id" />);
  expect(screen.getByRole('button', { name: 'Out of Stock' })).toBeDisabled();
  expect(await screen.findByText('Estimate option: plan-1 packs:none')).toBeInTheDocument();
  expect(screen.queryByRole('group', { name: 'Quantity' })).not.toBeInTheDocument();
});

it('allows selecting among multiple planning-only Zuo variants for delivery planning while keeping Add to Cart unavailable and non-Zuo out-of-stock disabled', async () => {
  state.product = {
    ...product,
    inStock: false,
    fulfillmentProvider: 'zuo',
    variants: [
      { id: 'plan-1', name: 'Natural', inStock: false, quantityRules: { minimum: 2, increment: 2 }, priceAdjustment: 0 },
      { id: 'plan-2', name: 'Walnut', inStock: false, quantityRules: { minimum: 2, increment: 2 }, priceAdjustment: 25 },
    ],
  };
  const view = render(<ProductPage id="stable-id" />);
  expect(screen.getByRole('img', { name: 'Rowan Chair' })).toBeInTheDocument();
  expect(screen.getByText('Select an option to estimate delivery.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Out of Stock' })).toBeDisabled();
  const natural = screen.getByRole('button', { name: 'Natural' });
  const walnut = screen.getByRole('button', { name: 'Walnut' });
  expect(natural).toBeEnabled();
  expect(walnut).toBeEnabled();
  expect(natural).toHaveAccessibleDescription(/Planning only/i);
  expect(walnut).toHaveAccessibleDescription(/Planning only/i);

  fireEvent.click(walnut);
  expect(window.location.search).toBe('?variant=plan-2');
  view.rerender(<ProductPage id="stable-id" variantId="plan-2" />);
  expect(screen.getByRole('button', { name: 'Walnut' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByText('$125')).toBeInTheDocument();
  expect(await screen.findByText('Estimate option: plan-2 packs:none')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Out of Stock' })).toBeDisabled();
  expect(screen.queryByRole('group', { name: 'Quantity' })).not.toBeInTheDocument();

  // Multi-group (separate finish images) planning-only Zuo also allows choosing a style swatch.
  state.product = {
    ...product,
    inStock: false,
    fulfillmentProvider: 'zuo',
    variants: [
      { id: 'plan-1', name: 'Natural', image: '/natural.jpg', inStock: false, quantityRules: { minimum: 2, increment: 2 }, priceAdjustment: 0 },
      { id: 'plan-2', name: 'Walnut', image: '/walnut.jpg', inStock: false, quantityRules: { minimum: 2, increment: 2 }, priceAdjustment: 25 },
    ],
  };
  view.rerender(<ProductPage id="stable-id" />);
  const walnutStyle = screen.getByRole('button', { name: 'Style: Walnut' });
  expect(walnutStyle).toBeEnabled();
  expect(walnutStyle).toHaveAccessibleDescription(/Planning only/i);
  fireEvent.click(walnutStyle);
  expect(window.location.search).toBe('?variant=plan-2');

  // Normal non-Zuo out-of-stock options remain disabled.
  state.product = {
    ...product,
    inStock: false,
    fulfillmentProvider: 'ashcroft',
    variants: [
      { id: 'ash-1', name: 'Natural', inStock: false, priceAdjustment: 0 },
      { id: 'ash-2', name: 'Walnut', inStock: false, priceAdjustment: 25 },
    ],
  };
  view.rerender(<ProductPage id="stable-id" />);
  expect(screen.getByRole('button', { name: 'Natural' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Walnut' })).toBeDisabled();
});

it('latches Related Pieces once near and provides a dismissible lightbox error fallback', async () => {
  const callbacks: globalThis.IntersectionObserverCallback[] = [];
  const origIO = globalThis.IntersectionObserver;
  class FakeIO {
    constructor(cb: globalThis.IntersectionObserverCallback) {
      callbacks.push(cb);
    }
    observe() {}
    disconnect() {}
  }
  globalThis.IntersectionObserver = FakeIO as unknown as typeof IntersectionObserver;
  const spyError = vi.spyOn(console, 'error').mockImplementation(() => {});
  state.product = { ...product, images: ['/img-1.jpg'] };
  state.failLightbox = true;
  try {
    render(<ProductPage id="stable-id" variantId="two" />);
    expect(screen.queryByText('Related mock')).not.toBeInTheDocument();
    await act(async () => {
      for (const cb of callbacks)
        cb([{ isIntersecting: true, boundingClientRect: { bottom: 100 } } as globalThis.IntersectionObserverEntry], {} as IntersectionObserver);
    });
    expect(await screen.findByText('Related mock')).toBeInTheDocument();
    // Leaving view must not unmount Related Pieces once latched.
    await act(async () => {
      for (const cb of callbacks)
        cb([{ isIntersecting: false, boundingClientRect: { bottom: 100 } } as globalThis.IntersectionObserverEntry], {} as IntersectionObserver);
    });
    expect(screen.getByText('Related mock')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Enlarge Rowan Chair' }));
    });
    expect(await screen.findByText('The image viewer could not be opened.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close image viewer' }));
    expect(screen.queryByText('The image viewer could not be opened.')).not.toBeInTheDocument();
  } finally {
    globalThis.IntersectionObserver = origIO;
    spyError.mockRestore();
  }
});
