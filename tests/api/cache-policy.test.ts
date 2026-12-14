import { describe, expect, it } from 'vitest';
import {
  applyNotFoundCacheControl,
  applyPublicCacheControl,
  hasPrivateQueryParam,
  isStaticBotProbePath,
  NO_STORE_CACHE_CONTROL,
  PRIVATE_NO_STORE_CACHE_CONTROL,
  PUBLIC_CACHE_CONTROL,
} from '../../lib/serverCachePolicy';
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
  it('applies exact conservative edge cache headers for public 200 GET and HEAD responses', () => {
    for (const method of ['GET', 'HEAD']) {
      const catalogRes = mockRes();
      expect(applyPublicCacheControl({ method, query: {} }, catalogRes, 'catalog')).toBe(
        'public, s-maxage=60, stale-while-revalidate=300'
      );
      expect(catalogRes.headers['Cache-Control']).toBe(PUBLIC_CACHE_CONTROL.catalog);
      expect(catalogRes.headers['Set-Cookie']).toBeUndefined();

      const editorialRes = mockRes();
      expect(applyPublicCacheControl({ method, query: {} }, editorialRes, 'editorial')).toBe(
        'public, s-maxage=300, stale-while-revalidate=86400'
      );
      expect(editorialRes.headers['Cache-Control']).toBe(PUBLIC_CACHE_CONTROL.editorial);
      expect(editorialRes.headers['Set-Cookie']).toBeUndefined();
    }
  });

  it('fails closed to no-store for non-GET/HEAD methods and private, no-store for deliveryQuote requests', () => {
    const postRes = mockRes();
    expect(applyPublicCacheControl({ method: 'POST', query: {} }, postRes, 'catalog')).toBe(
      NO_STORE_CACHE_CONTROL
    );
    expect(postRes.headers['Cache-Control']).toBe('no-store');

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

  it('matches only obvious static bot-probe paths for short 404 caching', () => {
    for (const probe of [
      '/wp-login.php',
      '/wp-admin',
      '/wp-admin/install.php',
      '/.env',
      '/.env.production',
      '/.git/config',
      '/.git/HEAD',
      '/xmlrpc.php?foo=1',
      '/nested/shell.PHP',
    ]) {
      expect(isStaticBotProbePath(probe)).toBe(true);
      const res = mockRes();
      expect(applyNotFoundCacheControl({ method: 'GET', query: {}, url: probe }, res)).toBe(
        'public, s-maxage=60'
      );
      expect(res.headers['Cache-Control']).toBe('public, s-maxage=60');
    }

    for (const normal of [
      undefined,
      '',
      '/missing',
      '/products/unknown',
      '/collection/nonexistent',
      '/wp-admin-guide',
      '/environment',
      '/.github/workflows',
      '/api/not-found',
    ]) {
      expect(isStaticBotProbePath(normal)).toBe(false);
      const res = mockRes();
      expect(applyNotFoundCacheControl({ method: 'GET', query: {}, url: normal }, res)).toBe(
        'no-store'
      );
      expect(res.headers['Cache-Control']).toBe('no-store');
    }

    const postProbe = mockRes();
    expect(
      applyNotFoundCacheControl({ method: 'POST', query: {}, url: '/wp-login.php' }, postProbe)
    ).toBe('no-store');

    const privateProbe = mockRes();
    expect(
      applyNotFoundCacheControl(
        { method: 'GET', query: { deliveryQuote: 'dq_1' }, url: '/wp-login.php?deliveryQuote=dq_1' },
        privateProbe
      )
    ).toBe('private, no-store');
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
