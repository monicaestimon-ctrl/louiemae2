// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_OFF_FLAGS, parseArgs, verifyRollbackFallback } from './verify-rollback-fallback.mjs';

const ALL_OFF = Object.fromEntries(DEFAULT_OFF_FLAGS.map((k) => [k, false]));

function mockFetch(overrides: {
  flags?: Record<string, boolean>;
  deliveryEnabled?: boolean;
  storefront?: { fulfillmentProvider: string }[];
  v2Checkout?: { status: number; body: unknown };
} = {}) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/api/query')) {
      const { path } = JSON.parse(String(init?.body || '{}'));
      if (path === 'v2Admin:publicFlags') {
        return new Response(JSON.stringify({ status: 'success', value: overrides.flags ?? ALL_OFF }), { status: 200 });
      }
      if (path === 'dlvEstimates:enabled') {
        return new Response(JSON.stringify({ status: 'success', value: overrides.deliveryEnabled ?? false }), { status: 200 });
      }
      if (path === 'retailLaunch:storefrontPage') {
        return new Response(
          JSON.stringify({
            status: 'success',
            value: { page: overrides.storefront ?? [{ fulfillmentProvider: 'ashcroft' }], isDone: true },
          }),
          { status: 200 }
        );
      }
    }
    if (url.endsWith('/v2/checkout')) {
      const resp = overrides.v2Checkout ?? { status: 403, body: { code: 'FEATURE_DISABLED' } };
      return new Response(JSON.stringify(resp.body), { status: resp.status });
    }
    return new Response('Not found', { status: 404 });
  });
}

describe('read-only rollback fallback verifier', () => {
  it('passes when all launch flags are off, delivery is disabled, and storefront shows only Ashcroft items', async () => {
    const fetchMock = mockFetch();
    const report = await verifyRollbackFallback(
      { convexUrl: 'https://sandbox-example-123.convex.cloud', expectOff: DEFAULT_OFF_FLAGS, checkV2Endpoint: true },
      fetchMock as unknown as typeof fetch
    );
    expect(report.passed).toBe(true);
    expect(report.checks.every((c) => c.passed)).toBe(true);
    // Only read-only /api/query calls plus the fail-closed /v2/checkout check were made.
    const urls = fetchMock.mock.calls.map(([u]) => u);
    expect(urls.filter((u) => u.endsWith('/api/query'))).toHaveLength(3);
    expect(urls.some((u) => u.includes('/api/mutation') || u.includes('/api/action'))).toBe(false);
    expect(urls).toContain('https://sandbox-example-123.convex.site/v2/checkout');
  });

  it('fails if a flag remains enabled and skips probing /v2/checkout while a checkout flag is on', async () => {
    const fetchMock = mockFetch({
      flags: { ...ALL_OFF, zuoCheckout: true },
      storefront: [{ fulfillmentProvider: 'ashcroft' }, { fulfillmentProvider: 'zuo' }],
    });
    const report = await verifyRollbackFallback(
      { convexUrl: 'https://sandbox-example-123.convex.cloud', expectOff: ['zuoCheckout', 'delivery'], checkV2Endpoint: true },
      fetchMock as unknown as typeof fetch
    );
    expect(report.passed).toBe(false);
    expect(report.checks.find((c) => c.name === 'public_flags_off')?.passed).toBe(false);
    expect(report.checks.find((c) => c.name === 'retail_storefront_fallback')?.passed).toBe(false);
    expect(report.checks.find((c) => c.name === 'v2_checkout_endpoint_blocked')?.passed).toBe(false);
    // Must not call /v2/checkout when zuoCheckout is still true.
    expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/v2/checkout'))).toBe(false);
  });

  it('parses CLI flags cleanly', () => {
    expect(
      parseArgs([
        '--convex-url',
        'https://example.convex.cloud',
        '--expect-off',
        'zuoCheckout,delivery',
        '--check-v2-endpoint',
      ])
    ).toMatchObject({
      convexUrl: 'https://example.convex.cloud',
      expectOff: ['zuoCheckout', 'delivery'],
      checkV2Endpoint: true,
    });
  });
});
