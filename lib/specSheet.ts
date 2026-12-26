import { holmLegacyId } from './holmProductIdentity';

export const sheetTemplate = 1;
export type SheetItem = { productId: string; variantId: string };
export type SheetSource = SheetItem & {
  revision: number;
  updatedAt: number;
  name: string;
  option: string;
  category: string;
  image: string;
  facts: string;
  minimum: number;
  increment: number;
  piecesPerPack: number | null;
  retail: boolean;
};
export type UseEvidence = SheetItem & {
  revision: number;
  classification: 'Commercial use verified' | 'Residential use only';
  source: string;
  date: string;
  warranty: string;
};
export type SheetRow = [string, string];

const unsafe =
  /[$€£¥@]|\b(?:usd|eur|gbp|dollars?|wholesale|pricing|price|costs?|supplier|retail|msrp|trade|discount|freight|commercial|contract.grade|confidential|private)\b|https?:|www\./i;
function approved(text: string, reviewedTerms = false) {
  const clean = text.trim().replace(/\s+/g, ' ');
  const check = reviewedTerms ? clean.replace(/\bcommercial\b/gi, '') : clean;
  return unsafe.test(check) || clean.length > 480 ? '' : clean;
}

function measurement(value: number, cm: boolean) {
  const rounded = (n: number) => Number(n.toFixed(2));
  return [cm ? rounded(value / 2.54) : value, cm ? value : rounded(value * 2.54)];
}

