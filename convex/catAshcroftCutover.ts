// Internal Ashcroft v2 commission cutover. Dry-run unless apply is true.
// Creates missing selling-unit identities, categories, costs and retail prices from the
// live listing, then reports each reviewed variant as eligible, excluded or failing.
import { v } from 'convex/values';
import { internalMutation } from './functions';
import type { MutationCtx } from './_generated/server';
import type { Doc, Id } from './_generated/dataModel';
import { CommerceError, commerceErrorData } from '../lib/errors';
import { dollarsToMinor } from '../lib/decimal';
import { retailDelivery } from '../lib/retailLaunch';
import { slugify } from '../lib/slug';
import { piecePriceInfo } from '../lib/catUnits';
import { ashcroftQuantity } from '../lib/ashcroftInventory';
import {
  ASHCROFT_ASSUMPTIONS_KEY,
  ASHCROFT_CUTOVER_ACTOR,
  ASHCROFT_MARGIN_KEY,
  ASHCROFT_TRADE_KEY,
  ashcroftCommissionCategory,
  ashcroftCutoverDecision,
  ashcroftMarginReady,
  ashcroftTradeReady,
  projectRetailQualification,
  sameCutoverAssumptions,
  wholesaleUsdFromCost,
  type AshcroftCutoverDecision,
} from '../lib/economics/ashcroftCutover';
import { ensureAshcroftIdentity, publishedAshcroftSource } from './catAshcroft';
import { ashcroftScenarios } from './catAshcroftEconomics';
import { isCurrentPrice } from './catPriceValidity';
import { evaluate, resolveHold, supplierByCode } from './catCore';
import { audit } from './sysCore';
import { recordScenarios } from './catPricing';
import { commissionReserve } from './dlvCommission';
import { latestFeed } from './ashcroftInventory';
import { retailCollectionFor } from './retailCollection';

const ACTOR = ASHCROFT_CUTOVER_ACTOR;
const COST_SOURCE = 'Live commerceProducts draft wholesale for the Ashcroft v2 cutover. Duties, inbound freight and supplier fees are not on that cost and are confirmed zero. No MAP is on the live listing, so MAP is not applicable.';
const PRICE_REASON = 'Current published retail price for the Ashcroft v2 commission cutover';
const STOCK_REASON = 'Current cost, stock and approved retail price are required before enabling referrals';
const EXCLUDED_REASON = 'Owner review on December 8: keep price, no creator commission for now.';

type Outcome = 'eligible' | 'excluded' | 'failing';
type Row = {
  productId: Id<'commerceProducts'>;
  legacyVariantId: string;
  sku: string;
  outcome: Outcome;
  reason: string;
  blockedOnApproval: boolean;
};
type Gate = {
  ready: boolean;
  blockReason: string;
  assumptions: Doc<'sysConfig'>['value'] | null;
  marginBps: number | null;
  marginVersion: number | null;
  roundingVersion: number | null;
};

const inForce = (row: Doc<'sysConfig'>, now: number) =>
  row.effectiveFrom <= now && (row.effectiveTo === undefined || row.effectiveTo > now);

function failureDetail(error: unknown) {
  return commerceErrorData(error)?.detail || (error instanceof Error && error.message) || 'Ashcroft qualification failed';
}

async function configRows(ctx: MutationCtx, kind: string, key: string) {
  return ctx.db.query('sysConfig').withIndex('by_kind_key_version', (q) => q.eq('kind', kind).eq('key', key)).order('desc').take(20);
}

function selectConfig(rows: Doc<'sysConfig'>[], now: number, predicate: (value: unknown) => boolean) {
  const approved = rows.find((row) => row.status === 'approved' && inForce(row, now));
  if (approved && predicate(approved.value)) return { row: approved, approved: true };
  const proposed = rows.find((row) => row.status === 'proposed' && predicate(row.value));
  if (proposed) return { row: proposed, approved: false };
  return { row: approved ?? null, approved: false };
}

