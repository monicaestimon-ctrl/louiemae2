// @vitest-environment node
/// <reference types="vite/client" />
// Owner decisions of December 8 2026: click tracking and Global Privacy Control (D-13), the payout
// schedule (D-09) and Stripe Express readiness (D-10). Nothing here touches a real deployment.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import { cutoffFor, ready } from './ldgPayouts';
import { inLocalWindow } from '../lib/tiers';
import { CONFIG_SEED } from '../lib/config/seed';
import type { PayoutReadinessPolicy, PayoutSchedule } from '../lib/config';
import type { Doc } from './_generated/dataModel';

const modules = import.meta.glob(['./**/*.ts', './_generated/*.js']);
const now = Date.UTC(2026, 11, 8, 18);
const visitorKey = 'visitor-abcdefghijkl';
const browser = 'Mozilla/5.0 (Macintosh)';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now }); process.env.ATTRIBUTION_V2_ENABLED = 'true'; });
afterEach(() => { vi.useRealTimers(); delete process.env.ATTRIBUTION_V2_ENABLED; });

async function setup() {
  const t = convexTest(schema, modules);
  await t.mutation(internal.sysConfig.seed, {});
  const { beneficiaryId } = await t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', { email: 'creator@example.com' });
    const beneficiaryId = await ctx.db.insert('prgBeneficiaries', { kind: 'person', userId, displayName: 'Creator', refCode: 'CREATOR1', payoutReadiness: 'not_started', taxReadiness: 'none', tierKey: 'base', status: 'active', createdAt: now, updatedAt: now });
    await ctx.db.insert('prgReferralLinks', { linkId: 'linkabcd1234', beneficiaryId, membershipSource: 'creator', destination: { kind: 'page', path: '/#collection/furniture?utm=x' }, channelTag: 'pin', createdAt: now });
    return { beneficiaryId };
  });
  const clicks = () => t.run((ctx) => ctx.db.query('prgReferralClicks').collect());
  return { t, beneficiaryId, clicks };
}

