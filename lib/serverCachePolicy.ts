import type { VercelRequest } from './serverHttp.js';

export const NO_STORE_CACHE_CONTROL = 'no-store';
export const PRIVATE_NO_STORE_CACHE_CONTROL = 'private, no-store';

/**
 * Conservative CDN edge cache directives for anonymous, non-varying public SSR responses.
 * Client hydration and checkout always revalidate live price, stock, and eligibility from Convex.
 */
export const PUBLIC_CACHE_CONTROL = {
  /** Product and collection HTML: 60s edge TTL + 5m stale-while-revalidate. */
  catalog: 'public, s-maxage=60, stale-while-revalidate=300',
  /** Editorial pages, journal, and sitemap: 5m edge TTL + 24h stale-while-revalidate. */
  editorial: 'public, s-maxage=300, stale-while-revalidate=86400',
  /** Static 404 responses for obvious automated bot probes only. */
  botProbeNotFound: 'public, s-maxage=60',
} as const;

export type PublicCacheProfile = 'catalog' | 'editorial';

/** True only for obvious automated scanner paths that never match a legitimate storefront route. */
export function isStaticBotProbePath(url: string | undefined): boolean {
  if (typeof url !== 'string' || !url) return false;
  const pathname = url.split(/[?#]/, 1)[0];
  if (!pathname) return false;
  return (
    /\.php$/i.test(pathname) ||
    /(?:^|\/)(?:wp-admin|wp-login(?:\.php)?|\.env(?:\.[^/]*)?|\.git)(?:\/|$)/i.test(pathname)
  );
}

/** True when the request includes a private capability query parameter that must never be edge-cached. */
export function hasPrivateQueryParam(req: Pick<VercelRequest, 'query' | 'url'>): boolean {
  if (req.query && Object.prototype.hasOwnProperty.call(req.query, 'deliveryQuote')) return true;
  if (typeof req.url === 'string') {
    const queryIndex = req.url.indexOf('?');
    if (queryIndex !== -1) {
      const params = new URLSearchParams(req.url.slice(queryIndex + 1).split('#', 1)[0]);
      if (params.has('deliveryQuote')) return true;
    }
  }
  return false;
}

type HeaderSetter = { setHeader(name: string, value: string): unknown };

/**
 * Apply Cache-Control for a verified public 200 GET/HEAD SSR response.
 * Fails closed to no-store (or private, no-store + noindex) for non-GET/HEAD or private query params.
 */
export function applyPublicCacheControl(
  req: Pick<VercelRequest, 'method' | 'query' | 'url'>,
  res: HeaderSetter,
  profile: PublicCacheProfile
): string {
  if (hasPrivateQueryParam(req)) {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Cache-Control', PRIVATE_NO_STORE_CACHE_CONTROL);
    return PRIVATE_NO_STORE_CACHE_CONTROL;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Cache-Control', NO_STORE_CACHE_CONTROL);
    return NO_STORE_CACHE_CONTROL;
  }
  const value = PUBLIC_CACHE_CONTROL[profile];
  res.setHeader('Cache-Control', value);
  return value;
}

/**
 * Apply Cache-Control for a 404 response from api/not-found.ts.
 * Static bot probes on GET/HEAD without private query params get a short 60s edge cache;
 * every other 404/405 stays strictly no-store.
 */
export function applyNotFoundCacheControl(
  req: Pick<VercelRequest, 'method' | 'query' | 'url'>,
  res: HeaderSetter
): string {
  if (hasPrivateQueryParam(req)) {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Cache-Control', PRIVATE_NO_STORE_CACHE_CONTROL);
    return PRIVATE_NO_STORE_CACHE_CONTROL;
  }
  if ((req.method === 'GET' || req.method === 'HEAD') && isStaticBotProbePath(req.url)) {
    res.setHeader('Cache-Control', PUBLIC_CACHE_CONTROL.botProbeNotFound);
    return PUBLIC_CACHE_CONTROL.botProbeNotFound;
  }
  res.setHeader('Cache-Control', NO_STORE_CACHE_CONTROL);
  return NO_STORE_CACHE_CONTROL;
}
