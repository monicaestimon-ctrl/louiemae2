// Referral storage consent (decision D-13). The referral identifier is first-party browser storage
// only. It is not stored when the visitor has opted out or their browser sends Global Privacy
// Control (navigator.globalPrivacyControl, which is the same signal as the Sec-GPC header). The
// server still records the click itself, marked ineligible, so complaints can be investigated.
import { landingPathOf, referrerOriginOf } from './attribution';

export const REFERRAL_CONSENT_KEY = 'lm:consent';
export type ReferralConsent = 'granted' | 'denied' | 'unknown';

type Env = {
  navigator?: object | undefined;
  localStorage?: { getItem(key: string): string | null } | undefined;
};

const browser = (): Env => ({
  navigator: typeof navigator === 'undefined' ? undefined : navigator,
  localStorage: (() => {
    try {
      return typeof localStorage === 'undefined' ? undefined : localStorage;
    } catch {
      return undefined;
    }
  })(),
});

/** True when the browser asks sites not to sell or share its data (Global Privacy Control). */
export function gpcEnabled(env: Env = browser()): boolean {
  return (env.navigator as { globalPrivacyControl?: unknown } | undefined)?.globalPrivacyControl === true;
}

/** GPC always counts as an opt-out, ahead of any stored choice. */
export function referralConsent(env: Env = browser()): ReferralConsent {
  if (gpcEnabled(env)) return 'denied';
  try {
    const stored = env.localStorage?.getItem(REFERRAL_CONSENT_KEY);
    return stored === 'granted' || stored === 'denied' ? stored : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Whether the referral cookie/identifier may be written or read in this browser. */
export const referralStorageAllowed = (env?: Env) => referralConsent(env) !== 'denied';

/** What a click report carries about where the visit came from: origin and landing path only. */
export function clickContext(referrer: string | undefined, landing: string | undefined) {
  const referrerOrigin = referrerOriginOf(referrer);
  const landingPath = landingPathOf(landing);
  return { ...(referrerOrigin ? { referrerOrigin } : {}), ...(landingPath ? { landingPath } : {}) };
}
