import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { getFunctionName, type FunctionReference } from 'convex/server';

const state = vi.hoisted(() => ({
  status: 'ready' as 'loading' | 'ready' | 'unavailable',
  data: {} as Record<string, unknown>,
  mutation: vi.fn(),
}));

vi.mock('../../contexts/useRecoverableQuery', () => ({
  useRecoverableQuery: (ref: FunctionReference<'query'>) => ({
    status: state.status,
    data: state.status === 'ready' ? state.data[getFunctionName(ref)] : undefined,
    retry: vi.fn(),
  }),
}));

vi.mock('convex/react', () => ({
  useMutation: () => state.mutation,
}));

import { HouseSupportAdmin } from './HouseSupportAdmin';

const ctx = { me: { admin: true }, toast: vi.fn(), Turntable: () => null };

afterEach(() => {
  cleanup();
  state.status = 'ready';
  state.data = {};
  state.mutation.mockReset();
  ctx.toast.mockReset();
});

it('shows prioritized support requests, curated alternatives editor, email failures/bounces, and representative config', async () => {
  state.data['holmSupport:adminQueue'] = [
    {
      id: 'sup-1',
      reference: 'HS-1001',
      kind: 'order_delivery',
      priority: 'urgent_order',
      priorityRank: 1,
      status: 'open',
      accountStatus: 'approved',
      requesterName: 'Maya',
      requesterEmail: 'designer@studio.test',
      emailVerified: true,
      businessName: 'Maya Interiors',
      projectId: null,
      projectName: 'Lobby',
      productId: null,
      productName: null,
      orderReference: 'ORD-55',
      deadline: null,
      subject: 'Delivery liftgate issue',
      message: 'Need dock appointment.',
      ownerKey: 'monica',
      ownerName: 'Monica',
      ownerEmail: 'Monica@louiemae.com',
      curatedAlternatives: [],
      staffNote: null,
      lastResponseAt: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      deliveries: [
        {
          id: 'del-1',
          key: 'support:sup-1:owner',
          route: 'house',
          audience: 'owner',
          to: 'Monica@louiemae.com',
          subject: 'HS-1001',
          status: 'failed',
          attempts: 3,
          generation: 0,
          lastError: 'HTTP 503',
          needsAttention: true,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      ],
    },
  ];
  state.data['holmSupport:adminListRepresentatives'] = [
    {
      id: null,
      repKey: 'monica',
      name: 'Monica',
      email: 'Monica@louiemae.com',
      active: true,
      isDefault: true,
      updatedAt: 0,
      updatedBy: null,
    },
  ];
  state.data['holmEmailTracking:adminEmailQueue'] = {
    counts: {
      needsAttention: 1,
      queued: 0,
      sending: 0,
      accepted: 1,
      delivered: 0,
      bounced: 1,
      failed: 0,
    },
    items: [
      {
        id: 'del-2',
        key: 'support:sup-2:customer',
        route: 'house',
        audience: 'customer',
        reference: 'HS-1002',
        to: 'bounced@studio.test',
        replyTo: 'Monica@louiemae.com',
        subject: 'House request HS-1002 received',
        status: 'bounced',
        attempts: 1,
        generation: 0,
        bounceReason: 'Mailbox unavailable',
        needsAttention: true,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ],
  };

  state.mutation.mockResolvedValue({ ok: true, generation: 1 });

  render(<HouseSupportAdmin ctx={ctx} />);
  expect(screen.getByText(/Priority 1 · Active order \/ delivery/)).toBeTruthy();
  expect(screen.getByText(/1 notification\(s\) need attention/)).toBeTruthy();

  // Switch to Email delivery queue and retry bounced message with corrected address
  fireEvent.click(screen.getByRole('button', { name: 'Email delivery' }));
  expect(screen.getByText('Accepted (unconfirmed)')).toBeTruthy();
  expect(screen.getByText('Delivered (confirmed)')).toBeTruthy();
  expect(screen.getByText(/Mailbox unavailable/)).toBeTruthy();

  fireEvent.change(screen.getByPlaceholderText('Optional corrected email'), {
    target: { value: 'fixed@studio.test' },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Retry safely' }));
  });
  expect(state.mutation).toHaveBeenCalledWith({ id: 'del-2', overrideTo: 'fixed@studio.test' });

  // Switch to Representatives tab
  fireEvent.click(screen.getByRole('button', { name: 'Representatives' }));
  expect(screen.getByText('Monica@louiemae.com')).toBeTruthy();
});
