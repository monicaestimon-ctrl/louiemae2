/**
 * Conflict-safe account sync for projects, boards, collages and inspiration.
 *
 * Loaded on demand after sign-in so it stays out of the HOLM startup bundle. Each key keeps the
 * server version it last matched. A save names that version; when another tab or device saved
 * first, the server returns its value and this module merges the two by item id before trying
 * once more. Account updates from elsewhere apply directly when this device has nothing unsaved
 * for that key.
 *
 * Edit times and deletions also go to localStorage as they happen, so a reload or a sign-in that
 * finds the account unchanged keeps this device's unsaved work instead of the older account copy.
 */
import { hashOf, serialize, withCollageIds } from './collageIds';
import { arr, at, idOf, isBoardWork, isProjectWork, mergeValue, type Item, type SyncKey, type Tombstone, type Tray } from './holmMerge';

export { mergeValue, type SyncKey, type Tombstone } from './holmMerge';
export const SYNC_KEYS: readonly SyncKey[] = ['tray', 'boards', 'collages', 'inspo'];
export type SyncIssue = { key: SyncKey; kind: 'failed' | 'tooLarge' };
export type SaveArgs = { key: SyncKey; value: unknown; expectedVersion?: number; tombstones?: Tombstone[] };
export type SaveResult =
  | { ok: true; version: number }
  | { ok: false; conflict: true; currentValue: unknown; currentVersion: number; tombstones?: Tombstone[] }
  | { ok: false; tooLarge: true; size?: number; limit?: number }
  | null
  | undefined
  | void;
export type Snapshot = Partial<Record<SyncKey, unknown>> & {
  _sync?: Partial<Record<SyncKey, { version: number; tombstones?: Tombstone[] }>>;
};
export type SyncHost = {
  save(args: SaveArgs): Promise<SaveResult>;
  /** The current value on this device. */
  read(key: SyncKey): unknown;
  /**
   * Replace the value on this device; it must be readable through `read` immediately. Storing it
   * may come later: report that through `changed(key, stored, value)`.
   */
  write(key: SyncKey, value: unknown): void;
  issue(issue: SyncIssue | null): void;
  /** False when this device could not store its latest value for the key, even before sync began. */
  stored?(key: SyncKey): boolean;
};

const isData = (src: unknown) => String(src || '').startsWith('data:');

/** What the account stores: uploads that only exist as data URLs stay on this device. */
export function toWire(key: SyncKey, local: unknown): unknown {
  if (key === 'collages')
    return arr<Item>(withCollageIds(local)).map((c) => {
      const bg = c.bg as { img?: string } | undefined;
      return { ...c, bg: bg?.img && isData(bg.img) ? { color: '#EFE6D8' } : bg, els: arr<Item>(c.els).filter((e) => !isData(e.src)) };
    });
  if (key === 'inspo') return arr<Item>(local).filter((x) => /^https?:/.test(String(x.src)));
  return local;
}

const bare = ({ updatedAt: _u, ...rest }: Item) => rest;
/** Compares content only: stamps and the open project are not edits. */
export function sigOf(key: SyncKey, wire: unknown): string {
  if (key === 'tray') {
    const { active: _a, laterAt: _l, ...rest } = (wire || {}) as Tray;
    return serialize({ ...rest, projects: arr<Item>(rest.projects).map(bare) });
  }
  return serialize(Array.isArray(wire) ? wire.map(bare) : (wire ?? null));
}

/** An edit's time: one this device already gave it (restored after a reload), else now. */
const editedAt = (mine: number | undefined, base: number, now: number) =>
  mine !== undefined && mine > base ? mine : Math.max(now, base + 1);

function stampList(next: Item[], base: Item[], now: number) {
  const before = new Map(base.map((x) => [idOf(x), x]));
  return next.map((x) => {
    const old = before.get(idOf(x));
    if (!old || serialize(bare(old)) !== serialize(bare(x))) return { ...x, updatedAt: editedAt(x.updatedAt, at(old), now) };
    return old.updatedAt === undefined ? x : { ...x, updatedAt: old.updatedAt };
  });
}

