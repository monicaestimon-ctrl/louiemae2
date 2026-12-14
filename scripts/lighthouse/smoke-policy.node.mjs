import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assessCacheControl,
  assessEdgeCacheProof,
  assessSmoke,
  EDGE_PROOF_MISS_RETRIES,
  fetchEdgeCacheProof,
  expectedPublicSsrCacheControl,
  PUBLIC_SSR_CACHE_POLICY,
  smokeRoutes,
  smokeDevices,
} from './smoke-policy.mjs';
const commit = 'a'.repeat(40);
const fixture = () => ({
  expectedCommit: commit,
  before: { commit },
  after: { commit },
  results: smokeRoutes.flatMap((route) =>
    smokeDevices.map((device) => ({
      route,
      device: device.name,
      status: 200,
      cacheControl: expectedPublicSsrCacheControl(route) ?? 'public, max-age=0, must-revalidate',
      secondFetch: expectedPublicSsrCacheControl(route) ? { status: 200, vercelCache: 'HIT', age: '4' } : null,
      setCookie: false,
      documentIdentity: { commit },
      sameUrl: true,
      healthy: true,
      commands: 0,
      errors: [],
      axe: [],
    }))
  ),
});
test('requires every public route and device without making a score claim', () => {
  assert.deepEqual(smokeRoutes, ['retail-home', 'collection-furniture', 'holm-home']);
  assert.deepEqual(smokeDevices, [
    { name: 'mobile', width: 320 },
    { name: 'desktop', width: 1440 },
  ]);
  assert.equal(assessSmoke(fixture()).passed, true);
  assert.match(assessSmoke(fixture()).scope, /not full-spec acceptance/);
  const report = fixture();
  report.results.pop();
  assert.equal(assessSmoke(report).passed, false);
});
test('rejects duplicates, substituted routes and missing identity', () => {
  for (const change of [
    (r) => r.results.push(r.results[0]),
    (r) => {
      r.results[0].route = 'private';
    },
    (r) => {
      r.after.commit = 'b'.repeat(40);
    },
    (r) => {
      delete r.before;
    },
    (r) => {
      r.expectedCommit = 'main';
    },
  ]) {
    const report = fixture();
    change(report);
    assert.equal(assessSmoke(report).passed, false);
  }
});
test('errors, accessibility failures, redirects and attempted commands cannot pass', () => {
  for (const patch of [
    { documentIdentity: undefined },
    { documentIdentity: { commit: 'b'.repeat(40) } },
    { status: 503 },
    { sameUrl: false },
    { healthy: false },
    { commands: 1 },
    { errors: ['failed'] },
    { axe: ['button-name'] },
    { errors: undefined },
    { axe: undefined },
    { setCookie: true },
  ]) {
    const report = fixture();
    Object.assign(report.results[0], patch);
    assert.equal(assessSmoke(report).passed, false);
  }
  const staleSsr = fixture();
  staleSsr.results.find((r) => r.route === 'collection-furniture').cacheControl = 'no-store';
  assert.equal(assessSmoke(staleSsr).passed, false);
});
test('enforces conservative edge caching on public SSR 200s and no-store on private or error responses', () => {
  assert.equal(
    assessCacheControl({
      path: '/products/sofa1',
      status: 200,
      cacheControl: PUBLIC_SSR_CACHE_POLICY.catalog,
    }).passed,
    true
  );
  assert.equal(
    assessCacheControl({
      path: '/collection/furniture',
      status: 200,
      cacheControl: PUBLIC_SSR_CACHE_POLICY.catalog,
    }).passed,
    true
  );
  for (const path of ['/shop', '/story', '/blog', '/blog/story1', '/sitemap.xml']) {
    assert.equal(
      assessCacheControl({
        path,
        status: 200,
        cacheControl: PUBLIC_SSR_CACHE_POLICY.editorial,
      }).passed,
      true
    );
    assert.equal(
      assessCacheControl({
        path,
        status: 200,
        cacheControl: PUBLIC_SSR_CACHE_POLICY.editorial,
        setCookie: true,
      }).passed,
      false
    );
    assert.equal(
      assessCacheControl({ path, status: 200, cacheControl: 'no-store' }).passed,
      false
    );
  }
  for (const status of [404, 405, 500, 503]) {
    assert.equal(
      assessCacheControl({ path: '/products/missing', status, cacheControl: 'no-store' }).passed,
      true
    );
    assert.equal(
      assessCacheControl({
        path: '/products/missing',
        status,
        cacheControl: PUBLIC_SSR_CACHE_POLICY.catalog,
      }).passed,
      false
    );
  }
  assert.equal(
    assessCacheControl({
      path: '/wp-login.php',
      status: 404,
      cacheControl: PUBLIC_SSR_CACHE_POLICY.botProbeNotFound,
      isStaticBotProbe: true,
    }).passed,
    true
  );
  assert.equal(
    assessCacheControl({
      path: '/admin',
      status: 200,
      cacheControl: 'private, no-store',
      isPrivate: true,
    }).passed,
    true
  );
  assert.equal(
    assessCacheControl({
      path: '/?deliveryQuote=dq_1',
      status: 200,
      cacheControl: 'public, s-maxage=60',
      isPrivate: true,
    }).passed,
    false
  );
  assert.equal(
    assessCacheControl({
      path: '/admin',
      status: 200,
      cacheControl: 'private, no-store',
      vercelCache: 'HIT',
      isPrivate: true,
    }).passed,
    false
  );
  assert.equal(
    assessCacheControl({
      path: '/admin',
      status: 200,
      cacheControl: 'private, no-store',
      cdnCacheControl: 'public, s-maxage=60',
      isPrivate: true,
    }).passed,
    false
  );
});

