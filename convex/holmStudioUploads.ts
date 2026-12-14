import { ConvexError, v } from 'convex/values';
import { getAuthUserId } from '@convex-dev/auth/server';
import { httpAction, internalMutation, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from './_generated/server';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';

/**
 * Studio room photos go to file storage before any collage is saved, so a photo the Studio drops
 * (replaced, removed, tab closed) would otherwise stay stored forever. Only photos stored by
 * the POST /holm/studio-photo route (studioPhotoUpload below) get a row here: the server stores the
 * request body and records the row in the same request, so no caller can enroll any other file.
 * Files without a row (inspiration images, covers, photos from the older upload-URL path) are
 * never touched.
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
 *
 * Accepted limit: Undo can bring back a photo the Studio replaced. If that photo was never in a
 * saved collage or shared board and the sweep has since removed it (30+ days after upload, after
 * later collage saves without it), the restored background no longer loads.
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
export const SHARED_BOARD_READ_CAP = 50;
/**
 * Approximate characters (keys and values) of collage and board documents read for one user before
 * deferring. Even at 3 bytes a character plus one more 1 MiB board read past the budget, the sweep
 * stays far below Convex's 16 MiB read limit per transaction.
 */
export const REFERENCE_READ_BUDGET = 2_000_000;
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
      for (const [key, child] of Object.entries(item)) {
        size += key.length;
        stack.push(child);
      }
    } else size += 8;
  }
  return size;
}

const isReferenced = (row: Doc<'holmStudioUploads'>, refs: Set<string>) =>
  refs.has(row.url) || refs.has(row.storageId) || refs.has(storagePath(row.url) ?? row.url);

/** Studio photos one account may store in any rolling 24 hours. */
export const STUDIO_UPLOAD_DAILY_LIMIT = 50;

const uploadsInLastDay = (ctx: QueryCtx, userId: Id<'users'>, now: number) =>
  ctx.db
    .query('holmStudioUploads')
    .withIndex('by_user_created', (q) => q.eq('userId', userId).gt('createdAt', now - DAY))
    .take(STUDIO_UPLOAD_DAILY_LIMIT)
    .then((rows) => rows.length);

/** Whether the user may store another Studio photo now; checked before the route stores anything. */
export const canUpload = internalQuery({
  args: { userId: v.id('users') },
  handler: async (ctx, a) => (await uploadsInLastDay(ctx, a.userId, Date.now())) < STUDIO_UPLOAD_DAILY_LIMIT,
});

/**
 * Records a photo that the studio-photo route just stored, and returns its public URL. The daily
 * limit is checked again here, in the same transaction as the insert, so parallel uploads cannot
 * pass it together; the route then deletes the stored file.
 */