/** Marks items edited since the last value the account confirmed, so a merge can keep the newest. */
export function stamp(key: SyncKey, wire: unknown, base: unknown, now = Date.now()): unknown {
  if (key === 'tray') {
    const t = wire as Tray, b = (base || {}) as Tray;
    const laterChanged = serialize(t.later ?? []) !== serialize(b.later ?? []);
    const laterAt = laterChanged ? editedAt(t.laterAt, b.laterAt ?? 0, now) : (b.laterAt ?? t.laterAt);
    return { ...t, projects: stampList(arr(t.projects), arr(b.projects), now), ...(laterAt ? { laterAt } : {}) };
  }
  return stampList(arr(wire), arr(base), now);
}

/** Ids the account had that this device has since removed. */
const itemsFor = (key: SyncKey, value: unknown) => key === 'tray' ? arr<Item>((value as Tray)?.projects) : arr<Item>(value);

export function removedIds(key: SyncKey, wire: unknown, base: unknown): string[] {
  const now = new Set(itemsFor(key, wire).map(idOf));
  return itemsFor(key, base).map(idOf).filter((id): id is string => !!id && !now.has(id));
}

const LATER = '#later';
const VERSION = '#v';
/**
 * Per item id: the content hash and edit time this device last held. `#v` holds the account
 * version that content was based on, as `['', version]`.
 */
export type Seen = Record<string, [hash: string, at: number]>;

export function seenOf(key: SyncKey, draft: unknown, version?: number): Seen {
  const out: Seen = version === undefined ? {} : { [VERSION]: ['', version] };
  for (const x of itemsFor(key, draft)) {
    const id = idOf(x);
    if (id) out[id] = [hashOf(bare(x)), at(x)];
  }
  if (key === 'tray') {
    const t = (draft || {}) as Tray;
    out[LATER] = [hashOf(t.later ?? []), t.laterAt ?? 0];
  }
  return out;
}

/**
 * Gives this device's items back the edit times it recorded before a reload, and lists the ids
 * it deleted since. Content changed after the last record (before sync started) counts as a new
 * edit unless the account also changed that item since; then the account's copy wins.
 *
 * Whether the account changed is decided without comparing device clocks where possible: an
 * account still at the recorded version, or still holding the recorded content, has not changed.
 * Records from before versions were kept fall back to edit times.
 */
export function restoreEdits(key: SyncKey, local: unknown, remote: unknown, seen: Seen | undefined, version?: number, now = Date.now()) {
  if (!seen) return { local, gone: [] as Tombstone[] };
  const theirs = new Map(itemsFor(key, remote).map((r) => [idOf(r), r]));
  const recorded = seen[VERSION]?.[1];
  const sameVersion = recorded !== undefined && recorded === version;
  type Account = [hash: string, at: number] | undefined;
  const accountOf = (id: string): Account => {
    const r = theirs.get(id);
    return r ? [hashOf(bare(r)), at(r)] : undefined;
  };
  const untouched = (id: string, account: Account) =>
    sameVersion ||
    (!!account && account[0] === seen[id][0]) ||
    (recorded === undefined && (!account || account[1] <= seen[id][1]));
  const timeFor = (id: string, hash: string, mine: number, account: Account) => {
    const known = seen[id];
    if (!known) return mine;
    if (known[0] === hash) return Math.max(mine, known[1]);
    if (untouched(id, account)) return Math.max(now, (account?.[1] ?? 0) + 1, mine);
    // Not after the account's copy, so the merge keeps that copy whatever either device's clock said.
    return account ? Math.min(mine, account[1]) : mine;
  };
  const items = itemsFor(key, local).map((x) => {
    const id = idOf(x);
    if (!id) return x;
    const t = timeFor(id, hashOf(bare(x)), at(x), accountOf(id));
    return t !== at(x) ? { ...x, updatedAt: t } : x;
  });
  const have = new Set(items.map(idOf));
  const gone = Object.keys(seen)
    .filter((id) => id !== LATER && id !== VERSION && !have.has(id) && theirs.has(id) && untouched(id, accountOf(id)))
    .map((id) => ({ id, at: Math.max(now, at(theirs.get(id)) + 1) }));
  if (key !== 'tray') return { local: items, gone };
  const l = (local || {}) as Tray, r = (remote || {}) as Tray;
  const laterAt = timeFor(LATER, hashOf(l.later ?? []), l.laterAt ?? 0, [hashOf(r.later ?? []), r.laterAt ?? 0]);
  return { local: { ...l, projects: items, ...(laterAt ? { laterAt } : {}) }, gone };
}

