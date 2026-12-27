// node scripts/review-spec-sheets.mjs
// Read-only backfill and staff review against the configured Convex deployment.
// Creates a fresh local run. Never serves or republishes a previous run's PDF.
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, unlink, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import sharp from 'sharp';
import { createCanvas } from '@napi-rs/canvas';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';

function published() {
  const options = [];
  let cursor = null;
  do {
    const args = JSON.stringify({ paginationOpts: { numItems: 12, cursor } });
    const page = JSON.parse(
      execFileSync(
        process.execPath,
        ['node_modules/convex/bin/main.js', 'run', ...(process.argv.includes('--prod') ? ['--prod'] : []), 'specSheets:reviewPage', args],
        { encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 }
      )
    );
    options.push(...page.page);
    cursor = page.isDone ? null : page.continueCursor;
  } while (cursor);
  return options;
}

async function photo(url) {
  const response = await globalThis.fetch(url, {
    redirect: 'error',
    signal: globalThis.AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error('Missing image');
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > 24 * 1024 * 1024) throw new Error('Oversized photograph');
  return new Uint8Array(
    await sharp(bytes)
      .rotate()
      .resize({ width: 1400, height: 1400, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: 'white' })
      .jpeg({ quality: 93 })
      .toBuffer()
  );
}

const normalize = (text) => text.replace(/\s/g, '');
async function inspect(sheet, bytes, prefix) {
  const pdf = await getDocument({
    data: bytes.slice(),
    standardFontDataUrl: process.cwd() + '/node_modules/pdfjs-dist/standard_fonts/',
  }).promise;
  let text = '';
  try {
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const links = await page.getAnnotations();
      if (!links.some((a) => a.url === sheet.url)) throw new Error('Incorrect product link');
      const { items } = await page.getTextContent();
      for (const item of items) {
        if (!item.str) continue;
        const [, , , , x, y] = item.transform;
        if (x < 36 || x + item.width > 576 || y < 18 || y + item.height > 779)
          throw new Error('Text outside margins');
        text += item.str;
      }
      if (n === 1 && !(await page.getOperatorList()).fnArray.includes(OPS.paintImageXObject))
        throw new Error('Missing photograph');
      const viewport = page.getViewport({ scale: 2 });
      const canvas = createCanvas(viewport.width, viewport.height);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      await writeFile(prefix + '-' + n + '.png', canvas.toBuffer('image/png'));
    }
    for (const expected of [
      sheet.name,
      sheet.option,
      sheet.code,
      sheet.use,
      sheet.warranty,
      ...sheet.rows.map((row) => row[1]),
    ]) {
      if (!normalize(text).includes(normalize(expected)))
        throw new Error('Missing or incorrect text');
    }
    if (/[$€£¥]|\b(?:wholesale|msrp|usd)\b/i.test(text)) throw new Error('Unexpected price');
  } finally {
    await pdf.destroy();
  }
}

const key = (row) => JSON.stringify([row.productId, row.variantId]);
export async function reviewSheets(list = published, loadPhoto = photo) {
  await mkdir('tmp/pdfs', { recursive: true });
  const folder = await mkdtemp('tmp/pdfs/house-');
  const outfile = folder + '/render.mjs';
  await build({
    entryPoints: ['lib/specSheetPdf.ts'],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
  });
  const { renderSpecSheets } = await import(pathToFileURL(outfile).href);
  await unlink(outfile);
  const rows = list();
  const report = [];
  for (const [index, entry] of rows.entries()) {
    const { sheet, ...identity } = entry;
    const result = {
      ...identity,
      template: sheet?.template,
      status: 'missing',
      missing: sheet?.missing,
      use: sheet?.use,
      evidence: sheet?.evidence,
      error: null,
      file: null,
      generatedAt: null,
    };
    report.push(result);
    if (!sheet || key(sheet) !== key(entry) || sheet.revision !== entry.revision) {
      result.error = 'Check published option, pack and approved image';
      continue;
    }
    const prefix = folder + '/' + (index + 1) + '-' + sheet.code;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const bytes = await renderSpecSheets([sheet], loadPhoto);
        await inspect(sheet, bytes, prefix);
        await writeFile(prefix + '.pdf', bytes);
        result.file = prefix + '.pdf';
        result.generatedAt = new Date().toISOString();
        result.status = sheet.missing.length ? 'incomplete' : 'validated';
        result.error = null;
        break;
      } catch (error) {
        result.status = 'failed';
        result.error = error.message;
      }
    }
  }
  const latest = new Map(list().map((row) => [key(row), row]));
  for (const [index, result] of report.entries()) {
    if (JSON.stringify(latest.get(key(result))) !== JSON.stringify(rows[index])) {
      if (result.file) await unlink(result.file);
      result.file = null;
      result.status = 'stale';
      result.error = 'Publication changed during review';
    }
    latest.delete(key(result));
  }
  for (const { productId, variantId, revision } of latest.values())
    report.push({
      productId,
      variantId,
      revision,
      status: 'missing',
      error: 'Published during review',
    });
  const path = folder + '/review.json';
  await writeFile(path, JSON.stringify(report, null, 2));
  const passed = report.filter((r) => r.status === 'validated').length;
  console.log(passed + ' of ' + report.length + ' validated. Staff review at ' + path);
  return { report, path, complete: report.length > 0 && passed === report.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { complete } = await reviewSheets();
  if (!complete) process.exitCode = 1;
}
