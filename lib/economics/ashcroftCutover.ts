// December 8, 2026 Ashcroft commission cutover. SKUs are the owner review decisions
// (commission vs explicitly excluded). Prices stay on the live listing; this file does not
// copy the review spreadsheet.
import type { AshcroftPricingAssumptions, MarginPolicy, TradeDiscountSchedule } from '../config';
import { isLighting } from '../catCategory';
import { dollarsToMinor, mul, parseDecimal, rat } from '../decimal';
import { ashcroftMinimums, ashcroftScenario, type AshcroftPricingInput } from './ashcroft';

export const ASHCROFT_MARGIN_KEY = 'ashcroft-standard-20';
export const ASHCROFT_ASSUMPTIONS_KEY = 'ashcroft-pricing-assumptions';
export const ASHCROFT_ASSUMPTIONS_VERSION = 2;
export const ASHCROFT_TRADE_KEY = 'trade-discount';
export const ASHCROFT_TRADE_VERSION = 3;
/** Modal live House discount: 60 of 95 reviewed products are exactly 16%. */
export const ASHCROFT_TRADE_DEFAULT_BPS = 1600;
export const ASHCROFT_CUTOVER_ACTOR = 'deployment-admin:ashcroft-v2-cutover';

export const ASHCROFT_CUTOVER_ASSUMPTIONS: AshcroftPricingAssumptions = {
  supplierCode: 'ashcroft',
  wholesaleUnitBasis: 'selling_unit',
  supplierPaymentReserveBps: 300,
  processingBps: 300,
  returnsBps: 200,
  overheadBps: 500,
  handlingPerSellingUnitMinor: 0,
  fixedProcessingPerSellingUnitMinor: 30,
  fundedTradeDiscountBps: 0,
};

/** Owner review: qualify for creator commission when the economics pass. */
export const ASHCROFT_COMMISSION_SKUS: readonly string[] = [
  'FLL03701001',
  'PNL03900501',
  'PNL03901601',
  'BEN00502201',
  'BEN00502501',
  'BEN00601601',
  'STL00200401',
  'STL00200402',
  'STL01301401',
  'STL00200403',
  'STL01200201',
  'DCH03200201',
  'DCH03603601',
  'STL00801102',
  'DCH00202402',
  'DCH00402201',
  'DCH03603401',
  'DCH00801402',
  'DCH00201101',
  'DCH00801901',
  'SOF00303102',
  'RSF03800301',
  'CSC00400202',
  'SOF00408401',
  'SOF04409001',
  'SOF04408901',
  'SOF00303101',
  'SOF00303601',
  'SOF00402001',
  'SEC02901208',
  'SOF00303711',
  'RSF03800201',
  'CSC00401501',
  'OTT00300321',
  'BEN01300401',
  'BWS00500201',
  'OTT01300701',
  'BEN01301201',
  'BEN01301401',
  'DCH00402901',
  'DCH00403301',
  'SCH00401201',
  'SOF03608201',
  'LVS00404001',
  'SOF04408701',
  'SOF02600703',
  'SEC00403803',
  'SEC00403804',
  'SEC00403702',
  'SEC00403802',
  'SEC02600302',
  'SOF02600601',
  'MSC01000402',
  'SOF04400901',
  'SEC00403801',
  'SOF02600701',
  'SOF02600704',
  'SOF02600702',
  'SOF00401401',
  'CSC03101201',
  'OTT01200401',
  'BEN01301001',
  'BEN00601801',
  'BEN00600301',
  'DTB00201301',
  'DCH00402902',
  'LCH04503402',
  'LCH04503401',
  'SCH00500701',
  'SCH00500711',
  'LCH01201501',
  'SOF00304201',
  'SOF00304202',
  'SOF03608101',
  'SOF04408702',
  'SOF00301203',
];

/** Owner review: "Keep price, no creator commission for now". */
export const ASHCROFT_EXCLUDED_SKUS: readonly string[] = [
  'SEC02902001',
  'SEC02902002',
  'OTT03101001',
  'OTT01200601',
  'OTT00400901',
  'DTB04601602',
  'DTB04601701',
  'DTB00200701',
  'DTB04601603',
  'SCH04501302',
  'SCH00501001',
  'LCH01303201',
  'SCH03500301',
  'SCH03500101',
  'SOF00302653',
  'SOF00302652',
  'SOF00304501',
  'SOF00300101',
  'SOF00303611',
];

