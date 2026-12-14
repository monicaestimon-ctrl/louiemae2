import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Modal } from '../components/Modal';
import { mergeProjectItem, type SavedProductIdentity } from './projectIdentity';

/**
 * Board, project and naming dialogs, and the unsaved-changes question at sign-out. Loaded when
 * one is opened, so none of this is part of the HOLM startup bundle.
 */
type Pin = SavedProductIdentity & { sec?: string };
type Board = { id: string; title: string; secret?: boolean; sections: string[]; pins: Pin[] };
type Line = SavedProductIdentity & { qty: number; zone?: string };
type Project = { id: string; name: string; target?: number; zones: string[]; items: Line[] };
type Tray = { active: string; projects: Project[] };
type Action = { label: string; fn: () => void };
export type ManageCtx = {
  boards: Board[];
  setBoards: (fn: (boards: Board[]) => Board[]) => void;
  updateBoard: (id: string, fn: (board: Board) => Board) => void;
  tray: Tray;
  setTrayState: (fn: (tray: Tray) => Tray) => void;
  toast: (message: string, action?: Action) => void;
  go: (route: string) => void;
};
type Close = { onClose: () => void };
export type ManageProps =
  | ({ kind: 'board'; ctx: ManageCtx; id: string } & Close)
  | ({ kind: 'project'; ctx: ManageCtx; id: string } & Close)
  | ({ kind: 'name'; title: string; label: string; placeholder?: string; taken?: readonly string[]; submit: (name: string) => void } & Close);

const MAX = 60;
export const cleanName = (name: string) => name.replace(/\s+/g, ' ').trim().slice(0, MAX);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const newId = () => Math.random().toString(36).slice(2, 9);
type Row = { from: string | null; name: string; key: string };
const rowsOf = (names: readonly string[]) => names.map((name, i) => ({ from: name, name, key: 'r' + i }));

/** Names that are empty or repeated, by row key. */
function rowErrors(rows: readonly Row[], noun: string) {
  const errors: Record<string, string> = {};
  rows.forEach((row, i) => {
    const name = cleanName(row.name);
    if (!name) errors[row.key] = `Enter a ${noun} name.`;
    else if (rows.slice(0, i).some((other) => same(cleanName(other.name), name))) errors[row.key] = `Another ${noun} already has this name.`;
  });
  return errors;
}

function Sheet({ label, onClose, onSubmit, children }: { label: string; onClose: () => void; onSubmit: (event: FormEvent) => void; children: ReactNode }) {
  return (
    <Modal open label={label} onClose={onClose}>
      <div className="scrim" onClick={(event) => event.target === event.currentTarget && onClose()}>
        <form className="sheet share manage" noValidate onSubmit={onSubmit}>
          {children}
        </form>
      </div>
    </Modal>
  );
}

function Field({ label, value, error, onChange, placeholder, autoFocus }: { label: string; value: string; error?: string; onChange: (value: string) => void; placeholder?: string; autoFocus?: boolean }) {
  const id = useId();
  return (
    <div>
      <label className="lbl" htmlFor={id}>{label}</label>
      <input id={id} className="field" value={value} maxLength={MAX} placeholder={placeholder} data-modal-initial-focus={autoFocus ? '' : undefined} aria-invalid={!!error} aria-describedby={error ? id + '-e' : undefined} onChange={(event) => onChange(event.target.value)} />
      {error && <p id={id + '-e'} className="manage-err">{error}</p>}
    </div>
  );
}

/** Rename or delete sections (of a board) or areas (of a project). */
function RowList({ legend, noun, help, rows, errors, setRows, minimum = 0 }: { legend: string; noun: string; help: string; rows: Row[]; errors: Record<string, string>; setRows: (rows: Row[]) => void; minimum?: number }) {
  return (
    <fieldset className="manage-rows">
      <legend className="lbl">{legend}</legend>
      {!rows.length && <p className="help">No {noun}s yet.</p>}
      {rows.map((row) => (
        <div key={row.key} className="manage-row">
          <div>
            <input className="field" aria-label={`${noun[0].toUpperCase() + noun.slice(1)} name`} value={row.name} maxLength={MAX} aria-invalid={!!errors[row.key]} aria-describedby={errors[row.key] ? row.key + '-e' : undefined} onChange={(event) => setRows(rows.map((r) => (r === row ? { ...r, name: event.target.value } : r)))} />
            {errors[row.key] && <p id={row.key + '-e'} className="manage-err">{errors[row.key]}</p>}
          </div>
          <button type="button" className="btn btn-line btn-sm manage-del" disabled={rows.length <= minimum} aria-label={`Delete ${noun} ${row.name || row.from || ''}`.trim()} onClick={() => setRows(rows.filter((r) => r !== row))}>
            Delete
          </button>
        </div>
      ))}
      <p className="help">{help}</p>
    </fieldset>
  );
}

