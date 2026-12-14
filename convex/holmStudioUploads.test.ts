// @vitest-environment node
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { blankCommerceDraft } from '../lib/commerce';
import * as holmSync from './holmSync';
import * as holmStudioUploads from './holmStudioUploads';
import {
  SHARED_BOARD_READ_CAP,
  STUDIO_UPLOAD_DEFER_MS,
  STUDIO_UPLOAD_TTL_MS,
  STUDIO_UPLOAD_USER_BATCH,
} from './holmStudioUploads';

const modules = import.meta.glob(['./**/*.ts', './_generated/*.js']);
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 1);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => {
  vi.useRealTimers();
});

const at = (ms: number) => vi.setSystemTime(ms);
const collage = (id: string, img: string) => ({ id, title: 'Living room', els: [], bg: { img } });
// convex-test derives a file's URL from its content hash, so every test photo gets distinct bytes
// (real storage URLs are unique per file).
let photoSeq = 0;
const photo = (type = 'image/jpeg', size = 512) => {
  const bytes = new Uint8Array(size);
  if (size >= 4) new DataView(bytes.buffer).setUint32(0, ++photoSeq);
  return { bytes: bytes.buffer, type };
};

function setup() {
  const t = convexTest(schema, modules);
  const user = async (email: string) => {
    const userId = await t.run((ctx) => ctx.db.insert('users', { email }));
    const as = t.withIdentity({ subject: `${userId}|session` });
    return {
      userId,
      as,
      upload: () => as.action(api.holmSync.uploadStudioPhoto, photo()),
      saveCollages: (value: unknown) => as.mutation(api.holmSync.save, { key: 'collages', value }),
    };
  };
  const exists = (id: Id<'_storage'>) => t.run(async (ctx) => (await ctx.db.system.get(id)) !== null);
  const claims = () => t.run((ctx) => ctx.db.query('holmStudioUploads').collect());
  const claim = (storageId: Id<'_storage'>) =>
    t.run((ctx) => ctx.db.query('holmStudioUploads').withIndex('by_storage', (q) => q.eq('storageId', storageId)).unique());
  const sweep = (now: number, continuationsRemaining?: number) =>
    t.mutation(internal.holmStudioUploads.sweep, { now, continuationsRemaining });
  const product = () =>
    t.run((ctx) =>
      ctx.db.insert('commerceProducts', {
        provider: 'owner_managed',
        sourceKey: `owner:${Math.random()}`,
        draft: blankCommerceDraft(),
        revision: 1,
        updatedAt: 1,
      })
    );
  return { t, user, exists, claims, claim, sweep, product };
}

