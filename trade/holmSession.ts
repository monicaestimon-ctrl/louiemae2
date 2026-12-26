/** This device's copy of the signed-in account's HOLM work, removed when the account signs out. */
export const ACCOUNT_KEYS = ['tray', 'boards', 'collages', 'inspo', 'sync-deleted', 'sync-seen', 'qset', 'mode'];

/**
 * `drain` saves what is waiting and never rejects; it resolves false when the person chose to
 * stay signed in, and calls `asking` before it asks.
 * `stop` may take effect a microtask later, which sign-out awaits before clearing storage.
 */
type AccountSync = { drain(asking?: () => void): Promise<unknown> | undefined; stop(): unknown };
let open: AccountSync | null = null;
let running: Promise<void> | null = null;

/** The catalog registers its account sync, so either sign-out path saves pending changes first. */
export function registerAccountSync(sync: AccountSync) {
  open = sync;
  return () => {
    if (open === sync) open = null;
  };
}

/**
 * Saves what is waiting (for a few seconds at most), signs out, clears this device's copy, then
 * calls `after`. Nothing happens when unsaved changes remain and the person stays signed in.
 * `saving` is told while pending changes are being saved. A second call during a sign-out
 * returns the one already under way.
 */
export function signOutOfHolm(signOut: () => Promise<unknown>, after: () => void, saving?: (on: boolean) => void) {
  return (running ??= (async () => {
    saving?.(!!open);
    let stay: boolean | null | undefined;
    try {
      stay = open && (await open.drain(() => saving?.(false))) === false;
    } finally {
      saving?.(false);
    }
    if (stay) return;
    await signOut();
    await open?.stop();
    try { sessionStorage.removeItem('hol:apply-return'); } catch { /* Optional storage. */ }
    for (const key of ACCOUNT_KEYS) {
      try { localStorage.removeItem('hol:' + key); } catch { /* Optional storage. */ }
    }
    after();
  })().finally(() => {
    running = null;
  }));
}
