import { v } from "convex/values";
import { paginationOptsValidator } from 'convex/server';
import { internal } from "./_generated/api";
import { internalMutation as maintainedMutation } from './functions';
import {
    internalMutation,
    internalQuery,
    query,
    type MutationCtx,
    type QueryCtx,
} from "./_generated/server";
import { readySourcingCounts, SOURCING_STATES } from './sourcingCountsMaintenance';
import { webhookSummariesReady } from './webhookSummaryMaintenance';
import { readyProductMigrationCounts } from './productHealthMaintenance';
import { catalogIsReady, requireCatalogReady } from './catalogReadiness';
import { catalogPageOptions } from '../lib/catalogPagination';
import { CATALOG_VERSION, type publicCatalogProduct, type adminCatalogProduct } from '../lib/catalogProjection';
import type { Doc, Id } from "./_generated/dataModel";
import { buildCjSourcingPayload, hashCjSourcingPayload } from "../lib/cjSourcing";
import {
    CJ_DAILY_SOURCE_TARGET,
    CJ_MAX_TRANSIENT_FAILURES,
    getCjDailySourceCapacity,
    getCjQuotaDayStart,
    getCjQuotaResetAt,
    getLegacyCjInitialJobState,
    hasCjProcessingDeadlineExpired,
    shouldDeadLetterCjWork,
} from "../lib/cjSourcingPolicy";
import { requireCjAdminIdentity } from "./cjAdminAccess";

const DISPATCH_BATCH_SIZE = 20;
const MAX_READ_JOBS_PER_DISPATCH = 10;
const JOB_LEASE_MS = 5 * 60 * 1000;
const REQUEST_INTERVAL_MS = 1_100;
const WORKER_RUN_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const CIRCUIT_FAILURE_THRESHOLD = 5;
const CIRCUIT_OPEN_MS = 5 * 60 * 1000;
const CIRCUIT_PROBE_LEASE_MS = 60_000;
const MAX_ADMISSION_QUEUE_MS = 30_000;

type JobState = Doc<"cjSourcingJobs">["state"];
type JobSource = "import" | "migration";
type WorkKind = "submit" | "poll" | "catalog";

const projectionForState = (state: JobState) => {
    if (state === "fulfillment_ready") {
        return { legacyStatus: "approved" as const, readiness: "ready" as const, reasons: [] as string[] };
    }
    if (state === "sourced" || state === "mapping_required") {
        return {
            legacyStatus: "approved" as const,
            readiness: "mapping_required" as const,
            reasons: ["CJ_VARIANT_MAPPING_INCOMPLETE"],
        };
    }
    if (state === "rejected" || state === "dead_letter" || state === "canceled") {
        return {
            legacyStatus: "rejected" as const,
            readiness: "blocked" as const,
            reasons: [state === "dead_letter" ? "CJ_DEAD_LETTER" : `CJ_${state.toUpperCase()}`],
        };
    }
    return {
        legacyStatus: "pending" as const,
        readiness: "not_ready" as const,
        reasons: state === "needs_input" ? ["CJ_SOURCE_INPUT_INVALID"] : [`CJ_${state.toUpperCase()}`],
    };
};

const projectJobToProduct = async (
    ctx: MutationCtx,
    job: Pick<Doc<"cjSourcingJobs">, "_id" | "state" | "currentSourcingId" | "cjProductId" | "lastErrorMessage">,
    productId: Id<"products">,
) => {
    if (!await ctx.db.get(productId)) return;
    const projection = projectionForState(job.state);
    await ctx.db.patch(productId, {
        cjSourcingJobId: job._id,
        cjSourcingState: job.state,
        cjFulfillmentReadiness: projection.readiness,
        cjReadinessReasons: projection.reasons,
        cjProjectionUpdatedAt: Date.now(),
        cjSourcingStatus: projection.legacyStatus,
        ...(job.currentSourcingId ? { cjSourcingId: job.currentSourcingId } : {}),
        ...(job.cjProductId ? { cjProductId: job.cjProductId } : {}),
        cjSourcingError: job.lastErrorMessage,
    });
};

const ensureJobRecord = async (
    ctx: MutationCtx,
    productId: Id<"products">,
    source: JobSource,
) => {
    const existing = await ctx.db
        .query("cjSourcingJobs")
        .withIndex("by_product_id", (q) => q.eq("productId", productId))
        .unique();
    if (existing) return existing._id;

    const product = await ctx.db.get(productId);
    if (!product || product.cjSourcingStatus === "none") return null;

    const now = Date.now();
    const generation = 1;
    const payloadResult = buildCjSourcingPayload({
        productName: product.name,
        productImage: product.images?.[0],
        productUrl: product.sourceUrl ?? "",
        remark: product.description,
        price: undefined, // Retail price is not a supplier purchase target.
        thirdProductId: `lm:${productId}:g${generation}`,
    });
    const sourceSnapshot = {
        productName: product.name.trim(),
        productImage: product.images?.[0]?.trim() || undefined,
        productUrl: product.sourceUrl?.trim() ?? "",
        remark: product.description?.trim().slice(0, 200) || undefined,
        price: undefined,
    };
    const state: JobState = getLegacyCjInitialJobState({
        status: product.cjSourcingStatus,
        sourcingId: product.cjSourcingId,
        cjProductId: product.cjProductId,
        payloadValid: !("code" in payloadResult),
    });
    const sourceSnapshotHash = "code" in payloadResult
        ? `invalid:${payloadResult.code}`
        : await hashCjSourcingPayload(payloadResult.payload);
    const parsedSubmittedAt = product.cjSubmittedAt ? Date.parse(product.cjSubmittedAt) : Number.NaN;

    const jobId = await ctx.db.insert("cjSourcingJobs", {
        productId,
        state,
        generation,
        currentSourcingId: product.cjSourcingId,
        cjProductId: product.cjProductId,
        sourceSnapshot,
        sourceSnapshotHash,
        attemptCount: 0,
        transientFailureCount: 0,
        nextAttemptAt: ["queued", "submitted", "awaiting_catalog"].includes(state) ? now : undefined,
        submittedAt: Number.isFinite(parsedSubmittedAt) ? parsedSubmittedAt : undefined,
        rejectedAt: state === "rejected" ? now : undefined,
        lastErrorCode: state === "reconciliation_required"
            ? "LEGACY_APPROVAL_UNCORRELATED"
            : "code" in payloadResult && state === "needs_input" ? payloadResult.code : undefined,
        lastErrorMessage: state === "reconciliation_required"
            ? "Legacy CJ approval has no product or sourcing ID and must be reconciled."
            : "code" in payloadResult && state === "needs_input" ? payloadResult.message : undefined,
        manualReviewReason: state === "reconciliation_required"
            ? "Confirm the CJ product or sourcing ticket before retrying."
            : "code" in payloadResult && state === "needs_input" ? payloadResult.message : undefined,
        createdAt: now,
        updatedAt: now,
        version: 1,
    });
    const job = await ctx.db.get(jobId);
    if (job) await projectJobToProduct(ctx, job, productId);

    if (["queued", "submitted", "awaiting_catalog"].includes(state)) {
        await ctx.scheduler.runAfter(0, internal.cjSourcingJobs.dispatchDueJobs, {});
    }
    console.log(`CJ sourcing job created: productId=${productId} jobId=${jobId} state=${state} source=${source}`);
    return jobId;
};

