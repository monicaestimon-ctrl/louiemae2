"use node";

import sharp from 'sharp';
import { convexToJson, v } from 'convex/values';
import { api, internal } from './_generated/api';
import { internalAction } from './_generated/server';
import { renderSpecSheets } from '../lib/specSheetPdf';
import type { SpecSheet } from '../lib/specSheet';

async function approvedPhoto(url: string) {
  const response = await fetch(url, { redirect: 'error', signal: globalThis.AbortSignal.timeout(15000) });
  if (!response.ok || Number(response.headers.get('content-length')) > 24 * 1024 * 1024)
    throw new Error('Photograph unavailable');
  const data = await response.arrayBuffer();
  if (data.byteLength > 24 * 1024 * 1024) throw new Error('Oversized photograph');
  return new Uint8Array(await sharp(data, { limitInputPixels: 50_000_000 })
    .rotate().resize({ width: 1400, height: 1400, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: 'white' }).jpeg({ quality: 88 }).toBuffer());
}

export const generate = internalAction({
  args: { productId: v.id('commerceProducts'), variantId: v.string(), retry: v.optional(v.boolean()) },
  handler: async (ctx, { retry, ...args }): Promise<void> => {
    const sheet: SpecSheet | null = await ctx.runQuery(api.specSheets.get, args);
    if (!sheet) return;
    const source = JSON.stringify(convexToJson(sheet));
    try {
      const bytes = await renderSpecSheets([sheet], approvedPhoto);
      const fileId = await ctx.storage.store(new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }));
      await ctx.runMutation(internal.specSheets.record, { ...args, source, fileId });
    } catch {
      await ctx.runMutation(internal.specSheets.record, { ...args, source, error: 'Check the approved image and specification fields.' });
      if (!retry) await ctx.scheduler.runAfter(60_000, internal.specRender.generate, { ...args, retry: true });
    }
  },
});