/** The value this device shows for an account value, keeping what never leaves the device. */
export function fromWire(key: SyncKey, wire: unknown, local: unknown): unknown {
  if (key === 'tray') {
    const t = wire as Tray, l = (local || {}) as Tray;
    const projects = arr<Item>(t?.projects).map((p) => ({ ...p, items: arr(p.items), zones: arr(p.zones).length ? p.zones : ['Main room'] }));
    if (!projects.length) return local;
    const active = projects.some((p) => p.id === l.active) ? l.active : projects.some((p) => p.id === t.active) ? t.active : projects[0].id;
    return { ...t, later: arr(t.later), projects, active };
  }
  if (!Array.isArray(wire)) return local;
  if (key === 'boards') return wire.map((b: Item) => ({ ...b, pins: arr(b.pins), sections: arr(b.sections) }));
  if (key === 'collages') {
    const mine = new Map(arr<Item>(withCollageIds(local)).map((c) => [idOf(c), c]));
    return wire.map((c: Item) => {
      const l = mine.get(idOf(c));
      // Keep this device's copy, with its local-only photos, when the account holds the same collage.
      return l && sigOf('collages', toWire('collages', [l])) === sigOf('collages', [c]) ? l : c;
    });
  }
  const remote = wire as Item[];
  return [...remote, ...arr<Item>(local).filter((x) => !/^https?:/.test(String(x.src)) && !remote.some((y) => y.id === x.id))];
}

