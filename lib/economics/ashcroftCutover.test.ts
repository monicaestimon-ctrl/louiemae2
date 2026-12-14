// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { CONFIG_SEED } from '../config/seed';
import {
  ASHCROFT_ASSUMPTIONS_KEY,
  ASHCROFT_ASSUMPTIONS_VERSION,
  ASHCROFT_COMMISSION_SKUS,
  ASHCROFT_CUTOVER_ASSUMPTIONS,
  ASHCROFT_EXCLUDED_SKUS,
  ASHCROFT_MARGIN_KEY,
  ASHCROFT_TRADE_DEFAULT_BPS,
  ASHCROFT_TRADE_VERSION,
  ashcroftCommissionCategory,
  ashcroftCutoverDecision,
  ashcroftTradeReady,
  projectRetailQualification,
  sameCutoverAssumptions,
  wholesaleUsdFromCost,
} from './ashcroftCutover';

describe('Ashcroft cutover decisions', () => {
  it('keeps the December 8 commission and exclusion lists disjoint', () => {
    expect(ASHCROFT_COMMISSION_SKUS).toHaveLength(76);
    expect(ASHCROFT_EXCLUDED_SKUS).toHaveLength(19);
    expect(new Set([...ASHCROFT_COMMISSION_SKUS, ...ASHCROFT_EXCLUDED_SKUS]).size).toBe(95);
    expect(ashcroftCutoverDecision('SOF00303102')).toBe('commission');
    expect(ashcroftCutoverDecision('SEC02902001')).toBe('excluded');
    expect(ashcroftCutoverDecision('NOT-A-REVIEWED-SKU')).toBeNull();
  });

  it('treats lighting and lamps as décor and leaves a light color as furniture', () => {
    expect(ashcroftCommissionCategory('Lighting', 'Floor lamp')).toBe('decor');
    expect(ashcroftCommissionCategory('Sofas', 'Light Grey sofa')).toBe('furniture');
    expect(ashcroftCommissionCategory('Chairs', 'light wash chair')).toBe('furniture');
  });

  it('formats a positive draft wholesale and rejects a non-positive cost', () => {
    expect(wholesaleUsdFromCost(125.4)).toBe('125.4');
    expect(wholesaleUsdFromCost(699)).toBe('699');
    expect(wholesaleUsdFromCost(0)).toBeNull();
    expect(wholesaleUsdFromCost(-1)).toBeNull();
  });

  it('projects the December expense model, not a universal funded trade discount', () => {
    expect(ASHCROFT_CUTOVER_ASSUMPTIONS.handlingPerSellingUnitMinor).toBe(0);
    expect(ASHCROFT_CUTOVER_ASSUMPTIONS.fixedProcessingPerSellingUnitMinor).toBe(30);
    expect(ASHCROFT_CUTOVER_ASSUMPTIONS.fundedTradeDiscountBps).toBe(0);
    const funded = projectRetailQualification({
      wholesaleUsd: '100', retailMinor: 200000, freightMinor: 34900, deliveryMinor: 7900,
      assumptions: ASHCROFT_CUTOVER_ASSUMPTIONS, marginBps: 2000, commissionBps: 1800,
    });
    const thin = projectRetailQualification({
      wholesaleUsd: '100', retailMinor: 10000, freightMinor: 34900, deliveryMinor: 7900,
      assumptions: ASHCROFT_CUTOVER_ASSUMPTIONS, marginBps: 2000, commissionBps: 1800,
    });
    expect(funded.passes).toBe(true);
    expect(thin.passes).toBe(false);
    expect(thin.minimumRetailMinor).toBeGreaterThan(10000);
    expect(thin.reason).toContain(String(thin.minimumRetailMinor));
  });

  it('appends proposed cutover records without replacing the Zuo assumptions or the approved trade schedule', () => {
    const assumptions = CONFIG_SEED.filter((row) => row.kind === 'pricingAssumptions');
    expect(assumptions[0]?.key).not.toBe(ASHCROFT_ASSUMPTIONS_KEY);
    const ashcroft = assumptions.find((row) => row.key === ASHCROFT_ASSUMPTIONS_KEY);
    expect(ashcroft).toMatchObject({
      version: ASHCROFT_ASSUMPTIONS_VERSION, status: 'proposed', decision: 'ASHCROFT-V2-CUTOVER',
    });
    expect(sameCutoverAssumptions(ashcroft?.value)).toBe(true);
    const trade = CONFIG_SEED.filter((row) => row.key === 'trade-discount');
    expect(trade[0]?.version).toBe(2);
    expect(trade[0]?.value).not.toHaveProperty('suppliers.ashcroft');
    expect((trade[0]?.value as { suppliers: Record<string, unknown> }).suppliers.zuo).toBeTruthy();
    const next = trade.find((row) => row.version === ASHCROFT_TRADE_VERSION);
    expect(next).toMatchObject({ status: 'proposed', decision: 'ASHCROFT-V2-CUTOVER' });
    expect(ashcroftTradeReady(next?.value)).toBe(true);
    expect(ASHCROFT_TRADE_DEFAULT_BPS).toBeLessThanOrEqual(2500);
    expect(CONFIG_SEED.find((row) => row.key === ASHCROFT_MARGIN_KEY)).toMatchObject({
      status: 'proposed', decision: 'ASHCROFT-V2-CUTOVER', value: { targetBps: 2000 },
    });
  });
});
