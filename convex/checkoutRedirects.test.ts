// @vitest-environment node
/// <reference types="vite/client" />
import { afterEach, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { checkoutRedirects } from '../lib/checkoutRedirects';

const modules = import.meta.glob(['./**/*.ts', './_generated/*.js']);
afterEach(() => vi.unstubAllEnvs());

it('keeps the production default and Stripe session placeholder', () => {
  expect(checkoutRedirects()).toEqual({
    success_url: 'https://www.louiemae.com/#checkout/success?session_id={CHECKOUT_SESSION_ID}',
    cancel_url: 'https://www.louiemae.com/#checkout/cancel',
  });
});

it('returns both outcomes to the configured isolated storefront origin', () => {
  expect(checkoutRedirects('https://acceptance.example/')).toEqual({
    success_url: 'https://acceptance.example/#checkout/success?session_id={CHECKOUT_SESSION_ID}',
    cancel_url: 'https://acceptance.example/#checkout/cancel',
  });
});

it.each(['', 'javascript:alert(1)', 'http://example.com', 'https://user:pass@example.com',
  'https://example.com/path', 'https://example.com/?next=elsewhere', 'https://example.com/#other'])(
'rejects invalid deployment configuration: %s', value => {
  expect(() => checkoutRedirects(value)).toThrow();
});

it.each(['/v2/checkout', '/stripe/checkout'])('fails before reserving inventory for invalid configuration: %s', async path => {
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_local_fixture_only');
  vi.stubEnv('RETAIL_ZUO_CHECKOUT_ENABLED', 'true');
  vi.stubEnv('CHECKOUT_SITE_URL', 'https://example.com/unexpected-path');
  const t = convexTest(schema, modules);
  const response = await t.fetch(path, { method: 'POST', body: '{}' });
  expect(response.status).toBe(503);
  expect(await t.run(ctx => ctx.db.query('retailCheckouts').collect())).toEqual([]);
  expect(await t.run(ctx => ctx.db.query('ordCheckoutIntents').collect())).toEqual([]);
  expect(await t.run(ctx => ctx.db.query('ordInventoryReservations').collect())).toEqual([]);
});
