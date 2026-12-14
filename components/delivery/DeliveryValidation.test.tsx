import type { CheckoutDraftRef } from '../../lib/delivery/checkoutDraft';
import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { DeliveryCheckout } from './CheckoutV2';
import DeliveryQuoteRequest from './DeliveryQuoteRequest';
const mocks = vi.hoisted(() => ({ estimate: vi.fn(), quote: vi.fn(), remember: vi.fn(), token: null as string | null, credit: undefined as unknown }));
vi.mock('../../lib/delivery/checkoutReturn', () => ({ rememberCheckout: mocks.remember }));
vi.mock('./useDeliveryRequest', () => ({
  useDeliveryRequest: (operation: string) =>
    operation === 'estimate' ? mocks.estimate : mocks.quote,
}));
vi.mock('convex/react', () => ({ useQuery: () => mocks.credit }));
vi.mock('@convex-dev/auth/react', () => ({ useAuthToken: () => mocks.token }));
vi.mock('../../lib/partnerLink', () => ({ visitorId: () => 'fixture' }));
beforeEach(() => { vi.clearAllMocks(); mocks.credit = undefined; mocks.token = null; });

it('links all invalid address fields and preserves focus while correcting them', () => {
  render(<DeliveryCheckout lines={[]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Review delivery and total' }));
  const summary = screen.getByRole('alert');
  expect(summary).toHaveFocus();
  expect(within(summary).getAllByRole('link')).toHaveLength(6);
  expect(mocks.estimate).not.toHaveBeenCalled();
  expect(screen.getByRole('textbox', { name: 'Email' })).toHaveAttribute('aria-invalid', 'true');
  fireEvent.click(within(summary).getByRole('link', { name: /Recipient name/ }));
  const name = screen.getByLabelText('Recipient name');
  expect(name).toHaveFocus();
  expect(name).toHaveAttribute('aria-invalid', 'true');
  fireEvent.change(name, { target: { value: 'Test recipient' } });
  expect(name).toHaveFocus();
  expect(name).toHaveAttribute('aria-invalid', 'false');
});

it('announces a mocked estimate without moving focus or starting payment', async () => {
  mocks.estimate.mockResolvedValue({
    estimateId: 'fixture',
    expiresAt: Date.now() + 60000,
    status: 'ok',
    merchandiseMinor: 10000,
    deliveryChargeMinor: 5999,
    taxMinor: 0,
    totalMinor: 15999,
    serviceName: 'Curbside delivery',
    serviceDetails: [],
    timingCaveat: 'Timing to be confirmed.',
  });
  render(<DeliveryCheckout lines={[{ productId: 'fixture', variantId: 'fixture', packs: 1 }]} />);
  for (const [label, value] of Object.entries({
    'Recipient name': 'Test recipient',
    'Delivery contact phone': '5555550100',
    'Street address': '123 Test St',
    City: 'Stockton',
    'ZIP code': '95206-1234',
    Email: 'test@example.com',
  })) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  const button = screen.getByRole('button', { name: 'Review delivery and total' });
  button.focus();
  fireEvent.click(button);
  await screen.findByRole('button', { name: 'Pay $159.99' });
  expect(button).toHaveFocus();
  expect(mocks.estimate).toHaveBeenCalledWith(
    expect.objectContaining({ zip: '95206', channel: 'retail' })
  );
});

it('rejects a malformed quote email locally and explains missing consent', () => {
  render(<DeliveryQuoteRequest lines={[]} postalCode="95206" />);
  fireEvent.click(screen.getByRole('button', { name: 'Request a delivery quote' }));
  fireEvent.change(screen.getByLabelText('Quote contact name'), { target: { value: 'Test' } });
  fireEvent.change(screen.getByLabelText('Quote contact email'), { target: { value: 'invalid' } });
  expect(screen.getByRole('button', { name: 'Send delivery request' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Send delivery request' }));
  expect(screen.getByRole('alert')).toHaveFocus();
  expect(screen.getByRole('checkbox')).toHaveAttribute('aria-invalid', 'true');
  expect(mocks.quote).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'Send delivery request' }));
  const summary = screen.getByRole('alert');
  expect(summary).toHaveFocus();
  fireEvent.click(within(summary).getByRole('link', { name: /Email/ }));
  expect(screen.getByLabelText('Quote contact email')).toHaveFocus();
  expect(mocks.quote).not.toHaveBeenCalled();
});

it('reports all missing quote details without sending a request', () => {
  render(<DeliveryQuoteRequest lines={[]} postalCode="" />);
  fireEvent.click(screen.getByRole('button', { name: 'Request a delivery quote' }));
  fireEvent.click(screen.getByRole('button', { name: 'Send delivery request' }));
  const summary = screen.getByRole('alert');
  expect(summary).toHaveFocus();
  expect(within(summary).getAllByRole('link')).toHaveLength(3);
  expect(within(summary).getByText('Enter a valid destination ZIP above.')).toBeInTheDocument();
  expect(mocks.quote).not.toHaveBeenCalled();
});

it('keeps contact inputs in memory across reopening but requires a fresh total review', async () => {
  const draft: CheckoutDraftRef = { current: null };
  mocks.estimate.mockResolvedValue({
    estimateId: 'fixture',
    expiresAt: Date.now() + 60000,
    status: 'ok',
    merchandiseMinor: 10000,
    deliveryChargeMinor: 5999,
    taxMinor: 0,
    totalMinor: 15999,
    serviceName: 'Curbside delivery',
    serviceDetails: [],
    timingCaveat: 'Timing to be confirmed.',
  });
  const lines = [{ productId: 'fixture', variantId: 'fixture', packs: 1 }];
  const view = render(<DeliveryCheckout lines={lines} draftRef={draft} />);
  for (const [label, value] of Object.entries({
    'Recipient name': 'Test recipient',
    'Delivery contact phone': '5555550100',
    'Street address': '123 Test St',
    City: 'Stockton',
    'ZIP code': '95206',
    Email: 'test@example.com',
  }))
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Review delivery and total' }));
  await screen.findByRole('button', { name: 'Pay $159.99' });
  view.rerender(<></>);
  view.rerender(<DeliveryCheckout lines={lines} draftRef={draft} />);
  expect(screen.getByLabelText('Street address')).toHaveValue('123 Test St');
  expect(screen.getByLabelText('Email')).toHaveValue('test@example.com');
  expect(screen.queryByRole('button', { name: 'Pay $159.99' })).toBeNull();
  expect(mocks.estimate).toHaveBeenCalledTimes(1);
  expect(Object.keys(draft.current!).sort()).toEqual(['access', 'address', 'email', 'useCredit']);
});

it('invalidates a previous total on current-product review without erasing address inputs', async () => {
  const lines = [{ productId: 'fixture', variantId: 'fixture', packs: 1 }];
  mocks.estimate.mockResolvedValue({
    estimateId: 'fixture',
    expiresAt: Date.now() + 60000,
    status: 'ok',
    merchandiseMinor: 10000,
    deliveryChargeMinor: 5999,
    taxMinor: 0,
    totalMinor: 15999,
    serviceName: 'Curbside delivery',
    serviceDetails: [],
    timingCaveat: '',
  });
  const view = render(<DeliveryCheckout lines={lines} reviewFingerprint="original" />);
  for (const [label, value] of Object.entries({
    'Recipient name': 'Test recipient',
    'Delivery contact phone': '5555550100',
    'Street address': '123 Test St',
    City: 'Stockton',
    'ZIP code': '95206',
    Email: 'test@example.com',
  }))
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Review delivery and total' }));
  await screen.findByRole('button', { name: 'Pay $159.99' });
  view.rerender(<DeliveryCheckout lines={lines} reviewFingerprint="changed" reviewBlocked />);
  expect(screen.queryByRole('button', { name: 'Pay $159.99' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Review delivery and total' })).toBeDisabled();
  expect(screen.getByLabelText('Street address')).toHaveValue('123 Test St');
  view.rerender(<DeliveryCheckout lines={lines} reviewFingerprint="original" />);
  expect(screen.queryByRole('button', { name: 'Pay $159.99' })).toBeNull();
  expect(mocks.estimate).toHaveBeenCalledTimes(1);
});

it('ignores an in-flight estimate after the same cart identities receive new product evidence', async () => {
  let finish!: (value: unknown) => void;
  mocks.estimate.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const lines = [{ productId: 'fixture', variantId: 'fixture', packs: 1 }];
  const view = render(<DeliveryCheckout lines={lines} reviewFingerprint="original" />);
  for (const [label, value] of Object.entries({
    'Recipient name': 'Test recipient',
    'Delivery contact phone': '5555550100',
    'Street address': '123 Test St',
    City: 'Stockton',
    'ZIP code': '95206',
    Email: 'test@example.com',
  }))
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Review delivery and total' }));
  view.rerender(<DeliveryCheckout lines={lines} reviewFingerprint="new-price" />);
  await act(async () =>
    finish({
      estimateId: 'old',
      expiresAt: Date.now() + 60000,
      status: 'ok',
      merchandiseMinor: 10000,
      deliveryChargeMinor: 5999,
      taxMinor: 0,
      totalMinor: 15999,
      serviceName: 'Curbside delivery',
      serviceDetails: [],
      timingCaveat: '',
    })
  );
  expect(
    screen.queryByText('Your cart or address changed. Review delivery and total again.')
  ).toBeNull();
  expect(screen.queryByRole('button', { name: 'Pay $159.99' })).toBeNull();
  expect(screen.getByLabelText('Email')).toHaveValue('test@example.com');
  expect(screen.getByRole('button', { name: 'Review delivery and total' })).toBeEnabled();
});

it('does not resurrect an accepted estimate when ready quantities change away and back', async () => {
  const lines = [{ productId: 'fixture', variantId: 'fixture', packs: 3 }];
  mocks.estimate.mockResolvedValue({
    estimateId: 'fixture',
    expiresAt: Date.now() + 60000,
    status: 'ok',
    merchandiseMinor: 10000,
    deliveryChargeMinor: 5999,
    taxMinor: 0,
    totalMinor: 15999,
    serviceName: 'Curbside delivery',
    serviceDetails: [],
    timingCaveat: '',
  });
  const view = render(<DeliveryCheckout lines={lines} reviewFingerprint="three" />);
  for (const [label, value] of Object.entries({
    'Recipient name': 'Test recipient',
    'Delivery contact phone': '5555550100',
    'Street address': '123 Test St',
    City: 'Stockton',
    'ZIP code': '95206',
    Email: 'test@example.com',
  }))
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Review delivery and total' }));
  await screen.findByRole('button', { name: 'Pay $159.99' });
  view.rerender(<DeliveryCheckout lines={lines} reviewFingerprint="three" />);
  expect(screen.getByRole('button', { name: 'Pay $159.99' })).toBeInTheDocument();
  view.rerender(<DeliveryCheckout lines={[{ ...lines[0], packs: 5 }]} reviewFingerprint="five" />);
  view.rerender(<DeliveryCheckout lines={lines} reviewFingerprint="three" />);
  expect(screen.queryByRole('button', { name: 'Pay $159.99' })).toBeNull();
  expect(screen.getByLabelText('Email')).toHaveValue('test@example.com');
});
it('discards a pending payment response after the checkout instance unmounts', async () => {
  let finish!: (value: unknown) => void;
  vi.stubGlobal(
    'fetch',
    vi.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    )
  );
  mocks.estimate.mockResolvedValue({
    estimateId: 'fixture',
    expiresAt: Date.now() + 60000,
    status: 'ok',
    merchandiseMinor: 10000,
    deliveryChargeMinor: 5999,
    taxMinor: 0,
    totalMinor: 15999,
    serviceName: 'Curbside delivery',
    serviceDetails: [],
    timingCaveat: '',
  });
  const view = render(
    <DeliveryCheckout lines={[{ productId: 'fixture', variantId: 'fixture', packs: 1 }]} />
  );
  for (const [label, value] of Object.entries({
    'Recipient name': 'Test recipient',
    'Delivery contact phone': '5555550100',
    'Street address': '123 Test St',
    City: 'Stockton',
    'ZIP code': '95206',
    Email: 'test@example.com',
  }))
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Review delivery and total' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Pay $159.99' }));
  view.unmount();
  await act(async () =>
    finish({ ok: true, json: async () => ({ url: '#must-not-redirect', sessionId: 'synthetic' }) })
  );
  expect(mocks.remember).not.toHaveBeenCalled();
  expect(window.location.hash).not.toBe('#must-not-redirect');
  vi.unstubAllGlobals();
});


it('explains held credit and leaves cash checkout available without offering unavailable credit', () => {
  mocks.credit = { availableMinor: 0, reviewRequired: true, reviewMessage: 'Store credit is temporarily unavailable while a referral refund is reviewed. Your credit history is preserved.' };
  render(<DeliveryCheckout lines={[]} />);
  expect(screen.getByText(/Store credit is temporarily unavailable/)).toHaveAttribute('role', 'status');
  expect(screen.queryByRole('checkbox', { name: /credit/i })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Review delivery and total' })).toBeEnabled();
  expect(mocks.estimate).not.toHaveBeenCalled();
});


it('invalidates a credit-funded estimate when a review opens and permits a newly reviewed cash total', async () => {
  const lines = [{ productId: 'fixture', variantId: 'fixture', packs: 1 }];
  const estimate = { estimateId: 'fixture', expiresAt: Date.now() + 60000, status: 'ok', merchandiseMinor: 10000, deliveryChargeMinor: 5999, taxMinor: 0, totalMinor: 10999, creditMinor: 5000, serviceName: 'Curbside delivery', serviceDetails: [], timingCaveat: '' };
  mocks.credit = { availableMinor: 5000, reviewRequired: false };
  mocks.estimate.mockResolvedValue(estimate);
  const view = render(<DeliveryCheckout lines={lines} />);
  for (const [label, value] of Object.entries({ 'Recipient name': 'Test recipient', 'Delivery contact phone': '5555550100', 'Street address': '123 Test St', City: 'Stockton', 'ZIP code': '95206', Email: 'test@example.com' }))
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Review delivery and total' }));
  await screen.findByRole('button', { name: 'Pay $109.99' });
  mocks.credit = { availableMinor: 0, reviewRequired: true, reviewMessage: 'Store credit review required' };
  view.rerender(<DeliveryCheckout lines={lines} />);
  expect(screen.queryByRole('button', { name: /^Pay / })).toBeNull();
  expect(screen.getByLabelText('Street address')).toHaveValue('123 Test St');
  mocks.estimate.mockResolvedValue({ ...estimate, creditMinor: 0, totalMinor: 15999 });
  fireEvent.click(screen.getByRole('button', { name: 'Review delivery and total' }));
  await screen.findByRole('button', { name: 'Pay $159.99' });
  mocks.credit = { availableMinor: 5000, reviewRequired: false };
  view.rerender(<DeliveryCheckout lines={lines} />);
  expect(screen.queryByRole('button', { name: /^Pay / })).toBeNull();
  expect(mocks.estimate).toHaveBeenCalledTimes(2);
  expect(mocks.quote).not.toHaveBeenCalled();
});


it('keeps Pay disabled during redirect and restores it on back-forward cache return', async () => {
  const transport = vi.fn(async () => ({ ok: true, json: async () => ({ url: '#synthetic-stripe', sessionId: 'cs_synthetic' }) }));
  vi.stubGlobal('fetch', transport);
  const originalHash = window.location.hash;
  try {
    mocks.estimate.mockResolvedValue({ estimateId: 'fixture', expiresAt: Date.now() + 60000,
      status: 'ok', merchandiseMinor: 10000, deliveryChargeMinor: 5999, taxMinor: 0, totalMinor: 15999,
      serviceName: 'Curbside delivery', serviceDetails: [], timingCaveat: '' });
    render(<DeliveryCheckout lines={[{ productId: 'fixture', variantId: 'fixture', packs: 1 }]} />);
    for (const [label, value] of Object.entries({ 'Recipient name': 'Test recipient', 'Delivery contact phone': '5555550100',
      'Street address': '123 Test St', City: 'Stockton', 'ZIP code': '95206', Email: 'test@example.com' }))
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: 'Review delivery and total' }));
    const pay = await screen.findByRole('button', { name: 'Pay $159.99' });
    await act(async () => fireEvent.click(pay));
    expect(pay).toBeDisabled();
    fireEvent.click(pay);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(mocks.remember).toHaveBeenCalledTimes(1);
    fireEvent(window, new globalThis.PageTransitionEvent('pageshow', { persisted: false }));
    expect(pay).toBeDisabled();
    fireEvent(window, new globalThis.PageTransitionEvent('pageshow', { persisted: true }));
    expect(pay).toBeEnabled();
  } finally { window.location.hash = originalHash; vi.unstubAllGlobals(); }
});


