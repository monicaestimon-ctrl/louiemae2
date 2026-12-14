import { expiredWebhookRows } from './webhookExpiryMaintenance';
import { catalogPageOptions } from '../lib/catalogPagination';
import { v } from "convex/values";
import { internalMutation, mutation, query } from "./functions";
import { requireCjAdminIdentity } from "./cjAdminAccess";

import type { MutationCtx, QueryCtx } from './_generated/server';
import { internal } from './_generated/api';
import type { Doc } from './_generated/dataModel';
import { backfillRetailListingCollectionsPage, RETAIL_COLLECTION_BACKFILL_PAGE_SIZE } from './retailLaunch';

// Expiration alone does not make an unsaved review disposable. Use the same
// eligibility checks for previews and execution, within the current transaction.
async function disposableImportPayloads(ctx: Pick<QueryCtx, 'db'>, payloads: Doc<'batchImportPayloads'>[]) {
    const eligible: Doc<'batchImportPayloads'>[] = [];
    for (const payload of payloads) {
        const item = await ctx.db.get(payload.itemId);
        const job = await ctx.db.get(payload.jobId);
        if (item && job && item.jobId === job._id &&
            (item.status === 'imported' || item.status === 'skipped')) eligible.push(payload);
    }
    return eligible;
}

/**
 * Clear expired model diagnostics while keeping sourceSnapshot, normalizedFacts and
 * finalDescription. Expiry becomes 0 so a compacted row leaves the expired range and
 * cannot block later batches (rows compacted before this fix are released too).
 */
async function compactAudit(ctx: Pick<MutationCtx, 'db'>, audit: Doc<'descriptionAudits'>, now: number) {
    await ctx.db.patch(audit._id, audit.compactedAt
        ? { debugExpiresAt: 0 }
        : { generatedDraft: undefined, rawModelResponse: undefined, compactedAt: now, debugExpiresAt: 0 });
}

async function disposableImportJobs(ctx: Pick<QueryCtx, 'db'>, jobs: Doc<'batchImportJobs'>[]) {
    const eligible: Doc<'batchImportJobs'>[] = [];
    for (const job of jobs) {
        if (job.status !== 'completed' && job.status !== 'cancelled') continue;
        let unfinished = false;
        for (const status of ['pending', 'fetching', 'ready', 'error'] as const) {
            if (await ctx.db.query('batchImportItems').withIndex('by_job_status', q => q.eq('jobId', job._id).eq('status', status)).first()) {
                unfinished = true;
                break;
            }
        }
        if (!unfinished) eligible.push(job);
    }
    return eligible;
}

const clampLimit = (value: number | undefined, max = 50) =>
    Math.min(Math.max(value ?? 25, 1), max);

// Failed/retryable/processing records may still need their replay payload.
const isTerminalWebhook = (status: string | undefined) =>
    status === undefined || status === "processed";

const cleanupCutoff = (requested: number | undefined) => {
    if (requested !== undefined && !Number.isFinite(requested)) throw new Error('Invalid cleanup time');
    return Math.min(requested ?? Date.now(), Date.now());
};

const retentionKindValidator = v.union(
    v.literal("batchJobs"),
    v.literal("batchItems"),
    v.literal("descriptionAudits"),
    v.literal("webhookLogs"),
);

/** Add retention metadata to legacy rows without deleting or compacting them. */
export const backfillRetentionMetadata = mutation({
    args: { kind: retentionKindValidator, dryRun: v.boolean(), limit: v.optional(v.number()), cursor: v.optional(v.union(v.string(), v.null())) },
    handler: async (ctx, args) => {
        await requireCjAdminIdentity(ctx);
        const limit = clampLimit(args.limit, 100);
        const dayMs = 24 * 60 * 60 * 1000;
        let rows: any[] = [];
        if (args.kind === "batchJobs") {
            rows = await ctx.db.query("batchImportJobs").withIndex("by_expiry", q => q.eq("expiresAt", undefined)).take(limit);
            if (!args.dryRun) for (const row of rows) await ctx.db.patch(row._id, { expiresAt: row.updatedAt + 30 * dayMs });
        } else if (args.kind === "batchItems") {
            rows = await ctx.db.query("batchImportItems").withIndex("by_expiry", q => q.eq("expiresAt", undefined)).take(limit);
            if (!args.dryRun) for (const row of rows) await ctx.db.patch(row._id, { expiresAt: row.updatedAt + 30 * dayMs });
        } else if (args.kind === "descriptionAudits") {
            rows = await ctx.db.query("descriptionAudits").withIndex("by_debug_expiry", q => q.eq("debugExpiresAt", undefined)).take(limit);
            if (!args.dryRun) for (const row of rows) await ctx.db.patch(row._id, { debugExpiresAt: row.createdAt + 30 * dayMs });
        } else {
            if (args.cursor === undefined) throw new Error('Webhook metadata backfill requires an explicit cursor; start with null and resume with the returned cursor.');
            const page = await ctx.db.query('cjWebhookLog').withIndex('by_creation_time')
                .paginate(catalogPageOptions({ cursor: args.cursor, numItems: limit }, 100, 2_000_000));
            rows = page.page.filter(row => row.expiresAt === undefined);
            if (!args.dryRun) for (const row of rows) {
                const processedAt = Date.parse(row.processedAt);
                await ctx.db.patch(row._id, { expiresAt: (Number.isFinite(processedAt) ? processedAt : row._creationTime) + 90 * dayMs });
            }
            return { kind: args.kind, dryRun: args.dryRun, candidates: rows.length, scanned: page.page.length,
                hasMore: !page.isDone, cursor: page.continueCursor, complete: page.isDone };
        }
        return { kind: args.kind, dryRun: args.dryRun, candidates: rows.length, hasMore: rows.length === limit };
    },
});

