// @vitest-environment node
/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { blankCommerceDraft } from '../lib/commerce';
import { STUDIO_UPLOAD_SWEEP_BATCH, STUDIO_UPLOAD_TTL_MS } from './holmStudioUploads';

const modules = import.meta.glob(['./**/*.ts', './_generated/*.js']);
const DAY = 86_400_000;

afterEach(() => {
  vi.useRealTimers();
});

async function setup() {
  const t = convexTest(schema, modules);
  const user = async (email: string) => {
    const userId = await t.run((ctx) => ctx.db.insert('users', { email }));
    return { userId, as: t.withIdentity({ subject: `${userId}|session` }) };
  };
  // convex-test does not record a stored file's content type; set it as Convex would from the upload.
  const store = (contentType = 'image/jpeg') =>
    t.run(async (ctx) => {
      const id = await ctx.storage.store(new Blob([new Uint8Array(512)]));
      await (ctx.db as unknown as { patch(id: unknown, value: object): Promise<void> }).patch(id, { contentType });
      return id;
    });
  const exists = (id: Id<'_storage'>) => t.run(async (ctx) => (await ctx.db.system.get(id)) !== null);
  const claims = () => t.run((ctx) => ctx.db.query('holmStudioUploads').collect());
  const sweep = (now: number) => t.mutation(internal.holmStudioUploads.sweep, { now });
  return { t, user, store, exists, claims, sweep };
}

/** What the Studio does: upload, then ask for the URL and claim the photo together. */
async function studioUpload(as: Awaited<ReturnType<Awaited<ReturnType<typeof setup>>['user']>>['as'], fileId: Id<'_storage'>) {
  const [url, claimed] = await Promise.all([
    as.mutation(api.holmSync.inspoUrl, { fileId }),
    as.mutation(api.holmSync.claimStudioUpload, { fileId }),
  ]);
  return { url: url as string, claimed };
}

const collage = (id: string, img: string) => ({ id, title: 'Living room', els: [], bg: { img } });

