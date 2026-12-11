// @vitest-environment node
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';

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
  it('rejects unauthenticated requests without invoking Gemini', async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.action(api.holmPlans.readWalls, { image: SAMPLE_IMAGE, mime: 'image/jpeg' })
    ).rejects.toThrow(/Sign in/);
    expect(genMocks.generateContent).not.toHaveBeenCalled();
  });

  it('rejects signed-in unverified free accounts with an actionable message', async () => {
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

    await expect(
      authed.action(api.holmPlans.readWalls, { image: SAMPLE_IMAGE, mime: 'image/jpeg' })
    ).rejects.toThrow(/verified trade account/i);
    expect(genMocks.generateContent).not.toHaveBeenCalled();
  });

  it('allows verified trade users up to 5 requests per 24h, rejects the 6th, and logs [AIUsage] without image bytes', async () => {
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

    await expect(
      verified.action(api.holmPlans.readWalls, { image: SAMPLE_IMAGE, mime: 'image/jpeg' })
    ).rejects.toThrow(/Daily AI floor plan limit reached \(5 per 24 hours\)/i);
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

  it('allows allowlisted admins even without a trade profile and enforces the global hourly cap', async () => {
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

    await expect(
      admin.action(api.holmPlans.readWalls, { image: SAMPLE_IMAGE, mime: 'image/png' })
    ).rejects.toThrow(/temporarily busy/i);
    expect(genMocks.generateContent).toHaveBeenCalledTimes(1);

    const claim = await admin.mutation(internal.aiUsage.claimAuthenticatedRequest, {
      operation: 'holm_read_walls',
      requestHash: 'probe',
      now,
    });
    expect(claim).toEqual({ allowed: false, reason: 'global_rate_limited' });
  });
});
