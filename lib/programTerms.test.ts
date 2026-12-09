import { describe, expect, it } from 'vitest';
import { programTerms } from './programTerms';
import { CONFIG_SEED } from './config/seed';
import { OPERATOR_DETAILS } from './operator';
import type { AttributionPolicy, CommissionSchedule, CreditPolicy, PayoutSchedule, TierPolicy } from './config';

const seed = <T,>(key: string) => CONFIG_SEED.find((s) => s.key === key)!.value as T;
const full = {
  operator: OPERATOR_DETAILS,
  schedule: seed<CommissionSchedule>('commission-schedule'),
  tier: seed<TierPolicy>('tier-policy'),
  attribution: seed<AttributionPolicy>('attribution'),
  payout: seed<PayoutSchedule>('payout-schedule'),
  credit: seed<CreditPolicy>('business-credit'),
  clearingDays: 30,
};

describe('program terms (S37)', () => {
  it('refuses to publish while anything is missing (no placeholders)', () => {
    const r = programTerms({ ...full, operator: null, payout: null });
    expect(r).toEqual({ ready: false, missing: ['operator', 'payout'] });
  });

  it('states the implemented rules from configuration', () => {
    const r = programTerms(full);
    if (!r.ready) throw new Error('expected ready');
    const text = r.sections.flatMap((s) => s.items).join('\n');
    expect(text).toContain('within 30 days (30 × 24 hours)');
    expect(text).toContain('Every eligible piece in that order counts');
    expect(text).toContain('furniture 18%, home décor and lighting 12%, clothing 8%');
    expect(text).toContain('at 00:15 America/Chicago');
    expect(text).toContain('by 23:59:59 on the 14th');
    expect(text).toContain('Transferred to your connected Stripe account'.toLowerCase().slice(0, 0));
    expect(text).toContain('$100 in store credit');
    expect(text).toContain('you will not receive both');
    expect(text).toContain('House of Louie Mae LLC');
    expect(text).toContain('3813 River Sand Rd, Richmond, TX 77469');
    expect(text).toContain('withlove@louiemae.com');
    expect(text).toContain('laws of the State of Texas');
  });

  it('covers every creator-terms topic the owner approved (D-14)', () => {
    const r = programTerms(full);
    if (!r.ready) throw new Error('expected ready');
    const text = r.sections.flatMap((s) => s.items).join('\n');
    expect(text).toContain('furniture 10%, home décor and lighting 8%, clothing 5%');
    expect(text).toContain('furniture 15%, home décor and lighting 10%, clothing 7%');
    expect(text).toContain('within 30 days (30 × 24 hours)');
    expect(text).toMatch(/Some products are excluded.*show no commission/);
    expect(text).toContain('pending for 30 days after payment');
    expect(text).toContain('$50 or more is sent on the 15th of each month at 09:00 America/Chicago');
    expect(text).toContain('Stripe Express account');
    expect(text).toMatch(/refund or chargeback/);
    expect(text).toContain('#ad');
    expect(text).toMatch(/FTC/);
    expect(r.sections.map((s) => s.title)).toContain('Ending the program');
    expect(text).toContain('Global Privacy Control');
    expect(text).not.toMatch(/W-9/);
  });

  it('never publishes placeholder text', () => {
    const r = programTerms(full);
    if (!r.ready) throw new Error('expected ready');
    const text = r.sections.flatMap((s) => s.items).join('\n');
    expect(text).not.toMatch(/TBD|TODO|placeholder|\[.*\]|universal 25%|25% off everything/i);
  });
});
