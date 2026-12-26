// @vitest-environment node
import { expect, it } from 'vitest';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import { specification, type SheetSource, type UseEvidence } from './specSheet';
import { renderSpecSheets } from './specSheetPdf';

const source: SheetSource = {
  name: 'Brontë Chair',
  category: 'Chairs',
  option: 'Oak',
  image: 'https://fixture.convex.cloud/api/storage/img',
  revision: 3,
  updatedAt: Date.UTC(2025, 4, 5),
  productId: 'source',
  variantId: 'oak',
  minimum: 1,
  increment: 1,
  piecesPerPack: 2,
  retail: true,
  facts:
    'Overall dimensions (W × D × H): 20 × 19.5 × 30 in\nShipping box dimensions: 80 H x 100 W x 70 D cm\nSeat height: 18"\nCare: Wipe dry\nAssembly required: No\nMaterials: Oak\nFinish: Natural',
};

it('requires exact dated evidence and warranty limits before confirming any commercial status', () => {
  const proof: UseEvidence = {
    productId: 'source',
    variantId: 'oak',
    revision: 3,
    date: '2024-05-04',
    source: 'Manufacturer bulletin 24',
    classification: 'Commercial use verified',
    warranty: 'Commercial coverage limited to indoor use for one year.',
  };
  const sheet = specification(source, proof)!;
  expect(sheet.use).toBe('Commercial use verified');
  expect(sheet.evidence).toContain('2024-05-04');
  expect(sheet.warranty).toEqual(proof.warranty);
  expect(sheet.missing).toEqual([]);
  expect(sheet.rows).toContainEqual(['Assembled', '20 × 19.5 × 30 in  /  50.8 × 49.53 × 76.2 cm']);
  expect(sheet.rows).toContainEqual(['Packaged', '39.37 × 27.56 × 31.5 in  /  100 × 70 × 80 cm']);
  expect(sheet.rows).toContainEqual(['Seat height', '18 in  /  45.72 cm']);
  for (const invalid of [
    { revision: 2 },
    { productId: 'other' },
    { variantId: 'blue' },
    { date: '2024-02-31' },
    { source: '' },
    { warranty: '' },
  ]) {
    expect(specification(source, { ...proof, ...invalid })?.use).toBe('Commercial use unconfirmed');
  }
  expect(specification(source, { ...proof, classification: 'Residential use only' })?.use).toBe(
    'Residential use only'
  );
});

it('does not infer missing units or assembled dimensions from a carton, sales copy or conflicting facts', () => {
  for (const facts of [
    'Overall: 20 W x 19 D x 25 H',
    'General dimensions: 25 x 30 x 40 in',
    'Overall: 23" W x 22" D x 30 H cm',
    'Overall: 25" W x 20" W x 22" H',
    'Shipping box dimensions: 20 W x 19 D x 25 H inches',
    'Overall: 20 W x 19 D x 25 H inches\nOverall: 25 W x 19 D x 25 H inches',
    'Room planner estimate: 30 W x 20 D x 15 H in. Commercial use verified.',
  ]) {
    const sheet = specification({ ...source, facts })!;
    expect(sheet.missing).toContain('Assembled');
    expect(sheet.use).toBe('Commercial use unconfirmed');
  }
});

it('produces selectable, linked, multi-option pages and gracefully paginates extensive details', async () => {
  const sheet = specification(source)!;
  const extended = {
    ...sheet,
    variantId: 'ink',
    option: 'Ink',
    rows: [...sheet.rows, ...Array(40).fill(['Detail', 'Example '.repeat(35)])],
  };
  const jpg = await sharp({
    create: { width: 360, height: 280, channels: 3, background: '#ad8362' },
  })
    .jpeg()
    .toBuffer();
  const pdf = await renderSpecSheets([sheet, extended], async () => new Uint8Array(jpg));
  const doc = await PDFDocument.load(pdf);
  expect(doc.getPageCount()).toBeGreaterThan(2);
  expect(doc.getPages().every((p) => p.node.Annots()?.size() === 2)).toBe(true);
  await expect(renderSpecSheets([sheet], async () => new Uint8Array())).rejects.toThrow();
});