export const ensureJobForProduct = maintainedMutation({
    args: {
        productId: v.id("products"),
        source: v.union(v.literal("import"), v.literal("migration")),
    },
    handler: async (ctx, args) => ensureJobRecord(ctx, args.productId, args.source),
});

export const requestAdminReconciliation = maintainedMutation({
    args: {
        productId: v.id("products"),
        reason: v.string(),
    },
    handler: async (ctx, args) => {
        const jobId = await ensureJobRecord(ctx, args.productId, "migration");
        if (!jobId) return { ok: false, code: "NO_CJ_JOB", message: "Product does not require CJ sourcing." };
        const job = await ctx.db.get(jobId);
        const product = await ctx.db.get(args.productId);
        if (!job || !product) return { ok: false, code: "NOT_FOUND", message: "CJ sourcing job was not found." };
        const now = Date.now();

        if (job.state === "fulfillment_ready") {
            return { ok: true, code: "ALREADY_READY", message: "This product is already verified and fulfillment-ready." };
        }

        if ((job.state === "sourced" || job.state === "mapping_required") && job.cjProductId) {
            await ctx.db.patch(job._id, {
                state: "awaiting_catalog",
                nextAttemptAt: now,
                leaseToken: undefined,
                leaseExpiresAt: undefined,
                manualReviewReason: args.reason.slice(0, 500),
                updatedAt: now,
                version: job.version + 1,
            });
            await ctx.scheduler.runAfter(0, internal.cjSourcingJobs.dispatchDueJobs, {});
            return { ok: true, code: "CATALOG_VERIFICATION_QUEUED", message: "CJ catalog verification was queued." };
        }

        if (job.currentSourcingId) {
            await ctx.db.patch(job._id, {
                state: "submitted",
                nextAttemptAt: now,
                leaseToken: undefined,
                leaseExpiresAt: undefined,
                manualReviewReason: args.reason.slice(0, 500),
                updatedAt: now,
                version: job.version + 1,
            });
            await ctx.scheduler.runAfter(0, internal.cjSourcingJobs.dispatchDueJobs, {});
            return { ok: true, code: "RECONCILIATION_QUEUED", message: "Existing CJ ticket queued for a safe status check." };
        }

        const activeAttempt = job.activeAttemptId ? await ctx.db.get(job.activeAttemptId) : null;
        if (activeAttempt?.state === "sending" || activeAttempt?.state === "ambiguous" || job.state === "reconciliation_required") {
            return {
                ok: false,
                code: "AMBIGUOUS_SUBMISSION",
                message: "CJ may already have received this request. Reconcile it before creating another ticket.",
            };
        }

        const nextGeneration = job.state === "rejected" || job.state === "dead_letter"
            ? job.generation + 1
            : job.generation;
        const payloadResult = buildCjSourcingPayload({
            productName: product.name,
            productImage: product.images?.[0],
            productUrl: product.sourceUrl ?? "",
            remark: product.description,
            price: undefined,
            thirdProductId: `lm:${product._id}:g${nextGeneration}`,
        });
        if ("code" in payloadResult) {
            await ctx.db.patch(job._id, {
                state: "needs_input",
                nextAttemptAt: undefined,
                lastErrorCode: payloadResult.code,
                lastErrorMessage: payloadResult.message,
                manualReviewReason: payloadResult.message,
                updatedAt: now,
                version: job.version + 1,
            });
            return { ok: false, code: payloadResult.code, message: payloadResult.message };
        }

        if (activeAttempt && nextGeneration !== job.generation && activeAttempt.state !== "completed") {
            await ctx.db.patch(activeAttempt._id, { state: "superseded", updatedAt: now });
        }
        await ctx.db.patch(job._id, {
            state: "queued",
            generation: nextGeneration,
            activeAttemptId: nextGeneration === job.generation ? job.activeAttemptId : undefined,
            sourceSnapshot: {
                productName: payloadResult.payload.productName,
                productImage: payloadResult.payload.productImage,
                productUrl: payloadResult.payload.productUrl,
                remark: payloadResult.payload.remark,
                price: undefined,
            },
            sourceSnapshotHash: await hashCjSourcingPayload(payloadResult.payload),
            nextAttemptAt: now,
            rejectedAt: nextGeneration === job.generation ? job.rejectedAt : undefined,
            lastErrorCode: undefined,
            lastErrorMessage: undefined,
            manualReviewReason: args.reason.slice(0, 500),
            updatedAt: now,
            version: job.version + 1,
        });
        await ctx.scheduler.runAfter(0, internal.cjSourcingJobs.dispatchDueJobs, {});
        return { ok: true, code: "QUEUED", message: "CJ sourcing work was queued safely." };
    },
});

export const backfillLegacyPendingJobs = maintainedMutation({
    args: { limit: v.optional(v.number()) },
    handler: async (ctx, args) => {
        const limit = Math.min(Math.max(args.limit ?? 25, 1), 50);
        const products = [];
        for (const status of ["pending", "approved", "rejected"] as const) {
            if (products.length >= limit) break;
            const rows = await ctx.db
                .query("products")
                .withIndex("by_cj_sourcing_status_job", (q) =>
                    q.eq("cjSourcingStatus", status).eq("cjSourcingJobId", undefined))
                .take(limit - products.length);
            products.push(...rows);
        }
        let created = 0;
        for (const product of products) {
            if (await ensureJobRecord(ctx, product._id, "migration")) created++;
        }
        return { scanned: products.length, created };
    },
});

export const reserveApiRequestSlot = internalMutation({
    args: { operation: v.string() },
    handler: async (ctx, args) => {
        const now = Date.now();
        const existing = await ctx.db
            .query("cjApiControl")
            .withIndex("by_key", (q) => q.eq("key", "primary"))
            .unique();
        if (existing?.circuitState === "open") {
            const retryAt = (existing.circuitOpenedAt ?? now) + CIRCUIT_OPEN_MS;
            if (retryAt > now) return { admitted: false, retryAt, operation: args.operation };
            const reservedAt = Math.max(now, existing.nextRequestSlotAt);
            await ctx.db.patch(existing._id, {
                circuitState: "half_open",
                circuitOpenedAt: now,
                nextRequestSlotAt: reservedAt + REQUEST_INTERVAL_MS,
                updatedAt: now,
            });
            return { admitted: true, reservedAt, operation: args.operation };
        }
        if (existing?.circuitState === "half_open") {
            if ((existing.circuitOpenedAt ?? now) + CIRCUIT_PROBE_LEASE_MS <= now) {
                const reservedAt = Math.max(now, existing.nextRequestSlotAt);
                await ctx.db.patch(existing._id, {
                    circuitOpenedAt: now,
                    nextRequestSlotAt: reservedAt + REQUEST_INTERVAL_MS,
                    updatedAt: now,
                });
                return { admitted: true, reservedAt, operation: args.operation };
            }
            return { admitted: false, retryAt: now + 30_000, operation: args.operation };
        }
        const reservedAt = Math.max(now, existing?.nextRequestSlotAt ?? now);
        if (reservedAt - now > MAX_ADMISSION_QUEUE_MS) {
            return { admitted: false, retryAt: reservedAt, operation: args.operation };
        }
        const nextRequestSlotAt = reservedAt + REQUEST_INTERVAL_MS;
        if (existing) {
            await ctx.db.patch(existing._id, { nextRequestSlotAt, updatedAt: now });
        } else {
            await ctx.db.insert("cjApiControl", {
                key: "primary",
                nextRequestSlotAt,
                circuitState: "closed",
                consecutiveFailures: 0,
                updatedAt: now,
            });
        }
        return { admitted: true, reservedAt, operation: args.operation };
    },
});

