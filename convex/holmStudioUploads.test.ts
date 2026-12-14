// @vitest-environment node
/* global BodyInit, TextEncoder, ReadableStream */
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
  REFERENCE_READ_BUDGET,
  SHARED_BOARD_READ_CAP,
  STUDIO_PHOTO_MAX_BYTES,
  STUDIO_UPLOAD_DAILY_LIMIT,
  STUDIO_UPLOAD_DEFER_MS,
  STUDIO_UPLOAD_TTL_MS,
  STUDIO_UPLOAD_USER_BATCH,
  collectStorageRefs,
  sniffPhotoType,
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
const MAGIC: Record<string, number[]> = {
  'image/jpeg': [0xff, 0xd8, 0xff],
  'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  'image/webp': [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50],
};
/** Bytes that start with the real signature of `kind` (JPEG unless given). */
const photoBytes = (kind = 'image/jpeg', size = 512) => {
  const bytes = new Uint8Array(size);
  bytes.set((MAGIC[kind] ?? []).slice(0, size));
  if (size >= 20) new DataView(bytes.buffer).setUint32(16, ++photoSeq);
  return bytes;
};
const ORIGIN = 'https://www.louiemae.com';
const post = (body: BodyInit | null, type = 'image/jpeg', headers: Record<string, string> = {}): RequestInit => ({
  method: 'POST',
  headers: { Origin: ORIGIN, 'Content-Type': type, ...headers },
  body,
});

