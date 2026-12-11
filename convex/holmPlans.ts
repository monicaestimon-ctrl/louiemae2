'use node';
import { GoogleGenAI } from '@google/genai';
import { createHash } from 'node:crypto';
import { v } from 'convex/values';
import { getAuthUserId } from '@convex-dev/auth/server';
import { action } from './_generated/server';
import { internal } from './_generated/api';
import { cleanPlanRead, type PlanRead } from '../lib/holmPlan';

const MODEL = process.env.LOUIE_MAE_AI_MODEL === 'gemini-2.0-flash' ? 'gemini-2.0-flash' : 'gemini-2.5-flash';
const READ_WALLS_OPERATION = 'holm_read_walls';
const READ_WALLS_DAILY_CAP = 5;
const READ_WALLS_USER_WINDOW_MS = 24 * 60 * 60 * 1000;
const READ_WALLS_GLOBAL_HOURLY_CAP = 60;
const READ_WALLS_GLOBAL_WINDOW_MS = 60 * 60 * 1000;

const PROMPT = `You are reading an architectural floor plan image for an interior planner.
Return JSON only, in this shape:
{"rooms":[{"name":"Dining room","points":[[x,y],...]}],"blocks":[{"name":"Column","points":[[x,y],...]}],"scale":{"a":[x,y],"b":[x,y],"meters":number}|null}
Rules:
- Coordinates are fractions of the image width (x) and height (y), from 0 to 1, with the origin top-left.
- Each room is the inside face of its walls, traced clockwise, one point per corner (L-shapes and alcoves included). Name each room if the plan labels it.
- Blocks are fixed things inside rooms: columns, bar counters, host stands, built-in banquettes.
- If a wall has a written dimension, give its two ends and its length in metres in "scale"; otherwise null.
- Leave out furniture, doors swings, text and dimension lines.`;

/** An AI pass that proposes room outlines from an uploaded plan. The partner checks the scale and fixes walls after. */
export const readWalls = action({
  args: { image: v.string(), mime: v.string() },
  handler: async (ctx, a): Promise<PlanRead> => {
    if (!(await getAuthUserId(ctx))) throw new Error('Sign in to read walls from a plan.');
    if (!/^image\/(png|jpe?g|webp)$/.test(a.mime) || a.image.length > 6_000_000) throw new Error('Use a PNG or JPEG under 4 MB.');

    const now = Date.now();
    const requestHash = createHash('sha256').update(a.mime).update(':').update(a.image).digest('hex');
    const claim = await ctx.runMutation(internal.aiUsage.claimAuthenticatedRequest, {
      operation: READ_WALLS_OPERATION,
      requestHash,
      now,
      maxUserRequests: READ_WALLS_DAILY_CAP,
      userWindowMs: READ_WALLS_USER_WINDOW_MS,
      maxGlobalRequests: READ_WALLS_GLOBAL_HOURLY_CAP,
      globalWindowMs: READ_WALLS_GLOBAL_WINDOW_MS,
    });
    if ('reason' in claim) {
      if (claim.reason === 'unauthenticated') throw new Error('Sign in to read walls from a plan.');
      if (claim.reason === 'unverified') {
        throw new Error('AI wall reading requires a verified trade account. Apply for trade access in your Account tab, or trace walls by hand for now.');
      }
      if (claim.reason === 'user_rate_limited') {
        throw new Error(`Daily AI floor plan limit reached (${READ_WALLS_DAILY_CAP} per 24 hours). Trace walls by hand or try again tomorrow.`);
      }
      throw new Error('AI wall reading is temporarily busy. Please try again later or trace walls by hand.');
    }

    const userIdHash = createHash('sha256').update(claim.userId).digest('hex').slice(0, 16);
    const startedAt = Date.now();
    try {
      const key = process.env.GEMINI_API_KEY;
      if (!key) throw new Error('Reading walls is not set up yet. Trace the walls by hand for now.');
      const response = await new GoogleGenAI({ apiKey: key }).models.generateContent({
        model: MODEL,
        contents: [{ role: 'user', parts: [{ inlineData: { mimeType: a.mime, data: a.image } }, { text: PROMPT }] }],
        config: { temperature: 0.1, maxOutputTokens: 4000, responseMimeType: 'application/json' },
      });
      const text = (response.text || '').trim().replace(/^```json\s*/i, '').replace(/```$/, '');
      let raw: unknown = null;
      try {
        raw = JSON.parse(text);
      } catch {
        throw new Error('No walls could be read from this plan. Trace them by hand.');
      }
      const read = cleanPlanRead(raw);
      if (!read.rooms.length) throw new Error('No walls could be read from this plan. Trace them by hand.');
      await ctx.runMutation(internal.aiUsage.completeAuthenticatedRequest, {
        usageId: claim.usageId,
        success: true,
      });
      console.info('[AIUsage]', {
        operation: READ_WALLS_OPERATION,
        model: MODEL,
        userIdHash,
        durationMs: Date.now() - startedAt,
        success: true,
      });
      return read;
    } catch (error) {
      await ctx.runMutation(internal.aiUsage.completeAuthenticatedRequest, {
        usageId: claim.usageId,
        success: false,
      });
      console.warn('[AIUsage]', {
        operation: READ_WALLS_OPERATION,
        model: MODEL,
        userIdHash,
        durationMs: Date.now() - startedAt,
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      throw error;
    }
  },
});
