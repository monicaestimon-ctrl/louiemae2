/* global setTimeout */
export const smokeRoutes = ['retail-home', 'collection-furniture', 'holm-home'];
export const smokeDevices = [
  { name: 'mobile', width: 320 },
  { name: 'desktop', width: 1440 },
];

export const PUBLIC_SSR_CACHE_POLICY = {
  catalog: 'public, s-maxage=60, stale-while-revalidate=300',
  editorial: 'public, s-maxage=300, stale-while-revalidate=86400',
  botProbeNotFound: 'public, s-maxage=60',
};

export const VALID_VERCEL_EDGE_CACHE_STATES = new Set([
  'HIT',
  'MISS',
  'STALE',
  'PRERENDER',
  'REVALIDATED',
]);

/** States on a repeat request that prove the edge served a cached copy rather than the origin. */
export const EDGE_CACHE_PROOF_STATES = new Set(['HIT', 'STALE']);

const normalizeCacheControl = (value) =>
  typeof value === 'string'
    ? value
        .split(',')
        .map((part) => part.trim().toLowerCase())
        .filter(Boolean)
    : [];

const normalizeVercelCache = (value) =>
  typeof value === 'string' && value.trim() ? value.trim().toUpperCase() : null;

/** Expected Cache-Control header for a public 200 SSR route (or null for static HTML entrypoints). */
export function expectedPublicSsrCacheControl(routeOrPath) {
  if (
    routeOrPath === 'collection-furniture' ||
    routeOrPath === 'collection-decor' ||
    routeOrPath === 'collection-fashion' ||
    routeOrPath === 'collection-kids' ||
    routeOrPath === 'ashcroft-sofa' ||
    routeOrPath === 'unavailable-lighting' ||
    /^\/(?:products|collection)\//.test(routeOrPath ?? '')
  ) {
    return PUBLIC_SSR_CACHE_POLICY.catalog;
  }
  if (
    routeOrPath === 'public-shop' ||
    routeOrPath === 'public-story' ||
    routeOrPath === 'public-journal' ||
    routeOrPath === 'public-journal-article' ||
    /^\/(?:shop|story|blog(?:\/|$)|sitemap\.xml$)/.test(routeOrPath ?? '')
  ) {
    return PUBLIC_SSR_CACHE_POLICY.editorial;
  }
  return null;
}

/** Validate Cache-Control, CDN headers, and Set-Cookie boundaries for public SSR, private, and error responses. */
export function assessCacheControl({
  route,
  path,
  status,
  cacheControl,
  cdnCacheControl = null,
  vercelCache = null,
  setCookie = false,
  isPrivate = false,
  isStaticBotProbe = false,
}) {
  const errors = [];
  const directives = normalizeCacheControl(cacheControl);
  const cdnDirectives = normalizeCacheControl(cdnCacheControl);
  const vc = normalizeVercelCache(vercelCache);

  if (isPrivate) {
    if (!directives.includes('private') || !directives.includes('no-store')) {
      errors.push('Private response must carry private, no-store');
    }
    const publicDirective = (list) => list.includes('public') || list.some((d) => d.startsWith('s-maxage='));
    if (publicDirective(directives) || publicDirective(cdnDirectives)) {
      errors.push('Private response must never be publicly edge-cached');
    }
    if (vc && ['HIT', 'STALE', 'PRERENDER', 'REVALIDATED'].includes(vc)) {
      errors.push(`Private response must not be served from edge cache (x-vercel-cache: ${vc})`);
    }
    return { passed: errors.length === 0, errors };
  }

  const checkEdgeCacheable = (expected, label) => {
    if (directives.includes('private') || directives.includes('no-store')) {
      errors.push(`${label} must not carry private or no-store`);
    }
    if (cdnDirectives.includes('private') || cdnDirectives.includes('no-store')) {
      errors.push(`${label} CDN-Cache-Control must not carry private or no-store`);
    }
    if (vc === 'BYPASS') {
      errors.push(`${label} must not bypass edge cache (x-vercel-cache: BYPASS)`);
    }
    if (setCookie) {
      errors.push(`${label} must not emit Set-Cookie`);
    }
    const cdnMatches = !cdnCacheControl || cdnCacheControl === expected;
    if (!cdnMatches) {
      errors.push(`${label} CDN-Cache-Control must match "${expected}" when present`);
    }
    const exactOrigin = cacheControl === expected;
    const vercelDownstream = Boolean(
      vc && VALID_VERCEL_EDGE_CACHE_STATES.has(vc) && directives.includes('public')
    );
    if (!exactOrigin && !vercelDownstream) {
      errors.push(
        `${label} must carry "${expected}" or a public Vercel-downstream header with x-vercel-cache in HIT|MISS|STALE|PRERENDER|REVALIDATED`
      );
    }
  };

  if (status !== 200) {
    if (status === 404 && isStaticBotProbe) {
      checkEdgeCacheable(PUBLIC_SSR_CACHE_POLICY.botProbeNotFound, 'Static bot-probe 404');
      return { passed: errors.length === 0, errors };
    }
    if (!directives.includes('no-store')) {
      errors.push(`Non-200 response (${status}) must carry no-store`);
    }
    if (directives.includes('public') || directives.some((d) => d.startsWith('s-maxage='))) {
      errors.push(`Non-200 response (${status}) must not be edge-cached`);
    }
    return { passed: errors.length === 0, errors };
  }
  const expected = expectedPublicSsrCacheControl(path ?? route);
  if (expected) {
    checkEdgeCacheable(expected, 'Public SSR 200');
  } else if (setCookie) {
    errors.push('Public 200 response must not emit Set-Cookie');
  }
  return { passed: errors.length === 0, errors };
}

