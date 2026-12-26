// @vitest-environment node
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import type { FunctionArgs } from 'convex/server';
import schema from './schema';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { exemptionFor } from './dlvTaxExemptions';
import { TRADE_BUSINESS_TYPES, type TradeBusinessType } from '../lib/tradeApplication';

const modules = import.meta.glob(['./**/*.ts', './_generated/*.js']);
const ADMIN = 'owner@louiemae.com';
const YEAR = 365 * 86400000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  process.env.CJ_ADMIN_EMAILS = ADMIN;
});
afterEach(() => {
  vi.useRealTimers();
  delete process.env.CJ_ADMIN_EMAILS;
});

const application: FunctionArgs<typeof api.holm.applyTrade> = {
  businessType: 'hotel',
  buyingFor: 'employer',
  businessName: 'Harbor Inn',
  contactName: 'Sam Lee',
  city: 'Galveston',
  state: 'Texas',
  website: 'harborinn.example.com',
  credential: 'Purchasing manager',
  taxRequested: false,
};

async function setup() {
  const t = convexTest(schema, modules);
  const [adminId, userId] = await t.run(async (ctx) => [
    await ctx.db.insert('users', { email: ADMIN }),
    await ctx.db.insert('users', { email: 'buyer@studio.com' }),
  ]);
  const staff = t.withIdentity({ subject: `${adminId}|s`, email: ADMIN });
  const buyer = t.withIdentity({ subject: `${userId}|s` });
  const file = (content: string | Uint8Array<ArrayBuffer> = 'fixture') =>
    t.run((ctx) => ctx.storage.store(new Blob([content], { type: 'application/pdf' })));
  const decide = (
    id: Id<'holmTradeApplications'>,
    decision: FunctionArgs<typeof api.holm.reviewApplication>['decision'],
    note = 'Checked'
  ) => staff.mutation(api.holm.reviewApplication, { id, decision, note });
  const me = async () => {
    const me = await buyer.query(api.holm.me, {});
    if (!me.signedIn) throw new Error('signed out');
    return me;
  };
  const emails = () =>
    t.run(async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect())
        .map((job) => job.args[0] as { key?: string; to: string; text: string; subject: string; replyTo?: string })
        .filter((email) => email.key?.startsWith('trade-'))
    );
  const row = (id: Id<'holmTradeApplications'>) => t.run((ctx) => ctx.db.get(id));
  return { t, userId, staff, buyer, file, decide, me, emails, row };
}

