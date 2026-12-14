import { v } from 'convex/values';
import { internalMutation, type MutationCtx } from './_generated/server';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';

/**
 * Studio room photos go to file storage before any collage is saved, so a photo the Studio drops
 * (replaced, removed, tab closed) would otherwise stay stored forever. Only photos stored by
 * holmSync.uploadStudioPhoto get a row here: the server stores the bytes and records the row in
 * the same call, so no caller can enroll any other file. Files without a row (inspiration images,
 * covers, photos from the older upload-URL path) are never touched.
 *
 * The rule is "when in doubt, keep the file". A photo is deleted only with positive proof that
 * nothing uses it anymore:
 *   - the claim is at least 30 days old, and
 *   - the user's saved collages were saved again more than 24 hours after the claim, and
 *   - neither those collages nor any of the user's shared boards mention its URL or storage id.
 * A photo that a saved collage or shared board mentions is adopted and kept for good. Without a
 * later save, or when a user has too many shared boards to read in one transaction, the claim is
 * deferred by 30 days instead.
 *
 * Accepted limit: the proof is account-wide. If one device still holds a collage with the photo
 * that it never managed to save (offline, or over the size limit) for more than 30 days while
 * another device keeps saving collages without it, the photo is removed and that device's
 * unsaved collage loses its background.
 */
const DAY = 86_400_000;
export const STUDIO_UPLOAD_TTL_MS = 30 * DAY;
export const STUDIO_UPLOAD_SAVE_GRACE_MS = DAY;
export const STUDIO_UPLOAD_DEFER_MS = 30 * DAY;
/** Claims handled for one user in one transaction; more are picked up by the next continuation. */
export const STUDIO_UPLOAD_USER_BATCH = 50;
/** Each continuation handles one user, so this caps the users handled per daily run. */
export const MAX_STUDIO_UPLOAD_SWEEP_CONTINUATIONS = 200;
/** Shared boards read for one user; a user with more is deferred, never deleted from. */
export const SHARED_BOARD_READ_CAP = 100;
/** Approximate characters of collage and board text read for one user before deferring. */
export const REFERENCE_READ_BUDGET = 4_000_000;
/** Storage URLs looked up when a collage or board is saved; any beyond are still checked by the sweep. */
export const ADOPT_LOOKUP_CAP = 200;

const STORAGE_PATH = '/api/storage/';
const MAX_REF_LENGTH = 2048;
const STORAGE_ID = /^[a-z0-9]{30,40}$/;

const storagePath = (url: string) => {
  const i = url.indexOf(STORAGE_PATH);
  return i < 0 ? null : url.slice(i);
};

/**
 * Collects the strings in a saved value that can point at a stored file: storage URLs (without
 * query or fragment, plus their host-independent `/api/storage/…` path) and bare storage ids.
 * Nothing else is kept, so a large collage does not stay in memory as text. Returns the
 * approximate characters walked, for the read budget.
 */
