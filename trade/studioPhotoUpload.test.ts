// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { missingServerFunction, uploadStudioPhoto, type StudioPhotoServer } from './studioPhotoUpload';

const blob = () => new Blob([new Uint8Array(16)], { type: 'image/jpeg' });
const missing = new Error(
  "[CONVEX A(holmSync:uploadStudioPhoto)] Server Error Could not find public function for 'holmSync:uploadStudioPhoto'. Did you forget to run `npx convex dev`?"
);

function server(store: StudioPhotoServer['store']) {
  return {
    store: vi.fn(store),
    uploadUrl: vi.fn(async () => 'https://convex.test/api/storage/upload?token=t'),
    urlOf: vi.fn(async ({ fileId }: { fileId: string }) => `https://convex.test/api/storage/${fileId}`),
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('uploadStudioPhoto', () => {
  it('stores through the server action, which records the photo, and never uses the bare upload URL', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const s = server(async () => ({ url: 'https://convex.test/api/storage/abc' }));
    await expect(uploadStudioPhoto(blob(), s, new AbortController().signal)).resolves.toBe('https://convex.test/api/storage/abc');
    expect(s.store).toHaveBeenCalledWith({ bytes: expect.any(ArrayBuffer), type: 'image/jpeg' });
    expect(s.uploadUrl).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('falls back to the unrecorded upload-URL path only when the server lacks the action', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ storageId: 'kg2old' }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const s = server(async () => {
      throw missing;
    });
    await expect(uploadStudioPhoto(blob(), s, new AbortController().signal)).resolves.toBe('https://convex.test/api/storage/kg2old');
    expect(s.store).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith('https://convex.test/api/storage/upload?token=t', expect.objectContaining({ method: 'POST' }));
    expect(s.urlOf).toHaveBeenCalledWith({ fileId: 'kg2old' });
  });

  it('passes on any other failure instead of uploading a second, unrecorded copy', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const s = server(async () => {
      throw new Error('This photo could not be used. Try a JPEG, PNG or WebP under 8 MB.');
    });
    await expect(uploadStudioPhoto(blob(), s, new AbortController().signal)).rejects.toThrow(/could not be used/);
    expect(fetch).not.toHaveBeenCalled();
    expect(missingServerFunction(missing)).toBe(true);
    expect(missingServerFunction(new Error('Network error'))).toBe(false);
  });
});
