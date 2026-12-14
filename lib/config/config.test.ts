import { describe, expect, it } from 'vitest';
import { parseConfig, type AttributionPolicy, type ReturnPolicy } from './index';
import { CONFIG_SEED } from './seed';
import { flag, flagStates, payoutRoute, requireFlag, V2_FLAGS } from '../flags';
import { isCommerceError } from '../errors';

describe('config seed and parsers', () => {
  const returnPolicy: ReturnPolicy = {
    windowDays: 30,
    restockingBps: 1000,
    refundOriginalDelivery: false,
    customerPaysReturnFreight: true,
    requiresAuthorization: true,
  };

  it('accepts legacy and explicit return window bases without a damage claim deadline', () => {
    expect(parseConfig('returnPolicy', returnPolicy)).toEqual(returnPolicy);
    for (const windowBasis of ['paid_at', 'delivered_at']) {
      const value = { ...returnPolicy, windowBasis };
      expect(parseConfig('returnPolicy', value)).toEqual(value);
    }
  });

  it.each([
    { windowBasis: 'delivery' }, { windowBasis: null }, { windowDays: -1 }, { windowDays: 1.5 },
    { windowDays: Infinity }, { restockingBps: 10_001 }, { refundOriginalDelivery: 'false' },
    { customerPaysReturnFreight: 1 }, { requiresAuthorization: undefined }, { damageClaimDays: -1 },
  ])('rejects invalid return policy fields %j', override => {
    expect(() => parseConfig('returnPolicy', { ...returnPolicy, ...override })).toThrow();
  });

  it.each([{ windowMs: 1 }, { windowMs: 31 * 86400000 }, { lastClickWins: false }, { basketScope: false }, { rateProtection: 'current' }, { consentUnknownAllowsStorage: 'true' }])('rejects unsupported attribution policy %j', override => {
    const approved = CONFIG_SEED.find(row => row.kind === 'attributionPolicy')!.value as AttributionPolicy;
    expect(() => parseConfig('attributionPolicy', { ...approved, ...override })).toThrow();
  });
  it('every seed record parses, and keys are unique per version', () => {
    const seen = new Set<string>();
    for (const s of CONFIG_SEED) {
      expect(() => parseConfig(s.kind, s.value)).not.toThrow();
      const id = `${s.kind}/${s.key}/${s.version}`;
      expect(seen.has(id)).toBe(false);
      seen.add(id);
      if (s.status === 'proposed') expect(s.decision).toBeTruthy();
    }
  });

  it('rejects malformed values', () => {
    expect(() => parseConfig('deliveryLadder', { tiersMinor: [5999, 4999], quoteAboveMinor: 4999, minimumMinor: 5999, deliveryProcessingBps: 300 })).toThrow();
    expect(() => parseConfig('commissionSchedule', { ceilingBps: 2300, tiers: [{ key: 'base', minMinor: 0, rates: { furniture: 1000, decor: 800 } }] })).toThrow();
    expect(() => parseConfig('marginPolicy', { targetBps: 12_000 })).toThrow();
    expect(() => parseConfig('payoutSchedule', { day: 15, cutoffDay: 14, localTime: '9am', cutoffLocalTime: '23:59:59', tz: 'America/Chicago', minimumMinor: 5000 })).toThrow();
    expect(() => parseConfig('tierPolicy', [])).toThrow();
  });

  it('seeds the v2 commission schedule exactly', () => {
    const s = CONFIG_SEED.find((x) => x.key === 'commission-schedule')!.value as { tiers: { key: string; minMinor: number; rates: Record<string, number> }[] };
    expect(s.tiers.map((t) => [t.key, t.minMinor, t.rates.furniture, t.rates.decor, t.rates.clothing])).toEqual([
      ['base', 0, 1000, 800, 500],
      ['active', 1_500_000, 1200, 900, 600],
      ['top', 5_000_000, 1500, 1000, 700],
      ['elite', 10_000_000, 1800, 1200, 800],
    ]);
  });
});

describe('flags', () => {
  it('are off unless exactly "true"', () => {
    expect(flag('CREDIT_V2_ENABLED', {})).toBe(false);
    expect(flag('CREDIT_V2_ENABLED', { CREDIT_V2_ENABLED: 'TRUE' })).toBe(false);
    expect(flag('CREDIT_V2_ENABLED', { CREDIT_V2_ENABLED: 'true' })).toBe(true);
    expect(Object.values(flagStates({})).every((x) => x === false)).toBe(true);
    expect(Object.keys(flagStates({}))).toHaveLength(V2_FLAGS.length);
    try {
      requireFlag('EDI_ZUO_ENABLED', {});
      expect.unreachable();
    } catch (e) {
      expect(isCommerceError(e, 'FEATURE_DISABLED')).toBe(true);
    }
  });

  it('never allows both payout routes', () => {
    expect(payoutRoute({})).toBe('none');
    expect(payoutRoute({ PARTNER_PAYOUTS_ENABLED: 'true' })).toBe('legacy');
    expect(payoutRoute({ PAYOUT_EXECUTION_ENABLED: 'true' })).toBe('v2');
    expect(payoutRoute({ PARTNER_PAYOUTS_ENABLED: 'true', PAYOUT_EXECUTION_ENABLED: 'true' })).toBe('conflict');
  });
});

describe('owner-approved creator program configuration (December 8 2026)', () => {
  const latest = (kind: string, key: string) =>
    CONFIG_SEED.filter((s) => s.kind === kind && s.key === key).sort((a, b) => b.version - a.version)[0];

  it('approves the payout schedule exactly: the 15th at 09:00 Chicago, cutoff the 14th at 23:59:59, $50 minimum (D-09)', () => {
    const s = latest('payoutSchedule', 'payout-schedule');
    expect(s.status).toBe('approved');
    expect(s.value).toEqual({ day: 15, localTime: '09:00', tz: 'America/Chicago', cutoffDay: 14, cutoffLocalTime: '23:59:59', minimumMinor: 5000 });
  });

  it('approves Stripe Express readiness without a separate W-9 for automatic payouts (D-10)', () => {
    const r = latest('payoutReadinessPolicy', 'payout-readiness');
    expect(r.status).toBe('approved');
    expect(r.value).toEqual({ requireStripeTransfersActive: true, requireW9ForManual: true, requireTaxApprovedForAutomatic: false });
    expect(() => parseConfig('payoutReadinessPolicy', r.value)).not.toThrow();
    expect(() => parseConfig('payoutReadinessPolicy', { requireStripeTransfersActive: 'yes' })).toThrow();
  });

  it('approves first-party, 30-day last-click attribution that stores on unknown consent only (D-13)', () => {
    const a = latest('attributionPolicy', 'attribution');
    expect(a.status).toBe('approved');
    expect(a.value).toMatchObject({ windowMs: 30 * 24 * 60 * 60 * 1000, lastClickWins: true, consentUnknownAllowsStorage: true });
  });

  it('approves the tier schedule and its 12-month window (D-06)', () => {
    expect(latest('commissionSchedule', 'commission-schedule').status).toBe('approved');
    const t = latest('tierPolicy', 'tier-policy');
    expect(t.status).toBe('approved');
    expect(t.value).toMatchObject({ windowMonths: 12, downgrade: 'quarterly_one_step' });
  });

  it('records who approved each seeded owner decision', () => {
    for (const [kind, key] of [['payoutSchedule', 'payout-schedule'], ['payoutReadinessPolicy', 'payout-readiness'], ['attributionPolicy', 'attribution'], ['operatorDetails', 'operator']] as const)
      expect(latest(kind, key).approvedBy).toMatch(/December 8 2026/);
  });
});
