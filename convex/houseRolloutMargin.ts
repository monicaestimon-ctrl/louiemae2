// Finance-only projections. All amounts are USD cents. Qualification and project
// reductions come from the same approved economic inputs used by checkout.
import type { QueryCtx } from './_generated/server';
import type { pricingReview } from './catPricingReview';
import type { AshcroftPricingAssumptions, DeliveryControls, DeliveryLadder, DeliveryServicePolicy } from '../lib/config';
import { add, bpsRat, div, max, mul, parseDecimal, rat, sub, toMinor, type Rational } from '../lib/decimal';
import { checkPackQuantity } from '../lib/catUnits';
import { tradePrice } from '../lib/economics/pricing';
import { commerceErrorData } from '../lib/errors';
import { estimateCart, flatRateTax } from '../lib/delivery/engine';
import { quoteOnlyReasons } from '../lib/delivery/destination';
import { fedexEvidence, groupFreight, type FreightConfig, type ResolvedLine } from './dlvEngine';
import { pricingInput } from './catEconomics';
import { assertLineMap, assertLineMechanism } from './catPolicies';
import { projectPrices } from './dlvProjectPricing';
import { activeConfig } from './sysConfig';
import { digest } from './dlvSecurity';

type Review = Awaited<ReturnType<typeof pricingReview>>;
type Inputs = Awaited<ReturnType<typeof pricingInput>>;
type FeeRule = { originZip: string; supplierOrderFeeMinor?: number; supplierFeeScope?: 'shipment' | 'order' };

const cents = (value: Rational) => toMinor(value, 'half_even');
const charge = (base: number, bps: number) => mul(rat(base), bpsRat(bps));

async function zuoLane(ctx: QueryCtx, cv: Review['variant'], { input, category }: Inputs,
  zip: string, packs: number, unitMinor: number, landed: Rational) {
  const [controls, ladder, rule, freight, service, warehouse, cartons] = await Promise.all([
    activeConfig<DeliveryControls>(ctx, 'deliveryControls', 'delivery-controls'),
    activeConfig<DeliveryLadder>(ctx, 'deliveryLadder', 'delivery-ladder'),
    activeConfig<FeeRule>(ctx, 'deliveryRule', 'zuo-95206-curbside'),
    activeConfig<FreightConfig>(ctx, 'carrierRule', 'zuo-freight'),
    activeConfig<DeliveryServicePolicy>(ctx, 'serviceLevel', 'delivery-curbside'),
    cv.warehouseId ? ctx.db.get(cv.warehouseId) : null,
    ctx.db.query('catCartons').withIndex('by_variant', q => q.eq('variantId', cv._id)).collect(),
  ]);
  const c = controls.value, originZip = warehouse?.originZip ?? '';
  const reasons = quoteOnlyReasons(zip);
  if (!c.automaticEnabled || !c.suppliers.includes('zuo') || !c.origins.includes(originZip)
    || !c.services.includes('curbside') || !c.zip3Allowlist.includes(zip.slice(0, 3)) || c.blockedZip5.includes(zip))
    reasons.push('Pilot lane requires delivery confirmation');
  if (!warehouse || originZip !== freight.value.originZip || originZip !== rule.value.originZip)
    reasons.push('Warehouse and carrier origin must match');
  const fee = rule.value.supplierOrderFeeMinor, fixed = freight.value.fixedPaymentMinor;
  if (fee === undefined || !rule.value.supplierFeeScope || fixed === undefined)
    reasons.push('Confirm supplier order fee, basis and fixed payment cost');
  if (!cartons.length) reasons.push('Cartons missing');
  const rated: { mode?: 'ground' | 'ltl' } = {};
  const pieces = packs * cv.piecesPerPack;
  const lines: ResolvedLine[] = [{
    productId: cv.productId, variant: cv, lineKey: cv._id, provider: 'zuo', supplierCode: 'zuo',
    name: cv.louieMaeVariantName, packs, pieces, unitPackMinor: unitMinor, category, fixedDeliveryMinor: 0,
    cartons, originZip, warehouseServices: warehouse?.services,
  }];
  const { liveRate } = reasons.length ? {} : await fedexEvidence(ctx, lines, { zip }, freight);
  const freightMinor = reasons.length ? null :
    groupFreight(lines, { zip }, freight.value, reasons, rated, liveRate?.freightMinor);
  if (!rated.mode || service.value.code !== 'curbside' || !service.value.modes[rated.mode])
    reasons.push('Delivery mode needs confirmed service terms');
  const a = input.assumptions;
  if (reasons.length || freightMinor === null || fee === undefined || fixed === undefined || input.sizeClass === 'UNKNOWN')
    throw new Error(reasons.join(', ') || 'Delivery evidence missing');
  const estimate = estimateCart([{ key: cv._id, supplierOrderFeeMinor: fee, freightMinor, quoteReasons: [], lines: [{
    key: cv._id, netMinor: unitMinor * packs, physicalUnits: pieces, costMinor: toMinor(mul(landed, rat(packs)), 'ceil'),
    allowancePerUnitMinor: a.allowanceBySize[input.sizeClass], marginBps: input.marginBps,
    commissionMinor: 0, otherMinor: fixed,
  }] }], { ...a, deliveryProcessingBps: ladder.value.deliveryProcessingBps }, ladder.value, flatRateTax(0));
  if (estimate.status !== 'ok') throw new Error(estimate.reasons.join(', ') || 'Freight requires confirmation');
  return { zip, packs, freightMinor, deliveryMinor: estimate.deliveryMinor,
    subsidyBudgetMinor: estimate.groups[0].subsidyMinor, supplierOrderFeeMinor: fee, fixedProcessingMinor: fixed,
    deliveryProcessingBps: ladder.value.deliveryProcessingBps,
    evidence: await digest({ controls, ladder, rule, freight, service, warehouse, cartons, liveRate }) };
}

