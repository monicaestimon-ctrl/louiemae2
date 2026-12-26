import { FIELD_PURGE_INTERVAL_HOURS } from '../lib/quality/fieldPolicy';
import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

// Owner-requested temporary pause. Resume explicitly per deployment.
const monitoringEnabled = process.env.BACKGROUND_MONITORING_ENABLED === 'true';
// Catalog evidence expiry can run independently of paused supplier/CJ monitoring.
// Unset preserves existing deployments; an explicit false provides a scoped rollback.
const catalogFreshnessEnabled = process.env.CATALOG_FRESHNESS_ENABLED === undefined
  ? monitoringEnabled
  : process.env.CATALOG_FRESHNESS_ENABLED === 'true';
// CJ sourcing & inventory workers default OFF while launch focuses on Ashcroft/Zuo.
// Set CJ_WORKERS_ENABLED=true explicitly when CJ operations resume.
const cjWorkersEnabled = process.env.CJ_WORKERS_ENABLED === 'true';

// Only summaries whose 48-hour pending threshold is due are revisited.
if (monitoringEnabled) crons.interval('refresh-due-product-health', { minutes: 5 }, internal.productHealth.refreshDue, {});

// v2 catalog: re-evaluate source freshness so stale cost, MAP or stock becomes a hold, never a sale.
if (catalogFreshnessEnabled) crons.interval('refresh-catalog-freshness', { hours: 1 }, internal.catStock.refreshPage, {});

// v2 checkout: expired intents release their holds; verified payment events never wait unprocessed.
crons.interval('expire-checkout-intents', { minutes: 15 }, internal.ordCheckout.expireStale, {});
crons.interval('recover-payment-events', { minutes: 5 }, internal.ordPayments.recoverBacklog, {});
crons.interval('recover-delivery-tax-reporting', { minutes: 15 }, internal.dlvTax.recoverTransactions, {});
crons.interval('recover-notification-outbox', { minutes: 15 }, internal.sysNotify.recover, {});
crons.interval('purge-delivery-observations', { hours: 1 }, internal.dlvTelemetry.purge, {});
// Retention continues when optional field collection is disabled.
crons.interval('purge-field-quality-observations', { hours: FIELD_PURGE_INTERVAL_HOURS }, internal.qualityTelemetry.purge, {});
crons.interval('expire-delivery-quotes', { hours: 1 }, internal.dlvQuoteLifecycle.expire, {});

// v2 tiers: recompute once a day at 00:15 America/Chicago (05:15 UTC CDT / 06:15 UTC CST).
// These hours mirror the approved tierPolicy (dailyLocal 00:15, tz America/Chicago); change both together.
crons.cron('tier-daily-chicago', '15 5,6 * * *', internal.prgTiers.dailyTick, {});

// v2 ledger: clear commission 30 days after payment, settle business-referral awards, and run
// payouts (the handlers do nothing unless PAYOUT_EXECUTION_ENABLED is the only payout route).
crons.interval('clear-commissions-v2', { hours: 1 }, internal.ldgCommissions.clearDue, {});
crons.interval('settle-credit-awards-v2', { hours: 1 }, internal.ldgCredits.awardDue, {});
// Runs at 09:00 America/Chicago (14:00 UTC CDT / 15:00 UTC CST); handler checks local day and window.
// These hours mirror the approved payoutSchedule (localTime 09:00, tz America/Chicago); change both together.
crons.cron('payout-run-chicago', '0 14,15 * * *', internal.ldgPayoutActions.tick, {});
crons.interval('reconcile-uncertain-payouts', { hours: 1 }, internal.ldgPayoutActions.reconcileUncertain, {});

// v2 monitoring: alerts for backlog, duplicate money events, payout exceptions and missed jobs.
crons.interval('v2-alerts', { minutes: 30 }, internal.sysAlerts.check, {});
crons.interval('house-inventory-warnings', { minutes: 30 }, internal.houseRolloutInventory.check, {});
// Published-variant checks (Zuo 24h stock expiry, negative contribution) run as a 4h paged sweep
// so every published product is checked without scheduling continuations every 30 minutes.
crons.interval('v2-variant-alerts', { hours: 4 }, internal.sysAlerts.sweepVariantAlerts, {});