/** Read-only preview of records eligible for lifecycle cleanup. */
export const report = query({
    args: { now: v.optional(v.number()), limit: v.optional(v.number()) },
    handler: async (ctx, args) => {
        await requireCjAdminIdentity(ctx);
        const now = cleanupCutoff(args.now);
        const limit = clampLimit(args.limit);
        const [expiredPayloads, audits, webhookLogs, jobs, pollRuns, sourcingRuns, aiRequestUsage] = await Promise.all([
            ctx.db.query("batchImportPayloads").withIndex("by_expiry", q => q.gt("expiresAt", 0).lt("expiresAt", now)).take(limit),
            ctx.db.query("descriptionAudits").withIndex("by_debug_expiry", q => q.gt("debugExpiresAt", 0).lt("debugExpiresAt", now)).take(limit),
            expiredWebhookRows(ctx, now, limit),
            ctx.db.query("batchImportJobs").withIndex("by_expiry", q => q.gt("expiresAt", 0).lt("expiresAt", now)).take(limit),
            ctx.db.query("cjInventoryPollRuns").withIndex("by_expiry", q => q.gt("expiresAt", 0).lt("expiresAt", now)).take(limit),
            ctx.db.query("cjWorkerRuns").withIndex("by_expiry", q => q.gt("expiresAt", 0).lt("expiresAt", now)).take(limit),
            ctx.db.query("aiRequestUsage").withIndex("by_expiry", q => q.gt("expiresAt", 0).lt("expiresAt", now)).take(limit),
        ]);
        const payloads = await disposableImportPayloads(ctx, expiredPayloads);
        const terminalJobs = await disposableImportJobs(ctx, jobs);
        return {
            generatedAt: now,
            limit,
            candidates: {
                batchPayloads: payloads.length,
                descriptionAuditDebugPayloads: audits.filter(audit => !audit.compactedAt).length,
                terminalWebhookLogs: webhookLogs.filter(log => isTerminalWebhook(log.status)).length,
                unresolvedWebhookLogsExcluded: webhookLogs.filter(log => !isTerminalWebhook(log.status)).length,
                terminalBatchJobs: terminalJobs.length,
                inventoryPollRuns: pollRuns.length,
                sourcingWorkerRuns: sourcingRuns.length,
                aiRequestUsage: aiRequestUsage.length,
            },
            oldest: {
                batchPayloadExpiry: payloads[0]?.expiresAt,
                auditDebugExpiry: audits[0]?.debugExpiresAt,
                webhookExpiry: webhookLogs[0]?.expiresAt,
                batchJobExpiry: terminalJobs[0]?.expiresAt,
            },
            webhookPolicy: 'Compact successful payloads; retain all event identities and unresolved payloads.',
            webhookSamples: webhookLogs.map(log => ({
                id: log._id, status: log.status ?? 'processed',
                eligible: isTerminalWebhook(log.status),
                reason: isTerminalWebhook(log.status) ? 'successful_diagnostic_expired' : 'unresolved_preserved',
                approximatePayloadBytes: log.payload === undefined ? 0 : new globalThis.TextEncoder().encode(JSON.stringify(log.payload)).length,
            })),
        };
    },
});

/**
 * Bounded lifecycle worker. `dryRun` is mandatory and production cleanup must
 * be previewed with report/`dryRun: true` before an approved execution.
 */
