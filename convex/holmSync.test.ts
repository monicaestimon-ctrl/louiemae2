// @vitest-environment node
/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { api } from './_generated/api';
import { MAX_BYTES, MAX_PHOTO_BYTES } from './holmSync';
import { mergeValue } from '../trade/holmMerge';

const modules = import.meta.glob(['./**/*.ts', './_generated/*.js']);

async function signedIn() {
  const t = convexTest(schema, modules);
  const userId = await t.run((ctx) => ctx.db.insert('users', { email: 'designer@studio.com' }));
  return { t, userId, as: t.withIdentity({ subject: `${userId}|session` }) };
}

const board = (id: string, title: string, updatedAt: number) => ({ id, title, sections: [], pins: [], updatedAt });

describe('holmSync versions', () => {
  it('keeps saves from clients without expectedVersion working and advances the version', async () => {
    const { as } = await signedIn();
    expect(await as.mutation(api.holmSync.save, { key: 'boards', value: [board('a', 'Lobby', 1)] })).toEqual({ ok: true, version: 1 });
    expect(await as.mutation(api.holmSync.save, { key: 'boards', value: [board('a', 'Lobby v2', 2)] })).toEqual({ ok: true, version: 2 });
    const loaded = (await as.query(api.holmSync.load, {})) as Record<string, any>;
    expect(loaded.boards).toEqual([board('a', 'Lobby v2', 2)]);
    expect(loaded._sync.boards).toEqual({ version: 2, tombstones: [] });
    expect(loaded._sync.tray).toEqual({ version: 0, tombstones: [] });
  });

  it('reads rows saved before versions as version 0 without rewriting them', async () => {
    const { t, as, userId } = await signedIn();
    await t.run((ctx) => ctx.db.insert('holmUserState', { userId, key: 'tray', value: { projects: [] }, updatedAt: 5 }));
    const loaded = (await as.query(api.holmSync.load, {})) as Record<string, any>;
    expect(loaded._sync.tray.version).toBe(0);
    const row = await t.run((ctx) => ctx.db.query('holmUserState').first());
    expect(row?.version).toBeUndefined();
    expect(await as.mutation(api.holmSync.save, { key: 'tray', value: { projects: [] }, expectedVersion: 0 })).toEqual({ ok: true, version: 1 });
  });

  it('returns a conflict to a second tab, which merges by id and saves both boards', async () => {
    const { as } = await signedIn();
    // Tab A and tab B both loaded version 0, then each created a different board.
    expect(await as.mutation(api.holmSync.save, { key: 'boards', value: [board('a', 'From tab A', 10)], expectedVersion: 0 })).toEqual({ ok: true, version: 1 });
    const mine = [board('b', 'From tab B', 11)];
    const conflict = (await as.mutation(api.holmSync.save, { key: 'boards', value: mine, expectedVersion: 0 })) as any;
    expect(conflict).toMatchObject({ ok: false, conflict: true, currentVersion: 1, currentValue: [board('a', 'From tab A', 10)] });

    const merged = mergeValue('boards', mine, conflict.currentValue, conflict.tombstones);
    expect(await as.mutation(api.holmSync.save, { key: 'boards', value: merged, expectedVersion: conflict.currentVersion })).toEqual({ ok: true, version: 2 });
    const loaded = (await as.query(api.holmSync.load, {})) as Record<string, any>;
    expect(loaded.boards.map((b: { id: string }) => b.id).sort()).toEqual(['a', 'b']);
  });

  it('keeps deleted ids so another device does not bring them back', async () => {
    const { as } = await signedIn();
    await as.mutation(api.holmSync.save, { key: 'boards', value: [board('a', 'Keep', 1), board('b', 'Gone', 1)], expectedVersion: 0 });
    await as.mutation(api.holmSync.save, { key: 'boards', value: [board('a', 'Keep', 1)], expectedVersion: 1, tombstones: [{ id: 'b', at: 50 }] });
    // A device that still holds board b, unedited since the delete, saves against the old version.
    const stale = [board('a', 'Keep', 1), board('b', 'Gone', 1)];
    const conflict = (await as.mutation(api.holmSync.save, { key: 'boards', value: stale, expectedVersion: 1 })) as any;
    expect(conflict.tombstones).toEqual([{ id: 'b', at: 50 }]);
    const merged = mergeValue('boards', stale, conflict.currentValue, conflict.tombstones) as { id: string }[];
    expect(merged.map((b) => b.id)).toEqual(['a']);
  });

  it('reports a value over the account limit instead of throwing, and keeps the saved value', async () => {
    const { as } = await signedIn();
    await as.mutation(api.holmSync.save, { key: 'collages', value: [{ id: 'c1' }], expectedVersion: 0 });
    const huge = [{ id: 'c2', note: String.fromCharCode(233).repeat(MAX_BYTES / 2) }];
    expect(await as.mutation(api.holmSync.save, { key: 'collages', value: huge, expectedVersion: 1 })).toMatchObject({ ok: false, tooLarge: true, limit: MAX_BYTES });
    const loaded = (await as.query(api.holmSync.load, {})) as Record<string, any>;
    expect(loaded.collages).toEqual([{ id: 'c1' }]);
    expect(loaded._sync.collages.version).toBe(1);
  });
});

describe('holmSync photo uploads', () => {
  it('returns a URL for a JPEG, and null for an SVG or oversized file without deleting it', async () => {
    const { t, as } = await signedIn();
    // convex-test does not record a stored file's content type; set it as Convex would from the upload.
    const store = (contentType: string, size: number) =>
      t.run(async (ctx) => {
        const id = await ctx.storage.store(new Blob([new Uint8Array(size)]));
        await (ctx.db as unknown as { patch(id: unknown, value: object): Promise<void> }).patch(id, { contentType });
        return id;
      });
    const jpeg = await store('image/jpeg', 1024);
    expect(await as.mutation(api.holmSync.inspoUrl, { fileId: jpeg })).toEqual(expect.any(String));
    for (const fileId of [await store('image/svg+xml', 1024), await store('image/png', MAX_PHOTO_BYTES + 1)]) {
      expect(await as.mutation(api.holmSync.inspoUrl, { fileId })).toBeNull();
      // Nothing proves the caller uploaded it (it could be any stored document), so it stays.
      expect(await t.run((ctx) => ctx.db.system.get(fileId))).not.toBeNull();
    }
  });
});
