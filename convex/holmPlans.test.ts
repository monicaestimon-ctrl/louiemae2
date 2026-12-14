// @vitest-environment node
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConvexError } from 'convex/values';
import { convexTest } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import { classifyPlanReadFailure, parsePlanReadError } from '../lib/holmPlan';

async function expectPlanError(promise: Promise<unknown>, code: string, pattern: RegExp) {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ConvexError);
  const parsed = parsePlanReadError(caught);
  expect(parsed?.code).toBe(code);
  expect(parsed?.message).toMatch(pattern);
  return caught;
}

const genMocks = vi.hoisted(() => ({
  generateContent: vi.fn(),
}));

vi.mock('@google/genai', () => ({
  GoogleGenAI: class {
    models = {
      generateContent: genMocks.generateContent,
    };
  },
}));

const modules = import.meta.glob(['./**/*.ts', './_generated/*.js']);
const SAMPLE_IMAGE = Buffer.from('fake-plan-image-bytes-do-not-log').toString('base64');
const VALID_PLAN_JSON = JSON.stringify({
  rooms: [{ name: 'Dining room', points: [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9]] }],
  blocks: [],
  scale: null,
});

beforeEach(() => {
  genMocks.generateContent.mockReset();
  genMocks.generateContent.mockResolvedValue({ text: VALID_PLAN_JSON });
  process.env.GEMINI_API_KEY = 'fixture-gemini-key';
  process.env.CJ_ADMIN_EMAILS = 'admin@louiemae.com';
});

afterEach(() => {
  delete process.env.GEMINI_API_KEY;
  delete process.env.CJ_ADMIN_EMAILS;
  vi.restoreAllMocks();
});

