// @vitest-environment node
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import { verifiedStaff } from '../tests/verifiedStaff';
import { api, internal } from './_generated/api';
import { linkOrCreateUser } from './authLinking';
import schema from './schema';

const modules = import.meta.glob(['./**/*.ts', './_generated/*.js']);
const email = 'owner@louiemae.com';
const denied = 'You do not have permission to manage CJ fulfillment.';
const noAccess = { owner: false, delivery: false };

beforeEach(() => {
  vi.stubEnv('CJ_ADMIN_EMAILS', email);
  vi.stubEnv('DELIVERY_ADMIN_ROLES', undefined);
});
afterEach(() => vi.unstubAllEnvs());

describe('staff identity', () => {
  it('blocks allowlisted password signups, including retired tokens after Google verifies the address', async () => {
    const t = convexTest(schema, modules);
    const { userId, subject, id } = await t.run(async ctx => {
      const userId = await linkOrCreateUser(ctx, {
        existingUserId: null, type: 'credentials', providerId: 'password', profile: { email },
      });
      const sessionId = await ctx.db.insert('authSessions', { userId, expirationTime: Date.now() + 60000 });
      const id = await ctx.db.insert('holmTradeApplications', {
        userId, email, businessType: 'hosp', businessName: 'Cafe', state: 'TX', einLast4: '1234',
        website: '', credential: 'Permit', taxRequested: false, status: 'pending', submittedAt: Date.now(),
      });
      return { userId, subject: `${userId}|${sessionId}`, id };
    });
    const signup = t.withIdentity({ subject, email, emailVerified: true });
    expect(await signup.query(api.cjAdminAccess.session, {})).toEqual(noAccess);
    expect(await signup.query(api.holm.me, {})).toMatchObject({ admin: false });
    await expect(signup.query(api.holm.adminApplications, {})).rejects.toThrow(denied);
    await expect(signup.mutation(api.holm.reviewApplication, {
      id, decision: 'approved', note: 'Attempted self-approval',
    })).rejects.toThrow(denied);
    const target = { productId: 'fixture', variantId: 'fixture', zip: '95206' };
    await expect(signup.query(api.houseRollout.review, target)).rejects.toThrow(denied);
    await expect(signup.mutation(api.houseRollout.activate, {
      ...target, expectedHash: 'fixture', reason: 'Attempted rollout',
    })).rejects.toThrow(denied);
    expect(await t.run(ctx => ctx.db.get(id))).toMatchObject({ status: 'pending' });

    const freshSubject = await t.run(async ctx => {
      const linked = await linkOrCreateUser(ctx, {
        existingUserId: null, type: 'oauth', providerId: 'google', profile: { email, emailVerified: true },
      });
      expect(linked).toBe(userId);
      const sessionId = await ctx.db.insert('authSessions', { userId: linked, expirationTime: Date.now() + 60000 });
      return `${linked}|${sessionId}`;
    });
    await expect(signup.query(internal.cjAdminAccess.verifyCjAdminIdentity, {})).rejects.toThrow(denied);
    const owner = t.withIdentity({ subject: freshSubject });
    expect(await owner.query(internal.cjAdminAccess.verifyCjAdminIdentity, {})).toEqual({ email });
    expect(await owner.query(api.cjAdminAccess.session, {})).toEqual({ owner: true, delivery: true });
  });

  it('requires the verified canonical email even if both addresses are allowlisted', async () => {
    const t = convexTest(schema, modules);
    const other = 'support@example.com';
    vi.stubEnv('CJ_ADMIN_EMAILS', `${email},${other}`);
    const { userId, subject } = await t.run(async ctx => {
      const userId = await ctx.db.insert('users', { email, emailVerificationTime: Date.now() });
      const sessionId = await ctx.db.insert('authSessions', { userId, expirationTime: Date.now() + 60000 });
      return { userId, subject: `${userId}|${sessionId}` };
    });
    const matching = t.withIdentity({ subject, email: email.toUpperCase() });
    expect(await matching.query(internal.cjAdminAccess.verifyCjAdminIdentity, {})).toEqual({ email });
    const mismatch = t.withIdentity({ subject, email: other });
    expect(await mismatch.query(api.cjAdminAccess.session, {})).toEqual(noAccess);
    await expect(mismatch.query(internal.cjAdminAccess.verifyCjAdminIdentity, {})).rejects.toThrow(denied);
    await t.run(ctx => ctx.db.patch(userId, { email: undefined }));
    await expect(matching.query(internal.cjAdminAccess.verifyCjAdminIdentity, {})).rejects.toThrow(denied);
    await t.run(ctx => ctx.db.delete(userId));
    await expect(matching.query(internal.cjAdminAccess.verifyCjAdminIdentity, {})).rejects.toThrow(denied);
  });

  it('rejects expired sessions, sessions for other users and verified users outside the allowlist', async () => {
    const t = convexTest(schema, modules);
    const { userId, foreign, expired } = await t.run(async ctx => {
      const userId = await ctx.db.insert('users', { email, emailVerificationTime: Date.now() });
      const other = await ctx.db.insert('users', { email: 'other@example.com' });
      const foreign = await ctx.db.insert('authSessions', { userId: other, expirationTime: Date.now() + 60000 });
      const expired = await ctx.db.insert('authSessions', { userId, expirationTime: Date.now() });
      return { userId, foreign, expired };
    });
    for (const sessionId of [foreign, expired]) {
      const actor = t.withIdentity({ subject: `${userId}|${sessionId}` });
      expect(await actor.query(api.cjAdminAccess.session, {})).toEqual(noAccess);
    }
    const viewer = await verifiedStaff(t, 'viewer@example.com');
    await expect(viewer.query(internal.cjAdminAccess.verifyCjAdminIdentity, {})).rejects.toThrow(denied);
  });
});
