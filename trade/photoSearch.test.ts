import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HEIC_UNSUPPORTED_MESSAGE,
  isHeicPhoto,
  PHOTO_DECODE_ERROR_MESSAGE,
  PHOTO_READ_ERROR_MESSAGE,
  readPhotoSearchPalette,
} from './photoSearch';

describe('photoSearch', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('detects HEIC and HEIF files by MIME type or filename and rejects with a helpful message', async () => {
    const byExt = new File(['bytes'], 'IMG_1024.HEIC', { type: '' });
    const byMime = new File(['bytes'], 'photo', { type: 'image/heif' });
    const jpeg = new File(['bytes'], 'chair.jpg', { type: 'image/jpeg' });

    expect(isHeicPhoto(byExt)).toBe(true);
    expect(isHeicPhoto(byMime)).toBe(true);
    expect(isHeicPhoto(jpeg)).toBe(false);

    await expect(readPhotoSearchPalette(byExt)).rejects.toThrow(HEIC_UNSUPPORTED_MESSAGE);
    await expect(readPhotoSearchPalette(byMime)).rejects.toThrow(HEIC_UNSUPPORTED_MESSAGE);
  });

  it('rejects cleanly when FileReader fails', async () => {
    class FailingReader {
      onerror: (() => void) | null = null;
      onload: (() => void) | null = null;
      result: string | null = null;
      readAsDataURL() {
        void Promise.resolve().then(() => this.onerror?.());
      }
    }
    vi.stubGlobal('FileReader', FailingReader);

    const file = new File(['bad'], 'broken.jpg', { type: 'image/jpeg' });
    await expect(readPhotoSearchPalette(file)).rejects.toThrow(PHOTO_READ_ERROR_MESSAGE);
  });

  it('rejects cleanly when Image decoding fails', async () => {
    class OkReader {
      onerror: (() => void) | null = null;
      onload: (() => void) | null = null;
      result = 'data:image/jpeg;base64,AAAA';
      readAsDataURL() {
        void Promise.resolve().then(() => this.onload?.());
      }
    }
    class FailingImage {
      onerror: (() => void) | null = null;
      onload: (() => void) | null = null;
      set src(_value: string) {
        void Promise.resolve().then(() => this.onerror?.());
      }
    }
    vi.stubGlobal('FileReader', OkReader);
    vi.stubGlobal('Image', FailingImage);

    const file = new File(['bad'], 'corrupt.jpg', { type: 'image/jpeg' });
    await expect(readPhotoSearchPalette(file)).rejects.toThrow(PHOTO_DECODE_ERROR_MESSAGE);
  });
});