async function loadGate(ctx: MutationCtx, now: number): Promise<Gate> {
  const supplier = await supplierByCode(ctx, 'ashcroft');
  const freshnessKey = supplier?.freshnessKey ?? 'freshness-default';
  const assumptions = selectConfig(await configRows(ctx, 'pricingAssumptions', ASHCROFT_ASSUMPTIONS_KEY), now, sameCutoverAssumptions);
  const margin = selectConfig(await configRows(ctx, 'marginPolicy', ASHCROFT_MARGIN_KEY), now, ashcroftMarginReady);
  const trade = selectConfig(await configRows(ctx, 'tradeDiscountSchedule', ASHCROFT_TRADE_KEY), now, ashcroftTradeReady);
  const deliveryRows = await configRows(ctx, 'deliveryRule', 'ashcroft-launch');
  const delivery = deliveryRows.find((row) => row.status === 'approved' && inForce(row, now)
    && (row.value as { engine?: string; source?: string }).engine === 'ashcroft_per_item'
    && (row.value as { source?: string }).source === 'lib/retailLaunch.ts retailDelivery()');
  const freshness = (await configRows(ctx, 'freshnessPolicy', freshnessKey)).find((row) => row.status === 'approved' && inForce(row, now));
  const rounding = (await configRows(ctx, 'roundingPolicy', 'rounding-pack-up-cents')).find((row) => row.status === 'approved' && inForce(row, now));
  const missing = [
    assumptions.approved ? '' : 'pricingAssumptions/ashcroft-pricing-assumptions version 2',
    margin.approved ? '' : 'marginPolicy/ashcroft-standard-20',
    trade.approved ? '' : 'tradeDiscountSchedule/trade-discount version 3 (Ashcroft 1600 bps)',
    delivery ? '' : 'deliveryRule/ashcroft-launch',
    freshness ? '' : `freshnessPolicy/${freshnessKey}`,
    rounding ? '' : 'roundingPolicy/rounding-pack-up-cents',
  ].filter(Boolean);
  const assumptionsValue = assumptions.row && sameCutoverAssumptions(assumptions.row.value) ? assumptions.row.value : null;
  const marginValue = margin.row && ashcroftMarginReady(margin.row.value) ? margin.row.value : null;
  return {
    ready: missing.length === 0,
    blockReason: missing.length ? `Approve ${missing.join('; ')} before referrals can be enabled.` : '',
    assumptions: assumptionsValue,
    marginBps: marginValue?.targetBps ?? null,
    marginVersion: margin.approved ? margin.row?.version ?? null : null,
    roundingVersion: rounding?.version ?? null,
  };
}

function liveAmounts(product: Doc<'commerceProducts'>, listing: Doc<'commerceListings'>, variantId: string, sku: string) {
  const draft = product.draft.variants.find((row) => row.id === variantId);
  const fulfillment = listing.fulfillment?.find((row) => row.id === variantId);
  const option = listing.snapshot.variants.find((row) => row.id === variantId);
  if (!draft || draft.sku !== sku || !fulfillment || fulfillment.sku !== sku)
    throw new CommerceError('COST_REVIEW_REQUIRED', 'Draft variant does not match the published Ashcroft identity');
  if (product.draft.currency !== 'USD' || product.draft.usdRate !== 1)
    throw new CommerceError('COST_REVIEW_REQUIRED', 'Wholesale currency must be USD at a 1:1 rate');
  if (draft.cost !== fulfillment.cost)
    throw new CommerceError('COST_REVIEW_REQUIRED', 'Draft wholesale cost conflicts with the published fulfillment cost');
  const wholesaleUsd = wholesaleUsdFromCost(draft.cost);
  if (!wholesaleUsd) throw new CommerceError('COST_REVIEW_REQUIRED', 'Draft wholesale cost must be a positive USD amount');
  const retailMinor = draft.retail;
  if (!Number.isSafeInteger(retailMinor) || retailMinor <= 0 || retailMinor !== fulfillment.retail || retailMinor !== option?.price)
    throw new CommerceError('COST_REVIEW_REQUIRED', 'Draft retail price conflicts with the published listing price');
  return { wholesaleUsd, wholesaleMinor: dollarsToMinor(wholesaleUsd, 'ceil'), retailMinor };
}

function costMatches(cost: Doc<'catCostRevisions'> | null, wholesaleUsd: string, wholesaleMinor: number, now: number) {
  return !!cost && cost.effectiveFrom <= now && (cost.effectiveTo === undefined || cost.effectiveTo > now)
    && cost.wholesaleUnitBasis === 'selling_unit' && cost.wholesalePrecise === wholesaleUsd && cost.wholesaleMinor === wholesaleMinor
    && cost.currency === 'USD' && cost.dutiesMinor === null && cost.dutiesConfirmedZero
    && cost.inboundFreightMinor === null && cost.inboundConfirmedZero
    && cost.supplierFeesMinor === null && cost.feesConfirmedZero
    && cost.mapApplicability === 'not_applicable' && cost.mapMinor === null;
}

