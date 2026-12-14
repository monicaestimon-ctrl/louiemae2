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

  class OkReader {
    onerror: (() => void) | null = null;
    onload: (() => void) | null = null;
    result = 'data:image/heic;base64,AAAA';
    readAsDataURL() {
      void Promise.resolve().then(() => this.onload?.());
    }
  }
  class FailingReader {
    onerror: (() => void) | null = null;
    onload: (() => void) | null = null;
    result: string | null = null;
    readAsDataURL() {
      void Promise.resolve().then(() => this.onerror?.());
    }
  }
  class FailingImage {
    onerror: (() => void) | null = null;
    onload: (() => void) | null = null;
    set src(_value: string) {
      void Promise.resolve().then(() => this.onerror?.());
    }
  }

  it('detects HEIC and HEIF files by MIME type or filename', () => {
    expect(isHeicPhoto(new File(['bytes'], 'IMG_1024.HEIC', { type: '' }))).toBe(true);
    expect(isHeicPhoto(new File(['bytes'], 'photo', { type: 'image/heif' }))).toBe(true);
    expect(isHeicPhoto(new File(['bytes'], 'chair.jpg', { type: 'image/jpeg' }))).toBe(false);
  });

  it('tries to decode HEIC (Safari 17+ can) and explains HEIC only when decoding fails', async () => {
    let decodeAttempts = 0;
    class CountingImage extends FailingImage {
      set src(value: string) {
        decodeAttempts++;
        super.src = value;
      }
    }
    vi.stubGlobal('FileReader', OkReader);
    vi.stubGlobal('Image', CountingImage);
    await expect(readPhotoSearchPalette(new File(['bytes'], 'IMG_1024.HEIC', { type: '' }))).rejects.toThrow(HEIC_UNSUPPORTED_MESSAGE);
    expect(decodeAttempts).toBe(1);
  });

  it('gives the HEIC hint when a HEIC file cannot even be read', async () => {
    vi.stubGlobal('FileReader', FailingReader);
    await expect(readPhotoSearchPalette(new File(['bytes'], 'photo', { type: 'image/heif' }))).rejects.toThrow(HEIC_UNSUPPORTED_MESSAGE);
  });

  it('rejects cleanly when FileReader fails', async () => {
    vi.stubGlobal('FileReader', FailingReader);

    const file = new File(['bad'], 'broken.jpg', { type: 'image/jpeg' });
    await expect(readPhotoSearchPalette(file)).rejects.toThrow(PHOTO_READ_ERROR_MESSAGE);
  });

  it('rejects cleanly when Image decoding fails', async () => {
    vi.stubGlobal('FileReader', OkReader);
    vi.stubGlobal('Image', FailingImage);

    const file = new File(['bad'], 'corrupt.jpg', { type: 'image/jpeg' });
    await expect(readPhotoSearchPalette(file)).rejects.toThrow(PHOTO_DECODE_ERROR_MESSAGE);
  });
});
