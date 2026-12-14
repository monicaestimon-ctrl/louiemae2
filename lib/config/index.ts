import { validModeledParcel } from '../delivery/modeledParcel';
// Versioned configuration (spec 02 §6). Every business number lives in a sysConfig record with a
// status; customer paths only read `approved` records. These parsers validate a record's value
// for its kind, so a typo can't become a live price, rate or schedule.
import { CommerceError } from '../errors';
import { ATTRIBUTION_WINDOW_MS } from '../attribution';

export const CONFIG_KINDS = [
  'marginPolicy',
  'pricingAssumptions',
  'roundingPolicy',
  'freshnessPolicy',
  'deliveryLadder',
  'deliveryRule',
  'carrierRule',
  'deliveryControls',
  'deliveryMonitoringPolicy',
  'taxProviderPolicy',
  'commissionSchedule',
  'tierPolicy',
  'payoutSchedule',
  'payoutReadinessPolicy',
  'clearingPolicy',
  'creditPolicy',
  'tradeDiscountSchedule',
  'projectDiscountPolicy',
  'promotionPolicy',
  'estimatePolicy',
  'attributionPolicy',
  'returnPolicy',
  'serviceLevel',
  'categoryMap',
  'ledgerPolicy',
  'flagSwitch',
  'operatorDetails',
] as const;
export type ConfigKind = (typeof CONFIG_KINDS)[number];

type Obj = Record<string, unknown>;
const bad = (kind: string, why: string): never => {
  throw new CommerceError('INVALID_INPUT', `${kind}: ${why}`);
};
const obj = (kind: string, v: unknown): Obj =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Obj)
    : bad(kind, 'value must be an object');
const int = (kind: string, v: unknown, field: string, lo = 0, hi = Number.MAX_SAFE_INTEGER) =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= lo && v <= hi
    ? v
    : bad(kind, `${field} must be an integer ${lo}–${hi}`);
const bps = (kind: string, v: unknown, field: string) => int(kind, v, field, 0, 10_000);
const str = (kind: string, v: unknown, field: string) =>
  typeof v === 'string' && v.length > 0 ? v : bad(kind, `${field} must be text`);

