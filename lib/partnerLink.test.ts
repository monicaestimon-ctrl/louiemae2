// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ATTRIBUTION_MS, activeRef, captureRefFromUrl, normalizeCode, pieceShareUrl, rememberRef, shareOrigin, visitorId } from './partnerLink';
import { partnerQuery } from '../api/og';

const go = (path: string) => window.history.replaceState(null, '', path);
const partner = () => vi.fn().mockResolvedValue(true);
const notAPartner = () => vi.fn().mockResolvedValue(false);

beforeEach(() => {
  localStorage.clear();
  go('/');
});

describe('partner links in the browser', () => {
  it('saves a confirmed code, reports the visit and clears the address bar', async () => {
    go('/collection/furniture?ref=mae1234&ch=pin#collection/furniture');
    const record = partner();
    const got = await captureRefFromUrl(record, 'site:/collection/furniture');
    expect(got?.code).toBe('MAE1234');
    expect(record).toHaveBeenCalledWith({ refCode: 'MAE1234', channel: 'pin', target: 'site:/collection/furniture', visitorId: visitorId(), consent: 'unknown', landingPath: '/collection/furniture' });
    expect(window.location.search).toBe('');
    expect(window.location.hash).toBe('#collection/furniture');
    expect(activeRef()?.code).toBe('MAE1234');
  });

  it('reads a code written after the hash route, and keeps the route’s own filters', async () => {
    go('/#collection/kids?cat=Girls&ref=MAE1234&ch=story');
    expect((await captureRefFromUrl(partner(), 'site:/'))?.code).toBe('MAE1234');
    expect(window.location.hash).toBe('#collection/kids?cat=Girls');
  });

  it('leaves the address alone when the visitor moved on before the visit was confirmed', async () => {
    go('/?ref=MAE1234#shop');
    const record = vi.fn(async () => {
      go('/#collection/kids');
      return true;
    });
    expect((await captureRefFromUrl(record, 'site:/'))?.code).toBe('MAE1234');
    expect(window.location.hash).toBe('#collection/kids');
    expect(window.location.search).toBe('');
  });

  it('never lets an unknown ?ref= replace a real partner’s code, and leaves that tag alone', async () => {
    rememberRef('PARTNERA', 'pin');
    go('/?utm_source=mail&ref=newsletter');
    expect(await captureRefFromUrl(notAPartner(), 'site:/')).toBeNull();
    expect(activeRef()?.code).toBe('PARTNERA');
    expect(window.location.search).toBe('?utm_source=mail&ref=newsletter');
  });

  it('ignores malformed codes without calling the server', async () => {
    go('/?ref=!!');
    const record = partner();
    expect(await captureRefFromUrl(record, 'site:/')).toBeNull();
    expect(record).not.toHaveBeenCalled();
  });

  it('keeps nothing when the visit can’t be confirmed', async () => {
    go('/?ref=MAE1234');
    expect(await captureRefFromUrl(vi.fn().mockRejectedValue(new Error('offline')), 'site:/')).toBeNull();
    expect(activeRef()).toBeNull();
  });

  it('shares one saved code and visitor id with /trade', () => {
    rememberRef('house42', 'link');
    expect(JSON.parse(localStorage.getItem('hol:ref')!).code).toBe('HOUSE42');
    const id = visitorId();
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(visitorId()).toBe(id);
  });

  describe('Global Privacy Control and opt-out (D-13)', () => {
    const gpc = (on: boolean) => Object.defineProperty(window.navigator, 'globalPrivacyControl', { value: on, configurable: true });
    afterEach(() => gpc(false));

    it('reports the visit as opted out but stores no referral code or visitor id when GPC is on', async () => {
      gpc(true);
      go('/collection/furniture?ref=mae1234&ch=pin#collection/furniture');
      const record = partner();
      const got = await captureRefFromUrl(record, 'site:/collection/furniture');
      expect(record).toHaveBeenCalledWith(expect.objectContaining({ refCode: 'MAE1234', consent: 'denied', landingPath: '/collection/furniture' }));
      expect(got?.code).toBe('MAE1234');
      expect(localStorage.getItem('hol:ref')).toBeNull();
      expect(localStorage.getItem('hol:visitor')).toBeNull();
      expect(activeRef()).toBeNull();
    });

    it('keeps an in-memory visitor id for the page only, and ignores an earlier stored code', () => {
      rememberRef('HOUSE42', 'link');
      gpc(true);
      expect(activeRef()).toBeNull();
      const id = visitorId();
      expect(visitorId()).toBe(id);
      expect(localStorage.getItem('hol:visitor')).toBeNull();
    });

    it('stores nothing after the visitor opts out in the cookie choice', () => {
      localStorage.setItem('lm:consent', 'denied');
      rememberRef('HOUSE42', 'link');
      expect(localStorage.getItem('hol:ref')).toBeNull();
      expect(activeRef()).toBeNull();
    });

    it('still stores a code for a visitor who has not opted out', () => {
      rememberRef('HOUSE42', 'link');
      expect(activeRef()?.code).toBe('HOUSE42');
    });
  });

  it('forgets a code after 30 days', () => {
    rememberRef('HOUSE42', 'link', 1_000);
    expect(activeRef(1_000 + ATTRIBUTION_MS - 1)?.code).toBe('HOUSE42');
    expect(activeRef(1_000 + ATTRIBUTION_MS)).toBeNull();
  });

  it('keeps ordinary trade-piece links separate from retail referral codes', () => {
    expect(shareOrigin()).toBe('https://www.louiemae.com'); // jsdom runs on localhost
    expect(pieceShareUrl('https://www.louiemae.com', 7)).toBe('https://www.louiemae.com/trade#p/7');
    expect(pieceShareUrl('https://www.louiemae.com', 'piece?ref=OTHER')).toBe('https://www.louiemae.com/trade#p/piece%3Fref%3DOTHER');
    expect(normalizeCode(' mae-12 34 ')).toBe('MAE1234');
    expect(normalizeCode('abc')).toBe('');
  });
});