export const record = internalMutation({
  args: { userId: v.id('users'), storageId: v.id('_storage') },
  handler: async (ctx, a): Promise<string> => {
    const now = Date.now();
    if ((await uploadsInLastDay(ctx, a.userId, now)) >= STUDIO_UPLOAD_DAILY_LIMIT)
      throw new ConvexError({ code: 'RATE_LIMITED' });
    const url = await ctx.storage.getUrl(a.storageId);
    if (!url) throw new Error('The photo did not upload. Try again.');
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
    // The whole board counts toward the budget (items included); its doc and cover hold the refs.
    read += collectStorageRefs(board, refs);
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

// ---------- POST /holm/studio-photo ----------
// The photo travels as the raw request body, never as a function argument.

/** Largest Studio photo accepted; the client re-encodes larger ones before sending. */
export const STUDIO_PHOTO_MAX_BYTES = 8 * 1024 * 1024;
export const STUDIO_PHOTO_PATH = '/holm/studio-photo';
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
type PhotoType = (typeof PHOTO_TYPES)[number];
const ORIGINS = new Set(['https://louiemae.com', 'https://www.louiemae.com', 'http://localhost:3000', 'http://localhost:5173']);

/** The image type a file's first bytes prove, or null: JPEG FF D8 FF, PNG's 8-byte signature, RIFF....WEBP. */
export function sniffPhotoType(bytes: Uint8Array): PhotoType | null {
  const at = (offset: number, sig: number[]) => sig.every((b, i) => bytes[offset + i] === b);
  if (at(0, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (at(0, [0x52, 0x49, 0x46, 0x46]) && at(8, [0x57, 0x45, 0x42, 0x50])) return 'image/webp';
  return null;
}

const corsOrigin = (request: Request) => {
  const origin = request.headers.get('origin');
  return origin && ORIGINS.has(origin) ? origin : null;
};

const reply = (status: number, origin: string | null, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      Vary: 'Origin',
      ...(origin ? { 'Access-Control-Allow-Origin': origin } : {}),
    },
  });

const RATE_LIMITED = 'You have saved a lot of room photos today. This one stays on this device; try again tomorrow.';
const UNUSABLE = 'This photo could not be used. Try a JPEG, PNG or WebP under 8 MB.';

/** Reads at most `max` bytes of the body; null when it is longer. */
async function readBounded(request: Request, max: number) {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export const studioPhotoOptions = httpAction(async (_ctx, request) => {
  const origin = corsOrigin(request);
  if (!origin) return reply(403, null, { code: 'FORBIDDEN', error: 'Origin not allowed.' });
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '600',
      'Cache-Control': 'no-store',
      Vary: 'Origin',
    },
  });
});

/**
 * Stores a signed-in user's Studio room photo and records it, so the daily sweep only ever covers
 * files this route stored. Answers { storageId, url }, or { code, error } with a 4xx/5xx status.
 */
export const studioPhotoUpload = httpAction(async (ctx, request) => {
  const origin = corsOrigin(request);
  if (request.headers.has('origin') && !origin) return reply(403, null, { code: 'FORBIDDEN', error: 'Origin not allowed.' });
  // Every answer past the origin check carries CORS headers, so the client never mistakes a
  // server-side failure for an absent route and silently falls back to the unrecorded path.
  try {
    return await storeStudioPhoto(ctx, request, origin);
  } catch {
    return reply(503, origin, { code: 'UNAVAILABLE', error: 'The photo could not be saved right now. Try again.' });
  }
});

async function storeStudioPhoto(ctx: ActionCtx, request: Request, origin: string | null): Promise<Response> {
  let userId: Awaited<ReturnType<typeof getAuthUserId>> = null;
  try {
    userId = await getAuthUserId(ctx);
  } catch {
    userId = null; // An expired or malformed token is an auth failure, not a server error.
  }
  if (!userId) return reply(401, origin, { code: 'UNAUTHENTICATED', error: 'Sign in to keep this photo with your collage.' });
  const type = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (!(PHOTO_TYPES as readonly string[]).includes(type)) return reply(415, origin, { code: 'UNSUPPORTED_PHOTO', error: UNUSABLE });
  const declared = request.headers.get('content-length');
  if (declared !== null && !(Number(declared) <= STUDIO_PHOTO_MAX_BYTES))
    return reply(413, origin, { code: 'PHOTO_TOO_LARGE', error: UNUSABLE });
  if (!(await ctx.runQuery(internal.holmStudioUploads.canUpload, { userId })))
    return reply(429, origin, { code: 'RATE_LIMITED', error: RATE_LIMITED });
  const bytes = await readBounded(request, STUDIO_PHOTO_MAX_BYTES);
  if (!bytes) return reply(413, origin, { code: 'PHOTO_TOO_LARGE', error: UNUSABLE });
  if (!bytes.byteLength || sniffPhotoType(bytes) !== type) return reply(415, origin, { code: 'UNSUPPORTED_PHOTO', error: UNUSABLE });

  const storageId = await ctx.storage.store(new Blob([bytes], { type }));
  try {
    const url: string = await ctx.runMutation(internal.holmStudioUploads.record, { userId, storageId });
    return reply(200, origin, { storageId, url });
  } catch (error) {
    try {
      await ctx.storage.delete(storageId);
    } catch {
      // The file stays unrecorded; nothing references it. The answer below still goes out.
    }
    if (error instanceof ConvexError && (error.data as { code?: unknown } | null)?.code === 'RATE_LIMITED')
      return reply(429, origin, { code: 'RATE_LIMITED', error: RATE_LIMITED });
    return reply(503, origin, { code: 'UNAVAILABLE', error: 'The photo could not be saved right now. Try again.' });
  }
}