const COMMISSION = new Set(ASHCROFT_COMMISSION_SKUS);
const EXCLUDED = new Set(ASHCROFT_EXCLUDED_SKUS);

export type AshcroftCutoverDecision = 'commission' | 'excluded';

export function ashcroftCutoverDecision(sku: string): AshcroftCutoverDecision | null {
  if (EXCLUDED.has(sku)) return 'excluded';
  if (COMMISSION.has(sku)) return 'commission';
  return null;
}

/** Lighting and lamps are décor. Every other Ashcroft listing is furniture. */
export function ashcroftCommissionCategory(category: string, name: string): 'furniture' | 'decor' {
  return isLighting(`${category} ${name}`) ? 'decor' : 'furniture';
}

export function sameCutoverAssumptions(value: unknown): value is AshcroftPricingAssumptions {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const expected = ASHCROFT_CUTOVER_ASSUMPTIONS as unknown as Record<string, unknown>;
  const keys = Object.keys(expected);
  return keys.length === Object.keys(record).length && keys.every((key) => record[key] === expected[key]);
}

export function ashcroftMarginReady(value: unknown): value is MarginPolicy {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const policy = value as MarginPolicy;
  return policy.targetBps === 2000 && policy.blocksAutomaticSale !== true && !policy.cohort && !policy.requiresDocumentRef;
}

export function ashcroftTradeReady(value: unknown): value is TradeDiscountSchedule {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const schedule = value as TradeDiscountSchedule;
  const max = schedule.general?.maxBps;
  const rule = schedule.suppliers?.ashcroft;
  return Number.isSafeInteger(max) && max >= 0 && max < 10000
    && !!rule && rule.defaultBps === ASHCROFT_TRADE_DEFAULT_BPS && rule.defaultBps <= max
    && rule.projectStacking === false;
}

const WHOLESALE_USD = /^\d{1,9}(\.\d{1,6})?$/;

/** Draft cost is dollars. Returns the exact decimal recordCost accepts, or null. */
export function wholesaleUsdFromCost(cost: number): string | null {
  if (!Number.isFinite(cost) || cost <= 0 || cost > 1_000_000_000) return null;
  const text = cost.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
  if (!WHOLESALE_USD.test(text)) return null;
  return dollarsToMinor(text, 'ceil') > 0 ? text : null;
}

export function projectRetailQualification(input: {
  wholesaleUsd: string;
  retailMinor: number;
  freightMinor: number;
  deliveryMinor: number;
  assumptions: AshcroftPricingAssumptions;
  marginBps: number;
  commissionBps: number;
}): { passes: boolean; belowMinimum: boolean; minimumRetailMinor: number; reason?: string } {
  const pricing: AshcroftPricingInput = {
    wholesaleSellingUnit: mul(parseDecimal(input.wholesaleUsd), rat(100)),
    extraSellingUnitCostsMinor: [0, 0, 0],
    modeledFreightMinor: input.freightMinor,
    customerDeliveryMinor: input.deliveryMinor,
    mapSellingUnitMinor: null,
    assumptions: input.assumptions,
    marginBps: input.marginBps,
    maxCommissionBps: input.commissionBps,
  };
  const minimums = ashcroftMinimums(pricing);
  const scenario = ashcroftScenario(pricing, 'retail_max_commission', input.retailMinor, input.commissionBps);
  const belowMinimum = input.retailMinor < minimums.minimumRetailMinor;
  const passes = scenario.passes && !belowMinimum;
  return {
    passes,
    belowMinimum,
    minimumRetailMinor: minimums.minimumRetailMinor,
    ...(passes ? {} : { reason: belowMinimum
      ? `Retail ${input.retailMinor} is below the ${minimums.minimumRetailMinor} commission floor`
      : scenario.reason ?? 'below margin policy' }),
  };
}