describe('trade applications', () => {
  it.each(Object.keys(TRADE_BUSINESS_TYPES) as TradeBusinessType[])(
    'takes a %s application through review',
    async (businessType) => {
      const s = await setup();
      const id = await s.buyer.mutation(api.holm.applyTrade, { ...application, businessType, company: 'Client Co' });
      expect(await s.me()).toMatchObject({ tradeStatus: 'pending', verified: false });
      await s.decide(id, 'approved');
      expect(await s.me()).toMatchObject({ tradeStatus: 'approved', verified: true, taxExemptApproved: false });
      expect(await s.row(id)).toMatchObject({ businessType, buyingFor: 'employer', reviewerEmail: ADMIN });
      expect((await s.staff.query(api.holm.adminApplicationSummary, {})).byType).toEqual({
        [businessType]: { total: 1, approved: 1 },
      });
    }
  );

  it('requires purpose and evidence, and keeps only the last four digits of an EIN', async () => {
    const s = await setup();
    await expect(s.buyer.mutation(api.holm.applyTrade, { ...application, buyingFor: undefined })).rejects.toThrow('who you are buying for');
    await expect(s.buyer.mutation(api.holm.applyTrade, { ...application, website: '' })).rejects.toThrow('Add a link');
    await expect(
      s.buyer.mutation(api.holm.applyTrade, { ...application, website: '', evidenceFileId: await s.file(new Uint8Array(10 * 1024 * 1024 + 1)) })
    ).rejects.toThrow('no larger than 10 MB');
    await expect(s.buyer.mutation(api.holm.applyTrade, { ...application, ein: '123-45-6789' })).rejects.toThrow('Social Security');
    const id = await s.buyer.mutation(api.holm.applyTrade, {
      ...application, website: '', ein: '12-3456789', evidenceFileId: await s.file(),
    });
    const saved = await s.row(id);
    expect(saved?.einLast4).toBe('6789');
    expect(JSON.stringify(saved)).not.toContain('3456789');
    const [email] = await s.emails();
    expect(email.to).toBe('owner');
    expect(email.replyTo).toBeUndefined(); // Password account has no verified reply address.
    expect(email.text).toContain('Hotels, resorts and lodging');
    expect(email.text).not.toMatch(/6789|storage|Purchasing manager/);
  });

  it('keeps history on resubmission and lets only the newest application control access', async () => {
    const s = await setup();
    const evidenceFileId = await s.file();
    const first = await s.buyer.mutation(api.holm.applyTrade, { ...application, website: '', evidenceFileId, returnTo: 'p/4021?product=a1&option=v2' });
    await expect(s.buyer.mutation(api.holm.applyTrade, application)).rejects.toThrow('already in review');
    await s.decide(first, 'needs_info', 'Show your connection');
    expect(await s.buyer.query(api.holm.myApplication, {})).toMatchObject({
      status: 'needs_info', reviewNote: 'Show your connection', details: { hasEvidenceFile: true, businessType: 'hotel' },
    });
    vi.setSystemTime(Date.now() + 1000);
    const second = await s.buyer.mutation(api.holm.applyTrade, { ...application, website: '', credential: 'General manager' });
    expect(await s.row(first)).toMatchObject({ status: 'needs_info', credential: 'Purchasing manager' });
    expect(await s.row(second)).toMatchObject({ evidenceFileId, returnTo: 'p/4021?product=a1&option=v2' });
    await expect(s.decide(first, 'approved')).rejects.toThrow('newer application');
    expect((await s.me()).verified).toBe(false);
    expect(await s.staff.query(api.holm.adminApplications, { status: 'needs_info' })).toMatchObject([{ superseded: true }]);
    await s.decide(second, 'approved', 'Listing matches');
    // The approval reason is internal.
    expect(await s.buyer.query(api.holm.myApplication, {})).toMatchObject({ status: 'approved', reviewNote: null, returnTo: 'p/4021?product=a1&option=v2' });
    const welcome = (await s.emails()).at(-1)!;
    expect(welcome).toMatchObject({ to: 'buyer@studio.com', replyTo: 'Monica@louiemae.com' });
    for (const text of ['trade#welcome', 'trade#p/4021?product=a1&option=v2', 'trade#hub', 'trade#sourcing', 'Monica'])
      expect(welcome.text).toContain(text);
    expect(welcome.text).not.toContain('Listing matches');
  });

  it('records every decision, and revocation ends access until staff restore it', async () => {
    const s = await setup();
    const id = await s.buyer.mutation(api.holm.applyTrade, application);
    await expect(s.staff.mutation(api.holm.reviewApplication, { id, decision: 'approved' })).rejects.toThrow('Add a reason');
    await expect(s.decide(id, 'revoked')).rejects.toThrow('already decided');
    await s.decide(id, 'approved', 'Site checked');
    await expect(s.decide(id, 'rejected')).rejects.toThrow('already decided');
    await s.decide(id, 'revoked', 'Business closed');
    expect(await s.me()).toMatchObject({ tradeStatus: 'revoked', verified: false });
    expect(await s.row(id)).toMatchObject({
      status: 'revoked',
      decisions: [
        { decision: 'approved', reviewerEmail: ADMIN, reason: 'Site checked', at: expect.any(Number) },
        { decision: 'revoked', reviewerEmail: ADMIN, reason: 'Business closed', at: expect.any(Number) },
      ],
    });
    await expect(s.buyer.mutation(api.holm.applyTrade, application)).rejects.toThrow('Contact Monica');
    await s.decide(id, 'approved', 'Reopened');
    expect(await s.me()).toMatchObject({ tradeStatus: 'approved', verified: true });
    await expect(s.buyer.mutation(api.holm.reviewApplication, { id, decision: 'revoked', note: 'x' })).rejects.toThrow('permission');
    await expect(s.buyer.query(api.holm.adminApplications, {})).rejects.toThrow('permission');
  });

  it('leaves applications from before this form readable and unchanged', async () => {
    const s = await setup();
    const id = await s.t.run(async (ctx) => {
      await ctx.db.insert('holmProfiles', { userId: s.userId, displayName: 'B', tradeStatus: 'approved', taxExempt: true, createdAt: 0, updatedAt: 0 });
      return ctx.db.insert('holmTradeApplications', {
        userId: s.userId, email: 'buyer@studio.com', businessType: 'hosp', businessName: 'Old Cafe', state: 'TX', einLast4: '6789',
        website: 'https://cafe.example', credential: 'Permit 1', taxRequested: true, certificateId: await ctx.storage.store(new Blob(['c'])),
        status: 'approved', reviewerEmail: ADMIN, reviewNote: 'Permit found', submittedAt: 0, decidedAt: 5,
      });
    });
    const before = await s.row(id);
    // The old shortcut's exemptions surface for a documented review.
    expect(await s.staff.query(api.holm.adminApplications, { status: 'tax_review' })).toMatchObject([{ _id: id, tax: { status: 'in_review' } }]);
    expect(await s.me()).toMatchObject({ verified: true, taxExemptApproved: false });
    expect(await s.row(id)).toEqual(before);
    await s.decide(id, 'revoked', 'Closed');
    expect((await s.row(id))?.decisions).toMatchObject([{ decision: 'approved', reason: 'Permit found', at: 5 }, { decision: 'revoked' }]);
  });
});