export function collectStorageRefs(value: unknown, refs: Set<string>) {
  let size = 0;
  const stack: unknown[] = [value];
  while (stack.length) {
    const item = stack.pop();
    if (typeof item === 'string') {
      size += item.length;
      if (item.length > MAX_REF_LENGTH) continue;
      if (item.includes(STORAGE_PATH)) {
        const base = item.split(/[?#]/)[0];
        refs.add(base);
        const path = storagePath(base);
        if (path) refs.add(path);
      } else if (STORAGE_ID.test(item)) refs.add(item);
    } else if (Array.isArray(item)) {
      size += 8;
      for (const child of item) stack.push(child);
    } else if (item && typeof item === 'object') {
      size += 8;
      for (const child of Object.values(item)) stack.push(child);
    } else size += 8;
  }
  return size;
}

const isReferenced = (row: Doc<'holmStudioUploads'>, refs: Set<string>) =>
  refs.has(row.url) || refs.has(row.storageId) || refs.has(storagePath(row.url) ?? row.url);

/** Records a photo that holmSync.uploadStudioPhoto just stored, and returns its public URL. */
export const record = internalMutation({
  args: { userId: v.id('users'), storageId: v.id('_storage') },
  handler: async (ctx, a): Promise<string> => {
    const url = await ctx.storage.getUrl(a.storageId);
    if (!url) throw new Error('The photo did not upload. Try again.');
    const now = Date.now();
    await ctx.db.insert('holmStudioUploads', {
      userId: a.userId,
      storageId: a.storageId,
      url,
      createdAt: now,
      sweepAfter: now + STUDIO_UPLOAD_TTL_MS,
    });
    return url;
  },
});

/**
 * Marks every Studio photo that `value` (a saved collage list or shared board layout) mentions as
 * adopted, by exact URL through the by_url index. A photo is kept whichever account's saved work
 * mentions it. Returns how many claims were adopted.
 */
export async function adoptStudioUploads(ctx: MutationCtx, value: unknown) {
  const refs = new Set<string>();
  collectStorageRefs(value, refs);
  const now = Date.now();
  let lookups = 0;
  let adopted = 0;
  for (const ref of refs) {
    if (!/^https?:\/\//.test(ref)) continue;
    if (++lookups > ADOPT_LOOKUP_CAP) break;
    const rows = await ctx.db
      .query('holmStudioUploads')
      .withIndex('by_url', (q) => q.eq('url', ref))
      .take(5);
    for (const row of rows)
      if (row.adoptedAt === undefined) {
        await ctx.db.patch(row._id, { adoptedAt: now });
        adopted++;
      }
  }
  return adopted;
}

/**
 * What the user's saved work still mentions: storage refs from their saved collages and every
 * shared board they own (read by owner, so a board re-shared in place is covered however old it
 * is). `complete` is false when the boards or text exceed the read caps; nothing may be deleted then.
 */
async function savedReferences(ctx: MutationCtx, userId: Id<'users'>) {
  const refs = new Set<string>();
  const collages = await ctx.db
    .query('holmUserState')
    .withIndex('by_user_key', (q) => q.eq('userId', userId).eq('key', 'collages'))
    .unique();
  let read = collages ? collectStorageRefs(collages.value, refs) : 0;
  let boards = 0;
  let complete = true;
  for await (const board of ctx.db.query('holmSharedBoards').withIndex('by_owner', (q) => q.eq('ownerId', userId))) {
    if (++boards > SHARED_BOARD_READ_CAP || read > REFERENCE_READ_BUDGET) {
      complete = false;
      break;
    }
    read += collectStorageRefs(board.doc ?? null, refs);
    if (board.coverId) refs.add(board.coverId);
  }
  if (read > REFERENCE_READ_BUDGET) complete = false;
  return { refs, lastCollagesSave: collages?.updatedAt ?? null, complete };
}

type SweepResult = { userId: Id<'users'> | null; deleted: number; adopted: number; deferred: number };

/** Applies the deletion rule to one user's due claims. Every claim leaves the due range. */
async function sweepUser(ctx: MutationCtx, userId: Id<'users'>, due: Doc<'holmStudioUploads'>[], now: number) {
  const result: SweepResult = { userId, deleted: 0, adopted: 0, deferred: 0 };
  const saved = await savedReferences(ctx, userId);
  for (const row of due) {
    // A mention is proof of use even when the read stopped early.
    if (isReferenced(row, saved.refs)) {
      await ctx.db.patch(row._id, { adoptedAt: now });
      result.adopted++;
      continue;
    }
    const provenUnused =
      saved.complete &&
      now >= row.createdAt + STUDIO_UPLOAD_TTL_MS &&
      saved.lastCollagesSave !== null &&
      saved.lastCollagesSave > row.createdAt + STUDIO_UPLOAD_SAVE_GRACE_MS;
    if (!provenUnused) {
      const sweepAfter = Math.max(now + STUDIO_UPLOAD_DEFER_MS, row.createdAt + STUDIO_UPLOAD_TTL_MS);
      await ctx.db.patch(row._id, { sweepAfter });
      result.deferred++;
      continue;
    }
    if (await ctx.db.system.get(row.storageId)) await ctx.storage.delete(row.storageId);
    await ctx.db.delete(row._id);
    result.deleted++;
  }
  return result;
}

const dueRows = (ctx: MutationCtx, now: number) =>
  ctx.db
    .query('holmStudioUploads')
    .withIndex('by_adopted_sweep', (q) => q.eq('adoptedAt', undefined).lte('sweepAfter', now));

/**
 * Daily sweep, one user per transaction: takes the user of the oldest due claim, handles up to
 * STUDIO_UPLOAD_USER_BATCH of their due claims, and schedules a continuation while due claims
 * remain (at most MAX_STUDIO_UPLOAD_SWEEP_CONTINUATIONS per run). Handled claims are deleted,
 * adopted or pushed 30 days ahead, so they leave the head of the index and retries are idempotent.
 */
export const sweep = internalMutation({
  args: { now: v.optional(v.number()), continuationsRemaining: v.optional(v.number()) },
  handler: async (ctx, a): Promise<SweepResult> => {
    const now = a.now ?? Date.now();
    const head = await dueRows(ctx, now).first();
    if (!head) return { userId: null, deleted: 0, adopted: 0, deferred: 0 };
    const due = await ctx.db
      .query('holmStudioUploads')
      .withIndex('by_user_adopted_sweep', (q) =>
        q.eq('userId', head.userId).eq('adoptedAt', undefined).lte('sweepAfter', now)
      )
      .take(STUDIO_UPLOAD_USER_BATCH);
    const result = await sweepUser(ctx, head.userId, due, now);
    const remaining = Math.min(
      Math.max(Math.floor(a.continuationsRemaining ?? MAX_STUDIO_UPLOAD_SWEEP_CONTINUATIONS), 0),
      MAX_STUDIO_UPLOAD_SWEEP_CONTINUATIONS
    );
    if (remaining > 0 && (await dueRows(ctx, now).first()))
      await ctx.scheduler.runAfter(0, internal.holmStudioUploads.sweep, { now, continuationsRemaining: remaining - 1 });
    return result;
  },
});
