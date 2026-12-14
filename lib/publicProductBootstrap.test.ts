import { afterEach, expect, it } from 'vitest';
import {
  PRODUCT_BOOTSTRAP_TTL,
  publicProductSnapshot,
  readProductBootstrap,
  serializeProductBootstrap,
} from './publicProductBootstrap';
import { PUBLIC_CACHE_CONTROL, PUBLIC_CACHE_MAX_SERVED_AGE_MS } from './serverCachePolicy';
const product = { _id: 'selected', name: 'Chair </script>', description: 'Public description', category: 'Chairs', collection: 'furniture', price: 100, images: ['/chair.png'], inStock: true, fulfillmentProvider: 'zuo',
  supplierCost: 12, tradePrice: 80, variants: [{ id: 'oak', name: 'Oak', priceAdjustment: 5, inStock: true, supplierCost: 5, cjVariantId: 'private-mapping' }] };
afterEach(() => { document.getElementById('lm-product-bootstrap')?.remove(); });
it('serializes only selected public fields and escapes script boundaries', () => {
  const json = serializeProductBootstrap(product);
  expect(json).not.toContain('</script>');
  for (const field of ['supplierCost', 'tradePrice', 'cjVariantId', 'private-mapping']) expect(json).not.toContain(field);
  expect(JSON.parse(json).product.variants[0]).toEqual({ id: 'oak', name: 'Oak', priceAdjustment: 5, inStock: true });
  expect(publicProductSnapshot({ ...product, price: NaN })).toBeNull();
});
it('rejects expired, mismatched and malformed initial documents while matching the catalog edge window', () => {
  const sMaxAge = Number(PUBLIC_CACHE_CONTROL.catalog.match(/s-maxage=(\d+)/)?.[1] ?? 0);
  const swr = Number(PUBLIC_CACHE_CONTROL.catalog.match(/stale-while-revalidate=(\d+)/)?.[1] ?? 0);
  expect(PRODUCT_BOOTSTRAP_TTL).toBe(PUBLIC_CACHE_MAX_SERVED_AGE_MS.catalog);
  expect(PRODUCT_BOOTSTRAP_TTL).toBe((sMaxAge + swr) * 1000);

  const element = document.createElement('script'); element.id = 'lm-product-bootstrap'; element.type = 'application/json'; element.dataset.productId = 'selected'; document.head.append(element);
  element.textContent = serializeProductBootstrap(product);
  expect(readProductBootstrap('selected')?.product.name).toBe(product.name);
  expect(readProductBootstrap('different')).toBeNull();
  element.textContent = serializeProductBootstrap(product, Date.now() - (PRODUCT_BOOTSTRAP_TTL - 1_000));
  expect(readProductBootstrap('selected')?.product.name).toBe(product.name);
  element.textContent = serializeProductBootstrap(product, Date.now() - (PRODUCT_BOOTSTRAP_TTL + 1_000));
  expect(readProductBootstrap('selected')).toBeNull();
  element.textContent = '<broken'; expect(readProductBootstrap('selected')).toBeNull();
});
