export const HEIC_UNSUPPORTED_MESSAGE =
  "HEIC photos aren't supported in this browser. Please convert or save as JPEG, PNG, or WebP and try again.";
export const PHOTO_DECODE_ERROR_MESSAGE =
  "We couldn't read that photo. Please try a JPEG, PNG, or WebP image.";
export const PHOTO_READ_ERROR_MESSAGE =
  "We couldn't open that file. Please try another photo.";

const HEIC_TYPE_RE = /^image\/hei[cf]$/i;
const HEIC_EXT_RE = /\.hei[cf]$/i;

export function isHeicPhoto(file: Pick<File, 'type' | 'name'>): boolean {
  return HEIC_TYPE_RE.test(file.type || '') || HEIC_EXT_RE.test(file.name || '');
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
}

export function extractImagePalette(img: HTMLImageElement): string[] {
  const canvas = document.createElement('canvas');
  canvas.width = 48;
  canvas.height = 48;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error(PHOTO_DECODE_ERROR_MESSAGE);
  ctx.drawImage(img, 0, 0, 48, 48);
  const data = ctx.getImageData(0, 0, 48, 48).data;
  const buckets: Record<string, { n: number; r: number; g: number; b: number }> = {};
  for (let i = 0; i < data.length; i += 4) {
    const key = `${data[i] >> 5},${data[i + 1] >> 5},${data[i + 2] >> 5}`;
    const bucket = (buckets[key] = buckets[key] || { n: 0, r: 0, g: 0, b: 0 });
    bucket.n++;
    bucket.r += data[i];
    bucket.g += data[i + 1];
    bucket.b += data[i + 2];
  }
  return Object.values(buckets)
    .sort((a, b) => b.n - a.n)
    .slice(0, 5)
    .map((bucket) => rgbToHex(bucket.r / bucket.n, bucket.g / bucket.n, bucket.b / bucket.n));
}

/**
 * Read a user-selected image file into a data URL and dominant 5-tone hex palette.
 * HEIC/HEIF is attempted like any photo (Safari 17+ decodes it); only when the browser can't read or
 * decode it does it reject, with the HEIC conversion hint instead of the generic message.
 */
export function readPhotoSearchPalette(file: File): Promise<{ src: string; pal: string[] }> {
  const heic = isHeicPhoto(file);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(heic ? HEIC_UNSUPPORTED_MESSAGE : PHOTO_READ_ERROR_MESSAGE));
    reader.onload = () => {
      const src = typeof reader.result === 'string' ? reader.result : '';
      if (!src) {
        reject(new Error(PHOTO_READ_ERROR_MESSAGE));
        return;
      }
      const img = new Image();
      img.onerror = () => reject(new Error(heic ? HEIC_UNSUPPORTED_MESSAGE : PHOTO_DECODE_ERROR_MESSAGE));
      img.onload = () => {
        try {
          const pal = extractImagePalette(img);
          resolve({ src, pal });
        } catch {
          reject(new Error(PHOTO_DECODE_ERROR_MESSAGE));
        }
      };
      img.src = src;
    };
    reader.readAsDataURL(file);
  });
}