async function ensureMeta(ctx: MutationCtx, product: Doc<'commerceProducts'>, supplierId: Id<'catSuppliers'>, category: 'furniture' | 'decor', now: number) {
  const rows = await ctx.db.query('catProductMeta').withIndex('by_product', (q) => q.eq('productId', product._id)).take(2);
  if (rows.length > 1) throw new CommerceError('COST_REVIEW_REQUIRED', 'Duplicate Ashcroft category records');
  const meta = rows[0];
  if (meta?.commissionCategory === category && meta.supplierId === supplierId) return;
  const before = meta?.commissionCategory ?? null;
  if (meta) {
    await ctx.db.patch(meta._id, {
      commissionCategory: category, supplierId, navCategory: product.draft.category, louieMaeName: product.draft.name,
      holds: meta.holds.filter((hold) => hold !== 'CATEGORY_REVIEW'), updatedAt: now,
    });
  } else {
    let slug = `${slugify(product.draft.name) || 'product'}-${String(product._id).slice(-6)}`;
    const clash = await ctx.db.query('catProductMeta').withIndex('by_slug', (q) => q.eq('slug', slug)).first();
    if (clash) slug = `${slug}-${String(product._id).slice(-8)}`;
    await ctx.db.insert('catProductMeta', {
      productId: product._id, supplierId, commissionCategory: category, navCategory: product.draft.category,
      louieMaeName: product.draft.name, slug, slugHistory: [], supplierName: product.draft.supplierName || 'Ashcroft',
      holds: [], stage: 'economics_review', createdAt: now, updatedAt: now,
    });
  }
  if (before !== category) {
    const retailListing = await ctx.db
      .query('commerceListings')
      .withIndex('by_product_channel', (q) => q.eq('productId', product._id).eq('channel', 'retail'))
      .unique();
    if (retailListing) {
      const nextCollection = retailCollectionFor(product, { commissionCategory: category }, retailListing.snapshot);
      if (nextCollection !== retailListing.collection) {
        await ctx.db.patch(retailListing._id, { collection: nextCollection, updatedAt: now });
      }
    }
    await audit(ctx, {
      actor: ACTOR, action: 'category.commit', entityTable: 'commerceProducts', entityId: product._id, before, after: category,
      reason: 'Ashcroft v2 cutover: lighting and lamps are décor; every other Ashcroft product is furniture.',
    });
  }
}

async function ensureCost(ctx: MutationCtx, cv: Doc<'catVariants'>, wholesaleUsd: string, wholesaleMinor: number, now: number) {
  const current = cv.currentCostRevisionId ? await ctx.db.get(cv.currentCostRevisionId) : null;
  if (costMatches(current, wholesaleUsd, wholesaleMinor, now)) return;
  if (current && current.variantId === cv._id && (current.effectiveTo === undefined || current.effectiveTo > now))
    await ctx.db.patch(current._id, { effectiveTo: now });
  const id = await ctx.db.insert('catCostRevisions', {
    variantId: cv._id, wholesaleMinor, wholesaleUnitBasis: 'selling_unit', wholesalePrecise: wholesaleUsd, currency: 'USD',
    dutiesMinor: null, dutiesConfirmedZero: true, inboundFreightMinor: null, inboundConfirmedZero: true,
    supplierFeesMinor: null, feesConfirmedZero: true, mapMinor: null, mapUnitBasis: 'pack', mapSource: 'none',
    mapApplicability: 'not_applicable', costSource: COST_SOURCE, verifiedAt: now, observationIds: [],
    createdAt: now, createdBy: ACTOR, effectiveFrom: now, source: 'ashcroft-v2-cutover',
  });
  await ctx.db.patch(cv._id, { currentCostRevisionId: id, updatedAt: now });
  await resolveHold(ctx, cv._id, 'COST_MISSING', ACTOR, 'Selling-unit wholesale recorded from the live draft');
  await audit(ctx, { actor: ACTOR, action: 'cost.evidence', entityTable: 'catVariants', entityId: cv._id, before: current?._id ?? null, after: id, reason: COST_SOURCE });
}