export const recordApiOutcome = internalMutation({
    args: {
        success: v.boolean(),
        code: v.optional(v.string()),
    },
    handler: async (ctx, args) => {
        const now = Date.now();
        const existing = await ctx.db
            .query("cjApiControl")
            .withIndex("by_key", (q) => q.eq("key", "primary"))
            .unique();
        if (!existing) return;
        if (args.success) {
            await ctx.db.patch(existing._id, {
                circuitState: "closed",
                circuitOpenedAt: undefined,
                consecutiveFailures: 0,
                updatedAt: now,
            });
            return;
        }
        const consecutiveFailures = existing.consecutiveFailures + 1;
        const open = existing.circuitState === "half_open" || consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD;
        await ctx.db.patch(existing._id, {
            circuitState: open ? "open" : existing.circuitState,
            circuitOpenedAt: open ? now : existing.circuitOpenedAt,
            consecutiveFailures,
            updatedAt: now,
        });
        if (open) console.error(`CJ API circuit opened after ${consecutiveFailures} failures (${args.code ?? "unknown"}).`);
    },
});

export const blockSourceQuota = internalMutation({
    args: {
        reason: v.string(),
        blockedUntil: v.number(),
    },
    handler: async (ctx, args) => {
        const now = Date.now();
        const existing = await ctx.db
            .query("cjApiControl")
            .withIndex("by_key", (q) => q.eq("key", "primary"))
            .unique();
        if (existing) {
            await ctx.db.patch(existing._id, {
                sourceQuotaBlockedUntil: Math.max(existing.sourceQuotaBlockedUntil ?? 0, args.blockedUntil),
                sourceQuotaReason: args.reason.slice(0, 500),
                updatedAt: now,
            });
        } else {
            await ctx.db.insert("cjApiControl", {
                key: "primary",
                nextRequestSlotAt: now,
                sourceQuotaBlockedUntil: args.blockedUntil,
                sourceQuotaReason: args.reason.slice(0, 500),
                circuitState: "closed",
                consecutiveFailures: 0,
                updatedAt: now,
            });
        }
    },
});

export const acquireTokenRefreshLease = internalMutation({
    args: { leaseToken: v.string(), ttlMs: v.number() },
    handler: async (ctx, args) => {
        const now = Date.now();
        const existing = await ctx.db
            .query("cjApiControl")
            .withIndex("by_key", (q) => q.eq("key", "primary"))
            .unique();
        if (existing?.tokenRefreshLeaseToken && (existing.tokenRefreshLeaseExpiresAt ?? 0) > now) {
            return { acquired: false, expiresAt: existing.tokenRefreshLeaseExpiresAt };
        }
        const expiresAt = now + Math.min(Math.max(args.ttlMs, 5_000), 60_000);
        if (existing) {
            await ctx.db.patch(existing._id, {
                tokenRefreshLeaseToken: args.leaseToken,
                tokenRefreshLeaseExpiresAt: expiresAt,
                updatedAt: now,
            });
        } else {
            await ctx.db.insert("cjApiControl", {
                key: "primary",
                nextRequestSlotAt: now,
                circuitState: "closed",
                consecutiveFailures: 0,
                tokenRefreshLeaseToken: args.leaseToken,
                tokenRefreshLeaseExpiresAt: expiresAt,
                updatedAt: now,
            });
        }
        return { acquired: true, expiresAt };
    },
});

export const releaseTokenRefreshLease = internalMutation({
    args: { leaseToken: v.string() },
    handler: async (ctx, args) => {
        const existing = await ctx.db
            .query("cjApiControl")
            .withIndex("by_key", (q) => q.eq("key", "primary"))
            .unique();
        if (!existing || existing.tokenRefreshLeaseToken !== args.leaseToken) return false;
        await ctx.db.patch(existing._id, {
            tokenRefreshLeaseToken: undefined,
            tokenRefreshLeaseExpiresAt: undefined,
            updatedAt: Date.now(),
        });
        return true;
    },
});

const createPreparedAttempt = async (
    ctx: MutationCtx,
    job: Doc<"cjSourcingJobs">,
) => {
    const existing = await ctx.db
        .query("cjSourcingAttempts")
        .withIndex("by_job_generation", (q) => q.eq("jobId", job._id).eq("generation", job.generation))
        .unique();
    if (existing) return existing;

    const thirdProductId = `lm:${job.productId}:g${job.generation}`;
    const payloadResult = buildCjSourcingPayload({
        ...job.sourceSnapshot,
        price: undefined,
        thirdProductId,
    });
    if ("code" in payloadResult) return null;
    const now = Date.now();
    const attemptId = await ctx.db.insert("cjSourcingAttempts", {
        jobId: job._id,
        productId: job.productId,
        generation: job.generation,
        attemptKey: `${job._id}:g${job.generation}`,
        thirdProductId,
        state: "prepared",
        payloadHash: await hashCjSourcingPayload(payloadResult.payload),
        payloadSnapshot: payloadResult.payload,
        createdBy: job.attemptCount === 0 ? "migration" : "cron",
        createdAt: now,
        updatedAt: now,
    });
    return await ctx.db.get(attemptId);
};