function Confirm({ label, title, body, action, keep = 'Cancel', onKeep, onConfirm }: { label: string; title: string; body: string; action: string; keep?: string; onKeep: () => void; onConfirm: () => void }) {
  return (
    <Sheet label={label} onClose={onKeep} onSubmit={(event) => { event.preventDefault(); onConfirm(); }}>
      <h2 className="manage-h">{title}</h2>
      <p>{body}</p>
      <div className="row manage-acts">
        <button type="button" className="btn btn-line" data-modal-initial-focus="" onClick={onKeep}>{keep}</button>
        <button type="submit" className="btn btn-ink manage-danger">{action}</button>
      </div>
    </Sheet>
  );
}

/** Applies renamed and deleted rows to a list of names; returns the new names and a mapper for old names. */
function applyRows(rows: readonly Row[]) {
  const names = rows.map((row) => cleanName(row.name));
  const renamed = new Map(rows.filter((row) => row.from !== null).map((row) => [row.from as string, cleanName(row.name)]));
  return { names, map: (old: string | undefined, fallback: string) => (old && renamed.has(old) ? (renamed.get(old) as string) : old ? fallback : old) };
}

function BoardSettings({ ctx, id, onClose }: { ctx: ManageCtx; id: string } & Close) {
  const board = ctx.boards.find((b) => b.id === id);
  const [title, setTitle] = useState(board?.title ?? '');
  const [secret, setSecret] = useState(!!board?.secret);
  const [rows, setRows] = useState<Row[]>(() => rowsOf(board?.sections ?? []));
  const [confirm, setConfirm] = useState(false);
  const [tried, setTried] = useState(false);
  if (!board) return null;
  const errors = rowErrors(rows, 'section');
  const titleError = cleanName(title) ? '' : 'Enter a board name.';
  if (confirm)
    return (
      <Confirm
        label="Delete board"
        title={`Delete “${board.title}”?`}
        body={`This removes the board and its ${board.pins.length} saved ${board.pins.length === 1 ? 'pin' : 'pins'} from every device signed in to your account. The pieces stay in the catalog, and your projects are not changed.`}
        action="Delete board"
        onKeep={() => setConfirm(false)}
        onConfirm={() => {
          ctx.setBoards((boards) => boards.filter((b) => b.id !== id));
          onClose();
          ctx.go('boards');
          ctx.toast(`Deleted “${board.title}”`);
        }}
      />
    );
  return (
    <Sheet
      label="Edit board"
      onClose={onClose}
      onSubmit={(event) => {
        event.preventDefault();
        setTried(true);
        if (titleError || Object.keys(errors).length) return;
        const { names, map } = applyRows(rows);
        ctx.updateBoard(id, (b) => ({ ...b, title: cleanName(title), secret, sections: names, pins: b.pins.map((p) => ({ ...p, sec: map(p.sec, '') ?? '' })) }));
        ctx.toast('Board updated');
        onClose();
      }}
    >
      <h2 className="manage-h">Edit board</h2>
      <Field label="Name" value={title} autoFocus error={tried ? titleError : ''} onChange={setTitle} />
      <button type="button" className="toggle" aria-pressed={secret} onClick={() => setSecret(!secret)}>
        <span>Keep this board secret<br /><small className="mute">{secret ? 'Only you and collaborators can see it.' : 'Shared: it can appear on your profile.'}</small></span>
        <span className={'sw' + (secret ? ' on' : '')} />
      </button>
      <RowList legend="Sections" noun="section" help="Pins in a deleted section stay on the board under “No section”." rows={rows} errors={tried ? errors : {}} setRows={setRows} />
      <div className="row manage-acts">
        <button type="button" className="btn btn-line manage-danger-line" onClick={() => setConfirm(true)}>Delete board</button>
        <span className="manage-gap" />
        <button type="button" className="btn btn-line" onClick={onClose}>Cancel</button>
        <button type="submit" className="btn btn-ink">Save</button>
      </div>
    </Sheet>
  );
}