export type MarginPolicy = {
  targetBps?: number;
  cohort?: string;
  expandable?: boolean;
  requiresDocumentRef?: boolean;
  blocksAutomaticSale?: boolean;
};
export type PricingAssumptions = {
  supplierPaymentReserveBps: number;
  handlingPerPieceMinor: number;
  processingBps: number;
  returnsBps: number;
  overheadBps: number;
  allowanceBySize: Record<'SMALL' | 'MEDIUM' | 'LARGE' | 'OVERSIZE' | 'LTL', number>;
};
/** Independent per-selling-unit budget; no Zuo size allowance or $10 handling default. */
export type AshcroftPricingAssumptions = {
  supplierCode: 'ashcroft';
  wholesaleUnitBasis: 'selling_unit';
  supplierPaymentReserveBps: number;
  handlingPerSellingUnitMinor: number;
  fixedProcessingPerSellingUnitMinor: number;
  processingBps: number;
  returnsBps: number;
  overheadBps: number;
  /** Explicit guaranteed reduction only. Zero means actual approved trade prices, not a universal 25%. */
  fundedTradeDiscountBps: number;
};
export type DeliveryLadder = {
  tiersMinor: number[];
  quoteAboveMinor: number;
  minimumMinor: number;
  deliveryProcessingBps: number;
};
export type TierKey = 'base' | 'active' | 'top' | 'elite';
export type CommissionCategory = 'furniture' | 'decor' | 'clothing';
export type CommissionSchedule = {
  tiers: { key: TierKey; minMinor: number; rates: Record<CommissionCategory, number> }[];
  ceilingBps: number;
};
export type PayoutSchedule = {
  day: number;
  localTime: string;
  tz: string;
  cutoffDay: number;
  cutoffLocalTime: string;
  minimumMinor: number;
};
export type PayoutReadinessPolicy = {
  /** The connected Stripe account's transfers capability must be active (Express accounts). */
  requireStripeTransfersActive: boolean;
  /** Off-platform (manual) payouts need an approved W-9. */
  requireW9ForManual: boolean;
  /** Express accounts have their tax details collected by Stripe; keep false unless the owner decides otherwise. */
  requireTaxApprovedForAutomatic: boolean;
};
export type ClearingPolicy = { clearAfterDays: number };
export type CreditPolicy = {
  awardMinor: number;
  qualifyingMinMinor: number;
  awardAfterDays: number;
  expires: boolean;
  dualReward: 'forbidden' | 'allowed';
};
export type EstimatePolicy = { validityMinutes: number; zipNonbinding: boolean };
export type ReturnPolicy = {
  windowDays: number;
  windowBasis?: 'paid_at' | 'delivered_at';
  restockingBps: number;
  refundOriginalDelivery: boolean;
  customerPaysReturnFreight: boolean;
  damageClaimDays?: number;
  requiresAuthorization: boolean;
};
export type DeliveryServicePolicy = {
  code: string;
  modes: Partial<
    Record<'ground' | 'ltl' | 'per_item', { label: string; details: string[]; evidenceRef: string }>
  >;
};
export type DeliveryMonitoringPolicy = {
  minimumAttempts: number;
  authorizationFailures: number;
  errorRateBps: number;
  matrixP95Ms: number;
  taxP95Ms: number;
  quoteSlaHours: number;
  retentionDays: number;
};
export type DeliveryControls = {
  automaticEnabled: boolean;
  suppliers: string[];
  origins: string[];
  services: string[];
  zip3Allowlist: string[];
  blockedZip5: string[];
};
export type TaxProviderPolicy = {
  provider: 'stripe';
  validityMinutes: number;
  categoryCodes: Record<CommissionCategory, string>;
  shippingTaxCode: string;
};
export type FreshnessPolicy = {
  stockSyncMaxHours: number;
  checkoutSourceMaxHours: number;
  costMapMaxDays: number;
  recheckOnSupplierNotice: boolean;
};
export type AttributionPolicy = {
  windowMs: number;
  lastClickWins: boolean;
  basketScope: boolean;
  rateProtection: 'max(protected,current)';
  consentUnknownAllowsStorage: boolean;
};
export type TierPolicy = {
  recompute: string[];
  dailyLocal: string;
  tz: string;
  windowMonths: number;
  windowShape: 'calendar_months' | 'rolling_365';
  crossingEarns: 'pre_purchase';
  downgrade: 'quarterly_one_step' | 'immediate';
};
export type TradeDiscountSchedule = {
  general: { maxBps: number; requiresSchedule: boolean };
  suppliers: Record<
    string,
    { defaultBps: number; approvedExceptionBps?: number; projectStacking: boolean }
  >;
};
export type ProjectDiscountPolicy = {
  basis?: 'eligible_trade_merchandise';
  tiers: { minMinor: number; bps: number }[];
  stack: 'highest_only';
};

const TIME = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

