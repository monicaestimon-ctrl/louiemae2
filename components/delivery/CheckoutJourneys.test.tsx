import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getFunctionName } from 'convex/server';
import { DeliveryCheckout } from './CheckoutV2';
import ProjectDeliveryPanel from './ProjectDeliveryPanel';
import CheckoutSuccess from '../checkout/CheckoutSuccess';
import { SPLIT_WILL } from '../../lib/customerCopy';
import { cartLines, rememberCheckout } from '../../lib/delivery/checkoutReturn';
import type { CartItem } from '../../contexts/CartContext';

const mocks = vi.hoisted(() => ({
  estimate: vi.fn(),
  quote: vi.fn(),
  remember: vi.fn(),
  clearCart: vi.fn(),
  token: null as string | null,
  credit: undefined as unknown,
  publicFlags: { tradeCheckout: true, delivery: true } as { tradeCheckout: boolean; delivery: boolean } | undefined,
  receipt: undefined as unknown,
  cartItems: [] as CartItem[],
}));

vi.mock('./useDeliveryRequest', () => ({
  useDeliveryRequest: (operation: string) =>
    operation === 'estimate' ? mocks.estimate : mocks.quote,
}));
vi.mock('../../lib/delivery/checkoutReturn', async () => {
  const actual = await vi.importActual<typeof import('../../lib/delivery/checkoutReturn')>(
    '../../lib/delivery/checkoutReturn'
  );
  return { ...actual, rememberCheckout: mocks.remember };
});
vi.mock('convex/react', () => ({
  useQuery: (ref: unknown, args?: unknown) => {
    if (args === 'skip') return undefined;
    const name = getFunctionName(ref as never);
    if (name.includes('myCreditV2')) return mocks.credit;
    if (name.includes('publicFlags')) return mocks.publicFlags;
    if (name.includes('receipt')) return mocks.receipt;
    return undefined;
  },
}));
vi.mock('../../contexts/useRecoverableQuery', () => ({
  useRecoverableQuery: (_ref: unknown, args: unknown) =>
    args === 'skip'
      ? { status: 'loading', data: undefined, retry: vi.fn() }
      : { status: 'ready', data: mocks.publicFlags, retry: vi.fn() },
}));
vi.mock('../../contexts/CartContext', () => ({
  useCart: () => ({ items: mocks.cartItems, clearCart: mocks.clearCart }),
}));
vi.mock('@convex-dev/auth/react', () => ({ useAuthToken: () => mocks.token }));
vi.mock('../../lib/partnerLink', () => ({ visitorId: () => 'journey-visitor' }));

function fillAddress(email = 'buyer@example.com') {
  for (const [label, value] of Object.entries({
    'Recipient name': 'Sandbox Buyer',
    'Delivery contact phone': '2095550199',
    'Street address': '100 Main St',
    City: 'Stockton',
    'ZIP code': '95206',
    Email: email,
  })) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.token = null;
  mocks.credit = undefined;
  mocks.publicFlags = { tradeCheckout: true, delivery: true };
  mocks.receipt = undefined;
  mocks.cartItems = [{ product: { id: 'zuo-1', variants: [{ id: 'v1' }] }, quantity: 1 } as CartItem];
  sessionStorage.clear();
  window.location.hash = '';
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.location.hash = '';
});