export const dispatchDueJobs = maintainedMutation({
    args: {},
    handler: async (ctx) => {
        const now = Date.now();

        // Check for expired leases and due work before recording a cjWorkerRuns row so
        // idle cron ticks perform zero database writes.
        const expiredSubmitting = await ctx.db
            .query("cjSourcingJobs")
            .withIndex("by_state_lease_expiry", (q) => q.eq("state", "submitting").gt("leaseExpiresAt", 0).lte("leaseExpiresAt", now))
            .take(10);
        const expiredReadJobs: Doc<"cjSourcingJobs">[] = [];
        for (const state of ["submitted", "processing", "awaiting_catalog", "retry_wait"] as const) {
            const rows = await ctx.db
                .query("cjSourcingJobs")
                .withIndex("by_state_lease_expiry", (q) => q.eq("state", state).gt("leaseExpiresAt", 0).lte("leaseExpiresAt", now))
                .take(10);
            for (const job of rows) {
                if (job.leaseToken) expiredReadJobs.push(job);
            }
        }
        if (expiredSubmitting.length === 0 && expiredReadJobs.length === 0) {
            let hasDueJob = false;
            for (const state of ["submitted", "processing", "awaiting_catalog", "retry_wait", "queued"] as const) {
                const dueJob = await ctx.db
                    .query("cjSourcingJobs")
                    .withIndex("by_state_next_attempt", (q) => q.eq("state", state).gt("nextAttemptAt", 0).lte("nextAttemptAt", now))
                    .first();
                if (dueJob) {
                    hasDueJob = true;
                    break;
                }
            }
            if (!hasDueJob) {
                return {
                    runId: null,
                    claimed: 0,
                    recovered: 0,
                    dailySourceTarget: CJ_DAILY_SOURCE_TARGET,
                    acceptedToday: 0,
                    activeSubmissions: 0,
                    dailySourceCapacity: CJ_DAILY_SOURCE_TARGET,
                };
            }
        }

        const runId = `dispatch:${now}`;
        const runRecordId = await ctx.db.insert("cjWorkerRuns", {
            runId,
            type: "dispatch",
            startedAt: now,
            status: "running",
            claimed: 0,
            processed: 0,
            succeeded: 0,
            deferred: 0,
            failed: 0,
            deadLettered: 0,
            expiresAt: now + WORKER_RUN_RETENTION_MS,
        });
        const apiControl = await ctx.db
            .query("cjApiControl")
            .withIndex("by_key", (q) => q.eq("key", "primary"))
            .unique();
        // Provider quota errors used to pause submissions for a drifting 24-hour
        // window. Bound legacy blocks to the next UTC reset so yesterday's lower
        // plan cannot suppress a newly available daily allowance indefinitely.
        const sourceQuotaBlockedUntil = (apiControl?.sourceQuotaBlockedUntil ?? 0) > now
            ? Math.min(apiControl!.sourceQuotaBlockedUntil!, getCjQuotaResetAt(now))
            : undefined;

        for (const job of expiredSubmitting) {
            const attempt = job.activeAttemptId ? await ctx.db.get(job.activeAttemptId) : null;
            const ambiguous = attempt?.state === "sending";
            await ctx.db.patch(job._id, {
                state: ambiguous ? "reconciliation_required" : "queued",
                nextAttemptAt: ambiguous ? undefined : now,
                leaseToken: undefined,
                leaseExpiresAt: undefined,
                manualReviewReason: ambiguous
                    ? "Submission worker lost its lease after dispatch may have begun."
                    : undefined,
                lastErrorCode: ambiguous ? "REQUEST_AMBIGUOUS" : undefined,
                updatedAt: now,
                version: job.version + 1,
            });
        }
        let recoveredReadLeases = 0;
        for (const job of expiredReadJobs) {
            await ctx.db.patch(job._id, {
                nextAttemptAt: now,
                leaseToken: undefined,
                leaseExpiresAt: undefined,
                lastErrorCode: "WORKER_LEASE_EXPIRED",
                lastErrorMessage: "A read-only CJ worker lease expired and was safely rescheduled.",
                updatedAt: now,
                version: job.version + 1,
            });
            recoveredReadLeases++;
        }

        const acceptedToday = await ctx.db
            .query("cjSourcingAttempts")
            .withIndex("by_accepted_at", (q) => q.gte("acceptedAt", getCjQuotaDayStart(now)))
            .take(CJ_DAILY_SOURCE_TARGET);
        const activeSubmissions = await ctx.db
            .query("cjSourcingJobs")
            .withIndex("by_state_lease_expiry", (q) => q.eq("state", "submitting").gt("leaseExpiresAt", now))
            .take(CJ_DAILY_SOURCE_TARGET);
        const dailySourceCapacity = getCjDailySourceCapacity(
            acceptedToday.length,
            activeSubmissions.length,
        );

        // Keep polling existing CJ tickets while reserving at least half of each
        // dispatcher pass for new sourcing work. The previous shared batch could
        // let polling rows consume all 20 slots and starve newly imported products.
        const readDue: Doc<"cjSourcingJobs">[] = [];
        for (const state of ["submitted", "processing", "awaiting_catalog"] as const) {
            if (readDue.length >= MAX_READ_JOBS_PER_DISPATCH) break;
            const rows = await ctx.db
                .query("cjSourcingJobs")
                .withIndex("by_state_next_attempt", (q) => q.eq("state", state).gt("nextAttemptAt", 0).lte("nextAttemptAt", now))
                .take(MAX_READ_JOBS_PER_DISPATCH - readDue.length);
            readDue.push(...rows);
        }

        const retryDue = await ctx.db
            .query("cjSourcingJobs")
            .withIndex("by_state_next_attempt", (q) => q.eq("state", "retry_wait").gt("nextAttemptAt", 0).lte("nextAttemptAt", now))
            .take(DISPATCH_BATCH_SIZE);
        for (const job of retryDue) {
            if (readDue.length >= MAX_READ_JOBS_PER_DISPATCH) break;
            if (job.currentSourcingId) readDue.push(job);
        }

        const availableSourceDispatchSlots = DISPATCH_BATCH_SIZE - readDue.length;
        const quotaDeferred = Boolean(sourceQuotaBlockedUntil) || dailySourceCapacity === 0;
        const sourceCandidateLimit = quotaDeferred
            ? availableSourceDispatchSlots
            : Math.min(availableSourceDispatchSlots, dailySourceCapacity);
        const sourceDue = retryDue
            .filter((job) => !job.currentSourcingId)
            .slice(0, sourceCandidateLimit);
        if (sourceDue.length < sourceCandidateLimit) {
            const queued = await ctx.db
                .query("cjSourcingJobs")
                .withIndex("by_state_next_attempt", (q) => q.eq("state", "queued").gt("nextAttemptAt", 0).lte("nextAttemptAt", now))
                .take(sourceCandidateLimit - sourceDue.length);
            sourceDue.push(...queued);
        }
        const due = [...readDue, ...sourceDue];

        let claimed = 0;
        for (const job of due) {
            if (job.leaseToken && (job.leaseExpiresAt ?? 0) > now) continue;
            let kind: WorkKind;
            let attemptId = job.activeAttemptId;
            if ((job.state === "queued" || job.state === "retry_wait") && !job.currentSourcingId) {
                const dailyTargetResetAt = dailySourceCapacity === 0 ? getCjQuotaResetAt(now) : undefined;
                const submitBlockedUntil = sourceQuotaBlockedUntil ?? dailyTargetResetAt;
                if (submitBlockedUntil) {
                    await ctx.db.patch(job._id, {
                        nextAttemptAt: submitBlockedUntil,
                        lastErrorCode: sourceQuotaBlockedUntil ? "SOURCE_DAILY_LIMIT" : "DAILY_SOURCE_TARGET_REACHED",
                        lastErrorMessage: sourceQuotaBlockedUntil
                            ? apiControl?.sourceQuotaReason || "CJ daily sourcing allowance is temporarily exhausted."
                            : `The daily target of ${CJ_DAILY_SOURCE_TARGET} accepted CJ sourcing requests has been reached.`,
                        updatedAt: now,
                        version: job.version + 1,
                    });
                    continue;
                }
                const attempt = await createPreparedAttempt(ctx, job);
                if (!attempt) {
                    const nextState: JobState = "needs_input";
                    await ctx.db.patch(job._id, {
                        state: nextState,
                        nextAttemptAt: undefined,
                        lastErrorCode: "SOURCE_PAYLOAD_INVALID",
                        lastErrorMessage: "The current product data cannot form a valid CJ sourcing request.",
                        updatedAt: now,
                        version: job.version + 1,
                    });
                    continue;
                }
                attemptId = attempt._id;
                kind = "submit";
            } else if (job.state === "awaiting_catalog" && job.cjProductId) {
                kind = "catalog";
            } else if (job.currentSourcingId) {
                kind = "poll";
            } else {
                await ctx.db.patch(job._id, {
                    state: "reconciliation_required",
                    nextAttemptAt: undefined,
                    lastErrorCode: "MISSING_CORRELATION_ID",
                    lastErrorMessage: "The sourcing job has no CJ sourcing ID to poll.",
                    manualReviewReason: "Confirm whether CJ received the request before creating a replacement.",
                    updatedAt: now,
                    version: job.version + 1,
                });
                continue;
            }

            const leaseToken = `${job._id}:${job.version + 1}:${now}`;
            await ctx.db.patch(job._id, {
                state: kind === "submit" ? "submitting" : job.state,
                activeAttemptId: attemptId,
                leaseToken,
                leaseExpiresAt: now + JOB_LEASE_MS,
                nextAttemptAt: undefined,
                updatedAt: now,
                version: job.version + 1,
            });
            await ctx.scheduler.runAfter(0, internal.cjSourcingWorkers.processSourcingJob, {
                jobId: job._id,
                leaseToken,
                kind,
            });
            claimed++;
        }

        await ctx.db.patch(runRecordId, {
            status: "completed",
            completedAt: Date.now(),
            durationMs: Date.now() - now,
            claimed,
            remaining: Math.max(0, due.length - claimed),
        });
        return {
            runId,
            claimed,
            recovered: expiredSubmitting.length + recoveredReadLeases,
            dailySourceTarget: CJ_DAILY_SOURCE_TARGET,
            acceptedToday: acceptedToday.length,
            activeSubmissions: activeSubmissions.length,
            dailySourceCapacity,
        };
    },
});