function setup() {
  const t = convexTest(schema, modules);
  const user = async (email: string) => {
    const userId = await t.run((ctx) => ctx.db.insert('users', { email }));
    const as = t.withIdentity({ subject: `${userId}|session` });
    return {
      userId,
      as,
      /** Uploads through POST /holm/studio-photo, as the Studio does. */
      upload: async () => {
        const response = await as.fetch('/holm/studio-photo', post(photoBytes()));
        expect(response.status).toBe(200);
        return (await response.json()) as { storageId: Id<'_storage'>; url: string };
      },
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
  it('records only photos the upload route stored itself, due 30 days later', async () => {
    const { user, exists, claims } = setup();
    const designer = await user('designer@studio.com');
    const { storageId, url } = await designer.upload();
    expect(url).toMatch(/^https?:\/\//);
    expect(await exists(storageId)).toBe(true);
    expect(await claims()).toEqual([
      expect.objectContaining({ userId: designer.userId, storageId, url, createdAt: T0, sweepAfter: T0 + STUDIO_UPLOAD_TTL_MS }),
    ]);
  });

  it('requires a signed-in caller and an allowed origin', async () => {
    const { t, user, claims } = setup();
    const designer = await user('designer@studio.com');
    const anonymous = await t.fetch('/holm/studio-photo', post(photoBytes()));
    expect(anonymous.status).toBe(401);
    expect(await anonymous.json()).toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(anonymous.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    const foreign = await designer.as.fetch('/holm/studio-photo', post(photoBytes(), 'image/jpeg', { Origin: 'https://evil.example' }));
    expect(foreign.status).toBe(403);
    expect(foreign.headers.get('access-control-allow-origin')).toBeNull();
    expect(await claims()).toHaveLength(0);
    expect(await t.run((ctx) => ctx.db.system.query('_storage').collect())).toHaveLength(0);
  });

  it('refuses unsupported, empty, oversized or mislabelled photos without storing or recording anything', async () => {
    const { t, user, claims } = setup();
    const designer = await user('designer@studio.com');
    const refusals: [RequestInit, number][] = [
      [post(photoBytes('image/svg+xml'), 'image/svg+xml'), 415],
      [post(photoBytes('image/gif'), 'image/gif'), 415],
      [post(new Uint8Array(0)), 415],
      [post(null), 415],
      // The declared type must match the file's first bytes.
      [post(photoBytes('image/png'), 'image/jpeg'), 415],
      [post(photoBytes('image/jpeg'), 'image/webp'), 415],
      [post(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/png'), 415],
      // Too large by its Content-Length, and by its actual bytes when the header understates it.
      [post(photoBytes('image/png', 64), 'image/png', { 'Content-Length': String(STUDIO_PHOTO_MAX_BYTES + 1) }), 413],
      [post(photoBytes('image/png', STUDIO_PHOTO_MAX_BYTES + 1), 'image/png'), 413],
    ];
    for (const [init, status] of refusals) {
      const response = await designer.as.fetch('/holm/studio-photo', init);
      expect({ status: response.status, body: await response.json() }).toEqual({
        status,
        body: { code: status === 413 ? 'PHOTO_TOO_LARGE' : 'UNSUPPORTED_PHOTO', error: expect.stringMatching(/could not be used/) },
      });
    }
    expect(await claims()).toHaveLength(0);
    expect(await t.run((ctx) => ctx.db.system.query('_storage').collect())).toHaveLength(0);
    for (const kind of ['image/png', 'image/webp']) {
      const ok = await designer.as.fetch('/holm/studio-photo', post(photoBytes(kind), kind));
      expect(ok.status).toBe(200);
    }
    expect(sniffPhotoType(photoBytes('image/webp'))).toBe('image/webp');
    expect(sniffPhotoType(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]))).toBeNull();
  });

  it('answers a narrow CORS preflight for the site origins only', async () => {
    const { t } = setup();
    const preflight = (origin: string) =>
      t.fetch('/holm/studio-photo', {
        method: 'OPTIONS',
        headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization, content-type' },
      });
    const ok = await preflight(ORIGIN);
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(ok.headers.get('access-control-allow-methods')).toBe('POST, OPTIONS');
    expect(ok.headers.get('access-control-allow-headers')).toBe('Authorization, Content-Type');
    expect(ok.headers.get('vary')).toBe('Origin');
    const denied = await preflight('https://evil.example');
    expect(denied.status).toBe(403);
    expect(denied.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('caps each account at the daily limit over a rolling 24 hours, checked before storing', async () => {
    const { t, user, claims } = setup();
    const designer = await user('designer@studio.com');
    const other = await user('other@studio.com');
    for (let i = 0; i < STUDIO_UPLOAD_DAILY_LIMIT; i++) {
      at(T0 + i * 60_000);
      await designer.upload();
    }
    const stored = async () => (await t.run((ctx) => ctx.db.system.query('_storage').collect())).length;
    const before = await stored();
    const limited = await designer.as.fetch('/holm/studio-photo', post(photoBytes()));
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({ code: 'RATE_LIMITED', error: expect.stringMatching(/tomorrow/) });
    expect(await stored()).toBe(before);
    // Another account is not affected, and the first upload leaving the window frees one slot.
    await other.upload();
    at(T0 + DAY + 1);
    await designer.upload();
    expect((await designer.as.fetch('/holm/studio-photo', post(photoBytes()))).status).toBe(429);
    expect(await claims()).toHaveLength(STUDIO_UPLOAD_DAILY_LIMIT + 2);
  });

  it('deletes the stored file when recording fails (a parallel upload reached the limit first)', async () => {
    const { t, user, claims } = setup();
    const designer = await user('designer@studio.com');
    const files = async () => (await t.run((ctx) => ctx.db.system.query('_storage').collect())).length;
    // The body is read after the pre-check passes; while it streams, other uploads fill the day's limit.
    const fillWhileStreaming = new ReadableStream<Uint8Array>({
      async pull(controller) {
        await t.run(async (ctx) => {
          for (let i = 0; i < STUDIO_UPLOAD_DAILY_LIMIT; i++) {
            const storageId = await ctx.storage.store(new Blob([photoBytes()], { type: 'image/jpeg' }));
            await ctx.db.insert('holmStudioUploads', {
              userId: designer.userId,
              storageId,
              url: `https://convex.test/api/storage/parallel-${i}`,
              createdAt: T0,
              sweepAfter: T0 + STUDIO_UPLOAD_TTL_MS,
            });
          }
        });
        controller.enqueue(photoBytes());
        controller.close();
      },
    });
    const response = await designer.as.fetch('/holm/studio-photo', { ...post(fillWhileStreaming), duplex: 'half' } as RequestInit);
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ code: 'RATE_LIMITED' });
    // Only the parallel uploads' files remain: the route's own file was deleted.
    expect(await files()).toBe(STUDIO_UPLOAD_DAILY_LIMIT);
    expect(await claims()).toHaveLength(STUDIO_UPLOAD_DAILY_LIMIT);
  });

  it('exposes no public way to enroll an arbitrary storage id', () => {
    expect('claimStudioUpload' in holmSync).toBe(false);
    const registered = Object.entries(holmStudioUploads as Record<string, unknown>).filter(
      (entry): entry is [string, object] =>
        typeof entry[1] === 'function' && ('isPublic' in entry[1] || 'isInternal' in entry[1])
    );
    expect(registered.map(([name]) => name).sort()).toEqual(['canUpload', 'record', 'sweep']);
    for (const [name, fn] of registered) expect({ name, isPublic: 'isPublic' in fn }).toEqual({ name, isPublic: false });
  });

  it('never records or sweeps photos from the older upload-URL path (deploy-skew fallback)', async () => {
    const { t, user, exists, claims, sweep } = setup();
    const designer = await user('designer@studio.com');
    // What a client does against a server without the studio-photo route: store, then ask for the URL.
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

describe('Studio photo sweep read budget', () => {
  it('counts object keys as well as values', () => {
    expect(collectStorageRefs({ ['k'.repeat(5000)]: 1 }, new Set())).toBeGreaterThanOrEqual(5000);
  });

  it('defers instead of deleting when collage and board text (items included) exceed the read budget', async () => {
    const { t, user, exists, claim, sweep, product } = setup();
    const designer = await user('designer@studio.com');
    const { storageId } = await designer.upload();
    const productId = await product();
    const note = 'n'.repeat(700_000);
    const boards = Math.ceil(REFERENCE_READ_BUDGET / note.length) + 1;
    expect(boards).toBeLessThan(SHARED_BOARD_READ_CAP);
    await t.run(async (ctx) => {
      for (let i = 0; i < boards; i++)
        await ctx.db.insert('holmSharedBoards', {
          slug: `board${String(i).padStart(7, '0')}`,
          ownerId: designer.userId,
          title: 'Board',
          mode: 'presentation',
          by: 'Designer',
          items: [{ productId, note }],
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
      at(T0 + i * 30 * 60_000);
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
    // Spaced out so the uploads stay under the daily limit.
    for (let i = 0; i < STUDIO_UPLOAD_USER_BATCH + 5; i++) {
      at(T0 + i * 30 * 60_000);
      owned.push(await owner.upload());
    }
    // The other user's photo is provably unused.
    at(T0 + 1000);
    const theirs = await other.upload();
    at(T0 + 2 * DAY);
    await other.saveCollages([collage('c1', 'data:image/png;base64,AA')]);

    // Every owner claim (the last uploaded about 27 hours after the first) is due by now.
    const now = T0 + 32 * DAY;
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
