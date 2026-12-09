// Attribution v2 (spec S27, v2 §16). Pure: last eligible click within an exact 30×24h window
// wins; direct visits never overwrite; expiry is exclusive; ties break deterministically.
export const ATTRIBUTION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export type ClickView = { clickId: string; beneficiaryId: string; eligible: boolean; at: number; expiresAt: number };

/** The winning click at `now`: eligible, at ≤ now < expiresAt, latest `at`, ties by clickId. */
export function winningClick<T extends ClickView>(clicks: readonly T[], now: number): T | null {
  let best: T | null = null;
  for (const c of clicks) {
    if (!c.eligible || c.at > now || c.at <= now - ATTRIBUTION_WINDOW_MS || now >= c.expiresAt) continue;
    if (!best || c.at > best.at || (c.at === best.at && c.clickId > best.clickId)) best = c;
  }
  return best;
}

const BOT_UA = /(bot|crawler|spider|crawling|preview|facebookexternalhit|slackbot|twitterbot|linkedinbot|whatsapp|discordbot|headless|lighthouse|curl|wget|python-requests|httpclient)/i;
export const looksLikeBot = (userAgent: string) => !userAgent.trim() || BOT_UA.test(userAgent);

/** Opaque ids for links and clicks (base32, unguessable). */
export function opaqueId(bytes = 10): string {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(bytes)), (b) => abc[b % abc.length]).join('');
}

/** A stable, non-reversible key for a browser's visitor id (raw ids are never stored). */
export async function visitorKeyHash(visitorKey: string): Promise<string> {
  const d = await globalThis.crypto.subtle.digest('SHA-256', new globalThis.TextEncoder().encode(`lm-visitor:${visitorKey}`));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Applied rate per line: the higher of the click-time protected rate and the current eligible rate. */
export const appliedRate = (protectedBps: number | null, currentBps: number) => Math.max(protectedBps ?? 0, currentBps);

/**
 * The referring site as an origin only (`https://www.instagram.com`): never a path, query string,
 * fragment or credentials. Anything that is not a plain http(s) address yields undefined.
 */
export function referrerOriginOf(value: string | null | undefined): string | undefined {
  if (!value || value.length > 2048) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    return url.origin.slice(0, 200);
  } catch {
    return undefined;
  }
}

/**
 * The landing page as a path only: the query string is dropped (it can carry tracking ids or
 * personal data) and only a hash route such as `#collection/furniture` is kept, never its query.
 */
export function landingPathOf(value: string | null | undefined): string | undefined {
  if (!value || !value.startsWith('/') || value.startsWith('//')) return undefined;
  const hashAt = value.indexOf('#');
  const beforeHash = hashAt === -1 ? value : value.slice(0, hashAt);
  const hash = hashAt === -1 ? '' : value.slice(hashAt).split('?')[0];
  const path = beforeHash.split('?')[0];
  return (path + hash).slice(0, 200) || undefined;
}