export const getWorkerContext = internalQuery({
    args: { jobId: v.id("cjSourcingJobs") },
    handler: async (ctx, args) => {
        const job = await ctx.db.get(args.jobId);
        if (!job) return null;
        const product = await ctx.db.get(job.productId);
        const attempt = job.activeAttemptId ? await ctx.db.get(job.activeAttemptId) : null;
        return { job, product, attempt };
    },
});

export const markAttemptSending = internalMutation({
    args: {
        jobId: v.id("cjSourcingJobs"),
        leaseToken: v.string(),
    },
    handler: async (ctx, args) => {
        const job = await ctx.db.get(args.jobId);
        if (!job || job.leaseToken !== args.leaseToken || job.state !== "submitting" || !job.activeAttemptId) {
            return false;
        }
        const attempt = await ctx.db.get(job.activeAttemptId);
        if (!attempt || attempt.state !== "prepared") return false;
        const { price: _retailPrice, ...purchaseRequest } = attempt.payloadSnapshot;
        await ctx.db.patch(attempt._id, {
            payloadSnapshot: purchaseRequest,
            payloadHash: await hashCjSourcingPayload(purchaseRequest),
            state: "sending",
            requestStartedAt: Date.now(),
            updatedAt: Date.now(),
        });
        return true;
    },
});

export const applySubmissionAccepted = maintainedMutation({
    args: {
        jobId: v.id("cjSourcingJobs"),
        leaseToken: v.string(),
        sourcingId: v.string(),
        httpStatus: v.number(),
        cjCode: v.optional(v.string()),
        providerRequestId: v.optional(v.string()),
    },
    handler: async (ctx, args) => {
        const job = await ctx.db.get(args.jobId);
        if (!job || job.leaseToken !== args.leaseToken || !job.activeAttemptId) return false;
        const attempt = await ctx.db.get(job.activeAttemptId);
        if (!attempt || attempt.generation !== job.generation) return false;
        const now = Date.now();
        await ctx.db.patch(attempt._id, {
            state: "accepted",
            cjSourcingId: args.sourcingId,
            responseReceivedAt: now,
            acceptedAt: now,
            httpStatus: args.httpStatus,
            cjCode: args.cjCode,
            providerRequestId: args.providerRequestId,
            updatedAt: now,
        });
        const patch = {
            state: "submitted" as const,
            currentSourcingId: args.sourcingId,
            attemptCount: Math.max(job.attemptCount, 1),
            transientFailureCount: 0,
            submittedAt: job.submittedAt ?? now,
            nextAttemptAt: now + 10 * 60 * 1000,
            leaseToken: undefined,
            leaseExpiresAt: undefined,
            lastErrorCode: undefined,
            lastErrorMessage: undefined,
            manualReviewReason: undefined,
            updatedAt: now,
            version: job.version + 1,
        };
        await ctx.db.patch(job._id, patch);
        const updated = await ctx.db.get(job._id);
        if (updated) await projectJobToProduct(ctx, updated, job.productId);
        await ctx.db.patch(job.productId, {
            cjSourcingId: args.sourcingId,
            cjSubmittedAt: new Date(now).toISOString(),
            cjSourcingError: undefined,
        });
        return true;
    },
});

export const applySubmissionFailure = maintainedMutation({
    args: {
        jobId: v.id("cjSourcingJobs"),
        leaseToken: v.string(),
        code: v.string(),
        message: v.string(),
        ambiguous: v.boolean(),
        retryAt: v.optional(v.number()),
        httpStatus: v.optional(v.number()),
        cjCode: v.optional(v.string()),
        providerRequestId: v.optional(v.string()),
    },
    handler: async (ctx, args) => {
        const job = await ctx.db.get(args.jobId);
        if (!job || job.leaseToken !== args.leaseToken || !job.activeAttemptId) return false;
        const attempt = await ctx.db.get(job.activeAttemptId);
        if (!attempt) return false;
        const now = Date.now();
        await ctx.db.patch(attempt._id, {
            state: args.retryAt ? "prepared" : args.ambiguous ? "ambiguous" : "failed_terminal",
            responseReceivedAt: now,
            httpStatus: args.httpStatus,
            cjCode: args.cjCode,
            providerRequestId: args.providerRequestId,
            errorCode: args.code,
            errorMessage: args.message.slice(0, 500),
            reconciliationDeadlineAt: args.ambiguous ? now + 30 * 60 * 1000 : undefined,
            updatedAt: now,
        });
        const state: JobState = args.ambiguous
            ? "reconciliation_required"
            : args.retryAt
                ? "retry_wait"
                : "rejected";
        await ctx.db.patch(job._id, {
            state,
            nextAttemptAt: args.retryAt,
            leaseToken: undefined,
            leaseExpiresAt: undefined,
            transientFailureCount: job.transientFailureCount + (args.retryAt ? 1 : 0),
            rejectedAt: state === "rejected" ? now : job.rejectedAt,
            lastErrorCode: args.code,
            lastErrorMessage: args.message.slice(0, 500),
            manualReviewReason: args.ambiguous ? args.message.slice(0, 500) : undefined,
            updatedAt: now,
            version: job.version + 1,
        });
        const updated = await ctx.db.get(job._id);
        if (updated) await projectJobToProduct(ctx, updated, job.productId);
        return true;
    },
});