async function ensurePrice(ctx: MutationCtx, cv: Doc<'catVariants'>, retailMinor: number, marginVersion: number, roundingVersion: number, now: number) {
  const current = cv.retailPriceRevisionId ? await ctx.db.get(cv.retailPriceRevisionId) : null;
  if (current && isCurrentPrice(current, cv._id, 'retail', now) && current.packPriceMinor === retailMinor && current.informationUnitBasis === 'selling_unit') return;
  if (current && current.variantId === cv._id && current.channel === 'retail' && (current.effectiveTo === undefined || current.effectiveTo > now))
    await ctx.db.patch(current._id, { status: 'superseded', effectiveTo: now });
  const id = await ctx.db.insert('catPriceRevisions', {
    variantId: cv._id, channel: 'retail', packPriceMinor: retailMinor, piecePriceMinorInfo: piecePriceInfo(retailMinor, 1),
    informationUnitBasis: 'selling_unit', marginPolicyKey: ASHCROFT_MARGIN_KEY, marginPolicyVersion: marginVersion,
    roundingPolicyVersion: roundingVersion, approvedBy: ACTOR, approvedAt: now, status: 'approved', origin: 'manual',
    reason: PRICE_REASON, createdAt: now, createdBy: ACTOR, effectiveFrom: now, source: 'ashcroft-v2-cutover',
  });
  await ctx.db.patch(cv._id, { retailPriceRevisionId: id, updatedAt: now });
  await audit(ctx, { actor: ACTOR, action: 'price.approve', entityTable: 'catVariants', entityId: cv._id, before: current?.packPriceMinor ?? null, after: { channel: 'retail', packPriceMinor: retailMinor }, reason: PRICE_REASON });
}

async function stockFailure(ctx: MutationCtx, cv: Doc<'catVariants'> | null, sku: string, minimum: number, now: number) {
  if (cv?.availability === 'discontinued') return STOCK_REASON;
  if (!cv?.currentCostRevisionId || !cv.retailPriceRevisionId) {
    const units = ashcroftQuantity(await latestFeed(ctx), sku, now);
    return units !== null && units >= minimum ? null : STOCK_REASON;
  }
  const freshness = await evaluate(ctx, cv, now);
  const price = cv.retailPriceRevisionId ? await ctx.db.get(cv.retailPriceRevisionId) : null;
  if (freshness.holds.length || freshness.availability !== 'in_stock' || !isCurrentPrice(price, cv._id, 'retail', now))
    return STOCK_REASON;
  return null;
}

function report(productId: Id<'commerceProducts'>, legacyVariantId: string, sku: string, outcome: Outcome, reason: string, blockedOnApproval: boolean): Row {
  return { productId, legacyVariantId, sku, outcome, reason, blockedOnApproval };
}

type SellingIdentity = {
  productId: Id<'commerceProducts'>;
  variantId: string;
  sku: string;
  name: string;
  minimum: number;
  increment: number;
};

/** Owner exclusion wins over economics. Dry-run reports it without reading assumptions or stock. */
async function excludeVariant(
  ctx: MutationCtx,
  product: Doc<'commerceProducts'>,
  listing: Doc<'commerceListings'>,
  identity: SellingIdentity,
  apply: boolean,
  gate: Gate,
  now: number,
): Promise<Row> {
  const base = { productId: product._id, legacyVariantId: identity.variantId, sku: identity.sku };
  if (!apply) return report(base.productId, base.legacyVariantId, base.sku, 'excluded', EXCLUDED_REASON, false);
  const created = await ensureAshcroftIdentity(ctx, identity, ACTOR);
  let prepared = false;
  let detail = '';
  try {
    const category = ashcroftCommissionCategory(listing.snapshot.category, listing.snapshot.name);
    const amounts = liveAmounts(product, listing, identity.variantId, identity.sku);
    await ensureMeta(ctx, product, created.supplierId, category, now);
    await ensureCost(ctx, created, amounts.wholesaleUsd, amounts.wholesaleMinor, now);
    let cv = (await ctx.db.get(created._id))!;
    if (!cv.marginPolicyKey || cv.marginPolicyKey.startsWith('zuo-')) {
      const before = cv.marginPolicyKey ?? null;
      await ctx.db.patch(cv._id, { marginPolicyKey: ASHCROFT_MARGIN_KEY, updatedAt: now });
      await audit(ctx, {
        actor: ACTOR, action: 'policy.assign', entityTable: 'catVariants', entityId: cv._id,
        before, after: ASHCROFT_MARGIN_KEY, reason: 'Ashcroft v2 cutover assigns the 20% selling-unit margin policy.',
      });
      cv = (await ctx.db.get(cv._id))!;
    }
    if (gate.ready && gate.marginVersion !== null && gate.roundingVersion !== null)
      await ensurePrice(ctx, cv, amounts.retailMinor, gate.marginVersion, gate.roundingVersion, now);
    prepared = true;
  } catch (error) {
    detail = failureDetail(error);
  }
  const cv = (await ctx.db.get(created._id))!;
  const reason = detail ? `${EXCLUDED_REASON} ${detail}` : EXCLUDED_REASON;
  if (cv.referralEligible !== false) {
    await ctx.db.patch(cv._id, { referralEligible: false, updatedAt: now });
    await audit(ctx, { actor: ACTOR, action: 'referral.disable', entityTable: 'catVariants', entityId: cv._id, reason });
  }
  if (prepared && gate.ready) {
    try { await recordScenarios(ctx, cv._id, ACTOR); } catch { /* Exclusion stays in force. */ }
  }
  return report(base.productId, base.legacyVariantId, base.sku, 'excluded', reason, false);
}

