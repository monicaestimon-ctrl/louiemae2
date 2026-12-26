import {
  PDFDocument,
  PDFName,
  PDFString,
  StandardFonts,
  rgb,
  type PDFFont,
  type PDFPage,
} from 'pdf-lib';
import { sheetTemplate, type SpecSheet, type SheetRow } from './specSheet';

const ink = rgb(0.24, 0.145, 0.107);
const bronze = rgb(0.47, 0.32, 0.22);
const linen = rgb(0.984, 0.972, 0.948);
const rule = rgb(0.84, 0.796, 0.737);
const white = rgb(1, 1, 1);
const left = 42,
  right = 570,
  height = 792;

function lines(value: string, font: PDFFont, size: number, width: number) {
  const text = value
    .normalize('NFC')
    .replace(/[‐‑−]/g, '-')
    .replace(/[\u202f\u2009]/g, ' ');
  const result: string[] = [];
  let line = '';
  const fits = (s: string) => font.widthOfTextAtSize(s, size) <= width;
  for (const word of text.split(/\s+/)) {
    if (line && !fits(line + ' ' + word)) {
      result.push(line);
      line = '';
    }
    if (line) line += ' ';
    for (const char of word) {
      if (!fits(line + char)) {
        result.push(line);
        line = '';
      }
      line += char;
    }
  }
  if (line) result.push(line);
  return result;
}

export async function renderSpecSheets(
  sheets: SpecSheet[],
  loadPhoto: (url: string) => Promise<Uint8Array>
) {
  if (!sheets.length) throw new Error('No options selected.');
  const pdf = await PDFDocument.create();
  const serif = await pdf.embedFont(StandardFonts.TimesRoman);
  const sans = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  pdf.setTitle(
    sheets.length === 1 ? sheets[0].name + ' | ' + sheets[0].option : 'Project specifications'
  );
  pdf.setAuthor('House of Louie Mae');
  pdf.setCreator('House of Louie Mae');
  pdf.setCreationDate(new Date());

  for (const sheet of sheets) {
    if (
      sheet.template !== sheetTemplate ||
      !sheet.name ||
      !sheet.option ||
      !sheet.variantId ||
      !sheet.productId ||
      !sheet.image ||
      !sheet.rows.length
    )
      throw new Error('Invalid specification revision.');
    const image = await pdf.embedJpg(await loadPhoto(sheet.image));
    if (!image.width || !image.height) throw new Error('Missing photograph.');
    const revised = new Date(sheet.updatedAt).toISOString().slice(0, 10);
    let page: PDFPage;
    let y = 0;
    const text = (s: string, x: number, top: number, size: number, font = sans, color = ink) => {
      if (top + size > height - 18 || x + font.widthOfTextAtSize(s, size) > right + 0.1) {
        throw new Error('Page bounds exceeded.');
      }
      page.drawText(s, { x, y: height - top - size, size, font, color });
    };
    const line = (top: number) =>
      page.drawLine({
        start: { x: left, y: height - top },
        end: { x: right, y: height - top },
        color: rule,
        thickness: 0.55,
      });
    function link(label: string, url: string, x: number, top: number) {
      text(label, x, top, 10, bold);
      const annotation = pdf.context.register(
        pdf.context.obj({
          Type: 'Annot',
          Subtype: 'Link',
          Rect: [x, height - top - 14, x + bold.widthOfTextAtSize(label, 10), height - top + 3],
          Border: [0, 0, 0],
          A: { S: 'URI', URI: PDFString.of(url) },
        })
      );
      page.node.addAnnot(annotation);
    }
    function startPage(continued = false) {
      page = pdf.addPage([612, height]);
      page.drawRectangle({ x: 0, y: 0, width: 612, height, color: linen });
      page.drawRectangle({ x: 0, y: height - 5, width: 612, height: 5, color: ink });
      text('House of Louie Mae', left, 25, 22, serif);
      text('P R O D U C T   /   S P E C I F I C A T I O N', 365, 34, 9, bold, bronze);
      line(61);
      line(711);
      text('For venue codes, fire ratings or missing details, contact Monica.', left, 723, 10.5);
      link('Monica@louiemae.com', 'mailto:Monica@louiemae.com', 450, 723);
      link('View product online', sheet.url, left, 750);
      text(
        'Revised ' +
          revised +
          '   /   ' +
          sheet.code +
          '   /   R' +
          sheet.revision +
          '.' +
          sheet.template,
        170,
        750,
        9.5,
        sans,
        bronze
      );
      text(String(pdf.getPageCount()).padStart(2, '0'), 545, 745, 15, serif);
      if (continued) {
        y = 78;
        for (const s of lines(sheet.name + '  /  ' + sheet.option, serif, 19, right - left)) {
          text(s, left, y, 19, serif);
          y += 23;
        }
        y += 15;
      }
    }

    startPage();
    const titleSize = sheet.name.length > 55 ? 22 : 28;
    const title = lines(sheet.name, serif, titleSize, 245);
    const option = lines(sheet.option, sans, 12, 245);
    const panel = Math.max(
      sheet.rows.length < 7 ? 235 : 202,
      74 + title.length * (titleSize + 3) + option.length * 16
    );
    if (panel > 528) throw new Error('Option name exceeds header.');
    const photo = image.scaleToFit(246, panel - 16);
    page!.drawRectangle({
      x: left,
      y: height - 82 - panel,
      width: 262,
      height: panel,
      color: white,
    });
    page!.drawImage(image, {
      x: left + (262 - photo.width) / 2,
      y: height - 82 - (panel + photo.height) / 2,
      ...photo,
    });
    y = 82 + (panel - (title.length * (titleSize + 3) + option.length * 16 + 44)) / 2;
    text(sheet.code, 325, y, 10.5, bold, bronze);
    y += 21;
    for (const s of title) {
      text(s, 325, y, titleSize, serif);
      y += titleSize + 3;
    }
    y += 10;
    for (const s of option) {
      text(s, 325, y, 12);
      y += 16;
    }
    y = 105 + panel;

    const rows: SheetRow[] = [...sheet.rows, ['Use', sheet.use]];
    if (sheet.evidence) rows.push(['Use evidence', sheet.evidence]);
    if (sheet.warranty) rows.push(['Warranty', sheet.warranty]);
    if (sheet.missing.length) rows.push(['To confirm', sheet.missing.join(', ')]);
    const padding = rows.length <= 8 ? 11 : 5;
    for (const [key, value] of rows) {
      const label = ['Seat', 'Packaged', 'Assembled'].includes(key) ? key + ' · W × D × H' : key;
      const content = lines(value, sans, 11.5, 371);
      while (content.length) {
        if (y + 2 * padding + 2 + Math.min(content.length, 25) * 15 > 696) startPage(true);
        line(y);
        text(label, left, y + padding + 1, 10, bold, bronze);
        y += padding;
        const count = Math.floor((695 - padding - y) / 15);
        if (count < 1) throw new Error('No room for specification text.');
        for (const s of content.splice(0, count)) {
          text(s, 197, y, 11.5, key === 'Use' ? bold : sans);
          y += 15;
        }
        y += padding + 1;
      }
    }
  }
  const bytes = await pdf.save();
  const check = await PDFDocument.load(bytes);
  if (
    check.getPageCount() !== pdf.getPageCount() ||
    check.getPages().some((p) => !p.node.has(PDFName.of('Annots')))
  )
    throw new Error('Incomplete document.');
  return bytes;
}