export const applyPollEvidence = maintainedMutation({
    args: {
        jobId: v.id("cjSourcingJobs"),
        leaseToken: v.string(),
        evidence: v.union(v.literal("pending"), v.literal("processing"), v.literal("success"), v.literal("failure"), v.literal("unknown")),
        sourceStatus: v.optional(v.string()),
        statusText: v.optional(v.string()),
        cjProductId: v.optional(v.string()),
        cjSku: v.optional(v.string()),
    },
    handler: async (ctx, args) => {
        const job = await ctx.db.get(args.jobId);
        if (!job || job.leaseToken !== args.leaseToken || !job.currentSourcingId) return false;
        const now = Date.now();
        let state: JobState;
        let nextAttemptAt: number | undefined;
        const processingExpired = hasCjProcessingDeadlineExpired(job.submittedAt, now);
        if (processingExpired && args.evidence !== "success" && !args.cjProductId) {
            state = "reconciliation_required";
            nextAttemptAt = undefined;
        } else if ((args.evidence === "success" || args.evidence === "failure") && args.cjProductId) {
            state = "awaiting_catalog";
            nextAttemptAt = now;
        } else if (args.evidence === "failure") {
            const failures = job.transientFailureCount + 1;
            state = failures >= 3 ? "rejected" : "processing";
            nextAttemptAt = failures >= 3 ? undefined : now + 30 * 60 * 1000;
        } else if (args.evidence === "success") {
            state = "awaiting_catalog";
            nextAttemptAt = now + 2 * 60 * 1000;
        } else {
            state = args.evidence === "processing" ? "processing" : "submitted";
            nextAttemptAt = now + (args.evidence === "unknown" ? 30 : 15) * 60 * 1000;
        }
        await ctx.db.patch(job._id, {
            state,
            cjProductId: args.cjProductId ?? job.cjProductId,
            providerSourceStatus: args.sourceStatus,
            providerStatusText: args.statusText?.slice(0, 500),
            lastPolledAt: now,
            nextAttemptAt,
            transientFailureCount: args.evidence === "failure" && !args.cjProductId
                ? job.transientFailureCount + 1
                : 0,
            rejectedAt: state === "rejected" ? (job.rejectedAt ?? now) : job.rejectedAt,
            lastErrorCode: state === "rejected"
                ? "CJ_TERMINAL_REJECTION"
                : state === "reconciliation_required" ? "CJ_PROCESSING_DEADLINE_EXCEEDED" : undefined,
            lastErrorMessage: state === "rejected"
                ? (args.statusText || "CJ sourcing was rejected.")
                : state === "reconciliation_required" ? "CJ did not reach a verifiable terminal state within 14 days." : undefined,
            manualReviewReason: state === "reconciliation_required"
                ? "Review the saved CJ sourcing ticket before creating any replacement request."
                : undefined,
            leaseToken: undefined,
            leaseExpiresAt: undefined,
            updatedAt: now,
            version: job.version + 1,
        });
        if (args.cjProductId || args.cjSku) {
            await ctx.db.patch(job.productId, {
                ...(args.cjProductId ? { cjProductId: args.cjProductId } : {}),
                ...(args.cjSku ? { cjSku: args.cjSku } : {}),
            });
        }
        const updated = await ctx.db.get(job._id);
        if (updated) await projectJobToProduct(ctx, updated, job.productId);
        return true;
    },
});

export const applyWebhookEvidence = maintainedMutation({
    args: {
        sourcingId: v.string(),
        thirdProductId: v.optional(v.string()),
        evidence: v.union(v.literal("completed"), v.literal("failed"), v.literal("unknown")),
        cjProductId: v.optional(v.string()),
        cjVariantId: v.optional(v.string()),
        cjSku: v.optional(v.string()),
        statusText: v.optional(v.string()),
    },
    handler: async (ctx, args) => {
        const sourcingId = args.sourcingId.trim();
        if (!sourcingId) return { handled: false, code: "MISSING_SOURCING_ID" };

        const directJobs = await ctx.db
            .query("cjSourcingJobs")
            .withIndex("by_sourcing_id", (q) => q.eq("currentSourcingId", sourcingId))
            .take(2);
        if (directJobs.length > 1) return { handled: true, code: "DUPLICATE_SOURCING_ID" };
        let job: Doc<"cjSourcingJobs"> | null | undefined = directJobs[0];

        if (!job && args.thirdProductId) {
            const thirdProductId = args.thirdProductId;
            const attempts = await ctx.db
                .query("cjSourcingAttempts")
                .withIndex("by_third_product_id", (q) => q.eq("thirdProductId", thirdProductId))
                .take(2);
            if (attempts.length > 1) return { handled: true, code: "DUPLICATE_CORRELATION_KEY" };
            if (attempts[0]) job = await ctx.db.get(attempts[0].jobId) ?? undefined;
        }

        if (!job) {
            const products = await ctx.db
                .query("products")
                .withIndex("by_cj_sourcing_id", (q) => q.eq("cjSourcingId", sourcingId))
                .take(2);
            if (products.length > 1) return { handled: true, code: "DUPLICATE_LEGACY_SOURCING_ID" };
            if (products[0]) {
                const jobId = await ensureJobRecord(ctx, products[0]._id, "migration");
                if (jobId) job = await ctx.db.get(jobId) ?? undefined;
            }
        }

        if (!job) return { handled: false, code: "UNMATCHED_WEBHOOK" };
        if (job.currentSourcingId && job.currentSourcingId !== sourcingId) {
            return { handled: true, code: "CONFLICTING_SOURCING_ID" };
        }

        const now = Date.now();
        const state: JobState = args.evidence === "failed"
            ? "rejected"
            : args.evidence === "completed" && args.cjProductId
                ? "awaiting_catalog"
                : "processing";
        const nextAttemptAt = state === "rejected" ? undefined : now;
        await ctx.db.patch(job._id, {
            state,
            currentSourcingId: sourcingId,
            cjProductId: args.cjProductId ?? job.cjProductId,
            providerSourceStatus: args.evidence,
            providerStatusText: args.statusText?.slice(0, 500),
            nextAttemptAt,
            lastPolledAt: now,
            rejectedAt: state === "rejected" ? (job.rejectedAt ?? now) : job.rejectedAt,
            lastErrorCode: state === "rejected" ? "CJ_TERMINAL_REJECTION" : undefined,
            lastErrorMessage: state === "rejected"
                ? (args.statusText?.slice(0, 500) || "CJ sourcing was rejected.")
                : undefined,
            manualReviewReason: undefined,
            leaseToken: undefined,
            leaseExpiresAt: undefined,
            updatedAt: now,
            version: job.version + 1,
        });

        if (job.activeAttemptId) {
            const attempt = await ctx.db.get(job.activeAttemptId);
            if (attempt && attempt.jobId === job._id) {
                await ctx.db.patch(attempt._id, {
                    state: state === "rejected" ? "failed_terminal" : "accepted",
                    cjSourcingId: sourcingId,
                    responseReceivedAt: attempt.responseReceivedAt ?? now,
                    acceptedAt: state === "rejected" ? attempt.acceptedAt : (attempt.acceptedAt ?? now),
                    errorCode: state === "rejected" ? "CJ_TERMINAL_REJECTION" : undefined,
                    errorMessage: state === "rejected" ? args.statusText?.slice(0, 500) : undefined,
                    updatedAt: now,
                });
            }
        }

        await ctx.db.patch(job.productId, {
            cjSourcingId: sourcingId,
            ...(args.cjProductId ? { cjProductId: args.cjProductId } : {}),
            ...(args.cjVariantId ? { cjVariantId: args.cjVariantId } : {}),
            ...(args.cjSku ? { cjSku: args.cjSku } : {}),
        });
        const updated = await ctx.db.get(job._id);
        if (updated) await projectJobToProduct(ctx, updated, job.productId);
        if (nextAttemptAt !== undefined) {
            await ctx.scheduler.runAfter(0, internal.cjSourcingJobs.dispatchDueJobs, {});
        }
        return { handled: true, code: state === "rejected" ? "REJECTED" : "CATALOG_VERIFICATION_QUEUED" };
    },
});

