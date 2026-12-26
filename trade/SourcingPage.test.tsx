import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { getFunctionName, type FunctionReference } from 'convex/server';

const state = vi.hoisted(() => ({
  data: {} as Record<string, unknown>,
  mutation: vi.fn(),
}));

vi.mock('convex/react', () => ({
  useQuery: (ref: FunctionReference<'query'>, args: unknown) => {
    if (args === 'skip') return undefined;
    return state.data[getFunctionName(ref)];
  },
  useMutation: () => state.mutation,
}));

import { Sourcing } from './SourcingPage';

afterEach(() => {
  cleanup();
  state.data = {};
  state.mutation.mockReset();
});

it('displays Monica trade contact to applicants and omits response-time guarantees', () => {
  const ctx = {
    me: { signedIn: true, verified: false, partner: false, admin: false, email: 'app@studio.test', tradeStatus: 'pending' },
    activeProject: { name: 'Cafe' },
    go: vi.fn(),
    signInThen: vi.fn(),
    toast: vi.fn(),
  };
  render(<Sourcing ctx={ctx} />);
  expect(screen.getByText('Your trade contact · Monica')).toBeTruthy();
  expect(screen.getByText('Monica@louiemae.com')).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/2 to 5 business days/i);
});

it('renders curated alternatives and hides trade pricing when unitCents is null', () => {
  state.data['holmSourcing:mine'] = [
    {
      id: 'sr-1',
      number: 'SR-1051',
      title: 'Walnut Stools',
      quantity: 6,
      targetCents: null,
      project: 'Bar',
      status: 'options_ready',
      ownerName: 'Monica',
      ownerEmail: 'Monica@louiemae.com',
      options: [{ title: 'Cane Stool', unitCents: null, leadTime: '3 weeks', note: 'Walnut' }],
      curatedAlternatives: [
        {
          title: 'Cane Stool — Curated',
          specifications: 'Walnut frame, natural cane',
          packQuantity: 'Pack of 2',
          availability: '18 available',
          leadTime: '3 weeks',
          projectLink: 'https://louiemae.com/trade#sourcing',
        },
      ],
      chosenOption: null,
      createdAt: Date.now(),
      image: null,
    },
  ];
  const ctx = {
    me: { signedIn: true, verified: false, partner: true, admin: false, email: 'p@creator.test', tradeStatus: 'none' },
    activeProject: { name: 'Bar' },
    go: vi.fn(),
    signInThen: vi.fn(),
    toast: vi.fn(),
  };
  render(<Sourcing ctx={ctx} />);
  expect(screen.getByText('Your trade contact · Monica')).toBeTruthy();
  expect(screen.getByText('Cane Stool — Curated')).toBeTruthy();
  expect(screen.getByText(/Trade pricing available with approval/)).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Open project link' })).toHaveAttribute(
    'href',
    'https://louiemae.com/trade#sourcing'
  );
});