describe('tax certificates', () => {
  it('approves trade without granting exemption, then applies only the reviewed states and dates', async () => {
    const s = await setup();
    const certificateId = await s.file();
    const id = await s.buyer.mutation(api.holm.applyTrade, { ...application, taxRequested: true, certificateId });
    const verify = {
      id, certificateId, decision: 'verified' as const, reason: 'Permit 32-1 checked', states: ['tx'], validUntil: Date.now() + YEAR,
    };
    await expect(s.staff.mutation(api.holm.reviewTaxCertificate, verify)).rejects.toThrow('Approve the trade account');
    await s.decide(id, 'approved');
    const exemption = (state: string) => s.buyer.run((ctx) => exemptionFor(ctx, 'trade', state));
    expect(await s.me()).toMatchObject({ verified: true, taxExemptApproved: false });
    expect(await exemption('TX')).toBeNull();
    expect((await s.emails()).at(-1)?.text).toContain('tax certificate review is still open');

    await expect(s.buyer.mutation(api.holm.reviewTaxCertificate, verify)).rejects.toThrow('permission');
    await expect(s.staff.mutation(api.holm.reviewTaxCertificate, { ...verify, states: ['Texas'] })).rejects.toThrow('two-letter');
    await expect(s.staff.mutation(api.holm.reviewTaxCertificate, { ...verify, validUntil: Date.now() - 1 })).rejects.toThrow('expiry');
    await s.staff.mutation(api.holm.reviewTaxCertificate, verify);
    expect((await s.me()).taxExemptApproved).toBe(true);
    expect(await exemption('TX')).toMatchObject({ states: ['TX'], verifiedBy: ADMIN });
    expect(await exemption('CA')).toBeNull();
    expect((await s.buyer.query(api.holm.myApplication, {}))?.tax).toEqual({ status: 'verified', states: ['TX'], note: null });

    vi.setSystemTime(Date.now() + YEAR + 1000);
    expect(await s.me()).toMatchObject({ verified: true, taxExemptApproved: false });
    expect((await s.buyer.query(api.holm.myApplication, {}))?.tax.status).toBe('expired');
  });

  it('retires the existing exemption when its replacement is submitted and declined', async () => {
    const s = await setup();
    const certificateId = await s.file();
    const id = await s.buyer.mutation(api.holm.applyTrade, { ...application, taxRequested: true, certificateId });
    await s.decide(id, 'approved');
    await s.staff.mutation(api.holm.reviewTaxCertificate, { id, certificateId, decision: 'verified',
      reason: 'Verified permit', states: ['TX'], validUntil: Date.now() + YEAR });
    const exemption = () => s.buyer.run(ctx => exemptionFor(ctx, 'trade', 'TX'));
    expect(await exemption()).not.toBeNull();
    const replacement = await s.file('replacement');
    await s.buyer.mutation(api.holm.submitTaxCertificate, { certificateId: replacement });
    expect(await exemption()).toBeNull();
    await s.staff.mutation(api.holm.reviewTaxCertificate, { id, certificateId: replacement, decision: 'declined', reason: 'Unsigned' });
    expect(await exemption()).toBeNull();
    expect((await s.me()).verified).toBe(true);
  });

  it('lets an approved member replace a declined certificate without losing trade access', async () => {
    const s = await setup();
    const id = await s.buyer.mutation(api.holm.applyTrade, application);
    await s.decide(id, 'approved');
    const first = await s.file();
    await s.buyer.mutation(api.holm.submitTaxCertificate, { certificateId: first });
    await s.staff.mutation(api.holm.reviewTaxCertificate, { id, certificateId: first, decision: 'declined', reason: 'Unsigned' });
    expect(await s.me()).toMatchObject({ verified: true, taxExemptApproved: false });
    expect((await s.buyer.query(api.holm.myApplication, {}))?.tax).toMatchObject({ status: 'declined', note: 'Unsigned' });
    const second = await s.file('signed');
    await s.buyer.mutation(api.holm.submitTaxCertificate, { certificateId: second });
    // A reviewer still looking at the first file can't decide the second.
    await expect(
      s.staff.mutation(api.holm.reviewTaxCertificate, { id, certificateId: first, decision: 'declined', reason: 'x' })
    ).rejects.toThrow('replaced');
    expect((await s.buyer.query(api.holm.myApplication, {}))?.tax.status).toBe('in_review');
    expect((await s.me()).verified).toBe(true);
    const audits = await s.t.run((ctx) => ctx.db.query('sysAuditEvents').collect());
    expect(audits.map((a) => a.action)).toEqual([
      'trade.application.approved', 'trade.tax_certificate.submit', 'trade.tax_certificate.declined', 'trade.tax_certificate.submit',
    ]);
  });
});