export async function marginReport(ctx: QueryCtx, review: Review, zip: string, packs: number, creditMinor: number) {
  const { variant: cv, cost, prices, economics } = review;
  if (!economics.ok) throw new Error(economics.error);
  if (!cost || cost.wholesaleMinor === null || !prices.retail || !prices.trade) throw new Error('Current cost and both approved prices required');
  checkPackQuantity(cv, packs);
  const retail = prices.retail.packPriceMinor, trade = prices.trade.packPriceMinor;
  const project = await projectPrices(ctx, [{ variant: cv, unitPackMinor: trade, packs }]);
  const line = project.lines[0];
  const net = line.price - creditMinor;
  if (net <= 0) throw new Error('Credit exhausts merchandise value');
  const problems: string[] = [], quoteReasons: string[] = [];
  if (line.reason === 'Project price requires review') problems.push(line.reason);
  const schedule = project.schedule.value;
  if (BigInt(retail - trade) * 10000n > BigInt(retail) * BigInt(schedule.general.maxBps)) problems.push('Trade price exceeds approved discount cap');
  if (review.supplierCode === 'zuo') {
    const rule = schedule.suppliers.zuo;
    if (rule.projectStacking || line.price !== trade) problems.push('Zuo project stacking is prohibited');
    if (schedule.general.requiresSchedule && ![rule.defaultBps, rule.approvedExceptionBps]
      .some(rate => rate !== undefined && tradePrice(retail, rate) === trade))
      problems.push('Approved Zuo price does not match current supplier schedule or exception');
  }
  if (creditMinor) await assertLineMechanism(ctx, cv._id, 'credit');
  await assertLineMap(ctx, cv._id, net);
  const result = economics.result;
  const ash = 'basketBasis' in result ? result.basketBasis : null;
  const zuo = ash ? null : await pricingInput(ctx, cv, { reserveRetailCommission: cv.referralEligible === true });
  const a = zuo?.input.assumptions ?? (await activeConfig<AshcroftPricingAssumptions>(ctx, 'pricingAssumptions', 'ashcroft-pricing-assumptions')).value;
  const wholesale = mul(cost.wholesalePrecise ? mul(parseDecimal(cost.wholesalePrecise), rat(100)) : rat(cost.wholesaleMinor), rat(cv.piecesPerPack));
  const reserve = mul(wholesale, bpsRat(a.supplierPaymentReserveBps));
  // pricingReview/computeScenarios already rejects every unconfirmed null expense.
  const dutiesMinor = cost.dutiesMinor ?? 0, inboundMinor = cost.inboundFreightMinor ?? 0, supplierFeesMinor = cost.supplierFeesMinor ?? 0;
  const landed = add(add(wholesale, reserve), rat(dutiesMinor + inboundMinor + supplierFeesMinor));
  const handling = 'handlingPerPieceMinor' in a ? a.handlingPerPieceMinor * cv.piecesPerPack : a.handlingPerSellingUnitMinor;
  const fixed = 'fixedProcessingPerSellingUnitMinor' in a ? a.fixedProcessingPerSellingUnitMinor : 0;
  let lane = null;
  if (zuo) {
    try { lane = await zuoLane(ctx, cv, zuo, zip, packs, net, landed); }
    catch (error) {
      const reason = commerceErrorData(error)?.detail ?? (error instanceof Error ? error.message : 'Delivery terms require review');
      if (reason.includes('contribution below policy')) problems.push(reason);
      else quoteReasons.push(reason);
    }
  } else {
    if (packs > 20) quoteReasons.push('Order above 20 selling units requires review');
    const service = await activeConfig<DeliveryServicePolicy>(ctx, 'serviceLevel', 'delivery-curbside');
    if (service.value.code !== 'curbside' || !service.value.modes.per_item) quoteReasons.push('Per-item delivery service terms missing');
    quoteReasons.push(...quoteOnlyReasons(zip));
  }
  // Compare exact unrounded contribution to the approved floor. Freight is
  // reduced by retained delivery once. The Zuo allowance is a budget, not a fee.
  const units = rat(packs);
  const freight = ash ? ash.freightMinor * packs : lane?.freightMinor ?? null;
  const delivery = ash ? ash.deliveryMinor * packs : lane?.deliveryMinor ?? null;
  const deliveryProcessing = delivery === null ? null : charge(delivery, lane?.deliveryProcessingBps ?? a.processingBps);
  const subsidy = freight === null || delivery === null || deliveryProcessing === null ? null :
    max(rat(0), add(rat(freight - delivery), deliveryProcessing));
  const variable = charge(net, a.processingBps + a.returnsBps + a.overheadBps);
  const targetBps = ash?.marginBps ?? zuo!.input.marginBps;
  const orderCosts = lane ? rat(lane.supplierOrderFeeMinor + lane.fixedProcessingMinor) : rat(0);
  const base = ash ? rat(BigInt(ash.baseNumerator), BigInt(ash.baseDenominator)) :
    subsidy ? add(landed, div(add(orderCosts, subsidy), units)) : null;
  const contribution = base && sub(sub(rat(net), variable), base);
  const contributionBps = contribution && toMinor(div(mul(contribution, rat(10000)), rat(net)), 'floor');
  if (contributionBps !== null && contributionBps < targetBps) problems.push('Net contribution below margin policy');
  if (result.belowMinimum || result.belowTradeMinimum) problems.push('Approved channel price below floor');
  return {
    problems, quoteReasons, packs, zip, creditMinor, projectReductionMinor: trade - line.price,
    projectReason: line.reason, netTradeMinor: net, targetBps, minimumTradeMinor: result.minimumBaseTradeMinor,
    wholesaleMinor: cents(wholesale), dutiesMinor, inboundMinor, supplierFeesMinor, supplierPaymentReserveMinor: cents(reserve),
    landedMinor: cents(landed), modeledHandlingMinor: handling, fixedProcessingMinor: fixed,
    processingMinor: cents(charge(net, a.processingBps)), returnsDamageMinor: cents(charge(net, a.returnsBps)),
    overheadMinor: cents(charge(net, a.overheadBps)), tradeCommissionMinor: 0,
    retailCommissionReserveMinor: cents(charge(retail, ash?.commissionBps ?? zuo!.input.maxCommissionBps)),
    order: { freightMinor: freight, deliveryMinor: delivery, deliveryProcessingMinor: deliveryProcessing && cents(deliveryProcessing),
      subsidyMinor: subsidy && cents(subsidy), zuoLane: lane },
    deliveredCostMinor: base && cents(base), contributionMinor: contribution && toMinor(contribution, 'floor'), contributionBps,
    approvedScenarios: result.scenarios.filter(s => ['retail_max_commission', 'trade_approved'].includes(s.name)),
  };
}
