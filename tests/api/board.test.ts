import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import handler from '../../api/board';
import type { VercelRequest, VercelResponse } from '../../lib/serverHttp';
const transport = vi.fn();
beforeEach(() => {
  vi.stubEnv('VITE_CONVEX_URL', 'https://fixture.convex.cloud');
  vi.stubGlobal('fetch', transport);
  transport.mockReset();
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
async function request(method = 'GET') {
  const out = { status: 0, headers: {} as Record<string, string>, body: '' };
  const res = {
    setHeader: (key: string, value: string) => { out.headers[key] = value; },
    status(code: number) { out.status = code; return this; },
    send(body: string) { out.body = body; return this; },
  } as unknown as VercelResponse;
  await handler({ method, query: { slug: 'abcdefghijkl' } } as unknown as VercelRequest, res);
  return out;
}
it('does not cache backend outages or mislabel them as missing boards', async () => {
  transport.mockRejectedValue(new Error('private upstream details'));
  const out = await request();
  expect(out.status).toBe(503);
  expect(out.headers).toMatchObject({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Retry-After': '60' });
  expect(out.body).not.toContain('private');
  expect(out.body).toContain('href="/trade?c=link#b/abcdefghijkl"');
  expect(out.body).toContain('href="/trade"');
  expect(transport.mock.calls[0][1].signal).toBeInstanceOf(globalThis.AbortSignal);
});
it('distinguishes missing boards and does not redirect them', async () => {
  transport.mockResolvedValue({ ok: true, json: async () => ({ status: 'success', value: null }) });
  const out = await request();
  expect(out.status).toBe(404);
  expect(out.headers['Cache-Control']).toBe('no-store');
  expect(out.body).not.toContain('location.replace');
  expect(out.body).toContain('Open the board');
  expect((await request('HEAD')).body).toBe('');
});
it('keeps healthy share previews cacheable and HEAD bodyless', async () => {
  transport.mockResolvedValue({ ok: true, json: async () => ({ status: 'success', value: { title: 'My <room>', mode: 'shop', by: 'Owner', productIds: ['a'], coverUrl: null } }) });
  const out = await request();
  expect(out.status).toBe(200);
  expect(out.body).toContain('My &lt;room&gt;');
  expect(out.headers['Cache-Control']).toContain('s-maxage=60');
  expect((await request('HEAD')).body).toBe('');
});
it('rejects unsupported methods without reading the backend', async () => {
  expect((await request('POST')).status).toBe(405);
  expect(transport).not.toHaveBeenCalled();
});