describe('checkout and receipt UI journeys (mixed cart, guest, signed-in, trade)', () => {
  it('displays a single delivery total with per-shipment breakdown for a mixed cart without supplier names and posts guest checkout', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({
      ok: true,
      json: async () => ({ url: '#sandbox-stripe-guest', sessionId: 'cs_test_mixed_ui' }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    mocks.estimate.mockResolvedValue({
      estimateId: 'est_mixed_1',
      guestCapability: 'cap_guest_mixed_1',
      expiresAt: Date.now() + 60000,
      status: 'ok',
      merchandiseMinor: 105806,
      deliveryChargeMinor: 7899,
      taxMinor: 9381,
      totalMinor: 123086,
      splitKnown: true,
      serviceName: 'Supplier standard delivery + Parcel delivery',
      serviceDetails: ['Per-item supplier delivery.', 'Standard parcel placement.'],
      timingCaveat: 'Dispatch and transit timing are confirmed separately when your order ships.',
      shipmentGroups: [
        {
          label: 'Shipment 1',
          serviceLabel: 'Supplier standard delivery',
          chargeMinor: 2900,
          items: [{ name: 'Beckett bench', packs: 1 }],
        },
        {
          label: 'Shipment 2',
          serviceLabel: 'Parcel delivery',
          chargeMinor: 4999,
          items: [{ name: 'Mara dining chair — Oak', packs: 1 }],
        },
      ],
    });

    const lines = [
      { productId: 'ash-1', variantId: 'b1', packs: 1 },
      { productId: 'zuo-1', variantId: 'v1', packs: 1 },
    ];
    render(<DeliveryCheckout lines={lines} />);
    fillAddress('guest@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Review delivery and total' }));

    const payButton = await screen.findByRole('button', { name: 'Pay $1,230.86' });
    expect(screen.getByText('Supplier standard delivery + Parcel delivery')).toBeInTheDocument();
    expect(screen.getByText('$78.99')).toBeInTheDocument();
    const breakdown = screen.getByRole('list', { name: 'Delivery breakdown by shipment' });
    expect(within(breakdown).getByText('Shipment 1 · Supplier standard delivery')).toBeInTheDocument();
    expect(within(breakdown).getByText('$29.00')).toBeInTheDocument();
    expect(within(breakdown).getByText('Beckett bench × 1')).toBeInTheDocument();
    expect(within(breakdown).getByText('Shipment 2 · Parcel delivery')).toBeInTheDocument();
    expect(within(breakdown).getByText('$49.99')).toBeInTheDocument();
    expect(within(breakdown).getByText('Mara dining chair — Oak × 1')).toBeInTheDocument();
    expect(breakdown.textContent).not.toMatch(/zuo|ashcroft/i);
    expect(screen.getByText(SPLIT_WILL)).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(payButton);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    expect((init?.headers as Record<string, string>).Authorization).toBeUndefined();
    expect(JSON.parse(String(init?.body))).toMatchObject({
      estimateId: 'est_mixed_1',
      guestCapability: 'cap_guest_mixed_1',
      acceptTotalMinor: 123086,
      email: 'guest@example.com',
    });
  });

  it('sends bearer auth and store credit selection for a signed-in retail checkout', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({
      ok: true,
      json: async () => ({ url: '#sandbox-stripe-member', sessionId: 'cs_test_member_ui' }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    mocks.token = `header.${globalThis.btoa(JSON.stringify({ sub: 'member-1' }))}.sig`;
    mocks.credit = { availableMinor: 5000, reviewRequired: false };
    mocks.estimate.mockResolvedValue({
      estimateId: 'est_member_1',
      expiresAt: Date.now() + 60000,
      status: 'ok',
      merchandiseMinor: 45806,
      creditMinor: 5000,
      deliveryChargeMinor: 4999,
      taxMinor: 3779,
      totalMinor: 49584,
      splitKnown: false,
      serviceName: 'Parcel delivery',
      serviceDetails: ['Standard parcel placement.'],
      timingCaveat: 'Timing confirmed separately.',
    });

    render(<DeliveryCheckout lines={[{ productId: 'zuo-1', variantId: 'v1', packs: 1 }]} />);
    fillAddress('member@example.com');
    fireEvent.click(screen.getByRole('checkbox', { name: /Use my \$50\.00 store credit/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Review delivery and total' }));

    const pay = await screen.findByRole('button', { name: 'Pay $495.84' });
    expect(screen.getByText('−$50.00')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(pay);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    expect((init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${mocks.token}`);
    expect(JSON.parse(String(init?.body))).toMatchObject({ useCredit: true, acceptTotalMinor: 49584 });
  });

  it('supports approved House trade checkout and safe flag-off fallback', async () => {
    const lines = [{ productId: 'zuo-1', variantId: 'v1', packs: 2 }];
    const { rerender } = render(<ProjectDeliveryPanel lines={lines} automatic approved={false} />);
    expect(screen.getByText(/Sign in with an approved trade account/)).toBeInTheDocument();

    mocks.publicFlags = { tradeCheckout: false, delivery: false };
    rerender(<ProjectDeliveryPanel lines={lines} automatic approved />);
    expect(screen.getByText(/Trade checkout is being prepared/)).toBeInTheDocument();

    mocks.publicFlags = { tradeCheckout: true, delivery: true };
    mocks.estimate.mockResolvedValue({
      estimateId: 'est_trade_1',
      expiresAt: Date.now() + 60000,
      status: 'ok',
      merchandiseMinor: 82452,
      deliveryChargeMinor: 4999,
      taxMinor: 7215,
      totalMinor: 94666,
      splitKnown: false,
      serviceName: 'Parcel delivery',
      serviceDetails: ['Standard parcel placement.'],
      timingCaveat: 'Timing confirmed separately.',
    });
    rerender(<ProjectDeliveryPanel lines={lines} automatic approved />);
    fillAddress('studio@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Review delivery and total' }));
    await screen.findByRole('button', { name: 'Pay $946.66' });
    expect(mocks.estimate).toHaveBeenCalledWith(expect.objectContaining({ channel: 'trade' }));
  });

  it('shows per-shipment delivery shares on a confirmed mixed order receipt', () => {
    window.location.hash = '#checkout/success?session_id=cs_test_mixed_receipt';
    rememberCheckout('cs_test_mixed_receipt', 'a'.repeat(64), cartLines(mocks.cartItems));
    mocks.receipt = {
      state: 'confirmed',
      emailStatus: 'accepted',
      order: {
        number: 'LM-MIXED01',
        statusLabel: 'Order confirmed',
        totals: { merchandise: 105806, delivery: 7899, tax: 9381, total: 123086, credit: 0, discount: 0 },
        disclosure: SPLIT_WILL,
        serviceTerms: { label: 'Supplier standard delivery + Parcel delivery', details: [] },
        shipments: [
          { label: 'Shipment group 1', deliveryMinor: 2900, items: [{ name: 'Beckett bench', pieces: 1, status: 'open' }], tracking: [] },
          { label: 'Shipment group 2', deliveryMinor: 4999, items: [{ name: 'Mara dining chair', pieces: 2, status: 'open' }], tracking: [] },
        ],
      },
    };
    render(<CheckoutSuccess />);
    expect(screen.getByText('Delivery: $78.99')).toBeInTheDocument();
    expect(screen.getByText('Delivery share: $29.00')).toBeInTheDocument();
    expect(screen.getByText('Delivery share: $49.99')).toBeInTheDocument();
    expect(screen.getByText(SPLIT_WILL)).toBeInTheDocument();
  });
});