describe('Studio photo provenance', () => {
  it('records only photos the upload action stored itself, due 30 days later', async () => {
    const { user, exists, claims } = setup();
    const designer = await user('designer@studio.com');
    const { storageId, url } = await designer.upload();
    expect(url).toMatch(/^https?:\/\//);
    expect(await exists(storageId)).toBe(true);
    expect(await claims()).toEqual([
      expect.objectContaining({ userId: designer.userId, storageId, url, createdAt: T0, sweepAfter: T0 + STUDIO_UPLOAD_TTL_MS }),
    ]);
  });

  it('refuses unsupported, empty or oversized photos and signed-out callers without recording anything', async () => {
    const { t, user, claims } = setup();
    const designer = await user('designer@studio.com');
    for (const bad of [photo('image/svg+xml'), photo('image/gif'), photo('image/jpeg', 0), photo('image/png', holmSync.MAX_PHOTO_BYTES + 1)])
      await expect(designer.as.action(api.holmSync.uploadStudioPhoto, bad)).rejects.toThrow(/could not be used/);
    await expect(t.action(api.holmSync.uploadStudioPhoto, photo())).rejects.toThrow(/Sign in/);
    expect(await claims()).toHaveLength(0);
  });

  it('exposes no public way to enroll an arbitrary storage id', () => {
    expect('claimStudioUpload' in holmSync).toBe(false);
    const registered = Object.entries(holmStudioUploads as Record<string, unknown>).filter(
      (entry): entry is [string, object] =>
        typeof entry[1] === 'function' && ('isPublic' in entry[1] || 'isInternal' in entry[1])
    );
    expect(registered.map(([name]) => name).sort()).toEqual(['record', 'sweep']);
    for (const [name, fn] of registered) expect({ name, isPublic: 'isPublic' in fn }).toEqual({ name, isPublic: false });
  });

  it('never records or sweeps photos from the older upload-URL path (deploy-skew fallback)', async () => {
    const { t, user, exists, claims, sweep } = setup();
    const designer = await user('designer@studio.com');
    // What a client does against a server without uploadStudioPhoto: store, then ask for the URL.
    const fileId = await t.run((ctx) => ctx.storage.store(new Blob([new Uint8Array(512)], { type: 'image/jpeg' })));
    await t.run((ctx) => (ctx.db as unknown as { patch(id: unknown, v: object): Promise<void> }).patch(fileId, { contentType: 'image/jpeg' }));
    expect(await designer.as.mutation(api.holmSync.inspoUploadUrl, {})).toEqual(expect.any(String));
    const url = await designer.as.mutation(api.holmSync.inspoUrl, { fileId });
    expect(url).toEqual(expect.any(String));
    at(T0 + 2 * DAY);
    await designer.saveCollages([collage('c1', 'data:image/png;base64,AA')]);
    expect(await claims()).toHaveLength(0);
    expect(await sweep(T0 + 365 * DAY)).toEqual({ userId: null, deleted: 0, adopted: 0, deferred: 0 });
    expect(await exists(fileId)).toBe(true);
  });
});

describe('Studio photo deletion rule', () => {
  it('deletes only after 30 days and a collage save more than 24 hours after the upload that no longer uses it', async () => {
    const { user, exists, claim, sweep } = setup();
    const designer = await user('designer@studio.com');
    const { storageId } = await designer.upload();
    at(T0 + 2 * DAY);
    await designer.saveCollages([collage('c1', 'data:image/png;base64,AA')]);

    // Not due before 30 days: the sweep finds nothing.
    expect(await sweep(T0 + STUDIO_UPLOAD_TTL_MS - 1)).toEqual({ userId: null, deleted: 0, adopted: 0, deferred: 0 });
    expect(await exists(storageId)).toBe(true);

    expect(await sweep(T0 + STUDIO_UPLOAD_TTL_MS + 1)).toEqual({ userId: designer.userId, deleted: 1, adopted: 0, deferred: 0 });
    expect(await exists(storageId)).toBe(false);
    expect(await claim(storageId)).toBeNull();
  });

  it('defers instead of deleting when there is no collage save after the 24-hour grace', async () => {
    const { user, exists, claim, sweep } = setup();
    const designer = await user('designer@studio.com');
    const first = await designer.upload();
    const now = T0 + 31 * DAY;

    // No collages saved at all.
    expect(await sweep(now)).toMatchObject({ deleted: 0, deferred: 1 });
    expect(await exists(first.storageId)).toBe(true);
    expect((await claim(first.storageId))?.sweepAfter).toBe(now + STUDIO_UPLOAD_DEFER_MS);

    // A save inside the grace window is not proof either (the upload may still have been in flight).
    at(T0 + 40 * DAY);
    const second = await designer.upload();
    at(T0 + 40 * DAY + 3_600_000);
    await designer.saveCollages([collage('c1', 'data:image/png;base64,AA')]);
    expect(await sweep(T0 + 71 * DAY)).toMatchObject({ deleted: 1, deferred: 1 });
    // The first photo now has a qualifying later save and goes; the second does not yet and stays.
    expect(await exists(first.storageId)).toBe(false);
    expect(await exists(second.storageId)).toBe(true);

    // Once a later save lands, the deferred photo goes at its next turn.
    at(T0 + 80 * DAY);
    await designer.saveCollages([collage('c1', 'data:image/png;base64,BB')]);
    expect(await sweep(T0 + 102 * DAY)).toMatchObject({ deleted: 1, deferred: 0 });
    expect(await exists(second.storageId)).toBe(false);
  });

  it('keeps a photo a saved collage uses, adopting it by exact URL on save', async () => {
    const { user, exists, claim, sweep } = setup();
    const designer = await user('designer@studio.com');
    const { storageId, url } = await designer.upload();
    await designer.saveCollages([collage('c1', url)]);
    expect((await claim(storageId))?.adoptedAt).toBe(T0);
    // Even after the collage moves on, an adopted photo is kept.
    at(T0 + 2 * DAY);
    await designer.saveCollages([collage('c1', 'data:image/png;base64,AA')]);
    expect(await sweep(T0 + 90 * DAY)).toEqual({ userId: null, deleted: 0, adopted: 0, deferred: 0 });
    expect(await exists(storageId)).toBe(true);
  });

  it('adopts in the sweep when the saved collages mention the photo but adoption was missed', async () => {
    const { t, user, exists, claim, sweep } = setup();
    const designer = await user('designer@studio.com');
    const { storageId, url } = await designer.upload();
    // A save that skipped adoption (written directly), with the URL carrying a query string.
    await t.run((ctx) =>
      ctx.db.insert('holmUserState', { userId: designer.userId, key: 'collages', value: [collage('c1', `${url}?v=2`)], updatedAt: T0 + 5 * DAY })
    );
    expect(await sweep(T0 + 31 * DAY)).toMatchObject({ adopted: 1, deleted: 0 });
    expect(await exists(storageId)).toBe(true);
    expect((await claim(storageId))?.adoptedAt).toBe(T0 + 31 * DAY);
  });

  it('defers a user whose shared boards exceed the read cap instead of deleting', async () => {
    const { t, user, exists, claim, sweep, product } = setup();
    const designer = await user('designer@studio.com');
    const { storageId } = await designer.upload();
    const productId = await product();
    await t.run(async (ctx) => {
      for (let i = 0; i <= SHARED_BOARD_READ_CAP; i++)
        await ctx.db.insert('holmSharedBoards', {
          slug: `board${String(i).padStart(7, '0')}`,
          ownerId: designer.userId,
          title: 'Board',
          mode: 'presentation',
          by: 'Designer',
          items: [{ productId }],
          createdAt: T0 - i,
        });
    });
    at(T0 + 2 * DAY);
    await designer.saveCollages([collage('c1', 'data:image/png;base64,AA')]);
    const now = T0 + 31 * DAY;
    expect(await sweep(now)).toMatchObject({ deleted: 0, deferred: 1 });
    expect(await exists(storageId)).toBe(true);
    expect((await claim(storageId))?.sweepAfter).toBe(now + STUDIO_UPLOAD_DEFER_MS);
  });
});

describe('Studio photo adoption by exact URL', () => {
  it('adopts the right claim among more than 100 pending ones', async () => {
    const { user, claims } = setup();
    const designer = await user('designer@studio.com');
    const uploads = [];
    for (let i = 0; i < 120; i++) {
      at(T0 + i * 1000);
      uploads.push(await designer.upload());
    }
    const last = uploads.at(-1)!;
    await designer.saveCollages([collage('c1', last.url)]);
    const adopted = (await claims()).filter((c) => c.adoptedAt !== undefined);
    expect(adopted.map((c) => c.storageId)).toEqual([last.storageId]);
  });

  it('adopts through a shared board updated in place, and the sweep reads old boards re-shared in place', async () => {
    const { t, user, exists, claim, sweep, product } = setup();
    const designer = await user('designer@studio.com');
    const productId = await product();
    const share = (doc: unknown) =>
      designer.as.mutation(api.holmSync.shareBoard, { title: 'Living room', mode: 'presentation', items: [{ productId }], boardKey: 'c1', doc });
    await share({ bg: { img: 'data:image/png;base64,AA' } });

    // Re-shared in place with the Studio photo: adopted on the spot.
    const a = await designer.upload();
    at(T0 + DAY);
    await share({ bg: { img: a.url } });
    expect((await claim(a.storageId))?.adoptedAt).toBe(T0 + DAY);

    // A board shared long ago and updated in place without adoption, behind many newer boards.
    const b = await designer.upload();
    await t.run(async (ctx) => {
      for (let i = 0; i < 40; i++)
        await ctx.db.insert('holmSharedBoards', {
          slug: `newer${String(i).padStart(7, '0')}`,
          ownerId: designer.userId,
          title: 'Board',
          mode: 'shop',
          by: 'Designer',
          items: [{ productId }],
          createdAt: T0 + DAY + i,
        });
      const old = await ctx.db
        .query('holmSharedBoards')
        .withIndex('by_owner_key', (q) => q.eq('ownerId', designer.userId).eq('boardKey', 'c1').eq('mode', 'presentation'))
        .unique();
      await ctx.db.patch(old!._id, { doc: { bg: { img: b.url } }, updatedAt: T0 + 3 * DAY });
    });
    at(T0 + 3 * DAY);
    await designer.saveCollages([collage('c1', 'data:image/png;base64,AA')]);
    expect(await sweep(T0 + 32 * DAY)).toMatchObject({ adopted: 1, deleted: 0 });
    expect(await exists(b.storageId)).toBe(true);
  });
});

describe('Studio photo sweep is bounded', () => {
  it('handles one user per transaction and continues through every due user', async () => {
    const { t, user, exists, claims, sweep } = setup();
    const owner = await user('owner@studio.com');
    const other = await user('other@studio.com');
    // The owner has more claims than one batch and no later save: all deferred, none deleted.
    const owned = [];
    for (let i = 0; i < STUDIO_UPLOAD_USER_BATCH + 5; i++) owned.push(await owner.upload());
    // The other user's photo is provably unused.
    at(T0 + 1000);
    const theirs = await other.upload();
    at(T0 + 2 * DAY);
    await other.saveCollages([collage('c1', 'data:image/png;base64,AA')]);

    const now = T0 + 31 * DAY;
    const first = await sweep(now);
    expect(first).toEqual({ userId: owner.userId, deleted: 0, adopted: 0, deferred: STUDIO_UPLOAD_USER_BATCH });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(await exists(theirs.storageId)).toBe(false);
    for (const { storageId } of owned) expect(await exists(storageId)).toBe(true);
    const left = await claims();
    expect(left).toHaveLength(owned.length);
    expect(left.every((c) => c.sweepAfter === now + STUDIO_UPLOAD_DEFER_MS)).toBe(true);
  });

  it('stops scheduling when the continuation budget is spent', async () => {
    const { t, user, exists, sweep } = setup();
    const a = await user('a@studio.com');
    const b = await user('b@studio.com');
    const pa = await a.upload();
    const pb = await b.upload();
    at(T0 + 2 * DAY);
    await a.saveCollages([]);
    await b.saveCollages([]);
    expect(await sweep(T0 + 31 * DAY, 0)).toMatchObject({ deleted: 1 });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    // Only one of the two users was handled in this run.
    expect([await exists(pa.storageId), await exists(pb.storageId)].filter(Boolean)).toHaveLength(1);
  });
});
