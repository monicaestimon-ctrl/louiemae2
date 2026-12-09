// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { OPERATOR, OPERATOR_DETAILS } from './operator';
import { parseConfig } from './config';
import { CONFIG_SEED } from './config/seed';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

describe('operator identity (D-14)', () => {
  it('is a valid operatorDetails record and is what the config seed approves', () => {
    expect(() => parseConfig('operatorDetails', OPERATOR_DETAILS)).not.toThrow();
    const seeded = CONFIG_SEED.find((s) => s.kind === 'operatorDetails')!;
    expect(seeded).toMatchObject({ status: 'approved', value: OPERATOR_DETAILS });
    expect(OPERATOR.address).toBe('3813 River Sand Rd, Richmond, TX 77469');
    expect(OPERATOR.supportEmail).toBe('withlove@louiemae.com');
  });

  it('matches the static privacy and terms pages, so one edit cannot leave the pages behind', () => {
    for (const page of ['public/privacy.html', 'public/terms.html']) {
      const html = read(page);
      expect(html, page).toContain(OPERATOR.legalName);
      expect(html, page).toContain(OPERATOR.address);
      expect(html, page).toContain(OPERATOR.supportEmail);
    }
  });

  it('discloses referral tracking and Global Privacy Control in the privacy policy', () => {
    const html = read('public/privacy.html');
    expect(html).toContain('Global Privacy Control');
    expect(html).toMatch(/30 days/);
    expect(html).toMatch(/third-party trackers/);
    expect(html).toMatch(/site.s address only/);
  });

  it('uses the support address on customer-facing pages', () => {
    for (const page of ['components/checkout/CheckoutCancel.tsx', 'prelaunch/LandingPage.tsx', 'prelaunch/index.html'])
      expect(read(page), page).not.toContain('hello@louiemae.com');
    expect(read('components/checkout/CheckoutCancel.tsx')).toContain('withlove@louiemae.com');
  });
});