test('accepts Vercel-downstream Cache-Control with valid x-vercel-cache and rejects BYPASS/private/no-store/Set-Cookie', () => {
  for (const state of ['HIT', 'MISS', 'STALE', 'PRERENDER', 'REVALIDATED']) {
    assert.equal(
      assessCacheControl({
        route: 'collection-furniture',
        status: 200,
        cacheControl: 'public, max-age=0, must-revalidate',
        vercelCache: state,
      }).passed,
      true,
      `Expected x-vercel-cache=${state} with Vercel downstream header to pass`
    );
    assert.equal(
      assessCacheControl({
        path: '/story',
        status: 200,
        cacheControl: 'public, max-age=0, must-revalidate',
        cdnCacheControl: PUBLIC_SSR_CACHE_POLICY.editorial,
        vercelCache: state,
      }).passed,
      true
    );
  }

  // Vercel-downstream smoke report passes assessSmoke when x-vercel-cache is valid.
  const vercelReport = fixture();
  for (const row of vercelReport.results) {
    if (row.route === 'collection-furniture') {
      row.cacheControl = 'public, max-age=0, must-revalidate';
      row.vercelCache = 'HIT';
      row.cdnCacheControl = null;
    }
  }
  assert.equal(assessSmoke(vercelReport).passed, true);

  // BYPASS fails even with exact origin or downstream header.
  assert.equal(
    assessCacheControl({
      route: 'collection-furniture',
      status: 200,
      cacheControl: 'public, max-age=0, must-revalidate',
      vercelCache: 'BYPASS',
    }).passed,
    false
  );
  assert.equal(
    assessCacheControl({
      route: 'collection-furniture',
      status: 200,
      cacheControl: PUBLIC_SSR_CACHE_POLICY.catalog,
      vercelCache: 'BYPASS',
    }).passed,
    false
  );
  const bypassReport = fixture();
  for (const row of bypassReport.results) {
    if (row.route === 'collection-furniture') {
      row.cacheControl = 'public, max-age=0, must-revalidate';
      row.vercelCache = 'BYPASS';
    }
  }
  assert.equal(assessSmoke(bypassReport).passed, false);

  // Missing or unknown x-vercel-cache with rewritten downstream header fails.
  assert.equal(
    assessCacheControl({
      route: 'collection-furniture',
      status: 200,
      cacheControl: 'public, max-age=0, must-revalidate',
      vercelCache: null,
    }).passed,
    false
  );
  assert.equal(
    assessCacheControl({
      route: 'collection-furniture',
      status: 200,
      cacheControl: 'public, max-age=0, must-revalidate',
      vercelCache: 'ERROR',
    }).passed,
    false
  );

  // private, no-store, Set-Cookie, and contradictory cdn-cache-control always fail.
  for (const bad of [
    { cacheControl: 'private, no-store', vercelCache: 'HIT' },
    { cacheControl: 'no-store', vercelCache: 'MISS' },
    { cacheControl: 'public, max-age=0, must-revalidate', vercelCache: 'HIT', setCookie: true },
    {
      cacheControl: 'public, max-age=0, must-revalidate',
      cdnCacheControl: 'no-store',
      vercelCache: 'HIT',
    },
    {
      cacheControl: 'public, max-age=0, must-revalidate',
      cdnCacheControl: PUBLIC_SSR_CACHE_POLICY.editorial,
      vercelCache: 'HIT',
    },
  ]) {
    assert.equal(
      assessCacheControl({
        route: 'collection-furniture',
        status: 200,
        ...bad,
      }).passed,
      false
    );
  }
});
test('requires a cached second response for public SSR routes only', () => {
  const ssr = (report) => report.results.filter((r) => r.route === 'collection-furniture');
  for (const secondFetch of [
    { status: 200, vercelCache: 'HIT', age: null },
    { status: 200, vercelCache: 'stale', age: null },
    { status: 200, vercelCache: 'MISS', age: '12' },
    { status: 200, vercelCache: null, age: '1' },
  ]) {
    const report = fixture();
    for (const row of ssr(report)) row.secondFetch = secondFetch;
    assert.equal(assessSmoke(report).passed, true, JSON.stringify(secondFetch));
  }
  for (const secondFetch of [
    undefined,
    null,
    { status: 200, vercelCache: 'MISS', age: '0' },
    { status: 200, vercelCache: 'MISS', age: null },
    { status: 200, vercelCache: 'BYPASS', age: null },
    { status: 200, vercelCache: 'BYPASS', age: '30' },
    { status: 200, vercelCache: ' bypass ', age: '5' },
    { status: 200, vercelCache: 'PRERENDER', age: 'abc' },
    { status: 200, vercelCache: null, age: '-3' },
    { status: 304, vercelCache: 'HIT', age: '9' },
  ]) {
    const report = fixture();
    ssr(report)[0].secondFetch = secondFetch;
    const result = assessSmoke(report);
    assert.equal(result.passed, false, JSON.stringify(secondFetch));
    const proofError = result.errors.find((e) => e.startsWith('Edge cache not proven: collection-furniture:mobile ('));
    assert.ok(proofError, JSON.stringify(result.errors));
    // The reason travels with the failure, so a red smoke says what the edge answered.
    assert.ok(proofError.includes(assessEdgeCacheProof(secondFetch).errors.join('; ')), proofError);
  }
  // First-response checks still apply even when the second response is a hit.
  const staleFirst = fixture();
  ssr(staleFirst)[0].cacheControl = 'no-store';
  assert.equal(assessSmoke(staleFirst).passed, false);
  // Routes without a public SSR policy need no second fetch.
  const nonSsr = fixture();
  for (const row of nonSsr.results) if (!expectedPublicSsrCacheControl(row.route)) delete row.secondFetch;
  assert.equal(assessSmoke(nonSsr).passed, true);
  assert.deepEqual(assessEdgeCacheProof({ status: 200, vercelCache: ' hit ', age: '' }), { passed: true, errors: [] });
});