const TOMBS = 'hol:sync-deleted';
const SEEN = 'hol:sync-seen';
const DEBOUNCE = 1500;
const SAVE_LIMIT_BYTES = 800_000;
type KeyState = {
  version?: number;
  base: unknown;
  baseSig: string;
  draft: unknown;
  dirty: boolean;
  saving: boolean;
  /** Set after a save lost twice to other devices; one more lost round reports the failure. */
  retried?: boolean;
  /** Set while a value this module wrote has not been stored on this device yet. */
  awaiting?: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

export function createCloudSync(host: SyncHost, debounce = DEBOUNCE) {
  const keys = new Map<SyncKey, KeyState>();
  let snapshot: Snapshot | null = null;
  const issues = new Map<SyncKey, SyncIssue>();
  /** Keys whose latest value this device could not store (storage full, say). */
  const unstored = new Set<SyncKey>();
  let stopped = false;
  const read = <T>(name: string): T => {
    try {
      return JSON.parse(localStorage.getItem(name) || '{}') || {};
    } catch {
      return {} as T;
    }
  };
  const keep = (name: string, value: unknown) => {
    try {
      localStorage.setItem(name, JSON.stringify(value));
      return true;
    } catch {
      /* private mode or storage full: changes still sync while this page is open */
      return false;
    }
  };
  let tombs = read<Partial<Record<SyncKey, Record<string, number>>>>(TOMBS);
  let seen = read<Partial<Record<SyncKey, Seen>>>(SEEN);
  const persist = () => keep(TOMBS, tombs);
  /**
   * The draft is this device's content with its edit times; keep a copy of those for a reload.
   * The copy only describes a value this device managed to store: when it could not, the key's
   * record is dropped, so after a reload the account's copy wins over the older stored one. While
   * a value written here waits to be stored, the record of the stored value stays as it was.
   */
  const setDraft = (key: SyncKey, s: KeyState, draft: unknown) => {
    s.draft = draft;
    if (unstored.has(key)) delete seen[key];
    else if (s.awaiting) return;
    else seen = { ...seen, [key]: seenOf(key, draft, s.version) };
    if (!keep(SEEN, seen))
      try {
        localStorage.removeItem(SEEN);
      } catch {
        /* nothing stored */
      }
  };
  const pending = (key: SyncKey): Tombstone[] => Object.entries(tombs[key] || {}).map(([id, at]) => ({ id, at }));
  const report = (key: SyncKey, kind?: SyncIssue['kind']) => {
    if (stopped) return;
    if (kind) issues.set(key, { key, kind });
    else if (!issues.delete(key)) return;
    host.issue(issues.values().next().value ?? null);
  };
  const schedule = (key: SyncKey, s: KeyState, wait = debounce) => {
    clearTimeout(s.timer);
    s.timer = setTimeout(() => void flush(key), wait);
  };

  async function flush(key: SyncKey, attempt = 0): Promise<void> {
    const s = keys.get(key);
    if (stopped || !s || s.saving) return;
    clearTimeout(s.timer);
    const wire = toWire(key, host.read(key));
    const sig = sigOf(key, wire);
    if (sig === s.baseSig && !(s.version !== undefined && pending(key).length)) {
      s.dirty = false;
      report(key);
      if (snapshot) take(key, snapshot);
      return;
    }
    s.dirty = true;
    s.saving = true;
    updateDraft(key, s, wire);
    const value = s.draft;
    // A server from before versions accepts neither field, so both wait until it reports a version.
    const versioned = s.version !== undefined;
    const sent = versioned ? pending(key) : [];
    let result: SaveResult;
    try {
      result = new globalThis.TextEncoder().encode(JSON.stringify(value)).byteLength > SAVE_LIMIT_BYTES
        ? { ok: false, tooLarge: true }
        : await host.save({ key, value, ...(versioned ? { expectedVersion: s.version } : {}), ...(sent.length ? { tombstones: sent } : {}) });
    } catch {
      s.saving = false;
      report(key, 'failed');
      return;
    }
    s.saving = false;
    if (stopped) return;
    if (result && !result.ok && 'tooLarge' in result) {
      report(key, 'tooLarge');
      return;
    }
    if (result && !result.ok && 'conflict' in result) {
      // Someone else saved first: merge their value with ours, then try once more.
      const latest = toWire(key, host.read(key));
      updateDraft(key, s, latest);
      const remote = key === 'collages' ? withCollageIds(result.currentValue) : result.currentValue;
      const merged = mergeValue(key, s.draft, remote, [...(result.tombstones || []), ...pending(key)]);
      const view = fromWire(key, merged, host.read(key));
      s.base = remote;
      s.baseSig = sigOf(key, toWire(key, fromWire(key, remote, host.read(key))));
      s.version = result.currentVersion;
      show(key, s, view, toWire(key, view));
      if (attempt < 1) return flush(key, attempt + 1);
      // Two lost rounds in a row: wait a moment and try once more before asking for Retry.
      if (s.retried) report(key, 'failed');
      else {
        s.retried = true;
        schedule(key, s);
      }
      return;
    }
    s.retried = false;
    if (result && result.ok) s.version = result.version;
    s.base = value;
    s.baseSig = sig;
    const t = tombs[key];
    if (t && versioned) for (const { id, at } of sent) if (t[id] === at) delete t[id];
    if (t && !versioned) {
      // A server from before versions stored the value as sent, so ids it lacks need no tombstone.
      const saved = new Set(itemsFor(key, value).map(idOf));
      for (const id of Object.keys(t)) if (!saved.has(id)) delete t[id];
    }
    persist();
    const latest = toWire(key, host.read(key));
    updateDraft(key, s, latest);
    s.dirty = sigOf(key, latest) !== sig || (s.version !== undefined && !!pending(key).length);
    report(key);
    if (s.dirty) schedule(key, s);
    else if (snapshot) take(key, snapshot);
  }

  /** Applies an account update for one key when this device has nothing unsaved there. */
  function take(key: SyncKey, snap: Snapshot) {
    const s = keys.get(key);
    const meta = snap._sync?.[key];
    if (!s || !meta || s.dirty || s.saving || meta.version <= (s.version ?? -1)) return;
    // A local edit may have rendered just before its change notification.
    if (sigOf(key, toWire(key, host.read(key))) !== sigOf(key, s.draft)) return;
    const remote = key === 'collages' ? withCollageIds(snap[key]) : snap[key];
    s.version = meta.version;
    if (remote === undefined) return;
    s.base = remote;
    const view = fromWire(key, remote, host.read(key));
    const wire = toWire(key, view);
    s.baseSig = sigOf(key, wire);
    if (sigOf(key, toWire(key, host.read(key))) !== s.baseSig) show(key, s, view, wire);
    else setDraft(key, s, wire);
  }

  /** Shows a value on this device; its edit-time record is kept once the value is stored. */
  function show(key: SyncKey, s: KeyState, view: unknown, draft: unknown) {
    if (view !== host.read(key)) s.awaiting = true;
    setDraft(key, s, draft);
    host.write(key, view);
  }

  function start(snap: Snapshot) {
    for (const key of SYNC_KEYS) {
      // A value this device failed to store before sync loaded must not get an edit-time record.
      const kept = host.stored?.(key);
      if (kept === false) unstored.add(key);
      else if (kept === true) unstored.delete(key);
      const meta = snap._sync?.[key];
      const remote = key === 'collages' ? withCollageIds(snap[key]) : snap[key];
      let local = toWire(key, host.read(key));
      if (remote === undefined || remote === null) {
        // Nothing in the account yet: keep what this device has, and save it if it holds real work.
        const t = local as Tray;
        const empty = key === 'tray'
          ? !arr<Item>(t.projects).some(isProjectWork) && !arr(t.later).length
          : key === 'boards' ? !arr<Item>(local).some(isBoardWork) : !arr(local).length;
        const state: KeyState = { version: meta?.version, base: empty ? local : undefined, baseSig: empty ? sigOf(key, local) : '', draft: undefined, dirty: !empty, saving: false };
        setDraft(key, state, empty ? local : stamp(key, local, undefined));
        keys.set(key, state);
        if (!empty) schedule(key, state, 0);
        continue;
      }
      // Bring back edit times and deletions from before a reload, so they beat an older account copy.
      const restored = restoreEdits(key, local, remote, seen[key], meta?.version);
      local = restored.local;
      if (restored.gone.length) {
        const t = (tombs[key] ||= {});
        for (const { id, at } of restored.gone) t[id] ??= at;
        persist();
      }
      const dead = [...(meta?.tombstones || []), ...pending(key)];
      const merged = mergeValue(key, local, remote, dead, true);
      const view = fromWire(key, merged, host.read(key));
      const wire = toWire(key, view);
      const baseSig = sigOf(key, toWire(key, fromWire(key, remote, host.read(key))));
      const dirty = sigOf(key, wire) !== baseSig || (meta !== undefined && pending(key).length > 0);
      const state: KeyState = { version: meta?.version, base: remote, baseSig, draft: undefined, dirty, saving: false };
      show(key, state, view, stamp(key, wire, remote));
      keys.set(key, state);
      if (dirty) schedule(key, state, 0);
    }
  }

  function updateDraft(key: SyncKey, s: KeyState, wire: unknown) {
    const gone = removedIds(key, wire, s.base);
    // A deletion is newer than any edit this device knows of, even one stamped by a clock ahead of this one.
    const known = new Map<string, number>();
    for (const x of [...itemsFor(key, s.base), ...itemsFor(key, s.draft)]) {
      const id = idOf(x);
      if (id) known.set(id, Math.max(known.get(id) ?? 0, at(x)));
    }
    setDraft(key, s, stamp(key, wire, s.draft));
    const restored = itemsFor(key, wire).map(idOf);
    const t = tombs[key] ||= {};
    const now = Date.now();
    for (const id of gone) t[id] ??= Math.max(now, (known.get(id) ?? 0) + 1);
    let cancelled = false;
    for (const id of restored) {
      if (id !== null && id in t) {
        delete t[id];
        cancelled = true;
      }
    }
    if (gone.length || cancelled) persist();
  }

  const hidden = () => {
    if (document.visibilityState === 'hidden') api.flushAll();
  };
  const api = {
    /** The account's latest values, from the reactive query. */
    remote(snap: Snapshot | null | undefined) {
      if (!snap) return;
      const first = !snapshot;
      snapshot = snap;
      if (first) start(snap);
      else for (const key of SYNC_KEYS) take(key, snap);
    },
    /**
     * A value on this device changed; `stored` is false when this device could not keep it, and
     * `value` is the value it stored (by default, the current one).
     */
    changed(key: SyncKey, stored = true, value?: unknown) {
      if (stored) unstored.delete(key);
      else unstored.add(key);
      const s = keys.get(key);
      if (!s) return;
      const wire = toWire(key, host.read(key));
      if (s.awaiting && stored && (value === undefined || sigOf(key, toWire(key, value)) === sigOf(key, wire))) {
        // The value written here is now stored (no newer one is on its way), so record it.
        s.awaiting = false;
        // Only that write being stored: nothing new to save.
        if (sigOf(key, wire) === sigOf(key, s.draft)) return setDraft(key, s, s.draft);
      }
      updateDraft(key, s, wire);
      s.dirty = sigOf(key, wire) !== s.baseSig || (s.version !== undefined && !!pending(key).length);
      clearTimeout(s.timer);
      if (s.dirty) schedule(key, s);
      else if (!s.saving) {
        report(key);
        if (snapshot) take(key, snapshot);
      }
    },
    retry() {
      for (const [key, s] of keys) if (s.dirty || issues.has(key)) void flush(key);
    },
    /** Saves anything waiting now, for example before the page is hidden. */
    flushAll() {
      for (const [key, s] of keys) if (s.dirty && !s.saving) void flush(key);
    },
    /**
     * Saves anything waiting, including edits still in their pause and failed saves, until
     * nothing is unsaved or `limit` ms pass. Resolves true when everything reached the account.
     */
    async settle(limit = 4000) {
      const end = Date.now() + limit;
      const unsaved = () => [...keys.values()].some((s) => s.saving || s.dirty);
      let wait = 100;
      while (!stopped && unsaved() && Date.now() < end) {
        api.flushAll();
        await new Promise((done) => setTimeout(done, Math.min(wait, Math.max(0, end - Date.now()))));
        // Saves that keep failing are tried less often, so a lost connection does not re-render constantly.
        wait = issues.size ? Math.min(500, wait * 2.5) : 100;
      }
      return stopped || !unsaved();
    },
    /**
     * Before sign-out: saves what is waiting and, if changes are still unsaved after that, asks
     * whether to sign out anyway. Resolves false when the person stays signed in; if the question
     * cannot be shown (its code failed to load), sign-out goes ahead as it did before it existed.
     */
    async drain(confirm = () => import('./HolmManage').then((m) => m.confirmUnsavedSignOut()), asking?: () => void) {
      if (await api.settle()) return true;
      asking?.();
      return confirm().catch(() => true);
    },
    /**
     * Stops syncing. Stored edit times and deletions stay, so work that has not reached the
     * account survives a remount or an expired session; signing out clears them.
     */
    stop() {
      stopped = true;
      document.removeEventListener('visibilitychange', hidden);
      for (const s of keys.values()) clearTimeout(s.timer);
      keys.clear();
      snapshot = null;
    },
  };
  document.addEventListener('visibilitychange', hidden);
  return api;
}
export type CloudSync = ReturnType<typeof createCloudSync>;
