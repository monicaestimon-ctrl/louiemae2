// Monitoring and alerts (spec S39, v2 §25). Every 30 minutes (`v2-alerts`): expired/missing
// Ashcroft (72h) stock feed, checkout/payment webhook errors, duplicate financial events, a
// webhook backlog older than 15 minutes, Stripe payout failures/exceptions and a missed daily
// tier job open an alert (deduplicated) and email the operations inbox (withlove@louiemae.com
// by default). Every 4 hours (`v2-variant-alerts`): per-variant checks (24h Zuo stock evidence
// and negative modeled contribution) run as a paged sweep over every published product. The
// admin health screen reads the live checks alongside the latest completed sweep state.
import { v } from 'convex/values';
import { internalMutation, query } from './_generated/server';
import type { MutationCtx, QueryCtx } from './_generated/server';
import { requireDeliveryRole } from './dlvAccess';
import { maybeConfig } from './sysConfig';
import { bumpMetric, openReview } from './sysCore';
import { notify } from './sysNotify';
import { flagStates, payoutRoute } from '../lib/flags';
import { deliveryAlerts } from './dlvTelemetry';
import { latestFeed } from './ashcroftInventory';
import { internal } from './_generated/api';
import { previousLocalDate } from '../lib/tiers';
import type { FreshnessPolicy, TierPolicy } from '../lib/config';

type Ctx = QueryCtx | MutationCtx;
export type Alert = { key: string; title: string; detail: string };

const ZUO_STOCK_DEFAULT_MAX_HOURS = 24;
const ASHCROFT_STOCK_MAX_MS = 72 * 3_600_000;
/** Published products per sweep transaction; the sweep continues page by page until it has seen all of them. */
export const SWEEP_PAGE_PRODUCTS = 100;
/** Maximum Ashcroft products scanned when no inventory feed exists before raising an unconfirmed alert. */
export const MAX_NO_FEED_ASHCROFT_SCAN = 200;
/** Variant sweep runs every 4 hours; mark the cached sweep state stale after 8 hours without a completion. */
export const VARIANT_SWEEP_STALE_MS = 8 * 3_600_000;
const VARIANT_SWEEP_STATE_KEY = 'variant_sweep';
const MAX_SWEEP_ALERT_SNAPSHOT = 100;
const alertValidator = v.object({ key: v.string(), title: v.string(), detail: v.string() });

async function sumMetric(ctx: Ctx, name: string, hours: number) {
  const now = Date.now();
  let total = 0;
  for (let h = 0; h < hours; h++) {
    const bucket = new Date(now - h * 3_600_000).toISOString().slice(0, 13);
    const row = await ctx.db.query('sysMetrics').withIndex('by_name_bucket', (q) => q.eq('name', name).eq('bucket', bucket)).first();
    total += row?.count ?? 0;
  }
  return total;
}

