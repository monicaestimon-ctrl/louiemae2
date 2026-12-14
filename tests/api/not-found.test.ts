import { expect, it } from 'vitest';
import type { VercelRequest, VercelResponse } from '../../lib/serverHttp.js';
import handler from '../../api/not-found';
import config from '../../vercel.json';

function request(method: string, url = '/missing?<script>alert(1)</script>') {
  const result = { status: 0, body: '', headers: {} as Record<string, string> };
  const res = { setHeader(key: string, value: string) { result.headers[key] = value; }, status(code: number) { result.status = code; return this; }, send(body: string) { result.body = body; } };
  handler({ method, url, query: {} } as VercelRequest, res as unknown as VercelResponse);
  return result;
}
it('returns an independent noindex 404 with working recovery links and no reflected URL', () => {
  const result = request('GET');
  expect(result.status).toBe(404);
  expect(result.headers['X-Robots-Tag']).toBe('noindex');
  expect(result.headers['Cache-Control']).toBe('no-store');
  expect(result.body).toContain('href="/shop"');
  expect(result.body).toContain('<main>');
  expect(result.body).not.toContain('<script');
  expect(result.body).not.toContain('/missing');
  expect(request('HEAD')).toMatchObject({ status: 404, body: '', headers: { 'Cache-Control': 'no-store' } });
  expect(request('POST')).toMatchObject({ status: 405, headers: { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' } });
});
it('edge-caches only obvious static bot-probe 404s on GET and HEAD while keeping 405 and private queries uncached', () => {
  for (const probe of ['/wp-login.php', '/wp-admin/setup-config.php', '/.env', '/.git/config', '/index.php']) {
    expect(request('GET', probe)).toMatchObject({
      status: 404,
      headers: { 'Cache-Control': 'public, s-maxage=60', 'X-Robots-Tag': 'noindex' },
    });
    expect(request('HEAD', probe)).toMatchObject({
      status: 404,
      body: '',
      headers: { 'Cache-Control': 'public, s-maxage=60', 'X-Robots-Tag': 'noindex' },
    });
    expect(request('POST', probe)).toMatchObject({
      status: 405,
      headers: { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' },
    });
  }
  expect(request('GET', '/wp-login.php?deliveryQuote=dq_1')).toMatchObject({
    status: 404,
    headers: { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' },
  });
});
it('preserves the known application entry points before the unknown-path fallback', () => {
  expect(config.rewrites.at(-1)).toEqual({ source: '/((?!api).*)', destination: '/api/not-found' });
  expect(config.rewrites).toContainEqual({ source: '/admin', destination: '/index.html' });
  expect(config.rewrites).toContainEqual({ source: '/products', destination: '/index.html' });
  expect(config.rewrites).toContainEqual({ source: '/r/:linkId([a-z0-9]{8,24})', destination: '/index.html' });
  expect(config.rewrites).toContainEqual({ source: '/trade', destination: '/trade/index.html' });
});
