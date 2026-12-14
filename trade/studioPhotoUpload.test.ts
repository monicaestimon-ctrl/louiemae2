// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StudioPhotoError, studioPhotoEndpoint, uploadStudioPhoto } from './studioPhotoUpload';

const ENDPOINT = 'https://happy-otter-123.convex.site/holm/studio-photo';
const blob = () => new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0])], { type: 'image/jpeg' });
const json = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function server(token: string | null = 'jwt') {
  return {
    endpoint: ENDPOINT,
    token: vi.fn(() => token),
    uploadUrl: vi.fn(async () => 'https://happy-otter-123.convex.cloud/api/storage/upload?token=t'),
    urlOf: vi.fn(async ({ fileId }: { fileId: string }) => `https://happy-otter-123.convex.cloud/api/storage/${fileId}`),
  };
}
/** fetch that answers the route with `route`, and the older upload URL with a stored id. */
function stubFetch(route: () => Promise<Response>) {
  const fetch = vi.fn(async (url: string) =>
    url === ENDPOINT ? route() : json({ storageId: 'kg2old' }, 200)
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe('uploadStudioPhoto', () => {
  it('posts the raw photo with the auth token to the .convex.site route and never uses the bare upload URL', async () => {
    const fetch = stubFetch(async () => json({ storageId: 'kg2new', url: 'https://x.convex.cloud/api/storage/abc' }, 200));
    const s = server();
    await expect(uploadStudioPhoto(blob(), s, new AbortController().signal)).resolves.toBe('https://x.convex.cloud/api/storage/abc');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(ENDPOINT, expect.objectContaining({
      method: 'POST',
      headers: { 'Content-Type': 'image/jpeg', Authorization: 'Bearer jwt' },
      body: expect.any(Blob),
    }));
    expect(s.uploadUrl).not.toHaveBeenCalled();
    expect(studioPhotoEndpoint('https://happy-otter-123.convex.cloud/')).toBe(ENDPOINT);
  });

  it('falls back to the unrecorded upload-URL path when the server has no route (404)', async () => {
    const fetch = stubFetch(async () => new Response('No matching routes found', { status: 404 }));
    const s = server();
    await expect(uploadStudioPhoto(blob(), s, new AbortController().signal)).resolves.toBe('https://happy-otter-123.convex.cloud/api/storage/kg2old');
    expect(fetch).toHaveBeenNthCalledWith(2, 'https://happy-otter-123.convex.cloud/api/storage/upload?token=t', expect.objectContaining({ method: 'POST' }));
    expect(s.urlOf).toHaveBeenCalledWith({ fileId: 'kg2old' });
  });

  it('falls back when the request got no response (an older server fails the cross-origin preflight)', async () => {
    stubFetch(async () => {
      throw new TypeError('Failed to fetch');
    });
    const s = server();
    await expect(uploadStudioPhoto(blob(), s, new AbortController().signal)).resolves.toMatch(/kg2old$/);
  });

  it('passes on the route’s own refusals (rate limit, sign-in) instead of uploading a second, unrecorded copy', async () => {
    for (const [status, code] of [[429, 'RATE_LIMITED'], [401, 'UNAUTHENTICATED'], [415, 'UNSUPPORTED_PHOTO'], [503, 'UNAVAILABLE']] as const) {
      const fetch = stubFetch(async () => json({ code, error: `refused ${code}` }, status));
      const s = server();
      const error = await uploadStudioPhoto(blob(), s, new AbortController().signal).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(StudioPhotoError);
      expect(error).toMatchObject({ code, message: `refused ${code}` });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(s.uploadUrl).not.toHaveBeenCalled();
    }
  });

  it('does not fall back when the upload was cancelled', async () => {
    const abort = new AbortController();
    stubFetch(async () => {
      abort.abort();
      throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    });
    const s = server();
    await expect(uploadStudioPhoto(blob(), s, abort.signal)).rejects.toThrow(/Aborted/);
    expect(s.uploadUrl).not.toHaveBeenCalled();
  });
});