export async function evaluateAlerts(ctx: Ctx, now = Date.now()): Promise<Alert[]> {
  const alerts: Alert[] = [];
  const oldest = await ctx.db.query('sysPaymentEvents').withIndex('by_status_received', (q) => q.eq('status', 'received')).first();
  if (oldest && now - oldest.receivedAt > 15 * 60_000) alerts.push({ key: 'webhook_backlog', title: 'Payment event backlog over 15 minutes', detail: `Oldest unprocessed event received ${new Date(oldest.receivedAt).toISOString()}` });
  const failedPaymentEvents = await ctx.db.query('sysPaymentEvents').withIndex('by_status_received', (q) => q.eq('status', 'failed')).take(50);
  if (failedPaymentEvents.length) {
    const latest = failedPaymentEvents[failedPaymentEvents.length - 1];
    alerts.push({
      key: 'payment_webhook_failed',
      title: 'Payment webhook processing failed',
      detail: `${failedPaymentEvents.length} Stripe payment event(s) failed (latest: ${latest.type} ${latest.eventId}).`,
    });
  }
  for (const [kind, title] of [
    ['payment_webhook_error', 'Payment webhook error'],
    ['checkout_error', 'Checkout session error'],
  ] as const) {
    const open = await ctx.db.query('sysReviewItems').withIndex('by_kind_status', (q) => q.eq('kind', kind).eq('status', 'open')).take(50);
    if (open.length) {
      alerts.push({
        key: `${kind}_open`,
        title,
        detail: `${open.length} open error(s); latest: ${open[open.length - 1].detail}`,
      });
    }
  }
  const dup = await sumMetric(ctx, 'ledger.duplicate_event', 1);
  if (dup > 0) alerts.push({ key: `duplicate_financial_${new Date(now).toISOString().slice(0, 13)}`, title: 'Duplicate financial event received', detail: `${dup} duplicate ledger events this hour (absorbed by idempotency; check the source).` });
  for (const kind of ['payout_uncertain', 'payout_failed', 'payout_aborted', 'transfer_reversed', 'bank_payout_failed']) {
    const open = await ctx.db.query('sysReviewItems').withIndex('by_kind_status', (q) => q.eq('kind', kind).eq('status', 'open')).take(50);
    if (open.length) alerts.push({ key: `${kind}_open`, title: `Payout exception: ${kind.replace(/_/g, ' ')}`, detail: `${open.length} open` });
  }
  if (payoutRoute() === 'conflict') alerts.push({ key: 'payout_route_conflict', title: 'Both payout routes are switched on', detail: 'Turn off PARTNER_PAYOUTS_ENABLED or PAYOUT_EXECUTION_ENABLED; neither will run until one is off.' });
  const tierPolicy = await maybeConfig<TierPolicy>(ctx, 'tierPolicy', 'tier-policy');
  if (tierPolicy) {
    const yesterday = previousLocalDate(now, tierPolicy.value.tz);
    const ran = await ctx.db.query('prgTierRuns').withIndex('by_date', q => q.eq('localDate', yesterday)).unique();
    const anyBeneficiary = await ctx.db.query('prgBeneficiaries').withIndex('by_status', (q) => q.eq('status', 'active')).first();
    if (anyBeneficiary && ran?.status !== 'complete') alerts.push({ key: `tier_job_missed_${yesterday}`, title: 'Daily tier job did not complete', detail: `No complete daily tier run for ${yesterday}; status: ${ran?.status ?? 'missing'}` });
  }
  const ashFeed = await latestFeed(ctx);
  if (ashFeed) {
    const ashExpiresAt = Math.min(ashFeed.validUntil, ashFeed.observedAt + ASHCROFT_STOCK_MAX_MS);
    if (ashExpiresAt <= now) {
      alerts.push({
        key: 'stock_feed_expired_ashcroft',
        title: 'Ashcroft stock feed expired (72h limit)',
        detail: `Ashcroft inventory feed (${ashFeed.source}) observed ${new Date(ashFeed.observedAt).toISOString()} expired ${new Date(ashExpiresAt).toISOString()}. Checkout is blocked until a fresh feed is reconciled.`,
      });
    }
  } else {
    const ashProducts = await ctx.db
      .query('commerceProducts')
      .withIndex('by_provider', (q) => q.eq('provider', 'ashcroft'))
      .take(MAX_NO_FEED_ASHCROFT_SCAN + 1);
    const hitCap = ashProducts.length > MAX_NO_FEED_ASHCROFT_SCAN;
    const toCheck = hitCap ? ashProducts.slice(0, MAX_NO_FEED_ASHCROFT_SCAN) : ashProducts;
    let hasPublishedAshcroft = false;
    for (let i = 0; i < toCheck.length; i += 10) {
      const listings = await Promise.all(
        toCheck.slice(i, i + 10).map((product) =>
          ctx.db
            .query('commerceListings')
            .withIndex('by_product_channel', (q) => q.eq('productId', product._id).eq('channel', 'retail'))
            .unique()
        )
      );
      if (listings.some((listing) => listing?.published)) {
        hasPublishedAshcroft = true;
        break;
      }
    }
    if (hasPublishedAshcroft) {
      alerts.push({
        key: 'stock_feed_expired_ashcroft',
        title: 'Ashcroft stock feed missing (72h limit)',
        detail: 'Published Ashcroft listings have no reconciled inventory feed. Checkout is blocked until a fresh feed is reconciled.',
      });
    } else if (hitCap) {
      alerts.push({
        key: 'stock_feed_unconfirmed_ashcroft',
        title: 'Ashcroft stock feed missing (could not confirm)',
        detail: `No Ashcroft inventory feed has been reconciled, and more than ${MAX_NO_FEED_ASHCROFT_SCAN} Ashcroft products exist so published status could not be confirmed within the check cap.`,
      });
    }
  }
  const openExceptions = await ctx.db.query('ordPaidExceptions').withIndex('by_status', (q) => q.eq('status', 'open')).take(50);
  if (openExceptions.length) alerts.push({ key: 'paid_exceptions_open', title: 'Paid orders need resolution', detail: `${openExceptions.length} paid-order exception(s) open` });
  alerts.push(...await deliveryAlerts(ctx));
  return alerts;
}

async function zuoMaxHours(ctx: Ctx) {
  const freshness = await maybeConfig<FreshnessPolicy>(ctx, 'freshnessPolicy', 'freshness-default');
  return freshness
    ? Math.min(freshness.value.stockSyncMaxHours, freshness.value.checkoutSourceMaxHours)
    : ZUO_STOCK_DEFAULT_MAX_HOURS;
}

