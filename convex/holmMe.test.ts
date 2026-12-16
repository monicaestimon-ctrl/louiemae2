// @vitest-environment node
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';

const modules = import.meta.glob(['./**/*.ts', './_generated/*.js']);
const ADMIN = 'owner@louiemae.com';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  process.env.CJ_ADMIN_EMAILS = ADMIN;
});
afterEach(() => {
  vi.useRealTimers();
  delete process.env.CJ_ADMIN_EMAILS;
});

async function viewer(profile: { tradeStatus: 'none' | 'pending' | 'approved' | 'rejected' | 'needs_info'; taxExempt?: boolean }) {
  const t = convexTest(schema, modules);
  const userId = await t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', { email: 'buyer@studio.com' });
    await ctx.db.insert('holmProfiles', { userId, displayName: 'Buyer', createdAt: 0, updatedAt: 0, ...profile });
    return userId;
  });
  const as = t.withIdentity({ subject: `${userId}|session` });
  const taxExemptApproved = async () => {
    const me = await as.query(api.holm.me, {});
    return me.signedIn ? me.taxExemptApproved : undefined;
  };
  return { t, userId, taxExemptApproved };
}

describe('trade account tax exemption', () => {
  it('reports exemption only for a verified account whose certificate was approved', async () => {
    expect(await (await viewer({ tradeStatus: 'approved', taxExempt: true })).taxExemptApproved()).toBe(true);
    expect(await (await viewer({ tradeStatus: 'approved' })).taxExemptApproved()).toBe(false);
    expect(await (await viewer({ tradeStatus: 'rejected', taxExempt: true })).taxExemptApproved()).toBe(false);
  });

  it('clears an earlier exemption when staff re-approve an application without a certificate', async () => {
    const { t, userId, taxExemptApproved } = await viewer({ tradeStatus: 'approved', taxExempt: true });
    const adminId = await t.run((ctx) => ctx.db.insert('users', { email: ADMIN }));
    const appId = await t.run((ctx) =>
      ctx.db.insert('holmTradeApplications', {
        userId, email: 'buyer@studio.com', businessType: 'design', businessName: 'Buyer Studio', state: 'TX',
        einLast4: '6789', website: 'https://buyer.studio', credential: 'ASID 1', taxRequested: false,
        status: 'pending', submittedAt: 0,
      })
    );
    await t.withIdentity({ subject: `${adminId}|s`, email: ADMIN }).mutation(api.holm.reviewApplication, { id: appId, decision: 'approved' });
    expect(await taxExemptApproved()).toBe(false);
  });

  it('keeps a newer certificate when staff decide an older application', async () => {
    const { t, userId, taxExemptApproved } = await viewer({ tradeStatus: 'approved', taxExempt: true });
    const adminId = await t.run((ctx) => ctx.db.insert('users', { email: ADMIN }));
    const base = {
      userId, email: 'buyer@studio.com', businessType: 'design' as const, businessName: 'Buyer Studio', state: 'TX',
      einLast4: '6789', website: 'https://buyer.studio', credential: 'ASID 1', submittedAt: 0,
    };
    const older = await t.run((ctx) => ctx.db.insert('holmTradeApplications', { ...base, taxRequested: false, status: 'needs_info' }));
    await t.run((ctx) => ctx.db.insert('holmTradeApplications', { ...base, taxRequested: true, status: 'approved' }));
    await t.withIdentity({ subject: `${adminId}|s`, email: ADMIN }).mutation(api.holm.reviewApplication, { id: older, decision: 'approved' });
    expect(await taxExemptApproved()).toBe(true);
  });
});

it('keeps staff access separate from trade purchasing and checks the buyer again at invoicing', async () => {
  const { t, userId } = await viewer({ tradeStatus: 'pending' });
  const adminId = await t.run(ctx => ctx.db.insert('users', { email: ADMIN }));
  const staff = t.withIdentity({ subject: `${adminId}|s`, email: ADMIN });
  expect(await staff.query(api.holm.me, {})).toMatchObject({ admin: true, verified: false, tradeStatus: 'none' });
  const request = {
    token: 'test-case-commercial-approval', channel: 'house' as const, name: 'Studio', email: ADMIN,
    phone: '', business: 'Studio', notes: '',
    address: { line1: '1 Main', city: 'Austin', state: 'TX', postalCode: '78701', country: 'US' },
  };
  await expect(staff.mutation(api.commerceProjects.submit, { ...request, website: '', items: [] })).rejects.toThrow('Trade pricing');
  const id = await t.run(ctx => ctx.db.insert('commerceProjects', {
    ...request, tradeBuyerId: userId, email: 'buyer@studio.com', lines: [], requested: [],
    delivery: 0, tax: 0, revision: 1, status: 'accepted', createdAt: 0, updatedAt: 0,
  }));
  await expect(t.mutation(internal.commerceProjects.claimInvoice, { id, revision: 1 })).rejects.toThrow('Trade pricing');
  await t.run(async ctx => {
    const profile = await ctx.db.query('holmProfiles').withIndex('by_user', q => q.eq('userId', userId)).unique();
    await ctx.db.patch(profile!._id, { tradeStatus: 'approved' });
  });
  await expect(t.mutation(internal.commerceProjects.claimInvoice, { id, revision: 1 })).resolves.toMatchObject({ tradeBuyerId: userId });
});
