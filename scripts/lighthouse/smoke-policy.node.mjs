import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assessCacheControl,
  assessSmoke,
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
});