describe('Studio upload ownership and sweep', () => {
  it('never deletes a photo a saved collage adopted', async () => {
    const { user, store, exists, claims, sweep } = await setup();
    const { as } = await user('designer@studio.com');
    const fileId = await store();
    const { url, claimed } = await studioUpload(as, fileId);
    expect(claimed).toBe(true);
    await as.mutation(api.holmSync.save, { key: 'collages', value: [collage('c1', url)], expectedVersion: 0 });
    expect((await claims())[0].adoptedAt).toEqual(expect.any(Number));

    // Even after the collage moves on to another photo, an adopted photo is kept.
    await as.mutation(api.holmSync.save, { key: 'collages', value: [collage('c1', 'data:image/png;base64,AA')], expectedVersion: 1 });
    expect(await sweep(Date.now() + 30 * DAY)).toEqual({ deleted: 0, adopted: 0 });
    expect(await exists(fileId)).toBe(true);
    expect(await claims()).toHaveLength(1);
  });

  it('adopts a photo used by a shared board', async () => {
    const { t, user, store, exists, claims, sweep } = await setup();
    const { as } = await user('designer@studio.com');
    const fileId = await store();
    const { url } = await studioUpload(as, fileId);
    const productId = await t.run((ctx) =>
      ctx.db.insert('commerceProducts', {
        provider: 'owner_managed',
        sourceKey: 'owner:sofa',
        draft: blankCommerceDraft(),
        revision: 1,
        updatedAt: 1,
      })
    );
    await as.mutation(api.holmSync.shareBoard, {
      title: 'Living room',
      mode: 'presentation',
      items: [{ productId }],
      doc: { bg: { img: url } },
    });
    expect((await claims())[0].adoptedAt).toEqual(expect.any(Number));
    expect(await sweep(Date.now() + 8 * DAY)).toEqual({ deleted: 0, adopted: 0 });
    expect(await exists(fileId)).toBe(true);
  });

  it('deletes an unadopted photo after 7 days and keeps one younger than 7 days', async () => {
    const { user, store, exists, claims, sweep } = await setup();
    const { as } = await user('designer@studio.com');
    const fileId = await store();
    await studioUpload(as, fileId);
    const createdAt = (await claims())[0].createdAt;

    expect(await sweep(createdAt + STUDIO_UPLOAD_TTL_MS - 1)).toEqual({ deleted: 0, adopted: 0 });
    expect(await exists(fileId)).toBe(true);
    expect(await claims()).toHaveLength(1);

    expect(await sweep(createdAt + STUDIO_UPLOAD_TTL_MS + 1)).toEqual({ deleted: 1, adopted: 0 });
    expect(await exists(fileId)).toBe(false);
    expect(await claims()).toHaveLength(0);
    // Idempotent: a second run finds nothing.
    expect(await sweep(createdAt + STUDIO_UPLOAD_TTL_MS + 1)).toEqual({ deleted: 0, adopted: 0 });
  });

  it('never touches stored files it has no claim for, including uploads from clients without claims', async () => {
    const { user, store, exists, claims, sweep } = await setup();
    const { as } = await user('designer@studio.com');
    const unknown = await store();
    const oldClient = await store();
    expect(await as.mutation(api.holmSync.inspoUrl, { fileId: oldClient })).toEqual(expect.any(String));
    expect(await claims()).toHaveLength(0);
    expect(await sweep(Date.now() + 60 * DAY)).toEqual({ deleted: 0, adopted: 0 });
    expect(await exists(unknown)).toBe(true);
    expect(await exists(oldClient)).toBe(true);
  });

  it('adopts instead of deleting when the saved collages still use a photo whose adoption was missed', async () => {
    const { t, user, store, exists, claims, sweep } = await setup();
    const { as, userId } = await user('designer@studio.com');
    const fileId = await store();
    const { url } = await studioUpload(as, fileId);
    // Saved by a path that did not adopt (for example, before the claim landed).
    await t.run((ctx) => ctx.db.insert('holmUserState', { userId, key: 'collages', value: [collage('c1', url)], updatedAt: 1 }));
    expect(await sweep(Date.now() + 8 * DAY)).toEqual({ deleted: 0, adopted: 1 });
    expect(await exists(fileId)).toBe(true);
    expect((await claims())[0].adoptedAt).toEqual(expect.any(Number));
  });

  it("refuses to claim an older file, another user's claimed file, a board cover or a non-image", async () => {
    vi.useFakeTimers();
    const { t, user, store, claims } = await setup();
    const owner = await user('owner@studio.com');
    const other = await user('other@studio.com');

    const stale = await store();
    vi.setSystemTime(Date.now() + 16 * 60_000);
    expect(await owner.as.mutation(api.holmSync.claimStudioUpload, { fileId: stale })).toBe(false);

    const fresh = await store();
    expect(await owner.as.mutation(api.holmSync.claimStudioUpload, { fileId: fresh })).toBe(true);
    expect(await owner.as.mutation(api.holmSync.claimStudioUpload, { fileId: fresh })).toBe(true);
    expect(await other.as.mutation(api.holmSync.claimStudioUpload, { fileId: fresh })).toBe(false);

    const cover = await store('image/png');
    await t.run((ctx) => ctx.db.insert('holmCoverUploads', { userId: owner.userId, storageId: cover, createdAt: Date.now() }));
    expect(await owner.as.mutation(api.holmSync.claimStudioUpload, { fileId: cover })).toBe(false);
    expect(await owner.as.mutation(api.holmSync.claimStudioUpload, { fileId: await store('image/svg+xml') })).toBe(false);

    expect((await claims()).map((c) => [c.userId, c.storageId])).toEqual([[owner.userId, fresh]]);
  });

  it('sweeps in bounded batches and continues until the backlog is gone', async () => {
    vi.useFakeTimers();
    const { t, user, store, claims } = await setup();
    const { as } = await user('designer@studio.com');
    for (let i = 0; i < STUDIO_UPLOAD_SWEEP_BATCH + 3; i++) await studioUpload(as, await store());
    const first = await t.mutation(internal.holmStudioUploads.sweep, { now: Date.now() + 8 * DAY });
    expect(first.deleted).toBe(STUDIO_UPLOAD_SWEEP_BATCH);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await claims()).toHaveLength(0);
  });
});