export const applyCatalogResult = maintainedMutation({
    args: {
        jobId: v.id("cjSourcingJobs"),
        leaseToken: v.string(),
        found: v.boolean(),
        cjProductId: v.string(),
        variants: v.array(v.object({
            vid: v.string(),
            sku: v.string(),
            name: v.string(),
            price: v.optional(v.number()),
            image: v.optional(v.string()),
        })),
        retryAt: v.optional(v.number()),
        error: v.optional(v.string()),
    },
    handler: async (ctx, args) => {
        const job = await ctx.db.get(args.jobId);
        if (!job || job.leaseToken !== args.leaseToken) return false;
        const product = await ctx.db.get(job.productId);
        if (!product) return false;
        const now = Date.now();

        const scopedVariants = product.cjVariantScope
            ? args.variants.filter(variant => product.cjVariantScope!.includes(variant.vid))
            : args.variants;
        if (!args.found || scopedVariants.length === 0) {
            await ctx.db.patch(job._id, {
                state: args.retryAt ? "awaiting_catalog" : "reconciliation_required",
                nextAttemptAt: args.retryAt,
                lastErrorCode: "CATALOG_NOT_READY",
                lastErrorMessage: args.error?.slice(0, 500) || "CJ catalog product or variants are not available.",
                manualReviewReason: args.retryAt ? undefined : "CJ reported sourcing completion but catalog verification did not succeed.",
                transientFailureCount: job.transientFailureCount + 1,
                leaseToken: undefined,
                leaseExpiresAt: undefined,
                updatedAt: now,
                version: job.version + 1,
            });
        } else {
            const customerVariants = product.variants ?? [];
            const sellableCustomerVariants = customerVariants.filter((variant) => variant.inStock !== false);
            const mappedCustomerVariants = sellableCustomerVariants.filter((variant) =>
                variant.cjVariantId && variant.cjSku && scopedVariants.some((cjVariant) =>
                    cjVariant.vid === variant.cjVariantId && cjVariant.sku === variant.cjSku));
            const mappingComplete = customerVariants.length > 0
                ? sellableCustomerVariants.length > 0 && mappedCustomerVariants.length === sellableCustomerVariants.length
                : scopedVariants.length === 1;
            const state: JobState = mappingComplete ? "fulfillment_ready" : "mapping_required";
            const soleVariant = scopedVariants.length === 1 ? scopedVariants[0] : undefined;
            await ctx.db.patch(job._id, {
                state,
                cjProductId: args.cjProductId,
                sourcedAt: job.sourcedAt ?? now,
                completedAt: mappingComplete ? now : undefined,
                nextAttemptAt: undefined,
                transientFailureCount: 0,
                lastErrorCode: mappingComplete ? undefined : "CJ_VARIANT_MAPPING_INCOMPLETE",
                lastErrorMessage: mappingComplete ? undefined : "CJ catalog exists but customer variants are not completely mapped.",
                leaseToken: undefined,
                leaseExpiresAt: undefined,
                updatedAt: now,
                version: job.version + 1,
            });
            await ctx.db.patch(job.productId, {
                cjProductId: args.cjProductId,
                cjVariants: scopedVariants,
                ...(soleVariant ? { cjVariantId: soleVariant.vid, cjSku: soleVariant.sku } : {}),
                cjApprovedAt: new Date(now).toISOString(),
                cjSourcingError: mappingComplete ? undefined : "CJ variant mapping is incomplete.",
            });
            if (job.activeAttemptId) {
                const attempt = await ctx.db.get(job.activeAttemptId);
                if (attempt && attempt.state === "accepted") {
                    await ctx.db.patch(attempt._id, { state: "completed", updatedAt: now });
                }
            }
        }
        const updated = await ctx.db.get(job._id);
        if (updated) await projectJobToProduct(ctx, updated, job.productId);
        return true;
    },
});

export const releaseWorkerForRetry = maintainedMutation({
    args: {
        jobId: v.id("cjSourcingJobs"),
        leaseToken: v.string(),
        code: v.string(),
        message: v.string(),
        retryAt: v.number(),
        countFailure: v.optional(v.boolean()),
    },
    handler: async (ctx, args) => {
        const job = await ctx.db.get(args.jobId);
        if (!job || job.leaseToken !== args.leaseToken) return false;
        const failureCount = job.transientFailureCount + (args.countFailure === false ? 0 : 1);
        const deadLettered = shouldDeadLetterCjWork(failureCount);
        const nextState: JobState = deadLettered
            ? "dead_letter"
            : job.currentSourcingId ? job.state : "retry_wait";
        await ctx.db.patch(job._id, {
            state: nextState,
            nextAttemptAt: deadLettered ? undefined : args.retryAt,
            leaseToken: undefined,
            leaseExpiresAt: undefined,
            transientFailureCount: failureCount,
            lastErrorCode: deadLettered ? "MAX_TRANSIENT_FAILURES" : args.code,
            lastErrorMessage: deadLettered
                ? `CJ work stopped after ${CJ_MAX_TRANSIENT_FAILURES} transient failures: ${args.message}`.slice(0, 500)
                : args.message.slice(0, 500),
            manualReviewReason: deadLettered
                ? "Review authentication, provider health, and the saved ticket before an admin retry."
                : job.manualReviewReason,
            updatedAt: Date.now(),
            version: job.version + 1,
        });
        const updated = await ctx.db.get(job._id);
        if (updated) await projectJobToProduct(ctx, updated, job.productId);
        return true;
    },
});

