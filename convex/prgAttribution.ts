// Attribution v2 and rate protection (spec S27, v2 §16). Clicks are recorded server-side with an
// opaque id, the beneficiary, consent, terms and a rate snapshot. At checkout the last eligible
// click within exactly 30×24h wins; every eligible basket line gets the higher of its protected
// and current rate. The client never sends a beneficiary or a commission amount.
import { v } from 'convex/values';
import { mutation } from './_generated/server';
import type { MutationCtx, QueryCtx } from './_generated/server';
import type { Doc, Id } from './_generated/dataModel';
import { viewer } from './holmAccess';
import { activeConfig, maybeConfig } from './sysConfig';
import { bumpMetric, openReview, rateLimit } from './sysCore';
import { orgRole } from './prgCore';
import { currentTerms } from './prgMemberships';
import { flag } from '../lib/flags';
import { CommerceError } from '../lib/errors';
import { ATTRIBUTION_WINDOW_MS, appliedRate, landingPathOf, looksLikeBot, opaqueId, referrerOriginOf, visitorKeyHash, winningClick } from '../lib/attribution';
import { rateFor } from '../lib/tiers';
import type { AttributionPolicy, CommissionCategory, CommissionSchedule, TierKey } from '../lib/config';
import { parseConfig } from '../lib/config';
import { REF_CODE } from '../lib/holmPartners';
import { categoryAtClick, checkedSchedule, effectiveException, historicalSchedule } from './prgRateHistory';

type Ctx = QueryCtx | MutationCtx;

async function attributionPolicy(ctx: Ctx) {
  const record = await maybeConfig<AttributionPolicy>(ctx, 'attributionPolicy', 'attribution');
  return record ? parseConfig('attributionPolicy', record.value) as AttributionPolicy : null;
}

export async function schedule(ctx: Ctx) {
  const s = await activeConfig<CommissionSchedule>(ctx, 'commissionSchedule', 'commission-schedule');
  return { value: checkedSchedule(s.value), version: s.version };
}

/** The rate for a product and tier: a visible SKU exception schedule wins over the category schedule. */
export async function productRate(ctx: Ctx, productId: Id<'commerceProducts'>, tier: TierKey, category: CommissionCategory, sched: CommissionSchedule, at = Date.now(), historical = false) {
  const live = await effectiveException(ctx, productId, at, historical);
  const fromException = live?.rates.find((r) => r.tierKey === tier)?.rateBps;
  return { rateBps: Math.min(fromException ?? rateFor(sched, tier, category), sched.ceilingBps), exceptionVersion: live?.version, exceptionNote: live?.visibleNote };
}

async function isSelf(ctx: Ctx, b: Doc<'prgBeneficiaries'>, userId: Id<'users'> | undefined, email?: string) {
  if (userId && (b.userId === userId || b.legacyUserId === userId)) return true;
  if (userId && b.organizationId && (await orgRole(ctx, b.organizationId, userId))) return true;
  if (email && b.userId) {
    const u = await ctx.db.get(b.userId);
    if (typeof u?.email === 'string' && u.email.toLowerCase() === email.toLowerCase()) return true;
  }
  return false;
}

