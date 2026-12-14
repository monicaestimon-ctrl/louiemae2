import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCloudSync, mergeValue, type SaveArgs, type SaveResult, type SyncIssue, type SyncKey } from './holmCloudSync';

type Board = { id: string; title: string; pins: unknown[]; sections: string[]; updatedAt?: number };
const board = (id: string, title: string, updatedAt?: number): Board => ({ id, title, pins: [], sections: [], ...(updatedAt ? { updatedAt } : {}) });
const tray = { active: 'p1', later: [], projects: [{ id: 'p1', name: 'Lobby', target: 20, zones: ['Main room'], items: [] }] };

/** A device: local state, a fake account, and the issues it raised. */
function device(save: (args: SaveArgs) => Promise<SaveResult>, boards: Board[] = [], debounce = 10) {
  const state: Record<SyncKey, unknown> = { tray, boards, collages: [], inspo: [] };
  const issues: (SyncIssue | null)[] = [];
  // Like the catalog: every value is also kept in localStorage, which can fail when storage is full.
  const stored: Partial<Record<SyncKey, boolean>> = {};
  const store = (key: SyncKey) => {
    try {
      localStorage.setItem('hol:' + key, JSON.stringify(state[key]));
      stored[key] = true;
    } catch {
      stored[key] = false;
    }
  };
  // Like React: a written value is stored, and reported, after the render that shows it.
  const control = { storing: true };
  const sync = createCloudSync(
    {
      save,
      read: (key) => state[key],
      write: (key, value) => {
        state[key] = value;
        if (!control.storing) return;
        void Promise.resolve().then(() => {
          store(key);
          sync.changed(key, stored[key], value);
        });
      },
      issue: (issue) => issues.push(issue),
      stored: (key) => stored[key] !== false,
    },
    debounce
  );
  const edit = (key: SyncKey, value: unknown) => {
    state[key] = value;
    store(key);
    sync.changed(key, stored[key]);
  };
  return { state, issues, sync, edit, stored, control };
}
const snapshot = (boards: unknown, version: number) => ({
  tray,
  boards,
  collages: [],
  inspo: [],
  _sync: { tray: { version: 1 }, boards: { version }, collages: { version: 0 }, inspo: { version: 0 } },
});
const settle = async () => {
  await vi.runAllTimersAsync();
};

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('mergeValue', () => {
  it('keeps the newest edit per id, unions new ids, and honours deletions', () => {
    const local = [board('a', 'Renamed here', 20), board('new', 'Only here', 21), board('gone', 'Stale copy', 1)];
    const remote = [board('a', 'Older remote', 10), board('b', 'Only there', 12), board('gone', 'Stale copy', 1)];
    const merged = mergeValue('boards', local, remote, [{ id: 'gone', at: 5 }]) as Board[];
    expect(merged.map((b) => [b.id, b.title])).toEqual([
      ['new', 'Only here'],
      ['a', 'Renamed here'],
      ['b', 'Only there'],
    ]);
  });

  it('keeps an item edited after it was deleted elsewhere', () => {
    const merged = mergeValue('boards', [board('x', 'Edited later', 90)], [], [{ id: 'x', at: 50 }]) as Board[];
    expect(merged.map((b) => b.id)).toEqual(['x']);
  });

  it('merges projects by id and keeps the open project', () => {
    const local = { ...tray, active: 'p2', projects: [...tray.projects, { id: 'p2', name: 'Patio', zones: ['Main room'], items: [{ pid: 'x', qty: 1 }], updatedAt: 5 }] };
    const remote = { ...tray, projects: [...tray.projects, { id: 'p3', name: 'Bar', zones: ['Main room'], items: [], updatedAt: 6 }] };
    const merged = mergeValue('tray', local, remote) as typeof tray;
    expect(merged.projects.map((p) => p.id)).toEqual(['p1', 'p3', 'p2']);
    expect(merged.active).toBe('p2');
  });
});

