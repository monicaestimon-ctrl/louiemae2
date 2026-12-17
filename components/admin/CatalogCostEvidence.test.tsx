import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Id } from '../../convex/_generated/dataModel';
import CatalogCostEvidence from './CatalogCostEvidence';

const mock = vi.hoisted(() => ({ save: vi.fn(), data: {} as Record<string, unknown> }));
vi.mock('convex/react', () => ({ useMutation: () => mock.save, useQuery: () => mock.data }));
afterEach(cleanup);
beforeEach(() => {
  mock.save.mockReset().mockResolvedValue('revision-two');
  mock.data = {
    variant: { _id: 'variant', supplierSku: 'SKU-1', piecesPerPack: 2 },
    current: {
      _id: 'revision-one',
      wholesaleMinor: 11500,
      dutiesMinor: null,
      inboundFreightMinor: null,
      supplierFeesMinor: null,
      mapApplicability: 'unknown',
      mapUnitBasis: 'piece',
    },
    history: [],
    canApproveMap: false,
  };
});
const view = () => <CatalogCostEvidence variantId={'variant' as Id<'catVariants'>} />;
function completeSource() {
  fireEvent.change(screen.getByLabelText('Evidence reference'), {
    target: { value: 'Reviewed supplier SKU sheet' },
  });
  fireEvent.change(screen.getByLabelText('Source observation time (your local time)'), {
    target: { value: '2026-11-01T10:00' },
  });
  fireEvent.change(screen.getByLabelText('Review note / basis for zero expenses'), {
    target: { value: 'Domestic price includes duty' },
  });
}
it('does not silently verify costs or turn unknown expenses into zero', async () => {
  render(view());
  expect(screen.getByLabelText('Duties per pack')).toHaveValue('unknown');
  expect(screen.queryByRole('option', { name: /Owner estimate/ })).toBeNull();
  expect(screen.getByLabelText('Inbound freight per pack')).toHaveValue('unknown');
  expect(screen.getByRole('checkbox')).not.toBeChecked();
  completeSource();
  fireEvent.change(screen.getByLabelText('Duties per pack'), {
    target: { value: 'confirmed_zero' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save evidence revision' }));
  await waitFor(() =>
    expect(mock.save).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedRevisionId: 'revision-one',
        verified: false,
        duties: { state: 'confirmed_zero' },
        inbound: { state: 'unknown' },
        fees: { state: 'unknown' },
        map: { state: 'unknown' },
      })
    )
  );
  expect(await screen.findByRole('status')).toHaveTextContent('Prices are unchanged');
});
it('retains edits when the server revision changes and requires an explicit reload', () => {
  const { rerender } = render(view());
  const label = 'Wholesale USD per piece (blank means unknown)';
  fireEvent.change(screen.getByLabelText(label), { target: { value: '120.00' } });
  mock.data = {
    ...mock.data,
    current: { _id: 'revision-two', wholesaleMinor: 11900, mapApplicability: 'unknown' },
  };
  rerender(view());
  expect(screen.getByRole('alert')).toHaveTextContent('Your edits are retained');
  expect(screen.getByLabelText(label)).toHaveValue('120.00');
  expect(screen.getByRole('button', { name: 'Save evidence revision' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Reload latest evidence (discard edits)' }));
  expect(screen.getByLabelText(label)).toHaveValue('119.00');
});
it('reuses the exact retry key after an uncertain save and changes it when input changes', async () => {
  mock.save.mockRejectedValue(new Error('Network unavailable'));
  render(view());
  completeSource();
  const button = screen.getByRole('button', { name: 'Save evidence revision' });
  fireEvent.click(button);
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  await waitFor(() => expect(mock.save).toHaveBeenCalledTimes(2));
  expect(mock.save.mock.calls[0][0].requestKey).toBe(mock.save.mock.calls[1][0].requestKey);
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.change(screen.getByLabelText('Wholesale USD per piece (blank means unknown)'), {
    target: { value: '116' },
  });
  fireEvent.click(button);
  await waitFor(() => expect(mock.save).toHaveBeenCalledTimes(3));
  expect(mock.save.mock.calls[2][0].requestKey).not.toBe(mock.save.mock.calls[0][0].requestKey);
});

it('records an Ashcroft set as one selling-unit cost without a Zuo handling assumption', async () => {
  mock.data = { ...mock.data, supplierCode: 'ashcroft', current: { ...(mock.data.current as object), wholesaleUnitBasis: 'selling_unit' } };
  render(view());
  expect(screen.getByLabelText('Wholesale USD per selling unit (blank means unknown)')).toHaveValue('115.00');
  expect(screen.getByLabelText('Duties per selling unit')).toHaveValue('unknown');
  expect(screen.queryByText(/separately modeled \$10/)).not.toBeInTheDocument();
  completeSource();
  fireEvent.click(screen.getByRole('button', { name: 'Save evidence revision' }));
  await waitFor(() => expect(mock.save).toHaveBeenCalledWith(expect.objectContaining({ wholesaleUsd: '115.00', wholesaleUnitBasis: 'selling_unit', verified: false })));
});

it('requires fresh selling-unit MAP instead of relabeling an Ashcroft per-piece amount', async () => {
  mock.data = { ...mock.data, supplierCode: 'ashcroft', current: { ...(mock.data.current as object),
    wholesaleUnitBasis: 'selling_unit', mapSource: 'explicit_sku', mapApplicability: 'applies', mapUnitBasis: 'piece', mapMinor: 10000 } };
  render(view());
  expect(screen.getByLabelText('MAP USD')).toHaveValue('');
  expect(screen.getByLabelText('MAP unit')).toHaveValue('pack');
  completeSource();
  fireEvent.submit(screen.getByRole('button', { name: 'Save evidence revision' }).closest('form')!);
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Enter a positive MAP amount per selling unit'));
  expect(mock.save).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('MAP USD'), { target: { value: '200' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save evidence revision' }));
  await waitFor(() => expect(mock.save).toHaveBeenCalledWith(expect.objectContaining({ map: { state: 'explicit_sku', minor: 20000, basis: 'pack' } })));
});

it('preserves an existing Ashcroft selling-unit MAP and clears unconfirmed wholesale basis', () => {
  mock.data = { ...mock.data, supplierCode: 'ashcroft', current: { ...(mock.data.current as object),
    mapSource: 'explicit_sku', mapApplicability: 'applies', mapUnitBasis: 'pack', mapMinor: 20000 } };
  render(view());
  expect(screen.getByLabelText('MAP USD')).toHaveValue('200.00');
  expect(screen.getByLabelText('Wholesale USD per selling unit (blank means unknown)')).toHaveValue('');
});

it('allows finance to carry a saved zero estimate without relabeling or refreshing supplier evidence', async () => {
  const current = { ...(mock.data.current as object), _id: 'revision-one', wholesaleUnitBasis: 'selling_unit', dutiesMinor: 0,
    dutiesConfirmedZero: false, dutiesEstimate: { state: 'owner_estimate', approvalRef: 'Owner memo', approvedAt: 1000, approvedBy: 'reviewer' } };
  mock.data = { ...mock.data, current, history: [current], supplierCode: 'ashcroft', canApproveOwnerEstimate: false };
  render(view());
  expect(screen.getByLabelText('Duties per selling unit')).toHaveValue('owner_estimate');
  expect(screen.getByLabelText('Duties USD')).toHaveValue('0.00');
  expect(screen.getByLabelText('Duties estimate approval reference')).toHaveValue('Owner memo');
  expect(screen.getByText(/Duties owner estimate.*0\.00.*Owner memo.*reviewer/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save evidence revision' })).toBeEnabled();
  completeSource();
  fireEvent.click(screen.getByRole('button', { name: 'Save evidence revision' }));
  await waitFor(() => expect(mock.save).toHaveBeenCalledWith(expect.objectContaining({
    duties: { state: 'owner_estimate', minor: 0, approvalRef: 'Owner memo' }, inbound: { state: 'unknown' }, supplierRefresh: false,
  })));
});
