import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RetailSpecSheets, SpecSheetLink, SpecSheetSet } from '../SpecSheetLink';
import { prepareDownload } from '../../lib/specSheetDownload';

const { query, renderPdf } = vi.hoisted(() => ({ query: vi.fn(), renderPdf: vi.fn() }));
vi.mock('convex/browser', () => ({
  ConvexHttpClient: class {
    query = query;
    action = async () => null;
  },
}));
vi.mock('../../lib/specSheetPdf', () => ({ renderSpecSheets: renderPdf }));

const item = { productId: 'chair', variantId: 'oak' };
const sheet = { ...item, option: 'Oak', code: 'HL-320', revision: 8 };
beforeEach(() => {
  vi.stubEnv('VITE_CONVEX_URL', 'https://fixture.convex.cloud');
  query.mockReset().mockResolvedValue(sheet);
  renderPdf.mockReset().mockResolvedValue(new Uint8Array([1, 2, 3]));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it('only offers matching published options on retail, including unavailable pieces', async () => {
  query.mockResolvedValue(['oak']);
  const props = {
    productId: 'chair',
    variants: [
      { id: 'oak', name: 'Oak' },
      { id: 'ash', name: 'Ash' },
    ],
  };
  const { rerender } = render(<RetailSpecSheets {...props} />);
  expect(await screen.findByRole('button', { name: 'Download spec sheet · Oak' })).toBeTruthy();
  rerender(<RetailSpecSheets {...props} selected="ash" />);
  expect(screen.queryByRole('button')).toBeNull();
  rerender(<RetailSpecSheets {...props} selected="oak" />);
  expect(screen.getByRole('button', { name: 'Download spec sheet' })).toBeTruthy();
});

it('downloads a deduplicated project set using only public identities', async () => {
  const ash = { ...sheet, variantId: 'ash', option: 'Ash' };
  query.mockImplementation(async (_ref, i) => (i.variantId === 'ash' ? ash : sheet));
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const blob = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fixture');
  const privateItem = { ...item, price: 300, customer: 'private' };
  render(<SpecSheetSet items={[privateItem, item, ash]} />);
  expect(query).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button'));
  await waitFor(() => expect(click).toHaveBeenCalledOnce());
  expect(blob).toHaveBeenCalledWith(expect.objectContaining({ type: 'application/pdf' }));
  expect(query.mock.calls.map((c) => c[1])).toEqual([
    item,
    { ...item, variantId: 'ash' },
    item,
    { ...item, variantId: 'ash' },
  ]);
  expect(renderPdf.mock.calls[0][0]).toEqual([sheet, ash]);
});

it('refuses a withdrawn or changed revision during generation, then offers retry and a contact', async () => {
  query.mockResolvedValueOnce(sheet).mockResolvedValueOnce(null);
  render(<SpecSheetLink {...item} label="Project PDF" />);
  fireEvent.click(screen.getByRole('button', { name: 'Project PDF' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Try again');
  expect(screen.getByRole('link')).toHaveAttribute(
    'href',
    expect.stringContaining('Monica@louiemae.com')
  );
  query.mockResolvedValueOnce(sheet).mockResolvedValueOnce({ ...sheet, revision: 9 });
  await expect(prepareDownload([item])).rejects.toThrow('changed');
  query.mockResolvedValueOnce({ ...sheet, variantId: 'wrong' });
  await expect(prepareDownload([item])).rejects.toThrow('published');
});