describe('createCloudSync', () => {
  it('merges a board saved from another tab instead of overwriting it', async () => {
    let account: { value: unknown; version: number } = { value: [board('a', 'From tab A', 5)], version: 1 };
    const save = vi.fn(async ({ value, expectedVersion }: SaveArgs): Promise<SaveResult> => {
      if (expectedVersion !== account.version) return { ok: false, conflict: true, currentValue: account.value, currentVersion: account.version };
      account = { value, version: account.version + 1 };
      return { ok: true, version: account.version };
    });
    // Tab B loaded the account before tab A saved board a.
    const b = device(save);
    b.sync.remote(snapshot([], 0));
    await settle();
    b.edit('boards', [board('b', 'From tab B')]);
    await settle();
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[0][0].expectedVersion).toBe(0);
    expect(save.mock.calls[1][0].expectedVersion).toBe(1);
    expect((account.value as Board[]).map((x) => x.id).sort()).toEqual(['a', 'b']);
    expect((b.state.boards as Board[]).map((x) => x.id).sort()).toEqual(['a', 'b']);
    expect(b.issues.filter(Boolean)).toEqual([]);
  });

  it('retries a conflict with the edits and deletions made while the save was in flight', async () => {
    let finish: (result: SaveResult) => void = () => {};
    const save = vi.fn<(args: SaveArgs) => Promise<SaveResult>>()
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValue({ ok: true, version: 3 });
    const d = device(save);
    const initial = [board('a', 'First title'), board('b', 'Remove this')];
    d.sync.remote(snapshot(initial, 1));

    d.edit('boards', [board('a', 'In flight'), initial[1]]);
    await vi.advanceTimersByTimeAsync(10);
    d.edit('boards', [board('a', 'Latest title')]);
    finish({ ok: false, conflict: true, currentVersion: 2, currentValue: [...initial, board('c', 'Remote')] });
    await settle();

    expect(save.mock.calls[1][0]).toMatchObject({
      expectedVersion: 2,
      value: [expect.objectContaining({ title: 'Latest title' }), expect.objectContaining({ title: 'Remote' })],
      tombstones: [expect.objectContaining({ id: 'b' })],
    });
    d.sync.stop();
  });

  it('keeps other failures visible when one key saves successfully', async () => {
    const save = vi.fn(async ({ key }: SaveArgs): Promise<SaveResult> => {
      if (key === 'boards') return { ok: false, tooLarge: true };
      if (save.mock.calls.filter(([args]) => args.key === key).length === 1) throw new Error('offline');
      return { ok: true, version: 2 };
    });
    const d = device(save);
    d.sync.remote(snapshot([], 1));
    d.edit('tray', { ...tray, projects: [{ ...tray.projects[0], name: 'Studio' }] });
    d.edit('boards', [board('a', 'New')]);
    await settle();
    expect(d.issues.at(-1)).toEqual({ key: 'tray', kind: 'failed' });
    d.sync.retry();
    await settle();
    expect(d.issues.at(-1)).toEqual({ key: 'boards', kind: 'tooLarge' });
    d.sync.stop();
  });

  it('does not save a legacy collage on load and preserves an uploaded background URL', async () => {
    const save = vi.fn(async (_args: SaveArgs): Promise<SaveResult> => ({ ok: true, version: 2 }));
    const d = device(save);
    const collage = { title: 'Room study', els: [], bg: { color: '#EFE6D8' } };
    d.sync.remote({ ...snapshot([], 1), collages: [collage] });
    await settle();
    expect(save).not.toHaveBeenCalled();
    const [local] = d.state.collages as Array<typeof collage & { id: string }>;
    expect(local.id).toBeTruthy();
    const img = 'https://fixture.invalid/storage/room-photo';
    d.edit('collages', [{ ...local, bg: { img } }]);
    await settle();
    expect(save.mock.calls[0][0]).toMatchObject({ key: 'collages', value: [{ id: local.id, bg: { img } }] });
    d.sync.stop();
  });

  it('rejects oversized multibyte content locally and retries after a reduction', async () => {
    const save = vi.fn(async (_args: SaveArgs): Promise<SaveResult> => ({ ok: true, version: 2 }));
    const d = device(save);
    d.sync.remote(snapshot([], 1));
    d.edit('boards', [board('a', String.fromCharCode(233).repeat(400_000))]);
    await settle();
    expect(save).not.toHaveBeenCalled();
    expect(d.issues.at(-1)).toEqual({ key: 'boards', kind: 'tooLarge' });
    d.edit('boards', [board('a', 'Reduced')]);
    d.sync.retry();
    await settle();
    expect(save).toHaveBeenCalledTimes(1);
    expect(d.issues.at(-1)).toBeNull();
    d.sync.stop();
  });

  it('applies updates from another device when nothing is unsaved here, and waits while an edit is pending', async () => {
    const save = vi.fn(async (): Promise<SaveResult> => ({ ok: true, version: 9 }));
    const d = device(save);
    d.sync.remote(snapshot([board('a', 'One')], 1));
    d.sync.remote(snapshot([board('a', 'Two')], 2));
    expect((d.state.boards as Board[])[0].title).toBe('Two');

    d.edit('boards', [board('a', 'Typed here')]);
    d.sync.remote(snapshot([board('a', 'Three')], 3));
    expect((d.state.boards as Board[])[0].title).toBe('Typed here');
  });

  it('reports a failed save and saves again on Retry', async () => {
    const save = vi
      .fn<(args: SaveArgs) => Promise<SaveResult>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ ok: true, version: 2 });
    const d = device(save);
    d.sync.remote(snapshot([], 1));
    d.edit('boards', [board('a', 'New')]);
    await settle();
    expect(d.issues.at(-1)).toEqual({ key: 'boards', kind: 'failed' });
    d.sync.retry();
    await settle();
    expect(save).toHaveBeenCalledTimes(2);
    expect(d.issues.at(-1)).toBeNull();
  });

  it('reports the 800 KB account limit separately', async () => {
    const save = vi.fn(async (): Promise<SaveResult> => ({ ok: false, tooLarge: true, size: 900_000, limit: 800_000 }));
    const d = device(save);
    d.sync.remote(snapshot([], 1));
    d.edit('boards', [board('a', 'Big')]);
    await settle();
    expect(d.issues.at(-1)).toEqual({ key: 'boards', kind: 'tooLarge' });
  });

  it('sends deleted ids with the next save', async () => {
    const save = vi.fn(async (_args: SaveArgs): Promise<SaveResult> => ({ ok: true, version: 2 }));
    const d = device(save);
    d.sync.remote(snapshot([board('a', 'Keep'), board('b', 'Delete me')], 1));
    d.edit('boards', [board('a', 'Keep')]);
    await settle();
    expect(save.mock.calls[0]?.[0].tombstones?.map((t) => t.id)).toEqual(['b']);
  });

  it('sends no version fields to a server that reports none', async () => {
    const save = vi.fn(async (_args: SaveArgs): Promise<SaveResult> => undefined);
    const d = device(save);
    d.sync.remote({ tray, boards: [board('a', 'Keep'), board('b', 'Delete me')], collages: [], inspo: [] });
    d.edit('boards', [board('a', 'Keep')]);
    await settle();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0]).not.toHaveProperty('expectedVersion');
    expect(save.mock.calls[0][0]).not.toHaveProperty('tombstones');
    // The overwrite already removed b from the account, so the deletion is not kept for later.
    expect(JSON.parse(localStorage.getItem('hol:sync-deleted') || '{}').boards).toEqual({});
  });

  it('deletes an item stamped by a device whose clock is ahead of this one', async () => {
    const ahead = Date.now() + 3_600_000;
    const remote = [board('a', 'Keep', 10), board('b', 'Delete me', ahead)];
    const save = vi
      .fn<(args: SaveArgs) => Promise<SaveResult>>()
      .mockResolvedValueOnce({ ok: false, conflict: true, currentVersion: 2, currentValue: [...remote, board('c', 'Elsewhere', 11)] })
      .mockResolvedValue({ ok: true, version: 3 });
    const d = device(save);
    d.sync.remote(snapshot(remote, 1));
    d.edit('boards', [board('a', 'Keep', 10)]);
    await settle();
    const last = save.mock.calls.at(-1)?.[0];
    expect((last?.value as Board[]).map((b) => b.id)).toEqual(['a', 'c']);
    expect(last?.tombstones?.[0]).toEqual({ id: 'b', at: ahead + 1 });
    d.sync.stop();
  });

  it('lets the account win after a reload when this device could not store its latest collages', async () => {
    const lobby = { id: 'c1', title: 'Lobby', els: [], bg: { color: '#EFE6D8' }, updatedAt: 10 };
    let account = { collages: [lobby] as unknown[], version: 1 };
    const snap = () => ({ ...snapshot([], 1), collages: account.collages, _sync: { ...snapshot([], 1)._sync, collages: { version: account.version } } });
    const save = vi.fn(async (args: SaveArgs): Promise<SaveResult> => {
      if (args.key === 'collages') account = { collages: args.value as unknown[], version: account.version + 1 };
      return { ok: true, version: account.version };
    });
    const before = device(save);
    before.state.collages = [lobby];
    before.sync.remote(snap());
    await settle();
    // Storage fills up: the edit reaches the account, but this device keeps its older copy.
    const setItem = globalThis.Storage.prototype.setItem;
    const full = vi.spyOn(globalThis.Storage.prototype, 'setItem').mockImplementation(function (this: globalThis.Storage, name: string, value: string) {
      if (name === 'hol:collages') throw new globalThis.DOMException('Storage is full', 'QuotaExceededError');
      setItem.call(this, name, value);
    });
    before.edit('collages', [{ ...lobby, title: 'Lobby, renamed' }, { id: 'c2', title: 'Patio', els: [], bg: { color: '#EFE6D8' } }]);
    await settle();
    full.mockRestore();
    expect(account.version).toBe(2);
    expect(JSON.parse(localStorage.getItem('hol:sync-seen') || '{}')).not.toHaveProperty('collages');

    // After a reload the stored copy is the older one; the account's newer collages are kept.
    const after = device(save);
    after.state.collages = JSON.parse(localStorage.getItem('hol:collages') || '[]');
    expect((after.state.collages as Board[]).map((c) => c.title)).toEqual(['Lobby']);
    after.sync.remote(snap());
    await settle();
    expect((after.state.collages as Board[]).map((c) => c.title)).toEqual(['Lobby, renamed', 'Patio']);
    expect((account.collages as Board[]).map((c) => c.title)).toEqual(['Lobby, renamed', 'Patio']);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('keeps the account copy after a reload that comes before an account update was stored', async () => {
    const remote = [board('a', 'Lobby', 10), board('b', 'Bar', 10)];
    const save = vi.fn(async (_args: SaveArgs): Promise<SaveResult> => ({ ok: true, version: 9 }));
    const before = device(save, remote);
    before.sync.remote(snapshot(remote, 1));
    await settle();
    const stored = localStorage.getItem('hol:boards');
    // Another device renames a and adds c; the page reloads before this device stores that.
    before.control.storing = false;
    const later = Date.now() + 1000;
    const account = [board('a', 'Renamed there', later), board('b', 'Bar', 10), board('c', 'Corner', later)];
    before.sync.remote(snapshot(account, 2));
    await settle();
    expect((before.state.boards as Board[]).map((b) => b.title)).toEqual(['Renamed there', 'Bar', 'Corner']);
    expect(localStorage.getItem('hol:boards')).toBe(stored);

    const after = device(save, JSON.parse(stored || '[]'));
    after.sync.remote(snapshot(account, 2));
    await settle();
    expect((after.state.boards as Board[]).map((b) => b.title).sort()).toEqual(['Bar', 'Corner', 'Renamed there']);
    expect(save).not.toHaveBeenCalled();
  });

  it('keeps no edit-time record for a value this device failed to store before sync loaded', async () => {
    const save = vi.fn(async (_args: SaveArgs): Promise<SaveResult> => ({ ok: true, version: 2 }));
    const d = device(save, [board('a', 'Only here')]);
    d.stored.boards = false;
    d.sync.remote({ ...snapshot(null, 1), boards: null });
    await settle();
    expect(save).toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem('hol:sync-seen') || '{}')).not.toHaveProperty('boards');
  });

  it('tries failing saves less often while waiting before sign-out', async () => {
    const save = vi.fn(async (): Promise<SaveResult> => { throw new Error('offline'); });
    const d = device(save);
    d.sync.remote(snapshot([], 1));
    d.edit('boards', [board('a', 'New')]);
    const settled = d.sync.settle(2000);
    await vi.advanceTimersByTimeAsync(2100);
    expect(await settled).toBe(false);
    // Every 100 ms would be about 20 attempts; backing off to 500 ms keeps it near 5.
    expect(save.mock.calls.length).toBeLessThanOrEqual(7);
    d.sync.stop();
  });

  it('keeps unsynced edits and deletions when sync stops without signing out', async () => {
    const remote = [board('a', 'Lobby', 10), board('b', 'Bar', 10)];
    const before = device(vi.fn(async (): Promise<SaveResult> => { throw new Error('offline'); }), remote);
    before.sync.remote(snapshot(remote, 1));
    before.edit('boards', [board('a', 'Lobby, renamed', 10)]);
    await settle();
    before.sync.stop();
    expect(localStorage.getItem('hol:sync-seen')).not.toBeNull();
    expect(localStorage.getItem('hol:sync-deleted')).not.toBeNull();

    // The catalog mounts again (a role change, say) with the same stored copy.
    const save = vi.fn(async (_args: SaveArgs): Promise<SaveResult> => ({ ok: true, version: 2 }));
    const after = device(save, before.state.boards as Board[]);
    after.sync.remote(snapshot(remote, 1));
    await settle();
    expect(save.mock.calls[0]?.[0]).toMatchObject({
      value: [expect.objectContaining({ id: 'a', title: 'Lobby, renamed' })],
      tombstones: [expect.objectContaining({ id: 'b' })],
    });
  });

  it('keeps an unsynced rename, deletion and Save for later across a reload', async () => {
    let account: { boards: Board[]; tray: unknown; version: number } = {
      boards: [board('a', 'Lobby', 10), board('b', 'Bar', 10)],
      tray: { ...tray, later: [], laterAt: 10 },
      version: 1,
    };
    const snap = () => ({
      tray: account.tray,
      boards: account.boards,
      collages: [],
      inspo: [],
      _sync: { tray: { version: account.version }, boards: { version: account.version }, collages: { version: 0 }, inspo: { version: 0 } },
    });
    // Offline: the edits stay on this device.
    const before = device(vi.fn(async (): Promise<SaveResult> => { throw new Error('offline'); }));
    before.state.boards = account.boards;
    before.sync.remote(snap());
    await settle();
    before.edit('boards', [{ ...(before.state.boards as Board[])[0], title: 'Lobby, renamed' }]);
    before.edit('tray', { ...(before.state.tray as object), later: [{ pid: 'x' }] });
    await settle();

    // The page reloads with the stored copy, whose items still carry the account's edit times.
    const save = vi.fn(async (args: SaveArgs): Promise<SaveResult> => {
      account = { ...account, [args.key]: args.value, version: account.version + 1 };
      return { ok: true, version: account.version };
    });
    const after = device(save, before.state.boards as Board[]);
    after.state.tray = before.state.tray;
    after.sync.remote(snap());
    await settle();

    expect(account.boards.map((b) => [b.id, b.title])).toEqual([['a', 'Lobby, renamed']]);
    expect(save.mock.calls.find(([a]) => a.key === 'boards')?.[0].tombstones?.map((t) => t.id)).toEqual(['b']);
    expect((account.tray as { later: unknown[] }).later).toEqual([{ pid: 'x' }]);
    expect((after.state.boards as Board[]).map((b) => b.title)).toEqual(['Lobby, renamed']);
  });

  it('keeps an edit made after a reload but before the account loaded', async () => {
    const remote = [board('a', 'Lobby', 10)];
    const first = device(vi.fn(async (): Promise<SaveResult> => ({ ok: true, version: 2 })), remote);
    first.sync.remote(snapshot(remote, 1));
    await settle();
    const save = vi.fn(async (_args: SaveArgs): Promise<SaveResult> => ({ ok: true, version: 2 }));
    const after = device(save, [board('a', 'Renamed offline', 10)]);
    after.sync.remote(snapshot(remote, 1));
    await settle();
    expect(save.mock.calls[0]?.[0].value).toEqual([expect.objectContaining({ id: 'a', title: 'Renamed offline' })]);
  });

  it('lets a newer edit from another device win over an unsynced edit after a reload', async () => {
    const before = device(vi.fn(async (): Promise<SaveResult> => { throw new Error('offline'); }), [board('a', 'Lobby', 10)]);
    before.sync.remote(snapshot([board('a', 'Lobby', 10)], 1));
    before.edit('boards', [board('a', 'Renamed here', 10)]);
    await settle();
    const newer = Date.now() + 60_000;
    const save = vi.fn(async (_args: SaveArgs): Promise<SaveResult> => ({ ok: true, version: 3 }));
    const after = device(save, before.state.boards as Board[]);
    after.sync.remote(snapshot([board('a', 'Renamed there', newer)], 2));
    await settle();
    expect((after.state.boards as Board[]).map((b) => b.title)).toEqual(['Renamed there']);
    expect(save).not.toHaveBeenCalled();
  });

  it('keeps changes the account made after a reload even when that device’s clock was behind', async () => {
    const remote = [board('a', 'Lobby', 10), board('b', 'Bar', 10)];
    const before = device(vi.fn(async (): Promise<SaveResult> => ({ ok: true, version: 2 })), remote);
    before.sync.remote(snapshot(remote, 1));
    await settle();
    // Offline after a reload: a is renamed and b deleted here, while another device, whose clock
    // is behind, edited both. The account's version moved, so its edits win over the edit times.
    const save = vi.fn(async (_args: SaveArgs): Promise<SaveResult> => ({ ok: true, version: 3 }));
    const after = device(save, [board('a', 'Renamed here', 10)]);
    after.sync.remote(snapshot([board('a', 'Renamed there', 5), board('b', 'Bar, edited there', 5)], 2));
    await settle();
    expect((after.state.boards as Board[]).map((b) => b.title)).toEqual(['Renamed there', 'Bar, edited there']);
    expect(save).not.toHaveBeenCalled();
  });

  it('keeps an offline edit after a reload when the account is still at the recorded version', async () => {
    const ahead = Date.now() + 3_600_000;
    const remote = [board('a', 'Lobby', ahead)];
    const before = device(vi.fn(async (): Promise<SaveResult> => ({ ok: true, version: 2 })), remote);
    before.sync.remote(snapshot(remote, 1));
    await settle();
    const save = vi.fn(async (_args: SaveArgs): Promise<SaveResult> => ({ ok: true, version: 2 }));
    const after = device(save, [board('a', 'Renamed here', ahead)]);
    after.sync.remote(snapshot(remote, 1));
    await settle();
    expect(save.mock.calls[0]?.[0].value).toEqual([expect.objectContaining({ title: 'Renamed here', updatedAt: ahead + 1 })]);
  });

  it('does nothing after a reload when this device and the account agree', async () => {
    const remote = [board('a', 'Lobby', 10), board('b', 'Bar', 12)];
    const first = device(vi.fn(async (): Promise<SaveResult> => ({ ok: true, version: 2 })), remote);
    first.sync.remote(snapshot(remote, 1));
    await settle();
    const save = vi.fn(async (_args: SaveArgs): Promise<SaveResult> => ({ ok: true, version: 2 }));
    const after = device(save, first.state.boards as Board[]);
    after.sync.remote(snapshot(remote, 1));
    await settle();
    expect(save).not.toHaveBeenCalled();
    expect(after.state.boards).toEqual(remote);
  });

  it('tries once more after a pause before reporting repeated conflicts', async () => {
    let version = 1;
    const save = vi.fn(async (_args: SaveArgs): Promise<SaveResult> => {
      version += 1;
      return { ok: false, conflict: true, currentValue: [board('r' + version, 'Elsewhere', version)], currentVersion: version };
    });
    const d = device(save);
    d.sync.remote(snapshot([], 1));
    d.edit('boards', [board('a', 'Mine')]);
    await settle();
    expect(save).toHaveBeenCalledTimes(4);
    expect(d.issues.at(-1)).toEqual({ key: 'boards', kind: 'failed' });
  });

  it('waits for a save in flight before sign-out', async () => {
    let finish: (result: SaveResult) => void = () => {};
    const save = vi.fn(() => new Promise<SaveResult>((resolve) => (finish = resolve)));
    const d = device(save);
    d.sync.remote(snapshot([], 1));
    d.edit('boards', [board('a', 'New')]);
    let done: boolean | null = null;
    const settled = d.sync.settle().then((clean) => (done = clean));
    expect(save).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(done).toBeNull();
    finish({ ok: true, version: 2 });
    await vi.advanceTimersByTimeAsync(120);
    await settled;
    expect(done).toBe(true);
  });

  it('saves an edit still in its pause before sign-out, and a follow-up edit made meanwhile', async () => {
    let finish: (result: SaveResult) => void = () => {};
    const save = vi
      .fn<(args: SaveArgs) => Promise<SaveResult>>()
      .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
      .mockResolvedValue({ ok: true, version: 3 });
    const d = device(save, [], 60_000);
    d.sync.remote(snapshot([], 1));
    d.edit('boards', [board('a', 'First')]);
    let done: boolean | null = null;
    const settled = d.sync.settle().then((clean) => (done = clean));
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(1);
    d.edit('boards', [board('a', 'Second')]);
    finish({ ok: true, version: 2 });
    await vi.advanceTimersByTimeAsync(300);
    await settled;
    expect(done).toBe(true);
    expect(save.mock.calls[1]?.[0].value).toEqual([expect.objectContaining({ title: 'Second' })]);
  });

  it('reports unsaved changes when saves keep failing until the sign-out wait ends', async () => {
    const save = vi.fn(async (): Promise<SaveResult> => { throw new Error('offline'); });
    const d = device(save);
    d.sync.remote(snapshot([], 1));
    d.edit('boards', [board('a', 'New')]);
    const settled = d.sync.settle(1000);
    await vi.advanceTimersByTimeAsync(1200);
    expect(await settled).toBe(false);
    expect(save.mock.calls.length).toBeGreaterThan(1);
    d.sync.stop();
  });

  it('asks before sign-out only while changes are still unsaved', async () => {
    const save = vi.fn<(args: SaveArgs) => Promise<SaveResult>>().mockRejectedValue(new Error('offline'));
    const d = device(save);
    d.sync.remote(snapshot([], 1));
    d.edit('boards', [board('a', 'New')]);
    const confirm = vi.fn(async () => false);
    const asked = d.sync.drain(confirm);
    await vi.advanceTimersByTimeAsync(4200);
    expect(await asked).toBe(false);
    expect(confirm).toHaveBeenCalledOnce();
    save.mockResolvedValue({ ok: true, version: 2 });
    const again = d.sync.drain(confirm);
    await vi.advanceTimersByTimeAsync(200);
    expect(await again).toBe(true);
    expect(confirm).toHaveBeenCalledOnce();
    d.sync.stop();
  });

  it('does nothing after it is stopped', async () => {
    let finish: (result: SaveResult) => void = () => {};
    const save = vi.fn(() => new Promise<SaveResult>((resolve) => (finish = resolve)));
    const d = device(save);
    d.sync.remote(snapshot([], 1));
    d.edit('boards', [board('a', 'New')]);
    await vi.advanceTimersByTimeAsync(20);
    d.sync.stop();
    finish({ ok: false, tooLarge: true });
    await settle();
    expect(d.issues).toEqual([]);
  });
});
