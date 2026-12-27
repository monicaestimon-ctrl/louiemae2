import type { MutationCtx } from './_generated/server';
import type { Doc } from './_generated/dataModel';
import { resolveLines, type EstimateOutcome } from './dlvEngine';
import { checkQuoteLines } from './ordQuotes';
import { activeConfig } from './sysConfig';
import type { AshcroftPricingAssumptions, PricingAssumptions } from '../lib/config';
import { evaluateGroup, type EngineGroup } from '../lib/delivery/engine';
import { allocate, divByComplementBps } from '../lib/money';
import { ashcroftBasketFunded } from '../lib/economics/ashcroft';
import { assertLineMap } from './catPolicies';
import { projectPrices } from './dlvProjectPricing';
import { digest } from './dlvSecurity';
import { CommerceError } from '../lib/errors';
import { DELIVERY_TERMS_VERSION } from '../lib/delivery/service';

/** Manual freight bypasses only automatic lane/rate coverage, never product or contribution gates. */
export async function computeManualQuote(
  ctx: MutationCtx,
  q: Doc<'ordQuoteVersions'>
): Promise<EstimateOutcome> {
  if (q.status !== 'accepted' && q.status !== 'sent' && q.status !== 'draft')
    throw new CommerceError('QUOTE_EXPIRED');
  if (q.expiresAt <= Date.now() || !q.address) throw new CommerceError('QUOTE_EXPIRED');
  if (!q.address.recipientName?.trim() || q.address.recipientName.length > 150 || !q.address.access)
    throw new CommerceError(
      'INVALID_INPUT',
      'Confirm recipient and delivery access before sending a payable quote'
    );
  const project = await ctx.db.get(q.projectId);
  if (!project) throw new CommerceError('INVALID_INPUT');
  const checks = await checkQuoteLines(ctx, q.lines, project.channel);
  if (!checks.map || !checks.margin || !checks.policy)
    throw new CommerceError('COST_REVIEW_REQUIRED');
  if (!/^\+?[0-9 ()-]{10,25}$/.test(q.address.phone ?? ''))
    throw new CommerceError('INVALID_INPUT', 'Confirmed delivery contact phone is required');
  if (!q.taxEvidence?.trim())
    throw new CommerceError(
      'COST_REVIEW_REQUIRED',
      'Verified address-specific tax evidence is required, including a confirmed zero'
    );
  if (!q.freight?.length || q.fixedPaymentMinor === undefined)
    throw new CommerceError(
      'COST_REVIEW_REQUIRED',
      'Confirmed freight and payment expense required for quote checkout'
    );
  const channel = project.channel === 'retail' ? 'retail' : 'trade';
  const lines = await resolveLines(ctx, q.lines, channel, Date.now(), false, 100);
  if (lines.some((line) => line.stockReadiness === 'confirmation_required'))
    throw new CommerceError(
      'STOCK_UNAVAILABLE',
      'Confirm warehouse quantity available for these orders before issuing a payable quote'
    );
  const ash = lines.filter(l => l.provider === 'ashcroft');
  const cfg = lines.length > ash.length
    ? await activeConfig<PricingAssumptions>(ctx, 'pricingAssumptions', 'zuo-pricing-assumptions') : null;
  const ashCfg = ash.length
    ? await activeConfig<AshcroftPricingAssumptions>(ctx, 'pricingAssumptions', 'ashcroft-pricing-assumptions') : null;
  const projectRates = channel === 'trade' && ash.length && q.lines.some(l => l.discountMinor)
    ? await projectPrices(ctx, lines) : null;
  for (const [i, l] of lines.entries()) {
    const quoted = q.lines[i];
    if (quoted.discountMinor % quoted.packs !== 0)
      throw new CommerceError('INVALID_INPUT', 'Pack discount must allocate to exact cents');
    const netPack = quoted.unitPackMinor - quoted.discountMinor / quoted.packs;
    if (l.provider === 'ashcroft') {
      if (!l.ashcroftEconomics)
        throw new CommerceError('COST_REVIEW_REQUIRED', 'An approved Ashcroft offer is required');
      if (quoted.unitPackMinor !== l.unitPackMinor ||
          (quoted.discountMinor && netPack !== projectRates?.lines[i].price))
        throw new CommerceError('PRICE_CHANGED', 'Review the current approved Ashcroft price');
      await assertLineMap(ctx, l.variant._id, netPack);
      l.unitPackMinor = netPack;
      continue;
    }
    if (!l.engine) throw new CommerceError('COST_REVIEW_REQUIRED', 'Missing delivery costs');
    const originalNet = l.engine.netMinor;
    l.unitPackMinor = netPack;
    l.engine.netMinor = l.unitPackMinor * l.packs;
    l.engine.commissionMinor = Math.ceil(
      (l.engine.commissionMinor * l.engine.netMinor) / originalNet
    );
  }
  const merchandiseMinor = lines.reduce((n, l) => n + l.unitPackMinor * l.packs, 0);
  if (
    !Number.isSafeInteger(merchandiseMinor + q.deliveryMinor + q.taxMinor) ||
    merchandiseMinor + q.deliveryMinor + q.taxMinor > 1000000000
  )
    throw new CommerceError('INVALID_INPUT', 'Quote total exceeds supported payment limits');
  const weights = lines.map(l => l.unitPackMinor * l.packs);
  const reserved = ash.reduce((n, l) => n + l.packs * ashCfg!.value.fixedProcessingPerSellingUnitMinor, 0);
  const fixed = allocate(Math.max(0, q.fixedPaymentMinor - reserved), weights);
  const tax = allocate(q.taxMinor, weights);
  const grouped = new Map<string, typeof lines>();
  lines.forEach((l, i) => {
    if (l.engine) l.engine.otherMinor += fixed[i];
    const k = `${l.supplierCode}:${l.originZip}`;
    grouped.set(k, [...(grouped.get(k) ?? []), l]);
  });
  if (grouped.size !== q.freight.length)
    throw new CommerceError(
      'COST_REVIEW_REQUIRED',
      'Freight evidence must cover every shipment group once'
    );
  const groups: EstimateOutcome['groups'] = [];
  let requirement = 0;
  for (const [key, ls] of grouped) {
    const f = q.freight.find((x) => `${x.supplierCode}:${x.originZip}` === key);
    if (!f) throw new CommerceError('COST_REVIEW_REQUIRED', 'Missing shipment freight evidence');
    if (ls[0].provider === 'ashcroft' && ashCfg) {
      const fees = allocate(f.supplierFeeMinor, ls.map(l => l.packs));
      for (const [i, l] of ls.entries()) {
        const index = lines.indexOf(l);
        if (!ashcroftBasketFunded(l.ashcroftEconomics!, weights[index], l.packs, tax[index], fees[i] + fixed[index]))
          throw new CommerceError('COST_REVIEW_REQUIRED', 'Ashcroft quote falls below its contribution floor');
      }
      // The approved base already funds modeled freight less retained per-item delivery.
      // Only the confirmed excess needs additional delivery revenue, net of processing.
      const modeled = ls.reduce((n, l) => n + l.ashcroftEconomics!.freightMinor * l.packs, 0);
      const delivery = ls.reduce((n, l) => n + l.fixedDeliveryMinor, 0);
      const required = delivery + divByComplementBps(
        Math.max(0, f.freightMinor - modeled), ashCfg.value.processingBps, 'ceil'
      );
      requirement += required;
      groups.push({
        groupKey: 'ashcroft', supplierCode: f.supplierCode, rule: 'manual-confirmed',
        classification: 'per_item', freightMinor: f.freightMinor,
        subsidyMinor: Math.max(0, f.freightMinor - required), requirementMinor: required,
        quoteRequired: false, reasons: [],
      });
      continue;
    }
    if (!cfg) throw new CommerceError('COST_REVIEW_REQUIRED', 'Missing Zuo costs');
    const input: EngineGroup = {
      key,
      supplierOrderFeeMinor: f.supplierFeeMinor,
      freightMinor: f.freightMinor,
      quoteReasons: [],
      lines: ls.map((l) => ({ key: l.lineKey, ...l.engine! })),
    };
    const result = evaluateGroup(
      input,
      { ...cfg.value, deliveryProcessingBps: cfg.value.processingBps },
      ls.map((l) => tax[lines.indexOf(l)])
    );
    if (result.quoteRequired || result.requirementMinor === null)
      throw new CommerceError(
        'COST_REVIEW_REQUIRED',
        'Quote does not support its contribution floor'
      );
    requirement += result.requirementMinor;
    groups.push({
      groupKey: `${key}:${q.service}`,
      supplierCode: f.supplierCode,
      rule: 'manual-confirmed',
      classification: 'manual',
      freightMinor: f.freightMinor,
      subsidyMinor: result.subsidyMinor,
      requirementMinor: result.requirementMinor,
      quoteRequired: false,
      reasons: [],
    });
  }
  if (requirement > q.deliveryMinor)
    throw new CommerceError(
      'COST_REVIEW_REQUIRED',
      'Quoted delivery and merchandise allowance do not cover confirmed freight'
    );
  const surplus = allocate(
    q.deliveryMinor - requirement,
    groups.map((g) => g.groupKey === 'ashcroft' && cfg ? 0 : Math.max(1, g.requirementMinor))
  );
  groups.forEach((g, i) => {
    g.chargeMinor = g.requirementMinor + surplus[i];
  });
  return {
    serviceTerms: {
      version: DELIVERY_TERMS_VERSION,
      label: q.service === 'curbside' ? 'Quoted standard delivery' : q.service.replaceAll('_', ' '),
      details: [q.terms],
    },
    status: 'ok',
    lines,
    merchandiseMinor,
    creditMinor: 0,
    deliveryMinor: q.deliveryMinor,
    taxMinor: q.taxMinor,
    groups,
    reasons: [],
    sourceVersionsHash: await digest({
      quoteId: q._id,
      terms: q.terms,
      deliveryTermsVersion: DELIVERY_TERMS_VERSION,
      quote: q.lines,
      address: q.address,
      freight: q.freight,
      fixedPaymentMinor: q.fixedPaymentMinor,
      tax: q.taxMinor,
      delivery: q.deliveryMinor,
      service: q.service,
      lines,
      config: cfg,
      ashCfg,
      projectRates,
    }),
    configVersions: {
      ...(cfg ? { 'zuo-pricing-assumptions': cfg.version } : {}),
      ...(ashCfg ? { 'ashcroft-pricing-assumptions': ashCfg.version } : {}),
    },
  };
}
