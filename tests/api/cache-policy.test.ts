import { describe, expect, it } from 'vitest';
import { pathToRegexp } from 'path-to-regexp';
import {
  applyNotFoundCacheControl,
  applyPublicCacheControl,
  hasBotProbeQueryParam,
  hasPrivateQueryParam,
  NO_STORE_CACHE_CONTROL,
  PRIVATE_NO_STORE_CACHE_CONTROL,
  PUBLIC_CACHE_CONTROL,
  PUBLIC_CACHE_MAX_SERVED_AGE_MS,
  PUBLIC_CACHE_TIMINGS_MS,
} from '../../lib/serverCachePolicy';
import { publicInitialDataMaxAgeMs } from '../../lib/publicInitialData';
import { PRODUCT_BOOTSTRAP_TTL } from '../../lib/publicProductBootstrap';
import vercelConfig from '../../vercel.json';

function mockRes() {
  const headers: Record<string, string> = {};
  return {
    headers,
    setHeader(key: string, value: string) {
      headers[key] = value;
    },
  };
}

describe('lib/serverCachePolicy', () => {
  it('applies conservative edge cache headers strictly to public 200 GET responses and keeps HEAD no-store', () => {
    const catalogRes = mockRes();
    expect(applyPublicCacheControl({ method: 'GET', query: {} }, catalogRes, 'catalog')).toBe(
      'public, s-maxage=60, stale-while-revalidate=300'
    );
    expect(catalogRes.headers['Cache-Control']).toBe(PUBLIC_CACHE_CONTROL.catalog);
    expect(catalogRes.headers['Set-Cookie']).toBeUndefined();

    const editorialRes = mockRes();
    expect(applyPublicCacheControl({ method: 'GET', query: {} }, editorialRes, 'editorial')).toBe(
      'public, s-maxage=300, stale-while-revalidate=86400'
    );
    expect(editorialRes.headers['Cache-Control']).toBe(PUBLIC_CACHE_CONTROL.editorial);
    expect(editorialRes.headers['Set-Cookie']).toBeUndefined();

    for (const profile of ['catalog', 'editorial'] as const) {
      const headRes = mockRes();
      expect(applyPublicCacheControl({ method: 'HEAD', query: {} }, headRes, profile)).toBe(
        NO_STORE_CACHE_CONTROL
      );
      expect(headRes.headers['Cache-Control']).toBe('no-store');
    }
  });

  it('fails closed to no-store for non-GET methods and private, no-store for deliveryQuote requests', () => {
    for (const method of ['HEAD', 'POST', 'PUT', 'DELETE']) {
      const res = mockRes();
      expect(applyPublicCacheControl({ method, query: {} }, res, 'catalog')).toBe(
        NO_STORE_CACHE_CONTROL
      );
      expect(res.headers['Cache-Control']).toBe('no-store');
    }

    const queryPrivateRes = mockRes();
    expect(
      applyPublicCacheControl(
        { method: 'GET', query: { id: 'fixture', deliveryQuote: 'dq_123' } },
        queryPrivateRes,
        'catalog'
      )
    ).toBe(PRIVATE_NO_STORE_CACHE_CONTROL);
    expect(queryPrivateRes.headers['Cache-Control']).toBe('private, no-store');
    expect(queryPrivateRes.headers['X-Robots-Tag']).toBe('noindex, nofollow');

    const urlPrivateRes = mockRes();
    expect(
      applyPublicCacheControl(
        { method: 'GET', query: {}, url: '/shop?deliveryQuote=dq_123' },
        urlPrivateRes,
        'editorial'
      )
    ).toBe(PRIVATE_NO_STORE_CACHE_CONTROL);
    expect(urlPrivateRes.headers['Cache-Control']).toBe('private, no-store');
    expect(hasPrivateQueryParam({ query: {}, url: '/shop?deliveryQuote=1' })).toBe(true);
    expect(hasPrivateQueryParam({ query: {}, url: '/shop?ref=PARTNER' })).toBe(false);
  });

  it('edge-caches only GET 404s flagged with ?probe=1 by vercel.json bot-probe rewrites', () => {
    const queryProbeRes = mockRes();
    expect(hasBotProbeQueryParam({ query: { probe: '1' }, url: '/api/not-found?probe=1' })).toBe(
      true
    );
    expect(
      applyNotFoundCacheControl(
        { method: 'GET', query: { probe: '1' }, url: '/api/not-found?probe=1' },
        queryProbeRes
      )
    ).toBe('public, s-maxage=60');
    expect(queryProbeRes.headers['Cache-Control']).toBe('public, s-maxage=60');

    const urlProbeRes = mockRes();
    expect(
      applyNotFoundCacheControl(
        { method: 'GET', query: {}, url: '/api/not-found?probe=1' },
        urlProbeRes
      )
    ).toBe('public, s-maxage=60');

    const headProbeRes = mockRes();
    expect(
      applyNotFoundCacheControl(
        { method: 'HEAD', query: { probe: '1' }, url: '/api/not-found?probe=1' },
        headProbeRes
      )
    ).toBe('no-store');

    const postProbeRes = mockRes();
    expect(
      applyNotFoundCacheControl(
        { method: 'POST', query: { probe: '1' }, url: '/api/not-found?probe=1' },
        postProbeRes
      )
    ).toBe('no-store');

    for (const normal of [
      { query: {}, url: undefined },
      { query: {}, url: '/api/not-found' },
      { query: { probe: '0' }, url: '/api/not-found?probe=0' },
      { query: { probe: 'true' }, url: '/api/not-found?probe=true' },
      { query: {}, url: '/missing' },
    ]) {
      expect(hasBotProbeQueryParam(normal)).toBe(false);
      const res = mockRes();
      expect(applyNotFoundCacheControl({ method: 'GET', ...normal }, res)).toBe('no-store');
      expect(res.headers['Cache-Control']).toBe('no-store');
    }

    const privateProbe = mockRes();
    expect(
      applyNotFoundCacheControl(
        {
          method: 'GET',
          query: { probe: '1', deliveryQuote: 'dq_1' },
          url: '/api/not-found?probe=1&deliveryQuote=dq_1',
        },
        privateProbe
      )
    ).toBe('private, no-store');
    expect(privateProbe.headers['X-Robots-Tag']).toBe('noindex, nofollow');
  });

  it('routes bot-probe paths to /api/not-found?probe=1 before the catch-all rewrite in vercel.json', () => {
    const catchAllIndex = vercelConfig.rewrites.findIndex(
      (rule) => rule.source === '/((?!api).*)' && rule.destination === '/api/not-found'
    );
    expect(catchAllIndex).toBe(vercelConfig.rewrites.length - 1);

    const probeRewrites = vercelConfig.rewrites
      .map((rule, index) => ({ rule, index }))
      .filter(({ rule }) => rule.destination === '/api/not-found?probe=1');
    expect(probeRewrites.length).toBeGreaterThan(0);
    for (const { index } of probeRewrites) {
      expect(index).toBeLessThan(catchAllIndex);
    }

    const matchers = probeRewrites.map(({ rule }) => pathToRegexp(rule.source));
    const matchesProbeRewrite = (pathname: string) => matchers.some((re) => re.test(pathname));

    for (const probe of [
      '/wp-login.php',
      '/wp-admin',
      '/wp-admin/install.php',
      '/wp-login',
      '/.env',
      '/.env.production',
      '/.git',
      '/.git/config',
      '/.git/HEAD',
      '/xmlrpc.php',
      '/nested/shell.PHP',
    ]) {
      expect(matchesProbeRewrite(probe)).toBe(true);
    }

    for (const normal of [
      '/',
      '/missing',
      '/products/unknown',
      '/collection/nonexistent',
      '/wp-admin-guide',
      '/environment',
      '/.github/workflows',
      '/api/not-found',
      '/api/foo.php',
      '/shop',
      '/story',
      '/blog',
      '/admin',
      '/trade',
    ]) {
      expect(matchesProbeRewrite(normal)).toBe(false);
    }
  });

  it('keeps client hydration acceptance windows synchronized with server Cache-Control directives', () => {
    const parseHeaderWindowMs = (header: string) => {
      const sMaxAge = Number(header.match(/s-maxage=(\d+)/)?.[1] ?? 0);
      const swr = Number(header.match(/stale-while-revalidate=(\d+)/)?.[1] ?? 0);
      return (sMaxAge + swr) * 1000;
    };

    expect(PUBLIC_CACHE_MAX_SERVED_AGE_MS.catalog).toBe(
      PUBLIC_CACHE_TIMINGS_MS.catalog.sMaxAgeMs +
        PUBLIC_CACHE_TIMINGS_MS.catalog.staleWhileRevalidateMs
    );
    expect(PUBLIC_CACHE_MAX_SERVED_AGE_MS.editorial).toBe(
      PUBLIC_CACHE_TIMINGS_MS.editorial.sMaxAgeMs +
        PUBLIC_CACHE_TIMINGS_MS.editorial.staleWhileRevalidateMs
    );
    expect(PUBLIC_CACHE_MAX_SERVED_AGE_MS.catalog).toBe(
      parseHeaderWindowMs(PUBLIC_CACHE_CONTROL.catalog)
    );
    expect(PUBLIC_CACHE_MAX_SERVED_AGE_MS.editorial).toBe(
      parseHeaderWindowMs(PUBLIC_CACHE_CONTROL.editorial)
    );

    expect(PRODUCT_BOOTSTRAP_TTL).toBe(PUBLIC_CACHE_MAX_SERVED_AGE_MS.catalog);
    expect(publicInitialDataMaxAgeMs('/collection/furniture')).toBe(
      PUBLIC_CACHE_MAX_SERVED_AGE_MS.catalog
    );
    expect(publicInitialDataMaxAgeMs('/collection/kids')).toBe(
      PUBLIC_CACHE_MAX_SERVED_AGE_MS.catalog
    );
    expect(publicInitialDataMaxAgeMs('/shop')).toBe(PUBLIC_CACHE_MAX_SERVED_AGE_MS.editorial);
    expect(publicInitialDataMaxAgeMs('/story')).toBe(PUBLIC_CACHE_MAX_SERVED_AGE_MS.editorial);
    expect(publicInitialDataMaxAgeMs('/blog')).toBe(PUBLIC_CACHE_MAX_SERVED_AGE_MS.editorial);
    expect(publicInitialDataMaxAgeMs('/blog/story1')).toBe(
      PUBLIC_CACHE_MAX_SERVED_AGE_MS.editorial
    );
  });

  it('confirms vercel.json does not override public SSR Cache-Control or weaken private routes', () => {
    const catchAll = vercelConfig.headers.find(
      (rule) => rule.source === '/(.*)' && !('has' in rule)
    );
    expect(catchAll).toBeDefined();
    expect(catchAll?.headers.some((h) => h.key.toLowerCase() === 'cache-control')).toBe(false);
    expect(catchAll?.headers.some((h) => h.key.toLowerCase() === 'set-cookie')).toBe(false);

    const adminRule = vercelConfig.headers.find(
      (rule) => rule.source === '/(admin|furniture/admin|furniture/index.html)'
    );
    expect(adminRule?.headers).toContainEqual({ key: 'Cache-Control', value: 'private, no-store' });
    expect(adminRule?.headers).toContainEqual({ key: 'X-Robots-Tag', value: 'noindex, nofollow' });

    const quoteRule = vercelConfig.headers.find(
      (rule) =>
        'has' in rule &&
        Array.isArray(rule.has) &&
        rule.has.some((h) => h.type === 'query' && h.key === 'deliveryQuote')
    );
    expect(quoteRule?.headers).toContainEqual({ key: 'Cache-Control', value: 'private, no-store' });
    expect(quoteRule?.headers).toContainEqual({ key: 'X-Robots-Tag', value: 'noindex, nofollow' });

    const buildInfoRule = vercelConfig.headers.find((rule) => rule.source === '/build-info.json');
    expect(buildInfoRule?.headers).toContainEqual({ key: 'Cache-Control', value: 'no-store' });
  });
});