describe('shared-page redirect (api/og)', () => {
  it('passes a well-formed partner code on to the app', () => {
    expect(partnerQuery({ ref: 'mae1234', ch: 'pin' })).toBe('?ref=MAE1234&ch=pin');
    expect(partnerQuery({ ref: 'MAE1234' })).toBe('?ref=MAE1234');
  });

  it('drops anything that could reach the page as markup', () => {
    for (const ref of ['"><script>', "x');alert(1)//", '<img src=x>'])
      expect(partnerQuery({ ref, ch: 'pin' })).toMatch(/^(\?ref=[A-Z0-9]{4,16}&ch=pin)?$/);
    expect(partnerQuery({ ref: '!!' })).toBe('');
    expect(partnerQuery({ ref: 'MAE1234', ch: '"><b>' })).toBe('?ref=MAE1234');
    expect(partnerQuery({})).toBe('');
  });
});

describe('partner link to any louiemae.com page', () => {
  const O = 'https://www.louiemae.com';
  it('adds the code to a pasted page or a site path', async () => {
    const { partnerPageUrl } = await import('./partnerLink');
    expect(partnerPageUrl(O, 'https://louiemae.com/#collection/furniture', 'studio42', 'story')).toBe('https://www.louiemae.com/?ref=STUDIO42&ch=story#collection/furniture');
    expect(partnerPageUrl(O, '#new-arrivals', 'STUDIO42')).toBe('https://www.louiemae.com/?ref=STUDIO42&ch=link#new-arrivals');
    expect(partnerPageUrl(O, '', 'STUDIO42', 'qr')).toBe('https://www.louiemae.com/?ref=STUDIO42&ch=qr');
    expect(partnerPageUrl(O, '/trade#p/12?ref=OTHER1', 'STUDIO42')).toBe('https://www.louiemae.com/trade?ref=STUDIO42&ch=link#p/12');
  });
  it('refuses other sites and bad codes', async () => {
    const { partnerPageUrl } = await import('./partnerLink');
    expect(partnerPageUrl(O, 'https://evil.com/louiemae.com', 'STUDIO42')).toBeNull();
    expect(partnerPageUrl(O, 'javascript:alert(1)', 'STUDIO42')).toBeNull();
    expect(new URL(partnerPageUrl(O, 'https://louiemae.com//evil.com/x', 'STUDIO42')!).hostname).toBe('www.louiemae.com');
    expect(partnerPageUrl(O, '#shop', 'x')).toBeNull();
  });
});
