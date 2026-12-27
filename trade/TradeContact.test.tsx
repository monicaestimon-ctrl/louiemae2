import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { getFunctionName, type FunctionReference } from 'convex/server';

const state = vi.hoisted(() => ({
  data: {} as Record<string, unknown>,
  submit: vi.fn(),
}));

vi.mock('convex/react', () => ({
  useQuery: (ref: FunctionReference<'query'>, args: unknown) => {
    if (args === 'skip') return undefined;
    return state.data[getFunctionName(ref)];
  },
  useMutation: () => state.submit,
}));

import { TradeContact } from './TradeContact';

afterEach(() => {
  cleanup();
  state.data = {};
  state.submit.mockReset();
});

it('mounts with zero required props, displays Monica as default trade contact, and saves a tracked request truthfully', async () => {
  state.data['holm:me'] = { signedIn: true, email: 'designer@studio.test', displayName: 'Maya' };
  state.data['holmSupport:myContact'] = {
    repKey: 'monica',
    name: 'Monica',
    email: 'Monica@louiemae.com',
    label: 'Your trade contact · Monica',
    isDefault: true,
  };
  state.submit.mockResolvedValue({
    id: 'sup-1',
    reference: 'HS-1001',
    status: 'open',
    priority: 'approved_project',
    ownerName: 'Monica',
    ownerEmail: 'Monica@louiemae.com',
    createdAt: Date.now(),
  });

  render(<TradeContact />);
  expect(screen.getByText('Your trade contact · Monica')).toBeTruthy();
  expect(screen.getByText('Monica@louiemae.com')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Contact Monica' }));
  fireEvent.change(screen.getByLabelText('Subject'), {
    target: { value: 'Bramwell commercial fire rating' },
  });
  fireEvent.change(screen.getByLabelText('Details'), {
    target: { value: 'Checking CAL 133 documentation for a hotel lounge.' },
  });

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send to Monica' }));
  });

  expect(state.submit).toHaveBeenCalledWith(
    expect.objectContaining({
      subject: 'Bramwell commercial fire rating',
      message: 'Checking CAL 133 documentation for a hotel lounge.',
      idempotencyKey: expect.stringMatching(/^hs-/),
    })
  );
  const status = screen.getByRole('status');
  expect(status).toHaveTextContent('Request saved');
  expect(status).toHaveTextContent('HS-1001');
  expect(status).toHaveTextContent('queued');
  expect(status.textContent).not.toMatch(/within \d+ (hours|business days)|has arrived/i);
});

it('keeps curated alternatives and references in account history without identifying the representative', () => {
  state.data['holmSupport:myContact'] = {
    repKey: 'claire',
    name: 'Claire',
    email: 'Claire@louiemae.com',
    label: 'Your trade contact · Claire',
    isDefault: false,
  };
  state.data['holmSupport:mine'] = [
    {
      id: 'sup-2',
      reference: 'HS-1002',
      kind: 'project_followup',
      priority: 'approved_project',
      status: 'options_sent',
      subject: 'Dining chairs',
      message: 'Need 20 walnut chairs',
      projectName: 'Bistro',
      productName: null,
      orderReference: null,
      deadline: '2027-02-01',
      ownerName: 'Claire',
      ownerEmail: 'Claire@louiemae.com',
      curatedAlternatives: [
        {
          title: 'Walnut Bistro Chair',
          specifications: 'Solid walnut · Commercial use verified',
          packQuantity: 'Pack of 2',
          availability: '40 in stock',
          leadTime: '3 weeks',
          projectLink: 'https://louiemae.com/trade#p/12',
        },
      ],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      lastResponseAt: Date.now(),
    },
  ];

  render(<TradeContact context="account" signedIn={true} email="designer@studio.test" showHistory />);
  expect(screen.getByText('Account support')).toBeTruthy();
  expect(screen.queryByText(/Claire|your trade contact/i)).toBeNull();
  expect(screen.getByText('HS-1002')).toBeTruthy();
  expect(screen.getByText('Walnut Bistro Chair')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Open in House of Louie Mae' })).toHaveAttribute(
    'href',
    'https://louiemae.com/trade#p/12'
  );
});