describe('click recording (D-13)', () => {
  it('records the creator, link, time, landing page and referring site, and nothing identifying', async () => {
    const s = await setup();
    const r = await s.t.mutation(api.prgAttribution.recordClick, { linkId: 'linkabcd1234', visitorKey, userAgent: browser, consent: 'unknown', referrerOrigin: 'https://www.instagram.com/p/abc?igshid=secret' });
    expect(r.eligible).toBe(true);
    const [click] = await s.clicks();
    expect(click).toMatchObject({
      beneficiaryId: s.beneficiaryId,
      linkId: 'linkabcd1234',
      at: now,
      expiresAt: now + 30 * 24 * 60 * 60 * 1000,
      landingPath: '/#collection/furniture',
      referrerOrigin: 'https://www.instagram.com',
      consent: 'unknown',
      eligible: true,
    });
    // The visitor id is hashed; the user agent, IP and full referrer are never stored.
    const stored = JSON.stringify(click);
    expect(stored).not.toContain(visitorKey);
    expect(stored).not.toContain('Mozilla');
    expect(stored).not.toContain('igshid');
    expect(Object.keys(click).some((k) => /^(ip|userAgent|referrer|referrerUrl)$/i.test(k))).toBe(false);
  });

  it('records a product link’s landing page from the link itself', async () => {
    const s = await setup();
    const productId = await s.t.run((ctx) => ctx.db.insert('commerceProducts', { provider: 'zuo', sourceKey: 'zuo:landing', draft: { name: 'x', description: '', category: '', images: [], referenceImages: [], sourceUrl: '', supplierName: '', supplierContact: '', facts: '', packaging: '', currency: 'USD', usdRate: 1, variants: [], conflicts: [], factsApproved: true, imagesApproved: true, referencePermission: true }, revision: 1, updatedAt: 1 }));
    await s.t.run((ctx) => ctx.db.insert('prgReferralLinks', { linkId: 'linkprod5678', beneficiaryId: s.beneficiaryId, membershipSource: 'creator', destination: { kind: 'variant', productId, variantId: 'v1' }, channelTag: 'ig', createdAt: now }));
    await s.t.mutation(api.prgAttribution.recordClick, { linkId: 'linkprod5678', visitorKey, userAgent: browser, consent: 'granted' });
    expect((await s.clicks())[0].landingPath).toBe(`/products/${productId}`);
  });

  it('records a ?ref= visit’s landing page as a path only and drops an unsafe referrer', async () => {
    const s = await setup();
    await s.t.mutation(api.prgAttribution.recordClick, { refCode: 'CREATOR1', visitorKey, userAgent: browser, consent: 'granted', landingPath: '/products/abc?variant=2&utm_source=x', referrerOrigin: 'javascript:alert(1)' });
    const [click] = await s.clicks();
    expect(click.landingPath).toBe('/products/abc');
    expect(click.referrerOrigin).toBeUndefined();
    expect(click.legacyRefCode).toBe('CREATOR1');
  });

  it('records the click but never lets it win when Global Privacy Control is on', async () => {
    const s = await setup();
    const r = await s.t.mutation(api.prgAttribution.recordClick, { linkId: 'linkabcd1234', visitorKey, userAgent: browser, consent: 'granted', gpc: true });
    expect(r.eligible).toBe(false);
    const [click] = await s.clicks();
    expect(click).toMatchObject({ consent: 'denied', eligible: false, ineligibleReason: 'gpc', linkId: 'linkabcd1234' });
  });

  it('records an explicit opt-out as an ineligible click', async () => {
    const s = await setup();
    expect((await s.t.mutation(api.prgAttribution.recordClick, { linkId: 'linkabcd1234', visitorKey, userAgent: browser, consent: 'denied' })).eligible).toBe(false);
    expect((await s.clicks())[0]).toMatchObject({ consent: 'denied', eligible: false, ineligibleReason: 'consent' });
  });

  it('records every click, and the latest eligible one is the 30-day winner', async () => {
    const s = await setup();
    await s.t.mutation(api.prgAttribution.recordClick, { linkId: 'linkabcd1234', visitorKey, userAgent: browser, consent: 'unknown' });
    vi.setSystemTime(now + 1000);
    await s.t.mutation(api.prgAttribution.recordClick, { linkId: 'linkabcd1234', visitorKey, userAgent: 'Slackbot', consent: 'unknown' });
    vi.setSystemTime(now + 2000);
    await s.t.mutation(api.prgAttribution.recordClick, { linkId: 'linkabcd1234', visitorKey, userAgent: browser, consent: 'unknown', gpc: true });
    const rows = await s.clicks();
    expect(rows.map((c) => c.eligible)).toEqual([true, false, false]);
    expect(rows.every((c) => c.at >= now && c.expiresAt - c.at === 30 * 24 * 60 * 60 * 1000)).toBe(true);
  });

  it('with no consent signal, the approved policy stores and counts the visit (opt-out and GPC are the only blocks)', async () => {
    const s = await setup();
    const policy = await s.t.run((ctx) => ctx.db.query('sysConfig').withIndex('by_kind_key_version', (q) => q.eq('kind', 'attributionPolicy').eq('key', 'attribution').eq('version', 3)).first());
    expect(policy).toMatchObject({ status: 'approved', value: { consentUnknownAllowsStorage: true } });
    expect((await s.t.mutation(api.prgAttribution.recordClick, { linkId: 'linkabcd1234', visitorKey, userAgent: browser, consent: 'unknown' })).eligible).toBe(true);
  });
});