async function processVariant(ctx: MutationCtx, product: Doc<'commerceProducts'>, listing: Doc<'commerceListings'>, variantId: string, apply: boolean, gate: Gate, now: number): Promise<Row> {
  const { identity } = await publishedAshcroftSource(ctx, product._id, variantId);
  const base = { productId: product._id, legacyVariantId: identity.variantId, sku: identity.sku };
  const decision: AshcroftCutoverDecision | null = ashcroftCutoverDecision(identity.sku);
  if (!decision) return report(base.productId, base.legacyVariantId, base.sku, 'failing', 'Outside the December 8 owner review', false);
  if (decision === 'excluded') return excludeVariant(ctx, product, listing, identity, apply, gate, now);
  const category = ashcroftCommissionCategory(listing.snapshot.category, listing.snapshot.name);
  const rate = retailDelivery(listing.snapshot.category, listing.snapshot.name);
  if (!rate) return report(base.productId, base.legacyVariantId, base.sku, 'failing', 'No Ashcroft per-item delivery model', false);
  const amounts = liveAmounts(product, listing, identity.variantId, identity.sku);
  if (!sameCutoverAssumptions(gate.assumptions) || gate.marginBps === null)
    return report(base.productId, base.legacyVariantId, base.sku, 'failing', gate.blockReason || 'Ashcroft pricing assumptions are missing', true);
  const reserve = await commissionReserve(ctx, product._id, category, true, now);
  const projected = projectRetailQualification({
    wholesaleUsd: amounts.wholesaleUsd, retailMinor: amounts.retailMinor, freightMinor: rate.freight, deliveryMinor: rate.delivery,
    assumptions: gate.assumptions, marginBps: gate.marginBps, commissionBps: reserve.bps,
  });
  const supplier = await supplierByCode(ctx, 'ashcroft');
  const matches = supplier ? await ctx.db.query('catVariants').withIndex('by_identity', (q) => q.eq('supplierId', supplier._id).eq('supplierSku', identity.sku).eq('packId', '1')).take(2) : [];
  if (matches.length > 1) throw new CommerceError('COST_REVIEW_REQUIRED', 'Duplicate Ashcroft identity');
  let cv = matches[0] ?? null;
  if (cv && (cv.productId !== product._id || cv.legacyVariantId !== identity.variantId))
    throw new CommerceError('COST_REVIEW_REQUIRED', 'Ashcroft SKU belongs to a different product or variant');

  if (!apply) {
    const stock = await stockFailure(ctx, cv, identity.sku, identity.minimum, now);
    return classify(base, decision, projected, stock, gate);
  }

  cv = await ensureAshcroftIdentity(ctx, identity, ACTOR);
  await ensureMeta(ctx, product, cv.supplierId, category, now);
  await ensureCost(ctx, cv, amounts.wholesaleUsd, amounts.wholesaleMinor, now);
  if (!cv.marginPolicyKey || cv.marginPolicyKey.startsWith('zuo-')) {
    const before = cv.marginPolicyKey ?? null;
    await ctx.db.patch(cv._id, { marginPolicyKey: ASHCROFT_MARGIN_KEY, updatedAt: now });
    await audit(ctx, { actor: ACTOR, action: 'policy.assign', entityTable: 'catVariants', entityId: cv._id, before, after: ASHCROFT_MARGIN_KEY, reason: 'Ashcroft v2 cutover assigns the 20% selling-unit margin policy.' });
  }
  cv = (await ctx.db.get(cv._id))!;
  if (gate.ready && gate.marginVersion !== null && gate.roundingVersion !== null)
    await ensurePrice(ctx, cv, amounts.retailMinor, gate.marginVersion, gate.roundingVersion, now);
  cv = (await ctx.db.get(cv._id))!;

  if (!gate.ready) return classify(base, decision, projected, await stockFailure(ctx, cv, identity.sku, identity.minimum, now), gate);
  let qualified;
  try {
    qualified = await ashcroftScenarios(ctx, cv, { now });
  } catch (error) {
    return report(base.productId, base.legacyVariantId, base.sku, 'failing', failureDetail(error), false);
  }
  const economicsPass = qualified.referralQualified && !qualified.belowMinimum;
  const economics = economicsPass ? projected : {
    ...projected,
    passes: false,
    reason: qualified.belowMinimum
      ? `Retail ${qualified.retailMinor} is below the ${qualified.minimumRetailMinor} commission floor`
      : qualified.scenarios.find((scenario) => scenario.name === 'retail_max_commission' && !scenario.passes)?.reason ?? 'below margin policy',
  };
  const stock = await stockFailure(ctx, cv, identity.sku, identity.minimum, now);
  if (!economics.passes || stock) return classify(base, decision, economics, stock, gate);
  if (cv.referralEligible !== true) {
    await ctx.db.patch(cv._id, { referralEligible: true, updatedAt: now });
    await audit(ctx, { actor: ACTOR, action: 'referral.enable', entityTable: 'catVariants', entityId: cv._id, reason: 'Ashcroft v2 cutover: the approved retail price funds the current commission and 20% margin.' });
  }
  await recordScenarios(ctx, cv._id, ACTOR);
  return report(base.productId, base.legacyVariantId, base.sku, 'eligible', 'Qualified at the current retail price.', false);
}