// Only labelled, unit-bearing measurements. Never take a bare triple, a planner
// estimate, or the first three numbers in prose as a product's assembled size.
function dimensions(label: string, value: string) {
  const text = value
    .replace(/''|[″”]/g, '"')
    .replace(/inches|inch/gi, 'in')
    .toUpperCase();
  const order = label.toUpperCase().match(/\(\s*([WDH])\s*[×X]\s*([WDH])\s*[×X]\s*([WDH])\s*\)/);
  const parts = text.split(/\s*[×X]\s*/);
  if (parts.length !== 3) return;
  const axes = new Map<string, number>();
  const units = new Set<string>();
  for (const [index, part] of parts.entries()) {
    const match = /^(\d+(?:\.\d+)?)\s*("|CM|IN)?\s*([WDH])?\s*(CM|IN)?$/.exec(part);
    if (!match || !Number(match[1]) || Number(match[1]) > 2000) return;
    const [, n, unit, tag, trailingUnit] = match;
    const axis = tag ?? order?.[index + 1];
    if (!axis || (order && axis !== order[index + 1])) return;
    axes.set(axis, Number(n));
    for (const u of [unit, trailingUnit]) if (u) units.add(u === '"' ? 'IN' : u);
  }
  if (axes.size !== 3 || units.size !== 1) return;
  const values = ['W', 'D', 'H'].map((k) => measurement(axes.get(k)!, units.has('CM')));
  return (
    values.map((pair) => pair[0]).join(' × ') +
    ' in  /  ' +
    values.map((pair) => pair[1]).join(' × ') +
    ' cm'
  );
}

function factRows(facts: string) {
  const fields = new Map<string, Set<string>>();
  const add = (key: string, text: string) => {
    if (!text) return;
    if (!fields.has(key)) fields.set(key, new Set());
    fields.get(key)!.add(text);
  };
  const normalized = facts
    .replace(/(dimensions?:)\s*\r?\n\s*(?=\d)/gi, '$1 ')
    .replace(/(\d)\s*in\.\s+(?=[WDH]\b)/gi, '$1 in ')
    .replace(/\b(seat (?:height|width|depth))\s+(?=\d)/gi, '$1: ');
  for (const line of normalized.split(
    /\r?\n|(?<=\.)\s+(?=(?:Overall|Seat|Weight|Assembly|No assembly|Arrives assembled)\b)/i
  )) {
    const [key, ...rest] = line.trim().split(':');
    const label = key.toLowerCase().trim();
    const value = rest
      .join(':')
      .split(/\.\s+(?=[A-Z])/)[0]
      .trim()
      .replace(/\.$/, '');
    if (
      /^(overall|seat|general|product|overall product|shipping box|packaged|assembled|dimensions?)\s*(dimensions?)?\s*(\([^)]*\))?$/.test(
        label
      )
    ) {
      const dims = dimensions(label, value);
      if (dims)
        add(
          /shipping|packaged/.test(label) ? 'Packaged' : /^seat/.test(label) ? 'Seat' : 'Assembled',
          dims
        );
    } else if (/^(seat (height|width|depth)|arm height)$/.test(label)) {
      const m = /^(\d+(?:\.\d+)?)\s*(cm|inches|in|"|″|”|'')$/i.exec(value);
      if (m && +m[1] > 0 && +m[1] < 2000) {
        const [inch, cm] = measurement(+m[1], /^cm$/i.test(m[2]));
        add(label[0].toUpperCase() + label.slice(1), inch + ' in  /  ' + cm + ' cm');
      }
    } else if (
      /^(materials?|material type|upholstery|frame( material( type)?)?|fixture|shade|seat fill( material)?|leg material)$/.test(
        label
      )
    ) {
      if (approved(value))
        add('Materials', /^material/.test(label) ? value : key.trim() + ' · ' + value);
    } else if (/^(finish|color|upholstery color|wood stain|leg finish)$/.test(label)) {
      if (approved(value))
        add('Finish', /stain|leg/.test(label) ? key.trim() + ' · ' + value : value);
    } else if (
      /^(shipping weight|(net )?(product )?weight( capacity)?|rated capacity)( \(lbs?\))?$/.test(
        label
      )
    ) {
      if (
        /^\d+(\.\d+)?\s*(lbs?|kg)$/i.test(value) ||
        (label.endsWith(')') && /^\d+(\.\d+)?$/.test(value))
      ) {
        add(
          label.includes('capacity')
            ? 'Rated capacity'
            : label.startsWith('shipping')
              ? 'Packed weight'
              : 'Weight',
          /\d$/.test(value) ? value + ' lb' : value
        );
      }
    } else if (/^(assembly|assembly required)$/.test(label)) {
      add(
        'Assembly',
        /^yes$/i.test(value) ? 'Required' : /^no$/i.test(value) ? 'Not required' : approved(value)
      );
    } else if (/^(no assembly required|assembly required|arrives assembled)\.?$/.test(label)) {
      add('Assembly', key.replace(/\.$/, ''));
    } else if (
      /^(care( instructions)?|cleaning code|installation|warranty|(product )?certifications?|drawing reference)$/.test(
        label
      )
    ) {
      const field = /certification/.test(label)
        ? 'Certification'
        : /care|cleaning/.test(label)
          ? 'Care'
          : key.trim();
      const full = approved(rest.join(':'));
      if (full)
        add(
          field[0].toUpperCase() + field.slice(1),
          label === 'cleaning code' && full.length <= 5 ? 'Cleaning code ' + full : full
        );
    }
  }
  const get = (key: string) => {
    const values = fields.get(key);
    if (!values || (values.size > 1 && !['Materials', 'Finish', 'Certification'].includes(key)))
      return '';
    return [...values].join('  /  ');
  };
  return get;
}

export function specification(source: SheetSource, evidence?: UseEvidence) {
  const { productId, variantId, revision, updatedAt, piecesPerPack, minimum, increment } = source;
  const name = approved(source.name),
    option = /^default title$/i.test(source.option.trim())
      ? 'Standard option'
      : approved(source.option);
  if (
    !name ||
    !option ||
    !productId ||
    !variantId ||
    !source.image ||
    ![minimum, increment].every((n) => Number.isSafeInteger(n) && n > 0)
  )
    return null;
  const reviewed =
    evidence &&
    evidence.productId === productId &&
    evidence.variantId === variantId &&
    evidence.revision === revision &&
    approved(evidence.source, true) &&
    approved(evidence.warranty, true) &&
    /^\d{4}-\d\d-\d\d$/.test(evidence.date) &&
    Number.isFinite(Date.parse(evidence.date)) &&
    new Date(evidence.date).toISOString().slice(0, 10) === evidence.date &&
    Date.parse(evidence.date) <= Date.now();
  const get = factRows(source.facts);
  const missing: string[] = [];
  const rows: SheetRow[] = [];
  function row(label: string, value: string, required = false) {
    if (value) rows.push([label, value]);
    else if (required) missing.push(label);
  }
  row('Finish', get('Finish'), true);
  row('Materials', get('Materials'), true);
  row('Assembled', get('Assembled'), true);
  row(
    'Seat',
    get('Seat'),
    /\b(chairs?|sofas?|sectionals?|benches|bench|stools?|loveseats?)\b/i.test(
      source.category + ' ' + name
    ) && !get('Seat height')
  );
  for (const k of [
    'Seat height',
    'Seat width',
    'Seat depth',
    'Arm height',
    'Weight',
    'Rated capacity',
    'Packaged',
    'Packed weight',
  ])
    row(k, get(k));
  const pack =
    piecesPerPack && Number.isSafeInteger(piecesPerPack) && piecesPerPack > 0
      ? piecesPerPack
      : null;
  if (!pack) missing.push('Pieces per pack');
  row(
    'Order units',
    (pack ? pack + (pack === 1 ? ' piece' : ' pieces') + ' per pack   /   ' : '') +
      'Minimum ' +
      minimum +
      (minimum === 1 ? ' pack' : ' packs') +
      '   /   Increment ' +
      increment
  );
  for (const k of ['Care', 'Assembly', 'Installation', 'Certification', 'Drawing reference'])
    row(k, get(k), k === 'Care' || k === 'Assembly');
  const warranty = reviewed ? evidence.warranty : get('Warranty');
  if (!warranty) missing.push('Warranty');
  const code = 'HL-' + String(holmLegacyId(productId)).padStart(3, '0');
  const url =
    'https://www.louiemae.com' +
    (source.retail
      ? '/products/' + encodeURIComponent(productId) + '?variant=' + encodeURIComponent(variantId)
      : '/trade#p/' + holmLegacyId(productId) + '?product=' + encodeURIComponent(productId) + '&option=' + encodeURIComponent(variantId));
  return {
    productId,
    variantId,
    revision,
    updatedAt,
    template: sheetTemplate,
    name,
    option,
    code,
    image: source.image,
    url,
    rows,
    missing,
    warranty,
    use: reviewed ? evidence.classification : 'Commercial use unconfirmed',
    evidence: reviewed ? evidence.source + ' · ' + evidence.date : '',
  };
}

export type SpecSheet = NonNullable<ReturnType<typeof specification>>;
