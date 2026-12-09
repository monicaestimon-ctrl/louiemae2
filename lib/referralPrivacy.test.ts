import { describe, expect, it } from 'vitest';
import { gpcEnabled, referralConsent, referralStorageAllowed, clickContext } from './referralPrivacy';
import { landingPathOf, referrerOriginOf } from './attribution';

const store = (value: string | null) => ({ getItem: (k: string) => (k === 'lm:consent' ? value : null) });

describe('referral consent and Global Privacy Control (D-13)', () => {
  it('treats GPC as an opt-out ahead of any stored choice', () => {
    const env = { navigator: { globalPrivacyControl: true }, localStorage: store('granted') };
    expect(gpcEnabled(env)).toBe(true);
    expect(referralConsent(env)).toBe('denied');
    expect(referralStorageAllowed(env)).toBe(false);
  });

  it('does not treat a missing or false GPC signal as an opt-out', () => {
    expect(gpcEnabled({ navigator: {} })).toBe(false);
    expect(gpcEnabled({ navigator: { globalPrivacyControl: false } })).toBe(false);
    expect(gpcEnabled({})).toBe(false);
    expect(referralConsent({ navigator: {}, localStorage: store(null) })).toBe('unknown');
    expect(referralStorageAllowed({ navigator: {}, localStorage: store(null) })).toBe(true);
  });

  it('honours an explicit stored choice and survives blocked storage', () => {
    expect(referralConsent({ localStorage: store('denied') })).toBe('denied');
    expect(referralConsent({ localStorage: store('granted') })).toBe('granted');
    expect(referralConsent({ localStorage: store('maybe') })).toBe('unknown');
    expect(referralConsent({ localStorage: { getItem: () => { throw new Error('blocked'); } } })).toBe('unknown');
  });
});

describe('what a click records about where the visit came from', () => {
  it('keeps only the referring origin, never a path, query, fragment or credentials', () => {
    expect(referrerOriginOf('https://www.instagram.com/p/abc?utm_source=ig&igshid=secret#x')).toBe('https://www.instagram.com');
    expect(referrerOriginOf('https://user:pw@blog.example.com:8443/post?id=1')).toBe('https://blog.example.com:8443');
    expect(referrerOriginOf('javascript:alert(1)')).toBeUndefined();
    expect(referrerOriginOf('not a url')).toBeUndefined();
    expect(referrerOriginOf('')).toBeUndefined();
  });

  it('keeps only the landing path, dropping query strings (also inside hash routes)', () => {
    expect(landingPathOf('/products/abc?variant=1&utm=x')).toBe('/products/abc');
    expect(landingPathOf('/#collection/kids?cat=Girls&ref=MAE1234')).toBe('/#collection/kids');
    expect(landingPathOf('/products/abc?x=1#details')).toBe('/products/abc#details');
    expect(landingPathOf('//evil.example/path')).toBeUndefined();
    expect(landingPathOf('https://evil.example')).toBeUndefined();
  });

  it('builds the click context from a referrer and a landing target', () => {
    expect(clickContext('https://pinterest.com/pin/1?x=2', '/shop?sort=price')).toEqual({ referrerOrigin: 'https://pinterest.com', landingPath: '/shop' });
    expect(clickContext(undefined, undefined)).toEqual({});
  });
});
