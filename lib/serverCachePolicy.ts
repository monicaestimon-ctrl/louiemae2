import type { VercelRequest } from './serverHttp.js';

export const NO_STORE_CACHE_CONTROL = 'no-store';
export const PRIVATE_NO_STORE_CACHE_CONTROL = 'private, no-store';

/**
 * Shared edge cache durations (ms). Both Cache-Control headers and client hydration
 * acceptance windows derive from these constants so edge hits are never discarded on arrival.
 */
export const PUBLIC_CACHE_TIMINGS_MS = {
  /** Product and collection HTML: 60s edge TTL + 5m stale-while-revalidate. */
  catalog: { sMaxAgeMs: 60_000, staleWhileRevalidateMs: 300_000 },
  /** Editorial pages, journal, and sitemap: 5m edge TTL + 24h stale-while-revalidate. */
  editorial: { sMaxAgeMs: 300_000, staleWhileRevalidateMs: 86_400_000 },
  /** Static 404 responses for obvious automated bot probes only: 60s edge TTL. */
  botProbeNotFound: { sMaxAgeMs: 60_000, staleWhileRevalidateMs: 0 },
} as const;

/**
 * Maximum age (ms) an edge-cached public SSR response may have when served (s-maxage + SWR).
 * Client initial-data handoff windows must accept documents up to this age per profile.
 */
export const PUBLIC_CACHE_MAX_SERVED_AGE_MS = {
  catalog:
    PUBLIC_CACHE_TIMINGS_MS.catalog.sMaxAgeMs +
    PUBLIC_CACHE_TIMINGS_MS.catalog.staleWhileRevalidateMs,
  editorial:
    PUBLIC_CACHE_TIMINGS_MS.editorial.sMaxAgeMs +
    PUBLIC_CACHE_TIMINGS_MS.editorial.staleWhileRevalidateMs,
} as const;

const toSeconds = (ms: number) => Math.floor(ms / 1000);

/**
 * Conservative CDN edge cache directives for anonymous, non-varying public GET 200 SSR responses.
 * Client hydration and checkout always revalidate live price, stock, and eligibility from Convex.
 */
export const PUBLIC_CACHE_CONTROL = {
  /** Product and collection HTML: 60s edge TTL + 5m stale-while-revalidate. */
  catalog: `public, s-maxage=${toSeconds(PUBLIC_CACHE_TIMINGS_MS.catalog.sMaxAgeMs)}, stale-while-revalidate=${toSeconds(PUBLIC_CACHE_TIMINGS_MS.catalog.staleWhileRevalidateMs)}`,
  /** Editorial pages, journal, and sitemap: 5m edge TTL + 24h stale-while-revalidate. */
  editorial: `public, s-maxage=${toSeconds(PUBLIC_CACHE_TIMINGS_MS.editorial.sMaxAgeMs)}, stale-while-revalidate=${toSeconds(PUBLIC_CACHE_TIMINGS_MS.editorial.staleWhileRevalidateMs)}`,
  /** Static 404 responses for obvious automated bot probes only. */
  botProbeNotFound: `public, s-maxage=${toSeconds(PUBLIC_CACHE_TIMINGS_MS.botProbeNotFound.sMaxAgeMs)}`,
} as const;

export type PublicCacheProfile = 'catalog' | 'editorial';

/** True when a vercel.json bot-probe rewrite (or direct probe request) sets ?probe=1. */
export function hasBotProbeQueryParam(req: Pick<VercelRequest, 'query' | 'url'>): boolean {
  if (req.query?.probe === '1') return true;
  if (typeof req.url === 'string') {
    const queryIndex = req.url.indexOf('?');
    if (queryIndex !== -1) {
      const params = new URLSearchParams(req.url.slice(queryIndex + 1).split('#', 1)[0]);
      if (params.get('probe') === '1') return true;
    }
  }
  return false;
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
 * Apply Cache-Control for a verified public 200 GET SSR response.
 * Fails closed to no-store (including HEAD and non-GET) or private, no-store + noindex for private query params.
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
  if (req.method !== 'GET') {
    res.setHeader('Cache-Control', NO_STORE_CACHE_CONTROL);
    return NO_STORE_CACHE_CONTROL;
  }
  const value = PUBLIC_CACHE_CONTROL[profile];
  res.setHeader('Cache-Control', value);
  return value;
}

/**
 * Apply Cache-Control for a 404 response from api/not-found.ts.
 * Static bot probes rewritten with ?probe=1 on GET (without private query params) get a short
 * 60s edge cache; HEAD, 405, and every other 404 stay strictly no-store.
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
  if (req.method === 'GET' && hasBotProbeQueryParam(req)) {
    res.setHeader('Cache-Control', PUBLIC_CACHE_CONTROL.botProbeNotFound);
    return PUBLIC_CACHE_CONTROL.botProbeNotFound;
  }
  res.setHeader('Cache-Control', NO_STORE_CACHE_CONTROL);
  return NO_STORE_CACHE_CONTROL;
}
