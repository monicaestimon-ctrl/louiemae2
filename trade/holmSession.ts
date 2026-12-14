/** This device's copy of the signed-in account's HOLM work, removed when the account signs out. */
export const ACCOUNT_KEYS = ['tray', 'boards', 'collages', 'inspo', 'sync-deleted', 'sync-seen'];

/**
 * `drain` saves what is waiting and never rejects; it resolves false when the person chose to
 * stay signed in.
 * `stop` may take effect a microtask later, which sign-out awaits before clearing storage.
 */
type AccountSync = { drain(): Promise<unknown> | undefined; stop(): unknown };
let open: AccountSync | null = null;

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
 */
export async function signOutOfHolm(signOut: () => Promise<unknown>, after: () => void) {
  if (open && (await open.drain()) === false) return;
  await signOut();
  await open?.stop();
  for (const key of ACCOUNT_KEYS) {
    try { localStorage.removeItem('hol:' + key); } catch { /* Optional storage. */ }
  }
  after();
}