/** Validates a config value for its kind. Returns it typed; throws INVALID_INPUT otherwise. */
export function parseConfig(kind: ConfigKind, value: unknown): unknown {
  const o = obj(kind, value);
  switch (kind) {
    case 'marginPolicy': {
      if (o.targetBps !== undefined) bps(kind, o.targetBps, 'targetBps');
      if (o.targetBps === undefined && o.blocksAutomaticSale !== true)
        bad(kind, 'targetBps or blocksAutomaticSale is required');
      return o as MarginPolicy;
    }
    case 'returnPolicy': {
      int(kind, o.windowDays, 'windowDays');
      if (o.windowBasis !== undefined && o.windowBasis !== 'paid_at' && o.windowBasis !== 'delivered_at')
        bad(kind, 'windowBasis must be paid_at or delivered_at');
      bps(kind, o.restockingBps, 'restockingBps');
      for (const field of ['refundOriginalDelivery', 'customerPaysReturnFreight', 'requiresAuthorization'])
        if (typeof o[field] !== 'boolean') bad(kind, `${field} must be a boolean`);
      if (o.damageClaimDays !== undefined) int(kind, o.damageClaimDays, 'damageClaimDays');
      return o as ReturnPolicy;
    }
    case 'deliveryRule': {
      if (o.supplierOrderFeeMinor !== undefined)
        int(kind, o.supplierOrderFeeMinor, 'supplierOrderFeeMinor');
      if (
        o.supplierFeeScope !== undefined &&
        !['order', 'shipment'].includes(String(o.supplierFeeScope))
      )
        bad(kind, 'supplierFeeScope invalid');
      if (o.engine === 'sum_groups' && o.display !== 'single_line_with_groups')
        bad(kind, 'mixed sum_groups delivery rule requires display single_line_with_groups');
      if (o.display !== undefined && o.display !== 'single_line_with_groups')
        bad(kind, 'unsupported delivery display mode');
      return o;
    }
    case 'pricingAssumptions': {
      for (const f of ['supplierPaymentReserveBps', 'processingBps', 'returnsBps', 'overheadBps'])
        bps(kind, o[f], f);
      if (o.supplierCode === 'ashcroft') {
        if (o.wholesaleUnitBasis !== 'selling_unit') bad(kind, 'Ashcroft requires selling-unit assumptions');
        for (const f of ['handlingPerSellingUnitMinor', 'fixedProcessingPerSellingUnitMinor']) int(kind, o[f], f);
        int(kind, o.fundedTradeDiscountBps, 'fundedTradeDiscountBps', 0, 9999);
        if (o.handlingPerPieceMinor !== undefined || o.allowanceBySize !== undefined)
          bad(kind, 'Ashcroft cannot inherit Zuo physical-piece or size allowances');
        return o as AshcroftPricingAssumptions;
      }
      if (o.supplierCode !== undefined && o.supplierCode !== 'zuo') bad(kind, 'Unknown pricing supplier');
      int(kind, o.handlingPerPieceMinor, 'handlingPerPieceMinor');
      const a = obj(kind, o.allowanceBySize);
      for (const s of ['SMALL', 'MEDIUM', 'LARGE', 'OVERSIZE', 'LTL'])
        int(kind, a[s], `allowanceBySize.${s}`);
      return o as PricingAssumptions;
    }
    case 'roundingPolicy':
      if (
        !['pack', 'piece'].includes(String(o.unit)) ||
        !['ceil', 'floor', 'half_up', 'half_even'].includes(String(o.mode))
      )
        bad(kind, 'unit and mode are required');
      return o;
    case 'deliveryLadder': {
      const tiers = Array.isArray(o.tiersMinor)
        ? o.tiersMinor
        : bad(kind, 'tiersMinor must be a list');
      if (!tiers.length || tiers.length > 100) bad(kind, 'provide 1–100 delivery tiers');
      tiers.forEach((t, i) => {
        int(kind, t, `tiersMinor[${i}]`, 1);
        if (i && t <= tiers[i - 1]) bad(kind, 'tiersMinor must increase');
      });
      int(kind, o.quoteAboveMinor, 'quoteAboveMinor', 1);
      int(kind, o.minimumMinor, 'minimumMinor', 1);
      bps(kind, o.deliveryProcessingBps, 'deliveryProcessingBps');
      if (o.deliveryProcessingBps === 10000)
        bad(kind, 'delivery processing must be less than 100%');
      if (o.minimumMinor !== tiers[0] || o.quoteAboveMinor !== tiers[tiers.length - 1])
        bad(kind, 'minimum and quote threshold must match the ladder ends');
      return o as DeliveryLadder;
    }
    case 'commissionSchedule': {
      const tiers = Array.isArray(o.tiers) ? o.tiers : bad(kind, 'tiers must be a list');
      let last = -1;
      for (const t of tiers) {
        const r = obj(kind, t);
        str(kind, r.key, 'tiers[].key');
        const m = int(kind, r.minMinor, 'tiers[].minMinor');
        if (m <= last) bad(kind, 'tier thresholds must increase');
        last = m;
        const rates = obj(kind, r.rates);
        for (const c of ['furniture', 'decor', 'clothing']) bps(kind, rates[c], `rates.${c}`);
      }
      bps(kind, o.ceilingBps, 'ceilingBps');
      return o as CommissionSchedule;
    }
    case 'payoutSchedule':
      int(kind, o.day, 'day', 1, 28);
      int(kind, o.cutoffDay, 'cutoffDay', 1, 28);
      if (!TIME.test(String(o.localTime)) || !TIME.test(String(o.cutoffLocalTime)))
        bad(kind, 'times must be HH:MM[:SS]');
      str(kind, o.tz, 'tz');
      int(kind, o.minimumMinor, 'minimumMinor');
      return o as PayoutSchedule;
    case 'payoutReadinessPolicy':
      for (const f of ['requireStripeTransfersActive', 'requireW9ForManual', 'requireTaxApprovedForAutomatic'])
        if (typeof o[f] !== 'boolean') bad(kind, `${f} must be true or false`);
      return o as PayoutReadinessPolicy;
    case 'clearingPolicy':
      int(kind, o.clearAfterDays, 'clearAfterDays', 0, 365);
      return o as ClearingPolicy;
    case 'creditPolicy':
      int(kind, o.awardMinor, 'awardMinor');
      int(kind, o.qualifyingMinMinor, 'qualifyingMinMinor');
      int(kind, o.awardAfterDays, 'awardAfterDays', 0, 365);
      return o as CreditPolicy;
    case 'estimatePolicy':
      int(kind, o.validityMinutes, 'validityMinutes', 1, 24 * 60);
      return o as EstimatePolicy;
    case 'taxProviderPolicy':
      if (o.provider !== 'stripe') bad(kind, 'supported provider is stripe');
      int(kind, o.validityMinutes, 'validityMinutes', 1, 30);
      for (const c of ['furniture', 'decor', 'clothing'])
        if (!/^txcd_\d+$/.test(String(obj(kind, o.categoryCodes)[c])))
          bad(kind, `approved category code required for ${c}`);
      if (!/^txcd_\d+$/.test(String(o.shippingTaxCode)))
        bad(kind, 'approved shipping tax code required');
      return o as TaxProviderPolicy;
    case 'deliveryControls':
      if (typeof o.automaticEnabled !== 'boolean') bad(kind, 'automaticEnabled must be boolean');
      for (const key of ['suppliers', 'origins', 'services', 'zip3Allowlist', 'blockedZip5']) {
        if (!Array.isArray(o[key]) || (o[key] as unknown[]).some((x) => typeof x !== 'string'))
          bad(kind, `${key} must be a list of strings`);
      }
      for (const zip of o.origins as string[])
        if (!/^\d{5}$/.test(zip)) bad(kind, 'origin must be a five-digit ZIP');
      for (const zip of o.zip3Allowlist as string[])
        if (!/^\d{3}$/.test(zip)) bad(kind, 'lane must be a three-digit ZIP prefix');
      for (const zip of o.blockedZip5 as string[])
        if (!/^\d{5}$/.test(zip)) bad(kind, 'blocked destination must be a five-digit ZIP');
      return o as DeliveryControls;
    case 'carrierRule': {
      if (o.rateBasis !== undefined && !['supplier_rate', 'modeled_parcel', 'live_fedex'].includes(String(o.rateBasis)))
        bad(kind, 'Unknown delivery rate basis');
      if (o.rateBasis === 'modeled_parcel' && !validModeledParcel(o.modeledParcel))
        bad(kind, 'A complete dated modeled-parcel table and package limits are required');
      if (o.modeledParcel !== undefined && o.rateBasis !== 'modeled_parcel')
        bad(kind, 'Parcel planning data requires an explicit modeled rate basis');

      if (o.rateBasis === 'live_fedex') {
        const fedex = obj(kind, o.fedex);
        if (!['ACCOUNT', 'LIST'].includes(String(fedex.rateType))) bad(kind, 'FedEx rate type required');
        const minutes = int(kind, fedex.validityMinutes, 'FedEx validity minutes', 1);
        if (minutes > 30) bad(kind, 'FedEx rate validity cannot exceed 30 minutes');
        if (o.ltlRatingBasis !== 'quote_only') bad(kind, 'Live parcel rates cannot authorize LTL');
      } else if (o.fedex !== undefined) bad(kind, 'FedEx settings require live rate basis');
      const r = obj(kind, o.rule),
        ground = obj(kind, r.ground),
        ltl = obj(kind, r.ltl);
      str(kind, r.carrier, 'carrier');
      str(kind, r.service, 'service');
      int(kind, r.effectiveFrom, 'effectiveFrom');
      if (
        r.effectiveTo !== undefined &&
        int(kind, r.effectiveTo, 'effectiveTo') <= (r.effectiveFrom as number)
      )
        bad(kind, 'effectiveTo must follow effectiveFrom');
      int(kind, r.dimDivisorMm3PerG, 'dimensional divisor', 1);
      for (const k of ['maxLongestMm', 'maxLengthPlusGirthMm', 'maxWeightG'])
        int(kind, ground[k], `ground.${k}`, 1);
      if (ground.maxBillableWeightG !== undefined)
        int(kind, ground.maxBillableWeightG, 'ground.maxBillableWeightG', 1);
      for (const k of ['maxLongestMm', 'maxWeightG', 'maxCartons'])
        int(kind, ltl[k], `ltl.${k}`, 1);
      if (!/^\d{5}$/.test(String(o.originZip))) bad(kind, 'originZip must have five digits');
      for (const [zip, zone] of Object.entries(obj(kind, o.zip3Zones))) {
        if (!/^\d{3}$/.test(zip)) bad(kind, 'invalid ZIP prefix');
        str(kind, zone, 'zone');
      }
      if (o.modeledZip5Zones !== undefined) {
        if (o.rateBasis !== 'modeled_parcel') bad(kind, 'Exact modeled ZIP coverage requires modeled parcel rates');
        const zones = obj(kind, o.modeledZip5Zones);
        if (Object.keys(zones).length > 50_000) bad(kind, 'Too many modeled ZIP entries');
        for (const [zip, zone] of Object.entries(zones)) {
          if (!/^\d{5}$/.test(zip)) bad(kind, 'Invalid modeled ZIP');
          str(kind, zone, 'modeled zone');
          const model = o.modeledParcel as { packageMinorByZone: Record<string, unknown> };
          if (!Object.prototype.hasOwnProperty.call(model.packageMinorByZone, zone as string)) bad(kind, 'Modeled ZIP has no rate table');
        }
      }
      for (const k of ['groundPerKgMinorByZone', 'ltlPerKgMinorByZone'])
        for (const [zone, rate] of Object.entries(obj(kind, o[k]))) int(kind, rate, `${k}.${zone}`);
      for (const k of [
        'groundMinimumMinor',
        'ltlMinimumMinor',
        'residentialMinor',
        'liftgateMinor',
      ])
        int(kind, o[k], k);
      bps(kind, o.uncertaintyBps, 'uncertaintyBps');
      if (
        o.groundRatingBasis !== undefined &&
        !['package', 'shipment_weight'].includes(String(o.groundRatingBasis))
      )
        bad(kind, 'groundRatingBasis invalid');
      if (
        o.ltlRatingBasis !== undefined &&
        !['actual_weight', 'dimensional_weight', 'quote_only'].includes(String(o.ltlRatingBasis))
      )
        bad(kind, 'ltlRatingBasis invalid');
      if (o.taxBpsByState !== undefined)
        for (const [state, rate] of Object.entries(obj(kind, o.taxBpsByState)))
          bps(kind, rate, `tax.${state}`);
      if (o.defaultTaxBps !== undefined) bps(kind, o.defaultTaxBps, 'defaultTaxBps');
      if (o.fixedPaymentMinor !== undefined) int(kind, o.fixedPaymentMinor, 'fixedPaymentMinor');
      if (o.evidenceRef !== undefined) str(kind, o.evidenceRef, 'evidenceRef');
      if (o.verifiedAt !== undefined) int(kind, o.verifiedAt, 'verifiedAt');
      if (o.validUntil !== undefined) int(kind, o.validUntil, 'validUntil');
      if (o.pallet !== undefined) {
        const p = obj(kind, o.pallet);
        for (const k of ['lengthMm', 'widthMm', 'maxHeightMm', 'maxGrossWeightG', 'maxPallets'])
          int(kind, p[k], `pallet.${k}`, 1);
        int(kind, p.tareWeightG, 'pallet.tareWeightG');
        str(kind, p.freightClass, 'pallet.freightClass');
        if (p.packing !== 'one_carton_per_pallet')
          bad(kind, 'automatic pallet consolidation is not enabled');
      }
      return o;
    }
    case 'freshnessPolicy':
      int(kind, o.stockSyncMaxHours, 'stockSyncMaxHours', 1, 24 * 30);
      int(kind, o.checkoutSourceMaxHours, 'checkoutSourceMaxHours', 1, 24 * 30);
      int(kind, o.costMapMaxDays, 'costMapMaxDays', 1, 365);
      return o as FreshnessPolicy;
    case 'attributionPolicy':
      if (o.windowMs !== ATTRIBUTION_WINDOW_MS || o.lastClickWins !== true || o.basketScope !== true ||
          o.rateProtection !== 'max(protected,current)' || typeof o.consentUnknownAllowsStorage !== 'boolean')
        bad(kind, 'Requires the implemented 30-day last-click basket policy and explicit consent setting');
      return o as AttributionPolicy;
    case 'tierPolicy':
      if (!TIME.test(String(o.dailyLocal))) bad(kind, 'dailyLocal must be HH:MM');
      str(kind, o.tz, 'tz');
      if (!['quarterly_one_step', 'immediate'].includes(String(o.downgrade)))
        bad(kind, 'downgrade must be quarterly_one_step or immediate');
      if (!['calendar_months', 'rolling_365'].includes(String(o.windowShape)))
        bad(kind, 'windowShape is required');
      return o as TierPolicy;
    case 'tradeDiscountSchedule': {
      bps(kind, obj(kind, o.general).maxBps, 'general.maxBps');
      for (const [code, s] of Object.entries(obj(kind, o.suppliers)))
        bps(kind, obj(kind, s).defaultBps, `suppliers.${code}.defaultBps`);
      return o as TradeDiscountSchedule;
    }
    case 'projectDiscountPolicy': {
      if (o.basis !== undefined && o.basis !== 'eligible_trade_merchandise')
        bad(kind, 'Unsupported project qualification basis');
      const tiers = Array.isArray(o.tiers) ? o.tiers : bad(kind, 'tiers must be a list');
      let previous = -1;
      if (o.stack !== 'highest_only') bad(kind, 'only the highest project tier may apply');
      for (const t of tiers) {
        int(kind, obj(kind, t).minMinor, 'tiers[].minMinor');
        if (t.minMinor <= previous) bad(kind, 'project thresholds must increase');
        previous = t.minMinor;
        bps(kind, obj(kind, t).bps, 'tiers[].bps');
      }
      return o as ProjectDiscountPolicy;
    }
    case 'deliveryMonitoringPolicy': {
      int(kind, o.minimumAttempts, 'minimumAttempts', 1, 10000);
      int(kind, o.authorizationFailures, 'authorizationFailures', 1, 10000);
      bps(kind, o.errorRateBps, 'errorRateBps');
      int(kind, o.matrixP95Ms, 'matrixP95Ms', 100, 60000);
      int(kind, o.taxP95Ms, 'taxP95Ms', 100, 60000);
      int(kind, o.quoteSlaHours, 'quoteSlaHours', 1, 720);
      int(kind, o.retentionDays, 'retentionDays', 1, 90);
      return o as DeliveryMonitoringPolicy;
    }
    case 'serviceLevel': {
      str(kind, o.code, 'code');
      const modes = obj(kind, o.modes);
      if (!Object.keys(modes).length) bad(kind, 'at least one service mode is required');
      for (const [mode, raw] of Object.entries(modes)) {
        if (!['ground', 'ltl', 'per_item'].includes(mode)) bad(kind, 'unknown service mode');
        const entry = obj(kind, raw);
        for (const field of ['label', 'evidenceRef']) {
          const value = str(kind, entry[field], field);
          if (!value.trim() || value.length > 1000) bad(kind, 'invalid service text');
        }
        if (!Array.isArray(entry.details) || !entry.details.length || entry.details.length > 10)
          bad(kind, 'provide 1–10 service details');
        for (const value of entry.details as unknown[]) {
          const detail = str(kind, value, 'details');
          if (!detail.trim() || detail.length > 2000) bad(kind, 'invalid service detail');
        }
      }
      return o as DeliveryServicePolicy;
    }
    case 'operatorDetails':
      for (const f of [
        'legalName',
        'supportEmail',
        'supportAddress',
        'jurisdiction',
        'privacyUrl',
        'effectiveDate',
      ])
        str(kind, o[f], f);
      return o as OperatorDetails;
    default:
      // Kinds whose shape is supplier- or carrier-specific are checked by their consumers.
      return o;
  }
}

export type OperatorDetails = {
  legalName: string;
  supportEmail: string;
  supportAddress: string;
  jurisdiction: string;
  privacyUrl: string;
  effectiveDate: string;
};

export type ConfigSeed = {
  kind: ConfigKind;
  key: string;
  version: number;
  status: 'proposed' | 'approved';
  value: unknown;
  note: string;
  decision?: string;
  /** Who approved a seeded `approved` record. Defaults to the v2 specification. */
  approvedBy?: string;
};