/**
 * One page of the published-variant sweep: negative modeled contribution and missing or
 * expired Zuo stock evidence. Callers continue from `continueCursor` until `isDone`, so every
 * published product is checked on every run; no prefix of the catalog is skipped.
 */
export async function sweepPublishedVariants(ctx: Ctx, now: number, cursor: string | null, numItems = SWEEP_PAGE_PRODUCTS) {
  const zuoMaxMs = (await zuoMaxHours(ctx)) * 3_600_000;
  const negatives: Alert[] = [];
  let expired = 0;
  let oldest: number | null = null;
  const page = await ctx.db
    .query('catProductMeta')
    .withIndex('by_stage', (q) => q.eq('stage', 'published'))
    .paginate({ cursor, numItems });
  for (const m of page.page) {
    const variants = await ctx.db.query('catVariants').withIndex('by_product', (q) => q.eq('productId', m.productId)).collect();
    const checks = await Promise.all(variants.map(async (cv) => {
      const zuo = cv.fulfillmentRoute === 'manual_dealer_zuo' && cv.availability !== 'discontinued';
      const [scenario, rev] = await Promise.all([
        ctx.db.query('catScenarioResults').withIndex('by_variant_computed', (q) => q.eq('variantId', cv._id)).order('desc').first(),
        zuo && cv.currentStockRevisionId ? ctx.db.get(cv.currentStockRevisionId) : null,
      ]);
      return { cv, zuo, scenario, rev };
    }));
    for (const { cv, zuo, scenario, rev } of checks) {
      const direct = scenario?.scenarios.find((x) => x.name === 'retail_direct');
      if (direct && direct.contributionMinor < 0) negatives.push({ key: `negative_contribution_${cv._id}`, title: 'Negative contribution on a published variant', detail: `${m.louieMaeName} (${cv.supplierSku}) contributes ${direct.contributionMinor} cents at its current price` });
      if (!zuo) continue;
      const observedAt = rev?.observedAt ?? cv.availabilityObservedAt ?? null;
      const expiresAt = rev ? Math.min(rev.observedAt + zuoMaxMs, rev.validUntil ?? Infinity) : observedAt !== null ? observedAt + zuoMaxMs : null;
      if (expiresAt === null || expiresAt <= now) {
        expired++;
        if (expiresAt !== null && (oldest === null || expiresAt < oldest)) oldest = expiresAt;
      }
    }
  }
  return { negatives, expired, oldest, continueCursor: page.continueCursor, isDone: page.isDone };
}

export async function zuoExpiryAlert(ctx: Ctx, expired: number, oldest: number | null): Promise<Alert | null> {
  if (expired === 0) return null;
  return {
    key: 'stock_feed_expired_zuo',
    title: `Zuo stock feed expired (${await zuoMaxHours(ctx)}h limit)`,
    detail: `${expired} published Zuo variant(s) have missing or expired stock evidence${oldest !== null ? ` (oldest expiry ${new Date(oldest).toISOString()})` : ''}. Checkout is blocked until fresh stock is recorded.`,
  };
}

/** Opens a deduplicated review item and emails the operator once per alert key per day. */
async function raise(ctx: MutationCtx, a: Alert) {
  const existing = await ctx.db.query('sysReviewItems').withIndex('by_entity', (q) => q.eq('entityTable', 'alert').eq('entityId', a.key)).first();
  if (existing?.status === 'open') return;
  await openReview(ctx, 'alert', 'alert', a.key, `${a.title}: ${a.detail}`);
  await notify(ctx, { dedupeKey: `alert:${a.key}:${new Date().toISOString().slice(0, 10)}`, audience: 'admin', template: 'alert', to: 'owner', subject: `Louie Mae alert: ${a.title}`, text: a.detail });
}