export const cleanup = mutation({
    args: {
        dryRun: v.boolean(),
        now: v.optional(v.number()),
        limit: v.optional(v.number()),
    },
    handler: async (ctx, args) => {
        await requireCjAdminIdentity(ctx);
        const now = cleanupCutoff(args.now);
        const limit = clampLimit(args.limit);
        const [expiredPayloads, audits, webhookLogs, jobs, pollRuns, sourcingRuns, aiRequestUsage] = await Promise.all([
            ctx.db.query("batchImportPayloads").withIndex("by_expiry", q => q.gt("expiresAt", 0).lt("expiresAt", now)).take(limit),
            ctx.db.query("descriptionAudits").withIndex("by_debug_expiry", q => q.gt("debugExpiresAt", 0).lt("debugExpiresAt", now)).take(limit),
            expiredWebhookRows(ctx, now, limit),
            ctx.db.query("batchImportJobs").withIndex("by_expiry", q => q.gt("expiresAt", 0).lt("expiresAt", now)).take(Math.min(limit, 10)),
            ctx.db.query("cjInventoryPollRuns").withIndex("by_expiry", q => q.gt("expiresAt", 0).lt("expiresAt", now)).take(limit),
            ctx.db.query("cjWorkerRuns").withIndex("by_expiry", q => q.gt("expiresAt", 0).lt("expiresAt", now)).take(limit),
            ctx.db.query("aiRequestUsage").withIndex("by_expiry", q => q.gt("expiresAt", 0).lt("expiresAt", now)).take(limit),
        ]);
        const terminalLogs = webhookLogs.filter(log => isTerminalWebhook(log.status));
        const auditsToCompact = audits.filter(audit => !audit.compactedAt);
        const payloads = await disposableImportPayloads(ctx, expiredPayloads);
        const terminalJobs = await disposableImportJobs(ctx, jobs);
        let batchItems = 0;
        let batchJobsDeleted = 0;
        let batchJobsDeferred = 0;

        if (!args.dryRun) {
            for (const payload of payloads) await ctx.db.delete(payload._id);
            for (const audit of audits) await compactAudit(ctx, audit, now);
            for (const log of terminalLogs) await ctx.db.patch(log._id, {
                payload: undefined,
                // Zero means no diagnostic payload remains eligible. Preserve
                // the message ID indefinitely until a replay horizon is verified.
                expiresAt: 0,
            });
            for (const run of pollRuns) await ctx.db.delete(run._id);
            for (const run of sourcingRuns) await ctx.db.delete(run._id);
            for (const usage of aiRequestUsage) await ctx.db.delete(usage._id);
            for (const job of terminalJobs) {
                const items = await ctx.db.query("batchImportItems")
                    .withIndex("by_job", q => q.eq("jobId", job._id))
                    .take(200);
                for (const item of items) {
                    const payload = await ctx.db.query("batchImportPayloads")
                        .withIndex("by_item", q => q.eq("itemId", item._id))
                        .unique();
                    if (payload) await ctx.db.delete(payload._id);
                    await ctx.db.delete(item._id);
                    batchItems++;
                }
                // A legacy job may exceed today's 200-item create limit. Keep
                // the parent until a later bounded pass removes every child.
                const remainingItem = await ctx.db.query("batchImportItems")
                    .withIndex("by_job", q => q.eq("jobId", job._id))
                    .first();
                if (remainingItem) {
                    batchJobsDeferred++;
                } else {
                    await ctx.db.delete(job._id);
                    batchJobsDeleted++;
                }
            }
        } else {
            for (const job of terminalJobs) {
                batchItems += (await ctx.db.query("batchImportItems")
                    .withIndex("by_job", q => q.eq("jobId", job._id))
                    .take(200)).length;
            }
        }

        return {
            dryRun: args.dryRun,
            eligible: {
                batchPayloads: payloads.length,
                descriptionAuditDebugPayloads: auditsToCompact.length,
                terminalWebhookLogs: terminalLogs.length,
                unresolvedWebhookLogsExcluded: webhookLogs.length - terminalLogs.length,
                webhookIdentitiesDeleted: 0,
                terminalBatchJobs: terminalJobs.length,
                terminalBatchJobsDeleted: args.dryRun ? 0 : batchJobsDeleted,
                terminalBatchJobsDeferred: batchJobsDeferred,
                terminalBatchItems: batchItems,
                inventoryPollRuns: pollRuns.length,
                sourcingWorkerRuns: sourcingRuns.length,
                aiRequestUsage: aiRequestUsage.length,
            },
        };
    },
});

/** Hard cap on scheduled continuations per 6h cron run (1 initial + 10 continuations = up to 1,100 rows/table/6h). */
export const MAX_SCHEDULED_CLEANUP_CONTINUATIONS = 10;

// Kept optional in args for deploy-skew compatibility with any in-flight continuation;
// patched rows leave the collection===undefined range so no cursor is needed.
const retailBackfillCursorValidator = v.object({
    afterCreationTime: v.number(),
    skipIds: v.array(v.string()),
});