// v2 cutover: once v2 payouts are the active route, legacy commissions are mirrored into the v2 ledger.
crons.interval('sync-legacy-ledger', { hours: 1 }, internal.v2Migrations.syncLegacyLedgerPage, {});

// Persist signups first; immediate dispatch runs via scheduler on insert, and this cron recovers retries.
crons.interval('sync-klaviyo-waitlist', { minutes: 10 }, internal.klaviyoWaitlist.dispatch, {});
crons.interval('reconcile-klaviyo-consent', { hours: 1 }, internal.klaviyoWaitlistWorker.reconcileConsent, { cursor: null });

// House of Louie Mae: partner commissions on paid retail projects, clearing and referral credit.
crons.interval('reconcile-house-partners', { hours: 1 }, internal.holmPartners.reconcile, {});
// Partner tiers from 12-month sales: up nightly, down at most one tier a quarter. 07:17 UTC is
// just after midnight in California.
crons.cron('update-partner-tiers', '17 7 * * *', internal.holmPartners.updateTiers, {});
// Store credit held for checkouts and quotes that ended without payment goes back to the balance.
crons.interval('settle-store-credit-holds', { hours: 1 }, internal.holmCredit.settleStaleHolds, {});
// Partner payouts through Stripe Connect on the 15th (does nothing until PARTNER_PAYOUTS_ENABLED is on).
crons.monthly('partner-payouts', { day: 15, hourUTC: 17, minuteUTC: 11 }, internal.holmConnect.runMonthlyPayouts, {});
// Studio room photos proven unused (30+ days old, a later collage save without them) are removed; one user per transaction.
crons.cron('sweep-studio-uploads', '41 9 * * *', internal.holmStudioUploads.sweep, {});

// Sync CJ tracking information every 4 hours
// This checks orders with CJ status "confirmed" or "processing" for tracking updates
crons.interval(
    "sync-cj-tracking",
    { hours: 4 },
    internal.cjDropshipping.syncAllTracking,
    {}
);

// Backfill legacy pending products into the durable sourcing queue in bounded pages.
if (cjWorkersEnabled) crons.interval(
    "backfill-cj-sourcing-jobs",
    { hours: 1 },
    internal.cjSourcingJobs.backfillLegacyPendingJobs,
    { limit: 25 }
);

// Lease and schedule a bounded set of due sourcing jobs. Provider I/O runs in
// independent actions so one slow product cannot time out or starve the queue.
if (cjWorkersEnabled) crons.interval(
    "dispatch-cj-sourcing-jobs",
    { minutes: 1 },
    internal.cjSourcingJobs.dispatchDueJobs,
    {}
);

// Recover webhook claims abandoned by an action timeout or platform restart.
crons.interval(
    "recover-stale-cj-webhooks",
    { hours: 1 },
    internal.cjHelpers.recoverStaleWebhookProcessing,
    { limit: 20 }
);

// Refresh CJ inventory in small batches so free/low-tier CJ API limits are respected.
if (cjWorkersEnabled) crons.interval(
    "sync-cj-inventory",
    { minutes: 30 },
    internal.cjDropshipping.refreshProductInventory,
    { limit: 25, source: "cron" }
);

// Check each approved product about daily, in bounded batches with shared CJ throttling.
if (monitoringEnabled) crons.interval('monitor-cj-pricing', { minutes: 15 }, internal.cjPricingReview.dispatchMonitor, {});
crons.interval('delivery-request-retention', { hours: 1 }, internal.dlvPerimeter.purge, {});
crons.interval('data-lifecycle-cleanup', { hours: 6 }, internal.dataLifecycle.cleanupExpiredScheduled, {});
crons.daily('house-spec-backfill', { hourUTC: 9, minuteUTC: 15 }, internal.specSheets.sweep, { cursor: null });
export default crons;
