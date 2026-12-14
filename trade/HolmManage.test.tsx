import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useLayoutEffect, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import Manage, { confirmUnsavedSignOut, type ManageCtx, type ManageProps } from './HolmManage';

type Boards = ManageCtx['boards'];
type Tray = ManageCtx['tray'];
const BOARDS: Boards = [
  {
    id: 'b1',
    title: 'Lobby',
    sections: ['Seating', 'Lighting'],
    pins: [
      { pid: 1, lid: 'l1', vid: 'v1', sec: 'Seating' },
      { pid: 2, lid: 'l2', vid: 'v2', sec: 'Lighting' },
    ],
  },
  { id: 'b2', title: 'Patio', sections: [], pins: [] },
];
const TRAY: Tray = {
  active: 'p1',
  projects: [
    {
      id: 'p1',
      name: 'Harbor lobby',
      target: 20,
      zones: ['Main room', 'Bar'],
      items: [
        { pid: 1, lid: 'l1', vid: 'v1', qty: 2, zone: 'Main room' },
        { pid: 1, lid: 'l1', vid: 'v1', qty: 3, zone: 'Bar' },
      ],
    },
  ],
};

function setup(kind: 'board' | 'project', id: string, start: { boards?: Boards; tray?: Tray } = {}) {
  const seen: { boards: Boards; tray: Tray } = { boards: start.boards ?? BOARDS, tray: start.tray ?? TRAY };
  const toast = vi.fn();
  const go = vi.fn();
  const onClose = vi.fn();
  function Harness() {
    const [boards, setBoardsState] = useState(seen.boards);
    const [tray, setTray] = useState(seen.tray);
    useLayoutEffect(() => {
      seen.boards = boards;
      seen.tray = tray;
    });
    const ctx: ManageCtx = {
      boards,
      setBoards: (fn) => setBoardsState(fn),
      updateBoard: (bid, fn) => setBoardsState((list) => list.map((b) => (b.id === bid ? fn(b) : b))),
      tray,
      setTrayState: (fn) => setTray(fn),
      toast,
      go,
    };
    return <Manage {...({ kind, ctx, id, onClose } as ManageProps)} />;
  }
  render(<Harness />);
  return { seen, toast, go, onClose };
}