/**
 * Scheduled bounded lifecycle cleanup across ephemeral operational tables.
 * Deletes at most `limit` (default/max 100) expired rows per table per transaction,
 * compacting expired model diagnostics on descriptionAudits while preserving all
 * supplier source snapshots, unfinished batch reviews, and webhook records.
 * Also runs one bounded page of the idempotent retail listing collection backfill
 * (self-terminating once no unindexed published retail listings remain, including
 * non-storefront providers marked `'none'`, adding zero cron invocations).
 * When any table fills its batch (or held payloads / legacy listings remain),
 * schedules a bounded continuation up to MAX_SCHEDULED_CLEANUP_CONTINUATIONS per cron run so
 * sustained backlogs (e.g. up to 1,440/day aiRequestUsage rows) drain reliably.
 */
export const cleanupExpiredScheduled = internalMutation({
    args: {
        now: v.optional(v.number()),
        limit: v.optional(v.number()),
        payloadCursor: v.optional(v.string()),
        payloadDone: v.optional(v.boolean()),
        retailBackfillCursor: v.optional(retailBackfillCursorValidator),
        retailBackfillDone: v.optional(v.boolean()),
        continuationsRemaining: v.optional(v.number()),
    },
    handler: async (ctx, args) => {
        const now = cleanupCutoff(args.now);
        const limit = clampLimit(args.limit ?? 100, 100);
        const [workerRuns, pollRuns, aiRequestUsage, payloadPage, audits] = await Promise.all([
            ctx.db.query("cjWorkerRuns").withIndex("by_expiry", q => q.gt("expiresAt", 0).lt("expiresAt", now)).take(limit),
            ctx.db.query("cjInventoryPollRuns").withIndex("by_expiry", q => q.gt("expiresAt", 0).lt("expiresAt", now)).take(limit),
            ctx.db.query("aiRequestUsage").withIndex("by_expiry", q => q.gt("expiresAt", 0).lt("expiresAt", now)).take(limit),
            // Payloads held by an unfinished review stay in the expired range; page past them once per run.
            args.payloadDone
                ? Promise.resolve({ page: [] as Doc<"batchImportPayloads">[], isDone: true, continueCursor: "" })
                : ctx.db.query("batchImportPayloads").withIndex("by_expiry", q => q.gt("expiresAt", 0).lt("expiresAt", now)).paginate({ cursor: args.payloadCursor ?? null, numItems: limit }),
            ctx.db.query("descriptionAudits").withIndex("by_debug_expiry", q => q.gt("debugExpiresAt", 0).lt("debugExpiresAt", now)).take(limit),
        ]);

        const payloads = await disposableImportPayloads(ctx, payloadPage.page);
        const auditsToCompact = audits.filter(audit => !audit.compactedAt);

        for (const run of workerRuns) await ctx.db.delete(run._id);
        for (const run of pollRuns) await ctx.db.delete(run._id);
        for (const usage of aiRequestUsage) await ctx.db.delete(usage._id);
        for (const payload of payloads) await ctx.db.delete(payload._id);
        for (const audit of audits) await compactAudit(ctx, audit, now);

        const retailBackfill = args.retailBackfillDone
            ? { isDone: true }
            : await backfillRetailListingCollectionsPage(ctx, {
                  limit: RETAIL_COLLECTION_BACKFILL_PAGE_SIZE,
              });

        const remainingContinuations = Math.min(
            Math.max(Math.floor(args.continuationsRemaining ?? MAX_SCHEDULED_CLEANUP_CONTINUATIONS), 0),
            MAX_SCHEDULED_CLEANUP_CONTINUATIONS
        );
        const hasMore =
            workerRuns.length === limit ||
            pollRuns.length === limit ||
            aiRequestUsage.length === limit ||
            audits.length === limit ||
            !payloadPage.isDone ||
            !retailBackfill.isDone;
        if (hasMore && remainingContinuations > 0) {
            await ctx.scheduler.runAfter(0, internal.dataLifecycle.cleanupExpiredScheduled, {
                now,
                limit,
                ...(payloadPage.isDone ? { payloadDone: true } : { payloadCursor: payloadPage.continueCursor }),
                ...(retailBackfill.isDone ? { retailBackfillDone: true } : {}),
                continuationsRemaining: remainingContinuations - 1,
            });
        }

        return {
            deleted: {
                cjWorkerRuns: workerRuns.length,
                cjInventoryPollRuns: pollRuns.length,
                aiRequestUsage: aiRequestUsage.length,
                batchImportPayloads: payloads.length,
            },
            compacted: {
                descriptionAudits: auditsToCompact.length,
            },
        };
    },
});