/** Continues the published-variant sweep one bounded page per transaction. */
export const sweepVariantAlerts = internalMutation({
  args: {
    cursor: v.optional(v.union(v.string(), v.null())),
    expired: v.optional(v.number()),
    oldest: v.optional(v.union(v.number(), v.null())),
    negatives: v.optional(v.array(alertValidator)),
    negativeOverflow: v.optional(v.number()),
  },
  handler: async (ctx, a) => {
    const now = Date.now();
    const cursor = a.cursor ?? null;
    const priorExpired = a.expired ?? 0;
    const priorOldest = a.oldest ?? null;
    const negatives = [...(a.negatives ?? [])];
    let negativeOverflow = a.negativeOverflow ?? 0;
    const page = await sweepPublishedVariants(ctx, now, cursor);
    for (const alert of page.negatives) {
      await raise(ctx, alert);
      if (negatives.length < MAX_SWEEP_ALERT_SNAPSHOT) negatives.push(alert);
      else negativeOverflow++;
    }
    const expired = priorExpired + page.expired;
    const oldest = page.oldest === null ? priorOldest : priorOldest === null ? page.oldest : Math.min(priorOldest, page.oldest);
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.sysAlerts.sweepVariantAlerts, {
        cursor: page.continueCursor,
        expired,
        oldest,
        negatives,
        negativeOverflow,
      });
      return;
    }
    const zuo = await zuoExpiryAlert(ctx, expired, oldest);
    if (zuo) await raise(ctx, zuo);
    const currentAlerts: Alert[] = [...negatives];
    if (negativeOverflow > 0) {
      currentAlerts.push({
        key: 'negative_contribution_overflow',
        title: 'Additional negative-contribution variants',
        detail: `${negativeOverflow} additional published variant(s) have negative modeled contribution.`,
      });
    }
    if (zuo) currentAlerts.push(zuo);
    const existingState = await ctx.db
      .query('sysAlertStates')
      .withIndex('by_key', (q) => q.eq('key', VARIANT_SWEEP_STATE_KEY))
      .first();
    if (existingState) {
      await ctx.db.patch(existingState._id, { alerts: currentAlerts, checkedAt: now });
    } else {
      await ctx.db.insert('sysAlertStates', { key: VARIANT_SWEEP_STATE_KEY, alerts: currentAlerts, checkedAt: now });
    }
  },
});

/** Records a checkout or payment webhook operational error and alerts the operator inbox. */
export const recordOperationalError = internalMutation({
  args: {
    kind: v.union(v.literal('checkout_error'), v.literal('payment_webhook_error')),
    key: v.string(),
    title: v.string(),
    detail: v.string(),
  },
  handler: async (ctx, a) => {
    const safeDetail = a.detail.slice(0, 400);
    await bumpMetric(ctx, a.kind === 'checkout_error' ? 'checkout.error' : 'payment.webhook_error');
    const entityId = `${a.kind}:${a.key}`.slice(0, 120);
    const existing = await ctx.db
      .query('sysReviewItems')
      .withIndex('by_entity', (q) => q.eq('entityTable', 'operational_error').eq('entityId', entityId))
      .first();
    if (!existing || existing.status !== 'open') {
      await openReview(ctx, a.kind, 'operational_error', entityId, `${a.title}: ${safeDetail}`);
    }
    const hour = new Date().toISOString().slice(0, 13);
    await notify(ctx, {
      dedupeKey: `alert:${entityId}:${hour}`,
      audience: 'admin',
      template: 'alert',
      to: 'owner',
      subject: `Louie Mae alert: ${a.title}`,
      text: safeDetail,
    });
  },
});

export const check = internalMutation({
  args: {},
  handler: async (ctx) => {
    const alerts = await evaluateAlerts(ctx);
    for (const a of alerts) await raise(ctx, a);
    return alerts.length;
  },
});

/** Health screen: flags, alerts, and the operational metrics of the last 24 hours. */
export const health = query({
  args: {},
  handler: async (ctx) => {
    await requireDeliveryRole(ctx, 'finance');
    const metrics: Record<string, number> = {};
    for (const name of ['estimate.request.ok', 'estimate.request.quote', 'estimate.request.blocked', 'estimate.request.error', 'estimate.request.tax_error', 'estimate.request.tax_unavailable', 'checkout.price_changed', 'checkout.error', 'payment.webhook_error', 'payment.order_created', 'payment.exception', 'commission.accrued', 'credit.award_pending', 'attribution.click', 'attribution.click_ineligible', 'attribution.self_referral_blocked', 'security.client_price_ignored', 'payout.aborted', 'payout.bank_failed', 'ledger.duplicate_event'])
      metrics[name] = await sumMetric(ctx, name, 24);
    const notifications = await ctx.db.query('sysNotifications').withIndex('by_status_next', (q) => q.eq('status', 'failed')).take(100);
    // Variant-level conditions come from the latest completed sweep snapshot, keeping review history separate.
    const now = Date.now();
    const latestSweep = await ctx.db
      .query('sysAlertStates')
      .withIndex('by_key', (q) => q.eq('key', VARIANT_SWEEP_STATE_KEY))
      .first();
    const swept = latestSweep?.alerts ?? [];
    const variantSweepCheckedAt = latestSweep?.checkedAt ?? null;
    const variantSweepStale = variantSweepCheckedAt === null || now - variantSweepCheckedAt > VARIANT_SWEEP_STALE_MS;
    return {
      flags: flagStates(),
      payoutRoute: payoutRoute(),
      alerts: [...await evaluateAlerts(ctx, now), ...swept],
      metrics,
      failedNotifications: notifications.length,
      variantSweepCheckedAt,
      variantSweepStale,
    };
  },
});