describe('holmPlans.readWalls auth, verification, and rate-limit hardening', () => {
  it('rejects unauthenticated requests with typed ConvexError without invoking Gemini', async () => {
    const t = convexTest(schema, modules);
    await expectPlanError(
      t.action(api.holmPlans.readWalls, { image: SAMPLE_IMAGE, mime: 'image/jpeg' }),
      'AI_UNAUTHENTICATED',
      /Sign in/
    );
    expect(genMocks.generateContent).not.toHaveBeenCalled();
  });

  it('rejects signed-in unverified free accounts with typed AI_NOT_VERIFIED ConvexError', async () => {
    const t = convexTest(schema, modules);
    const userId = await t.run(async (ctx) => {
      const id = await ctx.db.insert('users', { email: 'free@example.com' });
      await ctx.db.insert('holmProfiles', {
        userId: id,
        displayName: 'Free User',
        tradeStatus: 'none',
        partnerTier: 'base',
        refCode: 'FREE123',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      return id;
    });
    const authed = t.withIdentity({ subject: `${userId}|s`, email: 'free@example.com' });

    const caught = await expectPlanError(
      authed.action(api.holmPlans.readWalls, { image: SAMPLE_IMAGE, mime: 'image/jpeg' }),
      'AI_NOT_VERIFIED',
      /verified trade account/i
    );
    expect(classifyPlanReadFailure(caught, 'fallback')).toMatchObject({
      code: 'AI_NOT_VERIFIED',
      dailyLimited: false,
      toast: true,
    });
    expect(genMocks.generateContent).not.toHaveBeenCalled();
  });

  it('does not spend the daily allowance when Gemini is not configured', async () => {
    delete process.env.GEMINI_API_KEY;
    const t = convexTest(schema, modules);
    const userId = await t.run(async (ctx) => {
      const id = await ctx.db.insert('users', { email: 'trade@example.com' });
      await ctx.db.insert('holmProfiles', { userId: id, displayName: 'Trade Studio', tradeStatus: 'approved', partnerTier: 'base', refCode: 'TRD124', createdAt: Date.now(), updatedAt: Date.now() });
      return id;
    });
    const verified = t.withIdentity({ subject: `${userId}|s`, email: 'trade@example.com' });
    await expectPlanError(
      verified.action(api.holmPlans.readWalls, { image: SAMPLE_IMAGE, mime: 'image/jpeg' }),
      'AI_UNCONFIGURED',
      /not set up/
    );
    expect(await t.run((ctx) => ctx.db.query('aiRequestUsage').collect())).toHaveLength(0);
  });

  it('allows verified trade users up to 5 requests per 24h, rejects the 6th with AI_DAILY_LIMIT, and logs [AIUsage] without image bytes', async () => {
    const t = convexTest(schema, modules);
    const userId = await t.run(async (ctx) => {
      const id = await ctx.db.insert('users', { email: 'trade@example.com' });
      await ctx.db.insert('holmProfiles', {
        userId: id,
        displayName: 'Trade Studio',
        tradeStatus: 'approved',
        partnerTier: 'base',
        refCode: 'TRD123',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      return id;
    });
    const verified = t.withIdentity({ subject: `${userId}|s`, email: 'trade@example.com' });
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    for (let i = 0; i < 5; i++) {
      const result = await verified.action(api.holmPlans.readWalls, {
        image: SAMPLE_IMAGE,
        mime: 'image/jpeg',
      });
      expect(result.rooms).toHaveLength(1);
    }
    expect(genMocks.generateContent).toHaveBeenCalledTimes(5);

    const dailyErr = await expectPlanError(
      verified.action(api.holmPlans.readWalls, { image: SAMPLE_IMAGE, mime: 'image/jpeg' }),
      'AI_DAILY_LIMIT',
      /Daily AI floor plan limit reached \(5 per 24 hours\)/i
    );
    expect(classifyPlanReadFailure(dailyErr, 'fallback')).toMatchObject({
      code: 'AI_DAILY_LIMIT',
      dailyLimited: true,
      toast: true,
    });
    expect(genMocks.generateContent).toHaveBeenCalledTimes(5);

    const usageLogs = infoSpy.mock.calls.filter(([tag]) => tag === '[AIUsage]');
    expect(usageLogs).toHaveLength(5);
    const payload = usageLogs[0][1] as Record<string, unknown>;
    expect(payload).toMatchObject({
      operation: 'holm_read_walls',
      success: true,
    });
    expect(typeof payload.userIdHash).toBe('string');
    expect(payload.userIdHash).not.toBe(String(userId));
    expect(typeof payload.durationMs).toBe('number');
    expect(JSON.stringify(payload)).not.toContain(SAMPLE_IMAGE);
  });

  it('allows allowlisted admins even without a trade profile and enforces the global hourly cap with AI_BUSY (without daily-limiting UI)', async () => {
    const t = convexTest(schema, modules);
    const adminId = await t.run(async (ctx) => ctx.db.insert('users', { email: 'admin@louiemae.com' }));
    const admin = t.withIdentity({ subject: `${adminId}|s`, email: 'admin@louiemae.com' });

    const first = await admin.action(api.holmPlans.readWalls, {
      image: SAMPLE_IMAGE,
      mime: 'image/png',
    });
    expect(first.rooms).toHaveLength(1);

    // Fill remaining 59 global hourly slots across other users to reach 60/hour.
    const now = Date.now();
    await t.run(async (ctx) => {
      for (let i = 0; i < 59; i++) {
        await ctx.db.insert('aiRequestUsage', {
          clientToken: `auth:holm_read_walls:other-${i}`,
          requestHash: `hash-${i}`,
          operation: 'holm_read_walls',
          status: 'completed',
          createdAt: now - 1_000,
          expiresAt: now + 86_400_000,
        });
      }
    });

    const busyErr = await expectPlanError(
      admin.action(api.holmPlans.readWalls, { image: SAMPLE_IMAGE, mime: 'image/png' }),
      'AI_BUSY',
      /temporarily busy/i
    );
    expect(classifyPlanReadFailure(busyErr, 'fallback')).toMatchObject({
      code: 'AI_BUSY',
      dailyLimited: false,
      toast: true,
    });
    expect(genMocks.generateContent).toHaveBeenCalledTimes(1);

    const claim = await admin.mutation(internal.aiUsage.claimAuthenticatedRequest, {
      operation: 'holm_read_walls',
      requestHash: 'probe',
      now,
    });
    expect(claim).toEqual({ allowed: false, reason: 'global_rate_limited' });
  });

  it('wraps unexpected Gemini provider/network failures as typed AI_FAILED ConvexError surfaced on the client', async () => {
    genMocks.generateContent.mockRejectedValueOnce(new Error('503 Gemini upstream timeout'));
    const t = convexTest(schema, modules);
    const adminId = await t.run((ctx) => ctx.db.insert('users', { email: 'admin@louiemae.com' }));
    const admin = t.withIdentity({ subject: `${adminId}|s`, email: 'admin@louiemae.com' });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const caught = await expectPlanError(
      admin.action(api.holmPlans.readWalls, { image: SAMPLE_IMAGE, mime: 'image/jpeg' }),
      'AI_FAILED',
      /Could not read walls right now/i
    );
    expect(classifyPlanReadFailure(caught, 'fallback')).toEqual({
      code: 'AI_FAILED',
      message: 'Could not read walls right now. Please try again or trace walls by hand.',
      dailyLimited: false,
      toast: true,
    });
    const rows = await t.run((ctx) => ctx.db.query('aiRequestUsage').collect());
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('failed');
    expect(warnSpy).toHaveBeenCalledWith(
      '[AIUsage]',
      expect.objectContaining({
        operation: 'holm_read_walls',
        success: false,
        error: '503 Gemini upstream timeout',
      })
    );
  });
});