/** Records one click. Returns its opaque id and whether it can win attribution. */
export async function recordClickCore(
  ctx: MutationCtx,
  a: { linkId?: string; refCode?: string; visitorKey: string; userAgent: string; referrerHost?: string; referrerOrigin?: string; landingPath?: string; gpc?: boolean; consent: 'granted' | 'denied' | 'unknown' }
) {
  if (!/^[\w-]{16,64}$/.test(a.visitorKey)) throw new CommerceError('INVALID_INPUT', 'Bad visitor key');
  if (!(await rateLimit(ctx, `click:${a.visitorKey}`, 30, 30))) return { clickId: null, eligible: false };
  let beneficiary: Doc<'prgBeneficiaries'> | null = null;
  let link: Doc<'prgReferralLinks'> | null = null;
  if (a.linkId) {
    link = await ctx.db.query('prgReferralLinks').withIndex('by_link', (q) => q.eq('linkId', a.linkId!)).first();
    if (link && !link.revokedAt) beneficiary = await ctx.db.get(link.beneficiaryId);
  } else if (a.refCode && REF_CODE.test(a.refCode)) beneficiary = await ctx.db.query('prgBeneficiaries').withIndex('by_refCode', (q) => q.eq('refCode', a.refCode)).first();
  if (!beneficiary) return { clickId: null, eligible: false };
  const me = await viewer(ctx);
  const policy = await attributionPolicy(ctx);
  const reasons: string[] = [];
  // D-13: Global Privacy Control is an opt-out, whatever consent the browser reported.
  const consent = a.gpc ? 'denied' : a.consent;
  const referrerOrigin = referrerOriginOf(a.referrerOrigin);
  const referrerHost = a.referrerHost ?? (referrerOrigin ? new URL(referrerOrigin).hostname : undefined);
  if (looksLikeBot(a.userAgent)) reasons.push('bot');
  if (beneficiary.status !== 'active') reasons.push('beneficiary_inactive');
  if (await isSelf(ctx, beneficiary, me?.userId)) reasons.push('self');
  if (referrerHost && /(^|\.)louiemae\.com$/i.test(referrerHost) && !a.linkId) reasons.push('internal');
  if (consent === 'denied' || (consent === 'unknown' && !policy?.consentUnknownAllowsStorage)) reasons.push(a.gpc ? 'gpc' : 'consent');
  const sched = await schedule(ctx);
  let product: Doc<'prgReferralClicks'>['rateSnapshot']['product'];
  if (link?.destination.kind === 'variant' && link.destination.productId) {
    const meta = await ctx.db.query('catProductMeta').withIndex('by_product', (q) => q.eq('productId', link!.destination.productId!)).first();
    const category = meta?.commissionCategory ?? 'review_required';
    if (category !== 'review_required') {
      const r = await productRate(ctx, link.destination.productId, beneficiary.tierKey, category, sched.value);
      product = { productId: link.destination.productId, category, rateBps: r.rateBps, ...(r.exceptionVersion !== undefined ? { exceptionVersion: r.exceptionVersion } : {}) };
    }
  }
  const now = Date.now();
  const clickId = opaqueId(12);
  // A link knows its own destination; a ?ref= visit reports the page it landed on (path only).
  const landingPath = link
    ? link.destination.kind === 'variant' && link.destination.productId ? `/products/${link.destination.productId}` : landingPathOf(link.destination.path ?? '/')
    : landingPathOf(a.landingPath);
  const terms = await currentTerms(ctx, 'referral');
  await ctx.db.insert('prgReferralClicks', {
    clickId,
    ...(link ? { linkId: link.linkId } : {}),
    ...(a.refCode ? { legacyRefCode: a.refCode } : {}),
    beneficiaryId: beneficiary._id,
    membershipSource: link?.membershipSource ?? 'creator',
    visitorKeyHash: await visitorKeyHash(a.visitorKey),
    ...(me ? { userId: me.userId } : {}),
    consent,
    eligible: reasons.length === 0,
    ...(reasons.length ? { ineligibleReason: reasons.join(',') } : {}),
    ...(landingPath ? { landingPath } : {}),
    ...(referrerOrigin ? { referrerOrigin } : {}),
    ...(terms ? { termsVersion: terms.version } : {}),
    rateSnapshot: { tierKey: beneficiary.tierKey, scheduleVersion: sched.version, ...(product ? { product } : {}) },
    at: now,
    expiresAt: now + ATTRIBUTION_WINDOW_MS,
  });
  await bumpMetric(ctx, reasons.length ? 'attribution.click_ineligible' : 'attribution.click');
  return { clickId, eligible: reasons.length === 0 };
}

