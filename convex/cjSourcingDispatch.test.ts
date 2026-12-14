// @vitest-environment node
/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { internal } from './_generated/api';

const modules = import.meta.glob(['./**/*.ts', './_generated/*.js']);

describe('cjSourcingJobs.dispatchDueJobs idle write elimination', () => {
  it('performs zero cjWorkerRuns writes when there are no expired leases or due jobs', async () => {
    const t = convexTest(schema, modules);

    // Insert a non-due future job to confirm future jobs do not trigger idle worker run writes.
    await t.run(async (ctx) => {
      const productId = await ctx.db.insert('products', {
        name: 'Future Sourced Chair',
        price: 150,
        description: 'Fixture',
        images: ['https://example.test/chair.jpg'],
        category: 'Chairs',
        collection: 'furniture',
      });
      await ctx.db.insert('cjSourcingJobs', {
        productId,
        state: 'queued',
        generation: 1,
        attemptCount: 0,
        transientFailureCount: 0,
        nextAttemptAt: Date.now() + 60 * 60 * 1000,
        sourceSnapshot: {
          productName: 'Future Sourced Chair',
          productUrl: 'https://example.test/chair',
          productImage: 'https://example.test/chair.jpg',
        },
        sourceSnapshotHash: 'fixture-hash',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        version: 1,
      });
    });

    const result = await t.mutation(internal.cjSourcingJobs.dispatchDueJobs, {});
    expect(result).toMatchObject({
      runId: null,
      claimed: 0,
      recovered: 0,
    });

    const workerRuns = await t.run((ctx) => ctx.db.query('cjWorkerRuns').collect());
    expect(workerRuns).toHaveLength(0);
  });

  it('treats an actively leased job (no nextAttemptAt, live lease) as idle, not due or expired', async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      const productId = await ctx.db.insert('products', { name: 'Leased Chair', price: 150, description: 'Fixture', images: ['https://example.test/chair.jpg'], category: 'Chairs', collection: 'furniture' });
      await ctx.db.insert('cjSourcingJobs', {
        productId, state: 'submitted', generation: 1, attemptCount: 1, transientFailureCount: 0,
        currentSourcingId: 'cj-src-1', leaseToken: 'lease', leaseExpiresAt: Date.now() + 60_000,
        sourceSnapshot: { productName: 'Leased Chair', productUrl: 'https://example.test/chair', productImage: 'https://example.test/chair.jpg' },
        sourceSnapshotHash: 'fixture-hash', createdAt: Date.now(), updatedAt: Date.now(), version: 1,
      });
    });
    expect(await t.mutation(internal.cjSourcingJobs.dispatchDueJobs, {})).toMatchObject({ runId: null, claimed: 0 });
    expect(await t.run((ctx) => ctx.db.query('cjWorkerRuns').collect())).toHaveLength(0);
  });
});