function ProjectSettings({ ctx, id, onClose }: { ctx: ManageCtx; id: string } & Close) {
  const project = ctx.tray.projects.find((p) => p.id === id);
  const [name, setName] = useState(project?.name ?? '');
  const [rows, setRows] = useState<Row[]>(() => rowsOf(project?.zones ?? []));
  const [confirm, setConfirm] = useState(false);
  const [tried, setTried] = useState(false);
  if (!project) return null;
  const errors = rowErrors(rows, 'area');
  const others = ctx.tray.projects.filter((p) => p.id !== id);
  const nameError = !cleanName(name) ? 'Enter a project name.' : others.some((p) => same(p.name, cleanName(name))) ? 'Another project already has this name.' : '';
  const pieces = project.items.reduce((n, item) => n + item.qty, 0);
  if (confirm)
    return (
      <Confirm
        label="Delete project"
        title={`Delete “${project.name}”?`}
        body={`This removes the project${pieces ? ` and its ${pieces} ${pieces === 1 ? 'piece' : 'pieces'}` : ''} from your tray on every device signed in to your account. Saved for later items stay.${others.length ? '' : ' You will start again with an empty project.'}`}
        action="Delete project"
        onKeep={() => setConfirm(false)}
        onConfirm={() => {
          const fresh = { id: newId(), name: 'My first project', target: 20, zones: ['Main room'], items: [] };
          ctx.setTrayState((t) => {
            const left = t.projects.filter((p) => p.id !== id);
            const projects = left.length ? left : [fresh];
            return { ...t, projects, active: projects.some((p) => p.id === t.active) ? t.active : projects[0].id };
          });
          onClose();
          ctx.toast(`Deleted “${project.name}”`);
        }}
      />
    );
  return (
    <Sheet
      label="Edit project"
      onClose={onClose}
      onSubmit={(event) => {
        event.preventDefault();
        setTried(true);
        if (nameError || Object.keys(errors).length) return;
        const { names, map } = applyRows(rows);
        ctx.setTrayState((t) => ({
          ...t,
          projects: t.projects.map((p) => {
            if (p.id !== id) return p;
            // Pieces in a deleted area move to the first remaining area, joining matching lines there.
            const items = p.items.reduce<Line[]>((list, item) => mergeProjectItem(list, { ...item, zone: map(item.zone, names[0]) ?? names[0] }), []);
            return { ...p, name: cleanName(name), zones: names, items };
          }),
        }));
        ctx.toast('Project updated');
        onClose();
      }}
    >
      <h2 className="manage-h">Edit project</h2>
      <Field label="Project name" value={name} autoFocus error={tried ? nameError : ''} onChange={setName} />
      <RowList legend="Areas" noun="area" minimum={1} help={`Pieces in a deleted area move to ${cleanName(rows[0]?.name ?? '') || 'the first area'}. A project keeps at least one area.`} rows={rows} errors={tried ? errors : {}} setRows={setRows} />
      <div className="row manage-acts">
        <button type="button" className="btn btn-line manage-danger-line" onClick={() => setConfirm(true)}>Delete project</button>
        <span className="manage-gap" />
        <button type="button" className="btn btn-line" onClick={onClose}>Cancel</button>
        <button type="submit" className="btn btn-ink">Save</button>
      </div>
    </Sheet>
  );
}

/** A single-name form, used in place of a browser prompt. */
function NameDialog({ title, label, placeholder, taken = [], submit, onClose }: Extract<ManageProps, { kind: 'name' }>) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const done = useRef(false);
  return (
    <Sheet
      label={title}
      onClose={onClose}
      onSubmit={(event) => {
        event.preventDefault();
        const value = cleanName(name);
        if (!value) return setError('Enter a name.');
        if (taken.some((t) => same(t, value))) return setError('That name is already in use. Choose another.');
        if (done.current) return;
        done.current = true;
        submit(value);
        onClose();
      }}
    >
      <h2 className="manage-h">{title}</h2>
      <Field label={label} value={name} placeholder={placeholder} autoFocus error={error} onChange={(value) => { setName(value); setError(''); }} />
      <div className="row manage-acts">
        <span className="manage-gap" />
        <button type="button" className="btn btn-line" onClick={onClose}>Cancel</button>
        <button type="submit" className="btn btn-ink">Create</button>
      </div>
    </Sheet>
  );
}

/**
 * Asked before signing out while some changes have not reached the account: signing out removes
 * this device's copy. Resolves true to sign out anyway.
 */
export function confirmUnsavedSignOut() {
  return new Promise<boolean>((resolve) => {
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const answer = (signOut: boolean) => {
      root.unmount();
      host.remove();
      resolve(signOut);
    };
    root.render(
      <Confirm
        label="Unsaved changes"
        title="Sign out without your latest changes?"
        body="Some recent changes have not reached your account yet. If you sign out now, they are removed from this device and cannot be recovered."
        action="Sign out anyway"
        keep="Stay signed in"
        onKeep={() => answer(false)}
        onConfirm={() => answer(true)}
      />
    );
  });
}

export default function Manage(props: ManageProps) {
  if (props.kind === 'board') return <BoardSettings ctx={props.ctx} id={props.id} onClose={props.onClose} />;
  if (props.kind === 'project') return <ProjectSettings ctx={props.ctx} id={props.id} onClose={props.onClose} />;
  return <NameDialog {...props} />;
}