export const recordClick = mutation({
  args: { linkId: v.optional(v.string()), refCode: v.optional(v.string()), visitorKey: v.string(), userAgent: v.string(), referrerHost: v.optional(v.string()), referrerOrigin: v.optional(v.string()), landingPath: v.optional(v.string()), gpc: v.optional(v.boolean()), consent: v.union(v.literal('granted'), v.literal('denied'), v.literal('unknown')) },
  handler: async (ctx, a) => {
    if (!flag('ATTRIBUTION_V2_ENABLED')) return { clickId: null, eligible: false };
    return recordClickCore(ctx, a);
  },
});

/** A signed-in visitor: associate this browser's clicks with the account for cross-device credit. */
export const associateVisitor = mutation({
  args: { visitorKey: v.string(), consent: v.optional(v.union(v.literal('granted'), v.literal('denied'), v.literal('unknown'))), cursor: v.optional(v.string()), cutoff: v.optional(v.number()), expectedUserId: v.optional(v.id('users')) },
  handler: async (ctx, a) => {
    const inactive = { associated: 0, isDone: true, cursor: null, cutoff: null, userId: null };
    if (!flag('ATTRIBUTION_V2_ENABLED')) return inactive;
    const me = await viewer(ctx);
    if (!me || !/^[\w-]{16,64}$/.test(a.visitorKey)) return inactive;
    if (a.expectedUserId !== undefined && a.expectedUserId !== me.userId)
      throw new CommerceError('INVALID_INPUT', 'Account changed during referral association');
    const policy = await attributionPolicy(ctx);
    if (a.consent === 'denied' || (a.consent !== 'granted' && !policy?.consentUnknownAllowsStorage)) return inactive;
    const now = Date.now();
    const cutoff = a.cutoff ?? now;
    if (!Number.isSafeInteger(cutoff) || cutoff > now || cutoff <= now - ATTRIBUTION_WINDOW_MS ||
        (a.cursor && (a.cutoff === undefined || a.expectedUserId === undefined)))
      throw new CommerceError('INVALID_INPUT', 'Invalid association continuation');
    if (!(await rateLimit(ctx, `associate:${me.userId}`, 60, 60)))
      throw new CommerceError('INVALID_INPUT', 'Referral association can resume shortly');
    const hash = await visitorKeyHash(a.visitorKey);
    // Page a stable index: assigning userId must not remove rows from the
    // continuation's result set and cause later visits to be skipped.
    const page = await ctx.db.query('prgReferralClicks').withIndex('by_visitor_eligible_at_click', q =>
      q.eq('visitorKeyHash', hash).eq('eligible', true).gt('at', cutoff - ATTRIBUTION_WINDOW_MS).lte('at', cutoff))
      .order('desc').paginate({ numItems: 50, cursor: a.cursor ?? null });
    let associated = 0;
    for (const c of page.page) if (!c.userId && winningClick([c], now)) { await ctx.db.patch(c._id, { userId: me.userId }); associated++; }
    return { associated, isDone: page.isDone, cursor: page.isDone ? null : page.continueCursor, cutoff, userId: me.userId };
  },
});

/** The winning click for a buyer (this browser, or the signed-in account's associated clicks). */
export async function winningFor(ctx: Ctx, visitorKey: string | undefined, userId: Id<'users'> | undefined, now = Date.now()) {
  const since = now - ATTRIBUTION_WINDOW_MS;
  const rows: Doc<'prgReferralClicks'>[] = [];
  const select = (candidates: Doc<'prgReferralClicks'>[]) => {
    const winner = winningClick(candidates.slice(0, 200), now);
    if (!winner && candidates.length > 200)
      throw new CommerceError('COST_REVIEW_REQUIRED', 'Referral history exceeds the safe scan limit');
    if (winner) rows.push(winner);
  };
  if (visitorKey && /^[\w-]{16,64}$/.test(visitorKey)) {
    const hash = await visitorKeyHash(visitorKey);
    select(await ctx.db.query('prgReferralClicks').withIndex('by_visitor_eligible_at_click', q => q.eq('visitorKeyHash', hash).eq('eligible', true).gt('at', since).lte('at', now)).order('desc').take(201));
  }
  if (userId) select(await ctx.db.query('prgReferralClicks').withIndex('by_user_eligible_at_click', q => q.eq('userId', userId).eq('eligible', true).gt('at', since).lte('at', now)).order('desc').take(201));
  return winningClick(rows, now);
}