test('BYPASS on the second fetch is named explicitly, even with a positive Age', () => {
  const result = assessEdgeCacheProof({ status: 200, vercelCache: 'BYPASS', age: '120' });
  assert.equal(result.passed, false);
  assert.deepEqual(result.errors, ['Second fetch bypassed the edge cache (x-vercel-cache: BYPASS)']);
  const miss = assessEdgeCacheProof({ status: 200, vercelCache: 'MISS', age: null });
  assert.match(miss.errors[0], /got MISS, Age none/);
});

test('a second-fetch MISS is retried on the same client up to twice, nothing else is', async () => {
  const run = async (answers) => {
    const calls = [];
    const waits = [];
    const fetchOnce = async () => {
      calls.push(1);
      return answers[Math.min(calls.length - 1, answers.length - 1)];
    };
    const result = await fetchEdgeCacheProof(fetchOnce, { delayMs: 10, sleep: async (ms) => waits.push(ms) });
    return { result, calls: calls.length, waits };
  };
  const hit = { status: 200, vercelCache: 'HIT', age: '2' };
  const miss = { status: 200, vercelCache: 'MISS', age: null };

  // MISS then HIT: proven on the retry.
  let r = await run([miss, hit]);
  assert.equal(r.calls, 2);
  assert.deepEqual(r.waits, [10]);
  assert.equal(r.result.attempts, 2);
  assert.equal(assessEdgeCacheProof(r.result).passed, true);

  // MISS, MISS, HIT: the second retry is the last one allowed.
  r = await run([miss, miss, hit]);
  assert.equal(r.calls, 3);
  assert.equal(assessEdgeCacheProof(r.result).passed, true);

  // MISS every time: gives up after 1 + EDGE_PROOF_MISS_RETRIES attempts and fails.
  r = await run([miss]);
  assert.equal(EDGE_PROOF_MISS_RETRIES, 2);
  assert.equal(r.calls, 3);
  assert.deepEqual(r.waits, [10, 10]);
  assert.equal(assessEdgeCacheProof(r.result).passed, false);

  // A first-time hit, BYPASS and a non-200 are never retried.
  for (const answer of [hit, { status: 200, vercelCache: 'BYPASS', age: null }, { status: 503, vercelCache: 'MISS', age: null }]) {
    r = await run([answer, hit]);
    assert.equal(r.calls, 1, JSON.stringify(answer));
  }
});