describe('payout schedule (D-09)', () => {
  const schedule = CONFIG_SEED.filter((r) => r.kind === 'payoutSchedule').sort((a, b) => b.version - a.version)[0].value as PayoutSchedule;

  it('is seeded approved and active in the registry', async () => {
    const s = await setup();
    const active = await s.t.query(internal.sysConfig.active, { kind: 'payoutSchedule', key: 'payout-schedule' });
    expect(active).toMatchObject({ status: 'approved', value: schedule });
  });

  it('starts the monthly run only in the 09:00 hour Chicago on the 15th (CST and CDT)', () => {
    // 15 Dec 2026 09:00 CST = 15:00Z; 15 Jul 2026 09:00 CDT = 14:00Z
    expect(inLocalWindow(Date.UTC(2026, 11, 15, 15, 0), schedule.tz, schedule.localTime)).toBe('2026-12-15');
    expect(inLocalWindow(Date.UTC(2026, 6, 15, 14, 0), schedule.tz, schedule.localTime)).toBe('2026-07-15');
    // The old 17:11 UTC run time is 11:11 Chicago in December: outside the window.
    expect(inLocalWindow(Date.UTC(2026, 11, 15, 17, 11), schedule.tz, schedule.localTime)).toBeNull();
    expect(inLocalWindow(Date.UTC(2026, 11, 15, 14, 59), schedule.tz, schedule.localTime)).toBeNull();
    // The day matters too: the 14th at 09:00 Chicago is in the window, but the tick requires day 15.
    expect(inLocalWindow(Date.UTC(2026, 11, 14, 15, 0), schedule.tz, schedule.localTime)).toBe('2026-12-14');
    expect(Number('2026-12-14'.slice(8, 10)) !== schedule.day).toBe(true);
  });

  it('cuts off at 23:59:59.999 Chicago on the 14th', () => {
    expect(new Date(cutoffFor('2026-12', schedule)).toISOString()).toBe('2026-12-15T05:59:59.999Z');
    expect(new Date(cutoffFor('2027-03', schedule)).toISOString()).toBe('2027-03-15T04:59:59.999Z');
  });

  it('carries a balance under $50 and reserves one of exactly $50', async () => {
    const s = await setup();
    const { runId } = await s.t.mutation(internal.ldgPayouts.openRun, { period: '2026-12', kind: 'monthly', by: 'test' });
    const ben = (rows: { ref: string; earned: number }[]) => s.t.run(async (ctx) => {
      const out: Doc<'prgBeneficiaries'>['_id'][] = [];
      for (const r of rows) {
        const id = await ctx.db.insert('prgBeneficiaries', { kind: 'person', displayName: r.ref, payoutAccountRef: `acct_${r.ref}`, payoutReadiness: 'ready', taxReadiness: 'none', tierKey: 'base', status: 'active', createdAt: 0, updatedAt: 0 });
        await ctx.db.insert('ldgObligations', { beneficiaryId: id, source: 'retail_order', rateBps: 1000, basisMinor: r.earned * 10, earnedMinor: r.earned, reversedMinor: 0, heldMinor: 0, refundedBasisMinor: 0, state: 'cleared', clearsAt: 0, clearedAt: 0, currency: 'USD', createdAt: 0, updatedAt: 0 });
        out.push(id);
      }
      return out;
    });
    await ben([{ ref: 'under', earned: 4_999 }, { ref: 'exact', earned: 5_000 }]);
    await s.t.mutation(internal.ldgPayouts.planPage, { runId, cursor: null });
    const run = (await s.t.run((ctx) => ctx.db.get(runId)))!;
    expect(run.totals).toMatchObject({ reservedMinor: 5_000, carriedMinor: 4_999 });
  });
});

describe('Stripe Express payout readiness (D-10)', () => {
  const policy = CONFIG_SEED.filter((r) => r.kind === 'payoutReadinessPolicy').sort((a, b) => b.version - a.version)[0].value as PayoutReadinessPolicy;
  const creator = (over: Partial<Doc<'prgBeneficiaries'>>) => ({ payoutReadiness: 'ready', taxReadiness: 'none', payoutAccountRef: 'acct_1', ...over }) as Doc<'prgBeneficiaries'>;

  it('pays an Express creator with active transfers and no separate W-9', () => {
    expect(ready(creator({}), policy, 'stripe')).toBeNull();
  });

  it('holds a creator whose Stripe transfers capability is not active', () => {
    expect(ready(creator({ payoutReadiness: 'pending' }), policy, 'stripe')).toBe('payout account not ready');
    expect(ready(creator({ payoutReadiness: 'restricted' }), policy, 'stripe')).toBe('payout account not ready');
    expect(ready(creator({ payoutAccountRef: undefined }), policy, 'stripe')).toBe('payout account not ready');
  });

  it('still requires an approved W-9 for an off-platform manual payout', () => {
    expect(ready(creator({}), policy, 'manual')).toBe('tax details not approved');
    expect(ready(creator({ taxReadiness: 'approved' }), policy, 'manual')).toBeNull();
  });

  it('is seeded approved', async () => {
    const s = await setup();
    expect(await s.t.query(internal.sysConfig.active, { kind: 'payoutReadinessPolicy', key: 'payout-readiness' })).toMatchObject({ status: 'approved', value: policy });
  });
});