export type SnapshotLine = { lineKey: string; productId: Id<'commerceProducts'>; variantId: Id<'catVariants'>; category: CommissionCategory | 'review_required' };

/**
 * Freezes attribution for a retail checkout: beneficiary, scope (whole basket) and each line's
 * protected, current and applied rate. Self-referrals and trade checkouts get no snapshot.
 */
export async function snapshotForIntent(ctx: MutationCtx, a: { intentId: Id<'ordCheckoutIntents'>; visitorKey?: string; buyer: { userId?: Id<'users'>; email?: string }; lines: SnapshotLine[]; channel: 'retail' | 'trade'; businessReferral?: boolean }) {
  if (!flag('ATTRIBUTION_V2_ENABLED') || a.channel !== 'retail') return null;
  const click = await winningFor(ctx, a.visitorKey, a.buyer.userId);
  if (!click) return null;
  const b = await ctx.db.get(click.beneficiaryId);
  if (!b || b.status !== 'active') return null;
  if (await isSelf(ctx, b, a.buyer.userId, a.buyer.email)) {
    await bumpMetric(ctx, 'attribution.self_referral_blocked');
    return null;
  }
  // A referred business buying through its referrer's link: the business-referral credit flow is
  // chosen before checkout, so the same beneficiary earns no retail commission on this order.
  let businessReferral = !!a.businessReferral;
  if (!businessReferral && flag('CREDIT_V2_ENABLED') && a.buyer.userId && b.legacyUserId) {
    const ref = await ctx.db.query('holmReferrals').withIndex('by_referred', (q) => q.eq('referredUserId', a.buyer.userId!)).first();
    businessReferral = !!ref && ref.referrerId === b.legacyUserId && ref.status !== 'credited';
  }
  const sched = await schedule(ctx);
  const lines = [];
  let protectedSchedule: CommissionSchedule | undefined;
  for (const l of a.lines) {
    const variant = await ctx.db.get(l.variantId);
    const eligible = l.category !== 'review_required' && variant?.referralEligible === true && !businessReferral;
    if (!eligible || l.category === 'review_required') {
      lines.push({ lineKey: l.lineKey, productId: l.productId, category: l.category, protectedRateBps: 0, currentRateBps: 0, appliedRateBps: 0, eligible: false, reason: businessReferral ? 'business referral chosen' : 'not referral-eligible' });
      continue;
    }
    const current = (await productRate(ctx, l.productId, b.tierKey, l.category, sched.value)).rateBps;
    const snap = click.rateSnapshot;
    let protectedBps: number;
    if (snap.product?.productId === l.productId) protectedBps = snap.product.rateBps;
    else {
      protectedSchedule ??= await historicalSchedule(ctx, snap.scheduleVersion, click.at);
      const protectedCategory = await categoryAtClick(ctx, l.productId, l.category, click.at);
      protectedBps = protectedCategory === 'review_required' ? 0 :
        (await productRate(ctx, l.productId, snap.tierKey, protectedCategory, protectedSchedule, click.at, true)).rateBps;
    }
    lines.push({ lineKey: l.lineKey, productId: l.productId, category: l.category, protectedRateBps: protectedBps, currentRateBps: current, appliedRateBps: appliedRate(protectedBps, current), eligible: true });
  }
  return ctx.db.insert('prgAttributionSnapshots', { intentId: a.intentId, clickId: click.clickId, beneficiaryId: b._id, membershipSource: click.membershipSource, scope: 'basket', lines, tierKeyAtPurchase: b.tierKey, scheduleVersion: sched.version, createdAt: Date.now() });
}

/** A shared delivery address alone opens review; it never makes an automatic, irreversible finding. */
export async function flagSharedAddress(ctx: MutationCtx, snapshotId: Id<'prgAttributionSnapshots'>, detail: string) {
  await openReview(ctx, 'attribution_shared_address', 'prgAttributionSnapshots', snapshotId, detail);
}
