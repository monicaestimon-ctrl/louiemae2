import { describe, expect, it } from 'vitest';
import {
  evidenceHref,
  looksLikeSsn,
  TRADE_BUSINESS_TYPES,
  tradeApplicationErrors,
  tradeReturnRoute,
  US_JURISDICTIONS,
} from './tradeApplication';

const valid = {
  businessType: 'hotel',
  buyingFor: 'employer',
  businessName: 'Harbor Inn',
  contactName: 'Sam Lee',
  city: 'Galveston',
  state: 'Texas',
  ein: '',
  website: 'harborinn.example.com',
  credential: 'Purchasing manager',
  company: '',
  workEmail: '',
  expectedSpend: '',
  projectTiming: '',
  referralSource: '',
};

describe('trade application rules', () => {
  it('offers thirteen industries, keeping the six original codes, and every state plus DC', () => {
    expect(Object.keys(TRADE_BUSINESS_TYPES)).toHaveLength(13);
    for (const code of ['hosp', 'design', 're', 'build', 'pm', 'retail'])
      expect(TRADE_BUSINESS_TYPES).toHaveProperty(code);
    expect(new Set(US_JURISDICTIONS).size).toBe(51);
  });
  it('accepts a sole proprietor without an EIN and any one form of evidence', () => {
    expect(tradeApplicationErrors(valid, false)).toEqual({});
    expect(tradeApplicationErrors({ ...valid, website: '' }, true)).toEqual({});
    expect(tradeApplicationErrors({ ...valid, website: '@harborinn' }, false)).toEqual({});
    expect(tradeApplicationErrors({ ...valid, website: '' }, false)).toHaveProperty('website');
    const pm = { ...valid, businessType: 'pm', website: '', workEmail: 'sam@client.example' };
    expect(tradeApplicationErrors({ ...pm, company: 'Client Co' }, false)).toEqual({});
    expect(tradeApplicationErrors(pm, false)).toHaveProperty('company');
  });
  it('accepts a typed location but not the placeholder', () => {
    expect(tradeApplicationErrors({ ...valid, state: 'Ontario, Canada' }, false)).toEqual({});
    expect(tradeApplicationErrors({ ...valid, state: 'Other' }, false)).toHaveProperty('state');
  });
  it('refuses Social Security numbers in any field without rejecting an EIN', () => {
    expect(looksLikeSsn('12-3456789')).toBe(false);
    expect(tradeApplicationErrors({ ...valid, ein: '12-3456789' }, false)).toEqual({});
    expect(tradeApplicationErrors({ ...valid, ein: '123-45-6789' }, false).ein).toMatch(/Social/);
    expect(
      tradeApplicationErrors({ ...valid, credential: 'Owner 123 45 6789' }, false).credential
    ).toMatch(/Social/);
  });
  it('links only to web pages', () => {
    expect(evidenceHref('studio.example')).toBe('https://studio.example/');
    for (const value of ['@studio', 'javascript:alert(1).x', 'data:text/html,a.b', 'studio', 'a b.com'])
      expect(evidenceHref(value)).toBeNull();
  });
  it('returns buyers only to plain House routes', () => {
    expect(tradeReturnRoute('p/4021')).toBe('p/4021');
    expect(tradeReturnRoute('p/4021?product=a1&option=v2')).toBe('p/4021?product=a1&option=v2');
    expect(tradeReturnRoute('board/b1')).toBe('board/b1');
    for (const route of ['welcome', 'trade', 'admin', '//evil.example', 'https://evil.example', 'p/1?x=1', 'p/abc/d', null])
      expect(tradeReturnRoute(route)).toBeUndefined();
  });
});