it.each(['reservation', 'last-pack', 'email-edit', 'quantity-edit', 'owner-edit', 'token-refresh', 'server-error'])('handles pending payment after %s', async (change) => {
  let finish!: (value: unknown) => void;
  const transport = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  vi.stubGlobal('fetch', transport);
  const originalHash = window.location.hash;
  const token = (sub: string, version: number) => `header.${globalThis.btoa(JSON.stringify({ sub, version }))}.signature`;
  mocks.token = token('owner-a', 1);
  try {
    mocks.estimate.mockResolvedValue({ estimateId: 'fixture', guestCapability: 'guest-fixture', expiresAt: Date.now() + 60000,
      status: 'ok', merchandiseMinor: 10000, deliveryChargeMinor: 5999, taxMinor: 0, totalMinor: 15999,
      serviceName: 'Curbside delivery', serviceDetails: [], timingCaveat: '' });
    const lines = [{ productId: 'fixture', variantId: 'fixture', packs: 1 }];
    const view = render(<DeliveryCheckout lines={lines} reviewFingerprint="stock-1000" />);
    for (const [label, value] of Object.entries({ 'Recipient name': 'Test recipient', 'Delivery contact phone': '5555550100',
      'Street address': '123 Test St', City: 'Stockton', 'ZIP code': '95206', Email: 'test@example.com' }))
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: 'Review delivery and total' }));
    const pay = await screen.findByRole('button', { name: 'Pay $159.99' });
    fireEvent.click(pay);
    fireEvent.click(pay);
    const edited = change.endsWith('edit');
    if (change === 'owner-edit') mocks.token = token('owner-b', 1);
    if (change === 'token-refresh') mocks.token = token('owner-a', 2);
    if (change === 'email-edit') fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'changed@example.com' } });
    else view.rerender(<DeliveryCheckout lines={change === 'quantity-edit' ? [{ ...lines[0], packs: 2 }] : lines}
      reviewFingerprint="stock-999" reviewBlocked={change === 'last-pack'} />);
    if (!edited) expect(screen.getByRole('button', { name: /Starting checkout/ })).toBeDisabled();
    expect(transport).toHaveBeenCalledTimes(1);
    await act(async () => finish(change === 'server-error' ? { ok: false, json: async () => ({ error: 'Try again' }) } : { ok: true, json: async () => ({ url: '#reservation-success', sessionId: 'cs_reserved' }) }));
    if (change === 'server-error') {
      expect(screen.getByRole('alert')).toHaveTextContent('Try again');
      fireEvent.click(screen.getByRole('button', { name: 'Review delivery and total' }));
      await screen.findByRole('button', { name: 'Pay $159.99' });
      expect(mocks.estimate).toHaveBeenCalledTimes(2);
      expect(mocks.remember).not.toHaveBeenCalled();
    } else if (edited) {
      expect(mocks.remember).not.toHaveBeenCalled();
      expect(window.location.hash).not.toBe('#reservation-success');
    } else {
      expect(mocks.remember).toHaveBeenCalledWith('cs_reserved', 'guest-fixture', lines);
      expect(window.location.hash).toBe('#reservation-success');
    }
  } finally { window.location.hash = originalHash; vi.unstubAllGlobals(); }
});
