// @vitest-environment node
/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { api } from './_generated/api';

const modules = import.meta.glob(['./**/*.ts', './_generated/*.js']);

async function viewer(profile: { tradeStatus: 'none' | 'pending' | 'approved' | 'rejected' | 'needs_info'; taxExempt?: boolean }) {
  const t = convexTest(schema, modules);
  const userId = await t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', { email: 'buyer@studio.com' });
    await ctx.db.insert('holmProfiles', { userId, displayName: 'Buyer', createdAt: 0, updatedAt: 0, ...profile });
    return userId;
  });
  const me = await t.withIdentity({ subject: `${userId}|session` }).query(api.holm.me, {});
  return me.signedIn ? me.taxExemptApproved : undefined;
}

describe('trade account tax exemption', () => {
  it('reports exemption only for a verified account whose certificate was approved', async () => {
    expect(await viewer({ tradeStatus: 'approved', taxExempt: true })).toBe(true);
    expect(await viewer({ tradeStatus: 'approved' })).toBe(false);
    expect(await viewer({ tradeStatus: 'rejected', taxExempt: true })).toBe(false);
  });
});
