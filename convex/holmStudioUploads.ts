import { v } from 'convex/values';
import { internalMutation, type MutationCtx } from './_generated/server';
import { internal } from './_generated/api';
import type { Id } from './_generated/dataModel';

/**
 * Studio room photos go straight to file storage before any collage is saved, so a photo the
 * Studio drops (replaced, removed, tab closed) would otherwise stay stored forever. Each photo the
 * Studio claims gets a row here; saving a collage (or sharing a board) that uses it marks it
 * adopted, and the daily sweep removes only claimed photos that nothing adopted within 7 days.
 * Files without a row (inspiration images, covers, uploads from clients that predate claims) are
 * never touched.
 */
export const STUDIO_UPLOAD_CLAIM_WINDOW_MS = 15 * 60_000;
export const STUDIO_UPLOAD_TTL_MS = 7 * 86_400_000;
export const STUDIO_UPLOAD_SWEEP_BATCH = 25;
export const MAX_STUDIO_UPLOAD_SWEEP_CONTINUATIONS = 8;
const ADOPT_SCAN = 100;
const SHARED_BOARD_SCAN = 100;

/**
 * Records the caller's Studio photo. Only a JPEG, PNG or WebP stored in the last 15 minutes that
 * no one else has claimed (and that is not a board cover) qualifies, so an older or foreign file
 * cannot be enrolled for deletion. Returns whether the caller now owns the claim.
 */
export async function claimStudioUploadFor(
  ctx: MutationCtx,
  userId: Id<'users'>,
  storageId: Id<'_storage'>,
  maxBytes: number
) {
  const now = Date.now();
  const file = await ctx.db.system.get(storageId);
  if (
    !file ||
    file._creationTime < now - STUDIO_UPLOAD_CLAIM_WINDOW_MS ||
    !/^image\/(jpeg|png|webp)$/.test(file.contentType ?? '') ||
    file.size > maxBytes
  )
    return false;
  const existing = await ctx.db
    .query('holmStudioUploads')
    .withIndex('by_storage', (q) => q.eq('storageId', storageId))
    .first();
  if (existing) return existing.userId === userId;
  const cover = await ctx.db
    .query('holmCoverUploads')
    .withIndex('by_storage', (q) => q.eq('storageId', storageId))
    .first();
  if (cover) return false;
  const url = await ctx.storage.getUrl(storageId);
  if (!url) return false;
  await ctx.db.insert('holmStudioUploads', { userId, storageId, url, createdAt: now });
  return true;
}

/** Marks the user's pending Studio photos that `value` refers to as adopted. One index read when none are pending. */
export async function adoptStudioUploads(ctx: MutationCtx, userId: Id<'users'>, value: unknown) {
  const pending = await ctx.db
    .query('holmStudioUploads')
    .withIndex('by_user_adopted', (q) => q.eq('userId', userId).eq('adoptedAt', undefined))
    .take(ADOPT_SCAN);
  if (!pending.length) return 0;
  const text = JSON.stringify(value ?? null);
  const now = Date.now();
  let adopted = 0;
  for (const row of pending)
    if (text.includes(row.url)) {
      await ctx.db.patch(row._id, { adoptedAt: now });
      adopted++;
    }
  return adopted;
}

/** Everything a photo URL could still be used by: the saved collages and the user's shared boards. */
async function savedReferences(ctx: MutationCtx, userId: Id<'users'>) {
  const collages = await ctx.db
    .query('holmUserState')
    .withIndex('by_user_key', (q) => q.eq('userId', userId).eq('key', 'collages'))
    .unique();
  const boards = await ctx.db
    .query('holmSharedBoards')
    .withIndex('by_owner', (q) => q.eq('ownerId', userId))
    .order('desc')
    .take(SHARED_BOARD_SCAN);
  return JSON.stringify([collages?.value ?? null, boards.map((b) => b.doc ?? null)]);
}

/**
 * Daily sweep: deletes stored photos for claims that are still unadopted 7 days after the claim.
 * A claim whose URL a saved collage or shared board still uses (adoption was missed) is adopted
 * instead. Processed rows leave the range, so retries and continuations are idempotent.
 */
export const sweep = internalMutation({
  args: { now: v.optional(v.number()), continuationsRemaining: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const now = a.now ?? Date.now();
    const due = await ctx.db
      .query('holmStudioUploads')
      .withIndex('by_adopted_created', (q) => q.eq('adoptedAt', undefined).lt('createdAt', now - STUDIO_UPLOAD_TTL_MS))
      .take(STUDIO_UPLOAD_SWEEP_BATCH);
    const references = new Map<Id<'users'>, string>();
    let deleted = 0;
    let adopted = 0;
    for (const row of due) {
      let text = references.get(row.userId);
      if (text === undefined) {
        text = await savedReferences(ctx, row.userId);
        references.set(row.userId, text);
      }
      if (text.includes(row.url)) {
        await ctx.db.patch(row._id, { adoptedAt: now });
        adopted++;
        continue;
      }
      if (await ctx.db.system.get(row.storageId)) await ctx.storage.delete(row.storageId);
      await ctx.db.delete(row._id);
      deleted++;
    }
    const remaining = Math.min(
      Math.max(Math.floor(a.continuationsRemaining ?? MAX_STUDIO_UPLOAD_SWEEP_CONTINUATIONS), 0),
      MAX_STUDIO_UPLOAD_SWEEP_CONTINUATIONS
    );
    if (due.length === STUDIO_UPLOAD_SWEEP_BATCH && remaining > 0)
      await ctx.scheduler.runAfter(0, internal.holmStudioUploads.sweep, { now, continuationsRemaining: remaining - 1 });
    return { deleted, adopted };
  },
});
