import { describe, expect, it } from 'vitest';
import { COMING_SOON_COLLECTIONS, isComingSoonCollection, isPurchasableProduct } from './purchasePolicy';

describe('launch purchase policy', () => {
  it('marks both clothing collections Coming Soon and nothing else', () => {
    expect([...COMING_SOON_COLLECTIONS].sort()).toEqual(['fashion', 'kids']);
    expect(isComingSoonCollection('fashion')).toBe(true);
    expect(isComingSoonCollection('kids')).toBe(true);
    expect(isComingSoonCollection('furniture')).toBe(false);
    expect(isComingSoonCollection('decor')).toBe(false);
    expect(isComingSoonCollection(undefined)).toBe(false);
  });
  it.each([
    [{ fulfillmentProvider: 'ashcroft', collection: 'furniture' }, true],
    [{ fulfillmentProvider: 'zuo', collection: 'decor' }, true],
    [{ fulfillmentProvider: 'ashcroft' }, true],
    [{ fulfillmentProvider: 'ashcroft', collection: 'fashion' }, false],
    [{ fulfillmentProvider: 'zuo', collection: 'kids' }, false],
    [{ fulfillmentProvider: 'ashcroft', collection: 'decor', variants: [{ id: 'trendsi-1' }] }, false],
    [{ fulfillmentProvider: undefined, collection: 'furniture' }, false],
    [{ fulfillmentProvider: 'cj', collection: 'furniture' }, false],
    [{ collection: 'fashion', variants: [{ id: 'trendsi-2' }] }, false],
    [null, false],
  ])('%j purchasable: %s', (product, expected) => {
    expect(isPurchasableProduct(product)).toBe(expected);
  });
});