/**
 * Live proof that edge caching is on: the second request for a public SSR route must be served
 * from the edge (`x-vercel-cache` HIT|STALE) or carry a positive `Age`, and never BYPASS.
 */
export function assessEdgeCacheProof(second) {
  if (!second) return { passed: false, errors: ['Missing second fetch for edge-cache proof'] };
  const errors = [];
  if (second.status !== 200) errors.push(`Second fetch must return 200 (got ${second.status})`);
  const vc = normalizeVercelCache(second.vercelCache);
  const ageText = typeof second.age === 'string' ? second.age.trim() : '';
  const age = /^\d+$/.test(ageText) ? Number(ageText) : 0;
  // BYPASS means the edge refused to cache this response; an Age header cannot outweigh that.
  if (vc === 'BYPASS') errors.push('Second fetch bypassed the edge cache (x-vercel-cache: BYPASS)');
  else if (!(vc && EDGE_CACHE_PROOF_STATES.has(vc)) && !(age > 0)) {
    errors.push(
      `Second fetch must be an edge cache hit (x-vercel-cache HIT|STALE or Age > 0; got ${vc ?? 'none'}, Age ${ageText || 'none'})`
    );
  }
  return { passed: errors.length === 0, errors };
}

/** Extra attempts after a second fetch answers MISS (a cold region or a just-evicted copy). */
export const EDGE_PROOF_MISS_RETRIES = 2;
export const EDGE_PROOF_RETRY_DELAY_MS = 1500;

/**
 * Repeats the anonymous GET through `fetchOnce` (the same client every time) until the edge
 * proves a cached copy. Only a MISS is retried, at most `retries` more times after a short delay;
 * BYPASS, errors and non-200 answers are returned at once, so they fail the smoke as they are.
 * Returns the last answer with the number of attempts it took.
 */
export async function fetchEdgeCacheProof(
  fetchOnce,
  { retries = EDGE_PROOF_MISS_RETRIES, delayMs = EDGE_PROOF_RETRY_DELAY_MS, sleep } = {}
) {
  const wait = sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  let attempts = 0;
  for (;;) {
    const second = await fetchOnce();
    attempts++;
    const miss = second?.status === 200 && normalizeVercelCache(second?.vercelCache) === 'MISS';
    if (assessEdgeCacheProof(second).passed || !miss || attempts > retries) return { ...second, attempts };
    await wait(delayMs);
  }
}

/** Synthetic availability only: never describe these checks as Lighthouse or field scores. */
export function assessSmoke(report) {
  const errors = [];
  if (report?.failure) errors.push('Runner setup or verification failed');
  const commit = report?.expectedCommit;
  if (
    !/^[a-f0-9]{40}$/.test(commit ?? '') ||
    report.before?.commit !== commit ||
    report.after?.commit !== commit
  )
    errors.push('Deployment identity did not remain verified');
  const expected = new Set(
    smokeRoutes.flatMap((route) => smokeDevices.map((device) => `${route}:${device.name}`))
  );
  const seen = new Set();
  for (const row of report?.results ?? []) {
    const key = `${row.route}:${row.device}`;
    if (!expected.has(key) || seen.has(key)) errors.push(`Unexpected or duplicate case: ${key}`);
    seen.add(key);
    const cacheCheck = assessCacheControl({
      route: row.route,
      status: row.status,
      cacheControl: row.cacheControl,
      cdnCacheControl: row.cdnCacheControl ?? null,
      vercelCache: row.vercelCache ?? null,
      setCookie: row.setCookie === true,
    });
    // Public SSR routes must also prove a cached second response; other routes are not edge-cached.
    if (expectedPublicSsrCacheControl(row.route)) {
      const proof = assessEdgeCacheProof(row.secondFetch);
      if (!proof.passed) errors.push(`Edge cache not proven: ${key} (${proof.errors.join('; ')})`);
    }
    if (
      row.documentIdentity?.commit !== commit ||
      row.status !== 200 ||
      row.sameUrl !== true ||
      row.healthy !== true ||
      row.commands !== 0 ||
      !Array.isArray(row.errors) ||
      row.errors.length ||
      !Array.isArray(row.axe) ||
      row.axe.length ||
      !cacheCheck.passed
    )
      errors.push(`Unhealthy case: ${key}`);
  }
  for (const key of expected) if (!seen.has(key)) errors.push(`Missing case: ${key}`);
  return {
    passed: errors.length === 0,
    errors,
    scope:
      'Read-only synthetic public health and automated accessibility; not full-spec acceptance',
  };
}
