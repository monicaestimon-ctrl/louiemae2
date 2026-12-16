/* global DOMParser */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { productDocument, type PublicProductDocument } from './serverProductDocument';
import { PRODUCT_IMAGE_SIZES, productBreadcrumbs } from './productMetadata';
import { PRODUCT_AVAILABLE_TO_ORDER, PRODUCT_UNAVAILABLE_TO_ORDER } from './customerCopy';
const template = readFileSync('index.html', 'utf8');
const product: PublicProductDocument = {
  _id: 'fixture',
  name: 'Chair $& </script><img src=x onerror=alert(1)>',
  description: 'Comfort & craft',
  category: 'Furniture',
  price: 120,
  images: ['https://example.com/chair.png'],
  inStock: true,
  variants: [
    { id: 'oak', name: 'Oak', priceAdjustment: 20, inStock: true },
    { id: 'walnut', name: 'Walnut', priceAdjustment: 30, inStock: false },
  ],
};
describe('initial public product document', () => {
  it('shows clothing as Coming Soon and out of stock before the app loads', () => {
    const doc = new DOMParser().parseFromString(productDocument(template, { ...product, collection: 'fashion' }, 'oak')!, 'text/html');
    expect(doc.querySelector('#lm-product-document')?.textContent).toContain('Coming Soon');
    expect(doc.querySelector('#lm-product-document')?.textContent).not.toContain(PRODUCT_AVAILABLE_TO_ORDER);
    expect(doc.querySelector('#lm-product-document noscript')).toBeNull();
    expect(JSON.parse(doc.querySelector('#lm-product-structured-data')!.textContent!).offers.availability).toBe('https://schema.org/OutOfStock');
  });
  it('rejects root-relative URLs that the browser resolves off origin', () => {
    for (const image of ['/\\evil.example/x.png', '/\t/evil.example/x.png', '//evil.example/x.png', 'https://']) {
      const doc = new DOMParser().parseFromString(productDocument(template, { ...product, images: [image] })!, 'text/html');
      expect(doc.querySelectorAll('img')).toHaveLength(1);
      expect(doc.querySelector('img')?.getAttribute('src')).toBe('/images/product-unavailable.svg');
      expect(doc.querySelector('img')?.getAttribute('alt')).toBe('Product image unavailable');
      expect(doc.querySelector('source')).toBeNull();
      expect(doc.querySelector('link[as="image"]')).toBeNull();
      expect(doc.querySelector('meta[property="og:image"]')?.getAttribute('content')).toBe('');
      expect(JSON.parse(doc.querySelector('#lm-product-structured-data')!.textContent!).image).toEqual([]);
    }
    for (const image of ['/images/chair.png', 'https://example.com/chair.png']) {
      const doc = new DOMParser().parseFromString(productDocument(template, { ...product, images: [image] })!, 'text/html');
      expect(doc.querySelector('img')?.getAttribute('src')).toBe(image);
    }
  });
  it('renders literal escaped content, current selected price and metadata with one heading', () => {
    const html = productDocument(template, product, 'oak')!;
    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(doc.querySelectorAll('h1')).toHaveLength(1);
    expect(doc.querySelector('h1')?.textContent).toBe(product.name);
    expect(doc.querySelector('[onerror]')).toBeNull();
    expect(doc.querySelector('#lm-shell')).toBeNull();
    expect(doc.body.textContent).toContain('$140');
    expect(doc.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(
      'https://www.louiemae.com/products/fixture'
    );
    expect(doc.querySelector('meta[property="og:title"]')?.getAttribute('content')).toContain(
      product.name
    );
    expect(doc.querySelector('img')?.getAttribute('fetchpriority')).toBe('high');
    expect(doc.querySelector('link[as="image"]')?.getAttribute('href')).toBe(doc.querySelector('img')?.getAttribute('src'));
    expect(html.indexOf('name="viewport"')).toBeLessThan(html.indexOf('rel="preload" as="image"'));
    const schema = JSON.parse(
      doc.querySelector('script[type="application/ld+json"]')!.textContent!
    );
    expect(schema.name).toBe(product.name);
    expect(schema.offers.price).toBe(140);
    expect(doc.querySelector('button')).toBeNull();
  });
  it('keeps unavailable variants unavailable with shared customer copy and rejects unknown options', () => {
    const unavailable = productDocument(template, product, 'walnut')!;
    expect(unavailable).toContain('https://schema.org/OutOfStock');
    expect(unavailable).toContain(PRODUCT_UNAVAILABLE_TO_ORDER);
    expect(productDocument(template, product, 'oak')).toContain(PRODUCT_AVAILABLE_TO_ORDER);
    expect(PRODUCT_IMAGE_SIZES).toContain('(min-width: 1280px) 720px');
    expect(productDocument(template, product, 'missing')).toBeNull();
  });
  it('fails on missing build template and invalid prices', () => {
    expect(() => productDocument('', product)).toThrow('template');
    expect(() => productDocument(template, { ...product, price: NaN })).toThrow('price');
  });
  it('reuses isCollectionId for breadcrumb collection trails and formats separators into spaces', () => {
    const customId = 'holiday_living_room_curated_furniture_edit_2026_extended';
    expect(customId.length).toBeGreaterThan(40);
    expect(customId.length).toBeLessThanOrEqual(80);
    expect(productBreadcrumbs('fixture', { name: 'Rowan Chair', category: 'Chairs', collection: customId })).toEqual([
      { name: 'Home', path: '/' },
      { name: 'Holiday living room curated furniture edit 2026 extended', path: `/collection/${customId}` },
      { name: 'Chairs', path: `/collection/${customId}?cat=Chairs` },
      { name: 'Rowan Chair', path: '/products/fixture' },
    ]);
    expect(productBreadcrumbs('fixture', { name: 'Rowan Chair', collection: 'spring--living_room' })).toEqual([
      { name: 'Home', path: '/' },
      { name: 'Spring living room', path: '/collection/spring--living_room' },
      { name: 'Rowan Chair', path: '/products/fixture' },
    ]);
    for (const invalid of ['../escape', 'UpperCase', '_leading', 'a'.repeat(81)]) {
      expect(productBreadcrumbs('fixture', { name: 'Rowan Chair', category: 'Chairs', collection: invalid })).toEqual([
        { name: 'Home', path: '/' },
        { name: 'Rowan Chair', path: '/products/fixture' },
      ]);
    }
  });
  it('strips the unused italic font preload on upright product documents while keeping the upright preload', () => {
    const withFonts = template.replace(
      '</head>',
      '<link rel="preload" href="/fonts/cormorant-garamond-latin-400-normal.woff2" as="font" type="font/woff2" crossorigin />' +
        '<link rel="preload" href="/fonts/cormorant-garamond-latin-400-italic.woff2" as="font" type="font/woff2" crossorigin /></head>'
    );
    const html = productDocument(withFonts, product)!;
    expect(html).toContain('/fonts/cormorant-garamond-latin-400-normal.woff2');
    expect(html).not.toContain('/fonts/cormorant-garamond-latin-400-italic.woff2');
  });
});