describe('board settings', () => {
  it('renames the board, makes it secret, and renames and deletes sections', () => {
    const { seen, onClose } = setup('board', 'b1');
    const dialog = screen.getByRole('dialog', { name: 'Edit board' });
    expect(screen.getByLabelText('Name')).toHaveFocus();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: '  Harbor   lobby ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Keep this board secret/ }));
    const [seating] = within(dialog).getAllByRole('textbox', { name: 'Section name' });
    fireEvent.change(seating, { target: { value: 'Lounge seating' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete section Lighting' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    const board = seen.boards.find((b) => b.id === 'b1');
    expect(board).toMatchObject({ title: 'Harbor lobby', secret: true, sections: ['Lounge seating'] });
    expect(board?.pins.map((p) => p.sec)).toEqual(['Lounge seating', '']);
    expect(onClose).toHaveBeenCalled();
  });

  it('keeps the dialog open on an empty name or a repeated section', () => {
    const { seen, onClose } = setup('board', 'b1');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: '   ' } });
    fireEvent.change(screen.getAllByRole('textbox', { name: 'Section name' })[1], { target: { value: 'seating' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Enter a board name.')).toBeInTheDocument();
    expect(screen.getByText('Another section already has this name.')).toBeInTheDocument();
    expect(seen.boards).toBe(BOARDS);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('deletes the board only after confirmation', () => {
    const { seen, go, toast } = setup('board', 'b1');
    fireEvent.click(screen.getByRole('button', { name: 'Delete board' }));
    const confirm = screen.getByRole('dialog', { name: 'Delete board' });
    expect(within(confirm).getByText(/2 saved pins/)).toBeInTheDocument();
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(seen.boards).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Delete board' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Delete board' })).getByRole('button', { name: 'Delete board' }));
    expect(seen.boards.map((b) => b.id)).toEqual(['b2']);
    expect(go).toHaveBeenCalledWith('boards');
    expect(toast).toHaveBeenCalledWith('Deleted “Lobby”');
  });
});

describe('project settings', () => {
  it('renames the project and an area, and moves pieces from a deleted area into the first one', () => {
    const { seen } = setup('project', 'p1');
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Harbor Street lobby' } });
    const [main] = screen.getAllByRole('textbox', { name: 'Area name' });
    fireEvent.change(main, { target: { value: 'Reception' } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete area Bar' }));
    expect(screen.getByRole('button', { name: 'Delete area Reception' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const project = seen.tray.projects[0];
    expect(project).toMatchObject({ name: 'Harbor Street lobby', zones: ['Reception'] });
    // The two lines for the same piece join in the remaining area.
    expect(project.items).toEqual([{ pid: 1, lid: 'l1', vid: 'v1', qty: 5, zone: 'Reception' }]);
  });

  it('replaces the last project with a fresh empty one when it is deleted', () => {
    const { seen } = setup('project', 'p1');
    fireEvent.click(screen.getByRole('button', { name: 'Delete project' }));
    const confirm = screen.getByRole('dialog', { name: 'Delete project' });
    expect(within(confirm).getByText(/start again with an empty project/)).toBeInTheDocument();
    fireEvent.click(within(confirm).getByRole('button', { name: 'Delete project' }));
    expect(seen.tray.projects).toHaveLength(1);
    expect(seen.tray.projects[0]).toMatchObject({ name: 'My first project', zones: ['Main room'], items: [] });
    expect(seen.tray.active).toBe(seen.tray.projects[0].id);
  });

  it('keeps other projects and moves the open project when one of several is deleted', () => {
    const tray = { ...TRAY, projects: [...TRAY.projects, { id: 'p2', name: 'Patio', target: 20, zones: ['Main room'], items: [] }] };
    const { seen } = setup('project', 'p1', { tray });
    fireEvent.click(screen.getByRole('button', { name: 'Delete project' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Delete project' })).getByRole('button', { name: 'Delete project' }));
    expect(seen.tray.projects.map((p) => p.id)).toEqual(['p2']);
    expect(seen.tray.active).toBe('p2');
  });
});

describe('name dialog', () => {
  it('replaces a browser prompt with a validated form', () => {
    const submit = vi.fn();
    const onClose = vi.fn();
    render(<Manage kind="name" title="New area" label="Area name" taken={['Main room']} submit={submit} onClose={onClose} />);
    const field = screen.getByLabelText('Area name');
    expect(field).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(screen.getByText('Enter a name.')).toBeInTheDocument();
    fireEvent.change(field, { target: { value: 'main ROOM' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(screen.getByText(/already in use/)).toBeInTheDocument();
    fireEvent.change(field, { target: { value: ' Patio ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(submit).toHaveBeenCalledExactlyOnceWith('Patio');
    expect(onClose).toHaveBeenCalled();
  });
});

describe('unsaved changes at sign-out', () => {
  it.each([
    ['Stay signed in', false],
    ['Sign out anyway', true],
  ])('asks in a dialog and answers %s', async (choice, answer) => {
    let result: Promise<boolean> = Promise.resolve(!answer);
    act(() => {
      result = confirmUnsavedSignOut();
    });
    const dialog = screen.getByRole('dialog', { name: 'Unsaved changes' });
    expect(dialog).toHaveTextContent('have not reached your account');
    expect(within(dialog).getByRole('button', { name: 'Stay signed in' })).toHaveAttribute('data-modal-initial-focus');
    act(() => {
      fireEvent.click(within(dialog).getByRole('button', { name: choice }));
    });
    expect(await result).toBe(answer);
    expect(screen.queryByRole('dialog', { name: 'Unsaved changes' })).toBeNull();
  });
});
