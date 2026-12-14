/**
 * Merge rules for account sync: pure functions with no browser or UI dependencies, shared by the
 * lazy sync module and the server tests.
 */
export type SyncKey = 'tray' | 'boards' | 'collages' | 'inspo';
export type Tombstone = { id: string; at: number };

export type Item = { id?: unknown; updatedAt?: number; [field: string]: unknown };
export type Tray = { active?: unknown; projects?: Item[]; later?: unknown[]; laterAt?: number; [field: string]: unknown };
export const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
export const idOf = (x: Item) => (typeof x?.id === 'string' ? x.id : null);
export const at = (x?: Item) => x?.updatedAt ?? (typeof x?.t === 'number' ? x.t : 0);

export const isProjectWork = (p: Item) => !!p.updatedAt || p.id !== 'p1' || p.name !== 'My first project' ||
  p.target !== 20 || arr(p.items).length > 0 || arr(p.zones).some((zone) => zone !== 'Main room');
export const isBoardWork = (b: Item) => !!b.updatedAt || b.id !== 'b1' || b.title !== 'Saved pieces' ||
  b.secret !== true || arr(b.pins).length > 0 || arr(b.sections).length > 0;

function mergeList(local: Item[], remote: Item[], dead: Map<string, number>, append: boolean, keepLocal?: (x: Item) => boolean) {
  const mine = new Map(local.filter(idOf).map((x) => [idOf(x), x]));
  const both = remote.filter(Boolean).map((r) => {
    const l = mine.get(idOf(r));
    mine.delete(idOf(r));
    return l && at(l) > at(r) ? l : r;
  });
  const fresh = [...mine.values()].filter((x) => !keepLocal || keepLocal(x));
  const alive = (x: Item) => {
    const id = idOf(x);
    return !id || !dead.has(id) || (dead.get(id) as number) < at(x);
  };
  return (append ? [...both, ...fresh] : [...fresh, ...both]).filter(alive);
}

/**
 * Deterministic per-item merge: the newest `updatedAt` wins for an id on both sides (the
 * account on a tie), new ids from either side are kept, and deleted ids stay deleted unless
 * the item was edited after it was deleted. `initial` is the first merge after sign-in, where
 * untouched empty placeholders on this device are not added to the account.
 */
export function mergeValue(key: SyncKey, local: unknown, remote: unknown, tombstones: readonly Tombstone[] = [], initial = false): unknown {
  const dead = new Map<string, number>();
  for (const t of tombstones) dead.set(t.id, Math.max(dead.get(t.id) ?? 0, t.at));
  if (remote == null) return local;
  if (key === 'tray') {
    const l = (local || {}) as Tray, r = remote as Tray;
    const projects = mergeList(arr(l.projects), arr(r.projects), dead, true, initial ? isProjectWork : undefined);
    const laterMine = (l.laterAt ?? 0) > (r.laterAt ?? 0);
    const has = (id: unknown) => projects.some((p) => p.id === id);
    const laterAt = Math.max(l.laterAt ?? 0, r.laterAt ?? 0);
    return {
      ...r,
      later: laterMine ? arr(l.later) : arr(r.later),
      ...(laterAt ? { laterAt } : {}),
      projects,
      active: has(l.active) ? l.active : has(r.active) ? r.active : projects[0]?.id,
    };
  }
  const keep = initial && key === 'boards' ? isBoardWork : undefined;
  return mergeList(arr(local), arr(remote), dead, false, keep);
}
