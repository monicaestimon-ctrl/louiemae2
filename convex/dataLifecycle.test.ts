// @vitest-environment node
/// <reference types="vite/client" />
import { describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import { makeFunctionReference } from 'convex/server';
import schema from './schema';
import type { Id } from './_generated/dataModel';
import { MAX_SCHEDULED_CLEANUP_CONTINUATIONS } from './dataLifecycle';
vi.mock('./cjAdminAccess', () => ({ requireCjAdminIdentity: vi.fn(async () => ({ email: 'admin@example.test' })) }));
const modules = import.meta.glob(['./**/*.ts', './_generated/*.js']);
const cleanup = makeFunctionReference<'mutation'>('dataLifecycle:cleanup');
const cleanupExpiredScheduled = makeFunctionReference<'mutation'>('dataLifecycle:cleanupExpiredScheduled');
const report = makeFunctionReference<'query'>('dataLifecycle:report');
async function fixture(jobStatus: 'ready' | 'processing' | 'completed' | 'cancelled', itemStatus: 'ready' | 'fetching' | 'pending' | 'error' | 'imported' | 'skipped') {
  const t = convexTest(schema, modules);
  const ids = await t.run(async ctx => {
    await ctx.db.insert('webhookExpiryState', {key:'webhook-expiry-v1',epoch:1,phase:'verified',cursor:null,checked:0,mismatchIds:[],updatedAt:Date.now()});
    const job = await ctx.db.insert('batchImportJobs', {status:jobStatus,total:1,fetchConcurrency:3,reviewBatchSize:12,createdAt:1,updatedAt:1,expiresAt:2});
    const item = await ctx.db.insert('batchImportItems', {jobId:job,position:0,inputUrl:'https://example.test/chair',normalizedUrl:'https://example.test/chair',status:itemStatus,stage:'Review',attempts:1,createdAt:1,updatedAt:1,result:{legacy:'keep'},expiresAt:2});
    const payload = await ctx.db.insert('batchImportPayloads', {jobId:job,itemId:item,version:1,byteLength:20,result:{description:'unsaved review'},createdAt:1,expiresAt:2});
    return {job,item,payload};
  });
  return {t,...ids};
}
describe('temporary import retention', () => {
  it.each([['ready','ready'],['processing','fetching'],['completed','ready'],['cancelled','ready'],['completed','pending'],['completed','error']] as const)('preserves unfinished %s/%s work despite expiration', async (jobStatus,itemStatus) => {
    const {t,job,item,payload}=await fixture(jobStatus,itemStatus);
    const before=await t.run(async ctx=>Promise.all([ctx.db.get(job),ctx.db.get(item),ctx.db.get(payload)]));
    expect((await t.query(report,{limit:5})).candidates).toMatchObject({batchPayloads:0,terminalBatchJobs:0});
    expect((await t.mutation(cleanup,{dryRun:true,limit:5})).eligible).toMatchObject({batchPayloads:0,terminalBatchJobs:0});
    await t.mutation(cleanup,{dryRun:false,limit:5});
    expect(await t.run(async ctx=>Promise.all([ctx.db.get(job),ctx.db.get(item),ctx.db.get(payload)]))).toEqual(before);
  });
  it.each([['completed','imported'],['cancelled','skipped']] as const)('still previews and cleans finished %s/%s records',async(jobStatus,itemStatus)=>{
    const {t,job,item,payload}=await fixture(jobStatus,itemStatus);
    expect((await t.query(report,{limit:5})).candidates).toMatchObject({batchPayloads:1,terminalBatchJobs:1});
    await t.mutation(cleanup,{dryRun:true,limit:5});
    expect(await t.run(ctx=>ctx.db.get(payload))).not.toBeNull();
    await t.mutation(cleanup,{dryRun:false,limit:5});
    expect(await t.run(async ctx=>Promise.all([ctx.db.get(job),ctx.db.get(item),ctx.db.get(payload)]))).toEqual([null,null,null]);
  });
  it('preserves an orphan payload for investigation instead of assuming it is disposable',async()=>{
    const {t,item,payload}=await fixture('ready','ready');
    await t.run(ctx=>ctx.db.delete(item));
    const before=await t.run(ctx=>ctx.db.get(payload));
    await t.mutation(cleanup,{dryRun:false,limit:5});
    expect(await t.run(ctx=>ctx.db.get(payload))).toEqual(before);
  });
  it('checks unfinished items beyond the 200-item deletion page',async()=>{
    const {t,job,item,payload}=await fixture('completed','imported');
    await t.run(async ctx=>{
      const original=(await ctx.db.get(item))!;
      const {_id: ignoredId,_creationTime: ignoredTime,...fields}=original;
      void ignoredId; void ignoredTime;
      for(let n=0;n<200;n++)await ctx.db.insert('batchImportItems',{...fields,position:n+1});
      await ctx.db.insert('batchImportItems',{...fields,position:201,status:'ready'});
    });
    expect((await t.query(report,{limit:5})).candidates.terminalBatchJobs).toBe(0);
    await t.mutation(cleanup,{dryRun:false,limit:5});
    expect(await t.run(ctx=>ctx.db.get(job))).not.toBeNull();
    expect(await t.run(ctx=>ctx.db.query('batchImportItems').collect())).toHaveLength(202);
    // An already-imported item's redundant payload can still be released.
    expect(await t.run(ctx=>ctx.db.get(payload))).toBeNull();
  });
});

describe('description audit diagnostic retention', () => {
  it.each([true, false])('preserves supplier evidence when compacting diagnostics (product exists: %s)', async productExists => {
    const t = convexTest(schema, modules);
    const legacyEvidence = makeFunctionReference<'query'>('productSources:legacyEvidence');
    const sourceSnapshot = { attributes: [{ name: 'Material', value: 'Solid ash', source: 'otapi_property' }], sourceMetadata: { scoped: false } };
    const ids = await t.run(async ctx => {
      await ctx.db.insert('webhookExpiryState', {key:'webhook-expiry-v1',epoch:1,phase:'verified',cursor:null,checked:0,mismatchIds:[],updatedAt:Date.now()});
      const productId = await ctx.db.insert('products', { name: 'Evidence Chair', price: 120, description: 'Saved description', images: ['https://example.test/chair.png'], category: 'Chairs', collection: 'furniture', sourceUrl: 'https://example.test/supplier/chair' });
      const auditId = await ctx.db.insert('descriptionAudits', { productId, sourceUrl: 'https://example.test/supplier/chair', sourceDomain: 'example.test', generationMode: 'manual_generate', model: 'fixture', promptVersion: 'v1', brandVoiceVersion: 'v1', sourceSnapshotHash: 'source-hash', sourceSnapshot, normalizedFacts: { material: 'Solid ash' }, generatedDraft: { description: 'draft' }, finalDescription: 'Saved description', rawModelResponse: 'raw diagnostic response', validation: { valid: true }, fallbackUsed: false, adminEdited: false, warnings: [], createdAt: 1, updatedAt: 1, debugExpiresAt: 2 });
      if (!productExists) await ctx.db.delete(productId);
      return {productId,auditId};
    });
    const before = await t.run(ctx => ctx.db.get(ids.auditId));
    const recoveryBefore = productExists ? await t.query(legacyEvidence, {productId:ids.productId}) : null;
    if (productExists) expect(recoveryBefore).toEqual({ snapshot: sourceSnapshot, url: 'https://example.test/supplier/chair' });
    await t.mutation(cleanup,{dryRun:true,limit:5});
    expect(await t.run(ctx=>ctx.db.get(ids.auditId))).toEqual(before);
    await t.mutation(cleanup,{dryRun:false,limit:5});
    const after = await t.run(ctx=>ctx.db.get(ids.auditId));
    expect(after?.sourceSnapshot).toEqual(sourceSnapshot);
    expect(after?.finalDescription).toBe('Saved description');
    expect(after?.normalizedFacts).toEqual({material:'Solid ash'});
    expect(after?.generatedDraft).toBeUndefined();
    expect(after?.rawModelResponse).toBeUndefined();
    expect(after?.compactedAt).toBeGreaterThan(0);
    if (productExists) expect(await t.query(legacyEvidence,{productId:ids.productId})).toEqual(recoveryBefore);
    await t.mutation(cleanup,{dryRun:false,limit:5});
    expect(await t.run(ctx=>ctx.db.get(ids.auditId))).toEqual(after);
  });
});

describe('scheduled automated lifecycle cleanup', () => {
  it('cleans bounded expired operational rows while preserving unresolved webhooks, unfinished reviews, and unverified source evidence', async () => {
    const t = convexTest(schema, modules);
    const now = Date.now();
    const expired = now - 10_000;
    const future = now + 60_000;
    const unverifiedSnapshot = {
      attributes: [{ name: 'Finish', value: 'Natural oak', source: 'unverified_scrape' }],
      sourceMetadata: { scoped: false, verified: false },
    };

    const ids = await t.run(async (ctx) => {
      const expiredWorkerRun = await ctx.db.insert('cjWorkerRuns', {
        runId: 'dispatch:old',
        type: 'dispatch',
        startedAt: expired - 1000,
        status: 'completed',
        claimed: 0,
        processed: 0,
        succeeded: 0,
        deferred: 0,
        failed: 0,
        deadLettered: 0,
        expiresAt: expired,
      });
      const freshWorkerRun = await ctx.db.insert('cjWorkerRuns', {
        runId: 'dispatch:fresh',
        type: 'dispatch',
        startedAt: now,
        status: 'completed',
        claimed: 0,
        processed: 0,
        succeeded: 0,
        deferred: 0,
        failed: 0,
        deadLettered: 0,
        expiresAt: future,
      });
      const expiredPollRun = await ctx.db.insert('cjInventoryPollRuns', {
        source: 'cron',
        eligible: 1,
        deferredFresh: 0,
        checked: 1,
        updated: 1,
        errors: 0,
        providerTokenRequested: false,
        durationMs: 120,
        createdAt: expired - 1000,
        expiresAt: expired,
      });
      const expiredUsage = await ctx.db.insert('aiRequestUsage', {
        clientToken: 'auth:holm_read_walls:u1',
        requestHash: 'old-hash',
        operation: 'holm_read_walls',
        status: 'completed',
        createdAt: expired - 1000,
        expiresAt: expired,
      });
      const activeUsage = await ctx.db.insert('aiRequestUsage', {
        clientToken: 'auth:holm_read_walls:u1',
        requestHash: 'active-hash',
        operation: 'holm_read_walls',
        status: 'completed',
        createdAt: now,
        expiresAt: future,
      });

      const doneJob = await ctx.db.insert('batchImportJobs', {
        status: 'completed', total: 1, fetchConcurrency: 3, reviewBatchSize: 12,
        createdAt: 1, updatedAt: 1, expiresAt: expired,
      });
      const doneItem = await ctx.db.insert('batchImportItems', {
        jobId: doneJob, position: 0, inputUrl: 'https://example.test/done', normalizedUrl: 'https://example.test/done',
        status: 'imported', stage: 'Done', attempts: 1, createdAt: 1, updatedAt: 1, expiresAt: expired,
      });
      const disposablePayload = await ctx.db.insert('batchImportPayloads', {
        jobId: doneJob, itemId: doneItem, version: 1, byteLength: 10,
        result: { description: 'already imported' }, createdAt: 1, expiresAt: expired,
      });

      const activeJob = await ctx.db.insert('batchImportJobs', {
        status: 'ready', total: 1, fetchConcurrency: 3, reviewBatchSize: 12,
        createdAt: 1, updatedAt: 1, expiresAt: expired,
      });
      const activeItem = await ctx.db.insert('batchImportItems', {
        jobId: activeJob, position: 0, inputUrl: 'https://example.test/pending', normalizedUrl: 'https://example.test/pending',
        status: 'ready', stage: 'Review', attempts: 1, createdAt: 1, updatedAt: 1, expiresAt: expired,
      });
      const unfinishedPayload = await ctx.db.insert('batchImportPayloads', {
        jobId: activeJob, itemId: activeItem, version: 1, byteLength: 10,
        result: { description: 'unsaved review' }, createdAt: 1, expiresAt: expired,
      });

      const productId = await ctx.db.insert('products', {
        name: 'Unverified Source Table', price: 320, description: 'Saved',
        images: ['https://example.test/table.jpg'], category: 'Tables', collection: 'furniture',
        sourceUrl: 'https://example.test/supplier/table',
        sourceScopeStatus: 'needs_confirmation',
      });
      const auditId = await ctx.db.insert('descriptionAudits', {
        productId,
        sourceUrl: 'https://example.test/supplier/table',
        sourceDomain: 'example.test',
        generationMode: 'manual_generate',
        model: 'fixture',
        promptVersion: 'v1',
        brandVoiceVersion: 'v1',
        sourceSnapshotHash: 'unverified-hash',
        sourceSnapshot: unverifiedSnapshot,
        normalizedFacts: { material: 'Natural oak' },
        generatedDraft: { description: 'diagnostic draft' },
        finalDescription: 'Saved',
        rawModelResponse: 'raw diagnostic response',
        validation: { valid: true },
        fallbackUsed: false,
        adminEdited: false,
        warnings: [],
        createdAt: 1,
        updatedAt: 1,
        debugExpiresAt: expired,
      });

      const unresolvedWebhook = await ctx.db.insert('cjWebhookLog', {
        messageId: 'msg-unresolved-1',
        type: 'ORDER',
        processedAt: new Date(expired).toISOString(),
        status: 'failed',
        payload: { orderId: 'cj-1', important: 'keep-for-replay' },
        expiresAt: expired,
      });

      return {
        expiredWorkerRun, freshWorkerRun, expiredPollRun, expiredUsage, activeUsage,
        disposablePayload, unfinishedPayload, auditId, unresolvedWebhook,
      };
    });

    const result = await t.mutation(cleanupExpiredScheduled, { now, limit: 100 });
    expect(result).toEqual({
      deleted: {
        cjWorkerRuns: 1,
        cjInventoryPollRuns: 1,
        aiRequestUsage: 1,
        batchImportPayloads: 1,
      },
      compacted: {
        descriptionAudits: 1,
      },
    });

    await t.run(async (ctx) => {
      expect(await ctx.db.get(ids.expiredWorkerRun)).toBeNull();
      expect(await ctx.db.get(ids.freshWorkerRun)).not.toBeNull();
      expect(await ctx.db.get(ids.expiredPollRun)).toBeNull();
      expect(await ctx.db.get(ids.expiredUsage)).toBeNull();
      expect(await ctx.db.get(ids.activeUsage)).not.toBeNull();
      expect(await ctx.db.get(ids.disposablePayload)).toBeNull();
      // Unfinished batch review payload is preserved.
      expect(await ctx.db.get(ids.unfinishedPayload)).not.toBeNull();
      // Unresolved webhook and its replay payload are completely preserved.
      const webhook = await ctx.db.get(ids.unresolvedWebhook);
      expect(webhook?.status).toBe('failed');
      expect(webhook?.payload).toEqual({ orderId: 'cj-1', important: 'keep-for-replay' });
      // Audit model diagnostics are compacted, while unverified source evidence is preserved.
      const audit = await ctx.db.get(ids.auditId);
      expect(audit?.generatedDraft).toBeUndefined();
      expect(audit?.rawModelResponse).toBeUndefined();
      expect(audit?.compactedAt).toBe(now);
      expect(audit?.sourceSnapshot).toEqual(unverifiedSnapshot);
      expect(audit?.normalizedFacts).toEqual({ material: 'Natural oak' });
    });
  });
});

describe('scheduled cleanup across batches', () => {
  it('releases compacted audits and pages past held payloads instead of retrying the same 100 rows', async () => {
    vi.useFakeTimers();
    try {
      const t = convexTest(schema, modules);
      const now = 10_000;
      const ids = await t.run(async ctx => {
        const audits: Id<'descriptionAudits'>[] = [];
        for (let i = 0; i < 150; i++) {
          audits.push(await ctx.db.insert('descriptionAudits', { sourceUrl: 'https://example.test/s', sourceDomain: 'example.test', generationMode: 'manual_generate', model: 'fixture', promptVersion: 'v1', brandVoiceVersion: 'v1', sourceSnapshotHash: `h${i}`, sourceSnapshot: {}, normalizedFacts: {}, generatedDraft: { description: 'draft' }, finalDescription: 'Saved', rawModelResponse: 'raw', validation: { valid: true }, fallbackUsed: false, adminEdited: false, warnings: [], createdAt: 1, updatedAt: 1, debugExpiresAt: 2 + i }));
        }
        // 120 payloads held by an unfinished review sit at the head of the expired range.
        const heldJob = await ctx.db.insert('batchImportJobs', { status: 'processing', total: 120, fetchConcurrency: 3, reviewBatchSize: 12, createdAt: 1, updatedAt: 1, expiresAt: 2 });
        for (let i = 0; i < 120; i++) {
          const item = await ctx.db.insert('batchImportItems', { jobId: heldJob, position: i, inputUrl: `https://example.test/${i}`, normalizedUrl: `https://example.test/${i}`, status: 'pending', stage: 'Review', attempts: 1, createdAt: 1, updatedAt: 1, expiresAt: 2 });
          await ctx.db.insert('batchImportPayloads', { jobId: heldJob, itemId: item, version: 1, byteLength: 20, result: {}, createdAt: 1, expiresAt: 2 });
        }
        const doneJob = await ctx.db.insert('batchImportJobs', { status: 'completed', total: 5, fetchConcurrency: 3, reviewBatchSize: 12, createdAt: 1, updatedAt: 1, expiresAt: 2 });
        const disposable: Id<'batchImportPayloads'>[] = [];
        for (let i = 0; i < 5; i++) {
          const item = await ctx.db.insert('batchImportItems', { jobId: doneJob, position: i, inputUrl: `https://example.test/d${i}`, normalizedUrl: `https://example.test/d${i}`, status: 'imported', stage: 'Done', attempts: 1, createdAt: 1, updatedAt: 1, expiresAt: 2 });
          disposable.push(await ctx.db.insert('batchImportPayloads', { jobId: doneJob, itemId: item, version: 1, byteLength: 20, result: {}, createdAt: 1, expiresAt: 3 }));
        }
        return { audits, disposable };
      });

      // A single cron run drains all 150 audits and pages past the 120 held payloads via bounded continuations.
      await t.mutation(cleanupExpiredScheduled, { now, limit: 100 });
      await t.finishAllScheduledFunctions(vi.runAllTimers);

      await t.run(async ctx => {
        const audits = await Promise.all(ids.audits.map(id => ctx.db.get(id)));
        expect(audits.every(audit => audit?.compactedAt === now && audit.rawModelResponse === undefined && audit.debugExpiresAt === 0)).toBe(true);
        expect(await Promise.all(ids.disposable.map(id => ctx.db.get(id)))).toEqual([null, null, null, null, null]);
        expect(await ctx.db.query('batchImportPayloads').collect()).toHaveLength(120);
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('drains aiRequestUsage backlogs exceeding 100 rows in a single cron run via bounded continuations', async () => {
    vi.useFakeTimers();
    try {
      const t = convexTest(schema, modules);
      const now = 100_000;
      const activeId = await t.run(async (ctx) => {
        for (let i = 0; i < 250; i++) {
          await ctx.db.insert('aiRequestUsage', {
            clientToken: `auth:holm_read_walls:u-${i}`,
            requestHash: `expired-${i}`,
            operation: 'holm_read_walls',
            status: 'completed',
            createdAt: 1_000 + i,
            expiresAt: 2_000 + i,
          });
        }
        return ctx.db.insert('aiRequestUsage', {
          clientToken: 'auth:holm_read_walls:active',
          requestHash: 'active-hash',
          operation: 'holm_read_walls',
          status: 'completed',
          createdAt: now,
          expiresAt: now + 60_000,
        });
      });

      await t.mutation(cleanupExpiredScheduled, { now, limit: 100 });
      await t.finishAllScheduledFunctions(vi.runAllTimers);

      const remaining = await t.run((ctx) => ctx.db.query('aiRequestUsage').collect());
      expect(remaining.map((row) => row._id)).toEqual([activeId]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('enforces the hard per-run continuation cap so massive backlogs cannot schedule unboundedly', async () => {
    vi.useFakeTimers();
    try {
      const t = convexTest(schema, modules);
      const now = 100_000;
      const limit = 5;
      const totalRows = (MAX_SCHEDULED_CLEANUP_CONTINUATIONS + 5) * limit; // 75 rows; cap allows 11 * 5 = 55
      await t.run(async (ctx) => {
        for (let i = 0; i < totalRows; i++) {
          await ctx.db.insert('aiRequestUsage', {
            clientToken: `auth:holm_read_walls:cap-${i}`,
            requestHash: `cap-${i}`,
            operation: 'holm_read_walls',
            status: 'completed',
            createdAt: 1_000 + i,
            expiresAt: 2_000 + i,
          });
        }
      });

      await t.mutation(cleanupExpiredScheduled, { now, limit });
      await t.finishAllScheduledFunctions(vi.runAllTimers);

      const remaining = await t.run((ctx) => ctx.db.query('aiRequestUsage').collect());
      expect(remaining).toHaveLength(totalRows - (MAX_SCHEDULED_CLEANUP_CONTINUATIONS + 1) * limit);
    } finally {
      vi.useRealTimers();
    }
  });
});
