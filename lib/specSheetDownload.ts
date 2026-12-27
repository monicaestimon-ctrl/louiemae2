import { ConvexHttpClient } from 'convex/browser';
import { api } from '../convex/_generated/api';
import { renderSpecSheets } from './specSheetPdf';
import type { SheetItem, SpecSheet } from './specSheet';

// Re-encode through canvas so WebP/AVIF derivatives work too. This strips
// supplier metadata and normalizes EXIF orientation before pdf-lib sees it.
async function photo(url: string) {
  const response = await fetch(url, {
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    signal: globalThis.AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error('Photograph unavailable.');
  const blob = await response.blob();
  if (blob.size > 24 * 1024 * 1024) throw new Error('Photograph too large.');
  const bitmap = await globalThis.createImageBitmap(blob);
  try {
    const scale = Math.min(1, 1400 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Image rendering unavailable.');
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const jpeg = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.93)
    );
    if (!jpeg) throw new Error('Image encoding failed.');
    return new Uint8Array(await jpeg.arrayBuffer());
  } finally {
    bitmap.close();
  }
}

async function retry<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch {
    return load();
  }
}

export async function prepareDownload(items: SheetItem[]) {
  // An anonymous HTTP read avoids stale subscribed data and makes shared
  // client quotes independent of the viewer's access to private pricing.
  const client = new ConvexHttpClient(import.meta.env.VITE_CONVEX_URL, {
    fetch: (url, init) => fetch(url, { ...init, signal: globalThis.AbortSignal.timeout(12_000) }),
  });
  const unique = [
    ...new Map(
      items.map(({ productId, variantId }) => [
        JSON.stringify([productId, variantId]),
        { productId, variantId },
      ])
    ).values(),
  ];
  async function read() {
    const sheets: SpecSheet[] = [];
    for (let i = 0; i < unique.length; i += 6) {
      const batch = await Promise.all(
        unique.slice(i, i + 6).map(async (item) => {
          const sheet = await retry(() => client.query(api.specSheets.get, item));
          if (!sheet || sheet.variantId !== item.variantId || sheet.productId !== item.productId) {
            throw new Error('This option is no longer published.');
          }
          return sheet;
        })
      );
      sheets.push(...batch);
    }
    return sheets;
  }
  const sheets = await read();
  const cached = sheets.length === 1
    ? await client.action(api.specSheets.download, {
        productId: sheets[0].productId as import('../convex/_generated/dataModel').Id<'commerceProducts'>,
        variantId: sheets[0].variantId,
      }).catch(() => null)
    : null;
  const bytes = cached ?? await renderSpecSheets(sheets, (url) => retry(() => photo(url)));
  // A revision, withdrawal or revocation during image conversion invalidates
  // the whole set. Never silently omit or replace an option in a project.
  if (JSON.stringify(await read()) !== JSON.stringify(sheets))
    throw new Error('Specifications changed.');
  const filename =
    sheets.length === 1
      ? sheets[0].code +
        '-' +
        sheets[0].option.replace(/[^A-Za-z0-9]+/g, '-').slice(0, 48) +
        '-R' +
        sheets[0].revision +
        '.pdf'
      : 'House-of-Louie-Mae-specifications.pdf';
  return { filename, blob: new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }) };
}