export const getQueueSummary = internalQuery({
    args: {},
    handler: async (ctx) => {
        const states = SOURCING_STATES;
        const counts: Record<string, number> = {};
        for (const state of states) {
            counts[state] = (await ctx.db
                .query("cjSourcingJobs")
                .withIndex("by_state_next_attempt", (q) => q.eq("state", state))
                .take(1_000)).length;
        }
        return counts;
    },
});

async function adminJobRows(ctx: QueryCtx, jobs: Doc<'cjSourcingJobs'>[], useCatalog: boolean) {
    const productDisplay = async (productId: Id<'products'>) => {
        if (!useCatalog) return ctx.db.get(productId);
        const row = await ctx.db.query('productCatalog').withIndex('by_product', q => q.eq('productId', productId)).unique();
        if (!row) return null;
        if (row.version !== CATALOG_VERSION) throw new Error('CATALOG_VERSION_MISMATCH');
        const display = row.publicData as ReturnType<typeof publicCatalogProduct>;
        const admin = row.adminData as ReturnType<typeof adminCatalogProduct>;
        return { name: row.name, images: display.images, sourceUrl: admin.sourceUrl };
    };
    return Promise.all(jobs.map(async job => {
        const product = await productDisplay(job.productId);
        return {
            id: job._id, productId: job.productId, productName: product?.name ?? 'Deleted product',
            productImage: product?.images?.[0], sourceUrl: product?.sourceUrl,
            state: job.state, generation: job.generation, currentSourcingId: job.currentSourcingId,
            cjProductId: job.cjProductId, providerSourceStatus: job.providerSourceStatus,
            attemptCount: job.attemptCount, transientFailureCount: job.transientFailureCount,
            nextAttemptAt: job.nextAttemptAt, submittedAt: job.submittedAt, updatedAt: job.updatedAt,
            lastErrorCode: job.lastErrorCode, lastErrorMessage: job.lastErrorMessage,
            manualReviewReason: job.manualReviewReason,
        };
    }));
}

/** Complete history through bounded cursors, without private source/lease data. */
export const adminJobsPage = query({ args: { paginationOpts: paginationOptsValidator }, handler: async (ctx, args) => {
    await requireCjAdminIdentity(ctx);
    await requireCatalogReady(ctx);
    // Each job also reads its compact product. Bound all
    // fan-out by five even when a caller requests a larger page.
    const batch = await ctx.db.query('cjSourcingJobs').withIndex('by_updated_at').order('desc')
        .paginate(catalogPageOptions(args.paginationOpts, 5));
    return { ...batch, page: await adminJobRows(ctx, batch.page, true) };
} });

/** Admin-only operational read model. Never exposes credentials or lease tokens. */
export const getAdminOperations = query({
    args: { limit: v.optional(v.number()), includeJobs: v.optional(v.boolean()) },
    handler: async (ctx, args) => {
        await requireCjAdminIdentity(ctx);
        const limit = Math.min(Math.max(Math.floor(args.limit ?? 50), 10), 100);
        const states = SOURCING_STATES;
        const verifiedCounts = await readySourcingCounts(ctx);
        const stateCounts: Record<string, number> = verifiedCounts ? { ...verifiedCounts } : {};
        const truncatedStates: string[] = [];
        for (const state of verifiedCounts ? [] : states) {
            const rows = await ctx.db
                .query("cjSourcingJobs")
                .withIndex("by_state_next_attempt", (q) => q.eq("state", state))
                .take(501);
            stateCounts[state] = Math.min(rows.length, 500);
            if (rows.length > 500) truncatedStates.push(state);
        }

        const recentJobs = args.includeJobs === false ? [] : await ctx.db
            .query("cjSourcingJobs")
            .withIndex("by_updated_at")
            .order("desc")
            .take(limit);
        const useCatalog = await catalogIsReady(ctx);
        const rows = await adminJobRows(ctx, recentJobs, useCatalog);
        // Preserve the legacy response; the new page reader does not hydrate
        // unused attempt payloads just to render job status rows.
        const jobs = await Promise.all(rows.map(async (row, index) => {
            const id = recentJobs[index].activeAttemptId;
            const activeAttempt = id ? await ctx.db.get(id) : null;
            return { ...row, activeAttempt: activeAttempt ? {
                state: activeAttempt.state, createdAt: activeAttempt.createdAt, updatedAt: activeAttempt.updatedAt,
                errorCode: activeAttempt.errorCode, errorMessage: activeAttempt.errorMessage,
            } : null };
        }));

        const useWebhookSummaries = await webhookSummariesReady(ctx);
        const [control, workerRuns, webhookRows] = await Promise.all([
            ctx.db.query("cjApiControl").withIndex("by_key", (q) => q.eq("key", "primary")).unique(),
            ctx.db.query("cjWorkerRuns").withIndex("by_created_at").order("desc").take(20),
            useWebhookSummaries
                ? ctx.db.query('webhookSummaries').withIndex('by_source_created').order('desc').take(100)
                : ctx.db.query("cjWebhookLog").order("desc").take(100),
        ]);
        const webhookCounts: Record<string, number> = { processing: 0, processed: 0, retryable: 0, failed: 0 };
        let oldestProcessingAt: number | undefined;
        for (const row of webhookRows) {
            const status = row.status ?? "processed";
            webhookCounts[status] = (webhookCounts[status] ?? 0) + 1;
            if (status === "processing" && row.claimedAt) {
                const claimedAt = Date.parse(row.claimedAt);
                if (Number.isFinite(claimedAt)) oldestProcessingAt = Math.min(oldestProcessingAt ?? claimedAt, claimedAt);
            }
        }

        const verifiedMigrationCounts = await readyProductMigrationCounts(ctx);
        const migrationRemaining: Record<string, number> = verifiedMigrationCounts ? { ...verifiedMigrationCounts } : {};
        let migrationTruncated = false;
        for (const status of verifiedMigrationCounts ? [] : ["pending", "approved", "rejected"] as const) {
            const rows = await ctx.db
                .query("products")
                .withIndex("by_cj_sourcing_status_job", (q) =>
                    q.eq("cjSourcingStatus", status).eq("cjSourcingJobId", undefined))
                .take(501);
            migrationRemaining[status] = Math.min(rows.length, 500);
            migrationTruncated ||= rows.length > 500;
        }

        return {
            generatedAt: Date.now(),
            pricingMonitoringEnabled: process.env.BACKGROUND_MONITORING_ENABLED === 'true',
            stateCounts,
            truncatedStates,
            jobs,
            control: control ? {
                circuitState: control.circuitState,
                circuitOpenedAt: control.circuitOpenedAt,
                consecutiveFailures: control.consecutiveFailures,
                sourceQuotaBlockedUntil: control.sourceQuotaBlockedUntil,
                sourceQuotaReason: control.sourceQuotaReason,
                nextRequestSlotAt: control.nextRequestSlotAt,
                updatedAt: control.updatedAt,
            } : null,
            workerRuns,
            webhook: {
                sampled: webhookRows.length,
                counts: webhookCounts,
                oldestProcessingAt,
            },
            migration: { remaining: migrationRemaining, truncated: migrationTruncated },
        };
    },
});