function classify(
  base: { productId: Id<'commerceProducts'>; legacyVariantId: string; sku: string },
  decision: AshcroftCutoverDecision,
  projected: { passes: boolean; reason?: string },
  stock: string | null,
  gate: Gate,
): Row {
  if (decision === 'excluded')
    return report(base.productId, base.legacyVariantId, base.sku, 'excluded', 'Owner review on December 8: keep price, no creator commission for now.', false);
  if (!projected.passes)
    return report(base.productId, base.legacyVariantId, base.sku, 'failing', projected.reason ?? 'below margin policy', !gate.ready);
  if (stock) return report(base.productId, base.legacyVariantId, base.sku, 'failing', stock, !gate.ready);
  if (!gate.ready)
    return report(base.productId, base.legacyVariantId, base.sku, 'failing', `Projected to qualify once configs are approved. ${gate.blockReason}`, true);
  return report(base.productId, base.legacyVariantId, base.sku, 'eligible', 'Qualified at the current retail price.', false);
}

export const step = internalMutation({
  args: { cursor: v.union(v.string(), v.null()), limit: v.optional(v.number()), apply: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const limit = args.limit ?? 5;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20)
      throw new CommerceError('INVALID_INPUT', 'Process 1–20 published listings per batch');
    const apply = args.apply === true;
    const now = Date.now();
    const gate = await loadGate(ctx, now);
    const page = await ctx.db.query('commerceListings').withIndex('by_channel_published', (q) => q.eq('channel', 'retail').eq('published', true))
      .paginate({ cursor: args.cursor, numItems: limit });
    const rows: Row[] = [];
    for (const listing of page.page) {
      const product = await ctx.db.get(listing.productId);
      if (product?.provider !== 'ashcroft') continue;
      if (listing.snapshot.variants.length > 20) {
        rows.push(report(listing.productId, '', '', 'failing', 'More than 20 variants requires a scoped migration', false));
        continue;
      }
      for (const option of listing.snapshot.variants) {
        try {
          rows.push(await processVariant(ctx, product, listing, option.id, apply, gate, now));
        } catch (error) {
          rows.push(report(listing.productId, option.id, '', 'failing', failureDetail(error), false));
        }
      }
    }
    return {
      apply, continueCursor: page.continueCursor, isDone: page.isDone,
      eligible: rows.filter((row) => row.outcome === 'eligible').length,
      excluded: rows.filter((row) => row.outcome === 'excluded').length,
      failing: rows.filter((row) => row.outcome === 'failing').length,
      rows,
    };
  },
});
