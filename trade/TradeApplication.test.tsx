import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getFunctionName } from 'convex/server';
const mocks = vi.hoisted(() => ({
  application: null as unknown,
  apply: vi.fn(),
  upload: vi.fn(),
  certificate: vi.fn(),
}));
vi.mock('convex/react', () => ({
  useQuery: () => mocks.application,
  useMutation: (ref: Parameters<typeof getFunctionName>[0]) =>
    ({ 'holm:applyTrade': mocks.apply, 'holm:submitTaxCertificate': mocks.certificate })[
      getFunctionName(ref)
    ] ?? mocks.upload,
}));
import { TradeApplication } from './TradeApplication';
import {
  applicationErrors,
  BLANK_APPLICATION,
  BUSINESS_TYPES,
  matchBusinessTypes,
  type ApplicationValues,
} from './application';
import { APPLY_RETURN_KEY } from '../lib/tradeApplication';
const props = { me: { signedIn: true, verified: false }, onNavigate: vi.fn(), onSignIn: vi.fn() };
const tax = { status: 'not_requested', states: [], note: null };
const details = {
  businessType: 'hotel',
  buyingFor: 'employer',
  contactName: 'Sam Lee',
  city: 'Toronto',
  state: 'Ontario, Canada',
  website: '',
  credential: 'Purchasing manager',
  company: '',
  workEmail: '',
  expectedSpend: '',
  projectTiming: '',
  referralSource: '',
  taxRequested: false,
  hasEvidenceFile: true,
  hasCertificate: false,
};
beforeEach(() => {
  mocks.application = null;
  sessionStorage.clear();
  vi.resetAllMocks();
});
afterEach(() => vi.unstubAllGlobals());
const next = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole('button', { name: 'Continue' }));
async function fillBusiness(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /Interior design/ }));
  await user.selectOptions(screen.getByLabelText('Who are you buying for?'), 'clients');
  await next(user);
  await user.type(screen.getByLabelText('Business name'), 'Fixture Studio');
  await user.type(screen.getByLabelText('Contact name'), 'Ava Fixture');
  await user.type(screen.getByLabelText('City'), 'Austin');
  await user.selectOptions(screen.getByLabelText('State'), 'Texas');
}

it('explains membership before sign-in and keeps verified accounts out of the form', async () => {
  const user = userEvent.setup();
  const view = render(<TradeApplication {...props} me={{ signedIn: false, verified: false }} />);
  expect(screen.getByText(/Membership is free/)).toBeInTheDocument();
  expect(screen.getByText(/Trade prices vary by piece/)).toBeInTheDocument();
  expect(screen.getByText(/Sole proprietors are welcome/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Sign in or create an account' }));
  expect(props.onSignIn).toHaveBeenCalledWith('trade');
  expect(mocks.apply).not.toHaveBeenCalled();
  mocks.application = { status: 'approved', businessName: 'Studio', reviewNote: null, returnTo: 'p/4021', tax, details };
  view.rerender(<TradeApplication {...props} me={{ signedIn: true, verified: true }} />);
  expect(screen.getByText('Your approved trade prices are available.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Continue' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Return to where you left off' }));
  expect(props.onNavigate).toHaveBeenCalledWith('p/4021');
});
it('finds every industry by name, job title or unaccented spelling', async () => {
  const user = userEvent.setup();
  expect(Object.keys(BUSINESS_TYPES)).toHaveLength(13);
  expect(matchBusinessTypes('')).toHaveLength(13);
  expect(matchBusinessTypes('airbnb')).toEqual(['rental']);
  expect(matchBusinessTypes('cafe')).toEqual(['hosp']);
  render(<TradeApplication {...props} />);
  await user.type(screen.getByLabelText('Search business types'), 'airbnb{Enter}');
  expect(screen.getByText('1 match')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /short-term rentals/ })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('heading', { name: /What kind of business/ })).toBeInTheDocument();
  await user.clear(screen.getByLabelText('Search business types'));
  await user.type(screen.getByLabelText('Search business types'), 'zzz');
  expect(screen.getByText(/No match/)).toBeInTheDocument();
  // The choice stays visible when the search hides it.
  expect(screen.getByText(/Selected: Vacation/)).toBeInTheDocument();
});
it('focuses step errors and the next heading without submitting invalid details', async () => {
  const user = userEvent.setup();
  render(<TradeApplication {...props} />);
  await next(user);
  expect(screen.getByRole('alert')).toHaveFocus();
  await user.click(screen.getByRole('link', { name: /^Business type/ }));
  expect(screen.getByRole('group', { name: 'Business type' })).toHaveFocus();
  await user.click(screen.getByRole('button', { name: /Interior design/ }));
  await user.selectOptions(screen.getByLabelText('Who are you buying for?'), 'clients');
  await next(user);
  expect(screen.getByRole('heading', { name: 'Tell us about the business' })).toHaveFocus();
  await next(user);
  expect(screen.getByRole('alert')).toHaveFocus();
  // An EIN is not required.
  expect(screen.queryByRole('link', { name: /^EIN:/ })).not.toBeInTheDocument();
  await user.click(screen.getByRole('link', { name: /^Business name/ }));
  expect(screen.getByLabelText('Business name')).toHaveFocus();
  await user.click(screen.getByLabelText('EIN (optional)'));
  await user.paste('123-45-6789');
  expect(screen.getByLabelText('EIN (optional)')).toHaveValue('');
  expect(screen.getAllByText(/looks like a Social Security number/)[0]).toBeInTheDocument();
  expect(mocks.apply).not.toHaveBeenCalled();
  expect(mocks.upload).not.toHaveBeenCalled();
});
it('preserves a rejected submission, masks the EIN in review and prevents duplicate dispatch', async () => {
  const user = userEvent.setup();
  sessionStorage.setItem(APPLY_RETURN_KEY, 'p/4021');
  let reject!: (error: Error) => void;
  mocks.apply.mockImplementation(
    () =>
      new Promise((_, no) => {
        reject = no;
      })
  );
  render(<TradeApplication {...props} />);
  await fillBusiness(user);
  await user.type(screen.getByLabelText('EIN (optional)'), '123456789');
  expect(screen.getByLabelText('EIN (optional)')).toHaveValue('12-3456789');
  await next(user);
  await next(user);
  expect(screen.getByRole('link', { name: /Evidence link: Add a link or upload/ })).toBeInTheDocument();
  await user.type(screen.getByLabelText('Link to the business'), '@fixturestudio');
  await user.type(screen.getByLabelText('Your connection to the business'), 'Owner');
  await next(user);
  await next(user);
  expect(screen.getByText('••-•••6789')).toBeInTheDocument();
  expect(screen.queryByText(/12-3456789/)).not.toBeInTheDocument();
  const form = screen.getByRole('form', { name: 'Review and submit' });
  await act(async () => {
    fireEvent.submit(form);
    fireEvent.submit(form);
  });
  expect(mocks.apply).toHaveBeenCalledTimes(1);
  expect(mocks.upload).not.toHaveBeenCalled();
  expect(mocks.apply).toHaveBeenCalledWith(
    expect.objectContaining({
      businessType: 'design',
      buyingFor: 'clients',
      businessName: 'Fixture Studio',
      contactName: 'Ava Fixture',
      city: 'Austin',
      state: 'Texas',
      ein: '12-3456789',
      website: '@fixturestudio',
      credential: 'Owner',
      returnTo: 'p/4021',
      taxRequested: false,
    })
  );
  expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
  await act(async () => reject(new Error('Private server detail')));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());
  expect(screen.queryByText('Private server detail')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Back' }));
  await user.click(screen.getByRole('button', { name: 'Back' }));
  expect(screen.getByLabelText('Your connection to the business')).toHaveValue('Owner');
});
it('uploads a document instead of a link and does not send it twice after a failed submission', async () => {
  const user = userEvent.setup();
  const fetched = vi.fn(async () => Response.json({ storageId: 'file-1' }));
  vi.stubGlobal('fetch', fetched);
  mocks.upload.mockResolvedValue('https://upload.example');
  mocks.apply.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('id');
  render(<TradeApplication {...props} />);
  await fillBusiness(user);
  await next(user);
  await user.upload(
    screen.getByLabelText(/Or upload a document/),
    new File(['fixture'], 'license.pdf', { type: 'application/pdf' })
  );
  await user.type(screen.getByLabelText('Your connection to the business'), 'Owner');
  await next(user);
  await next(user);
  await user.click(screen.getByRole('button', { name: 'Submit application' }));
  await screen.findByRole('alert');
  await user.click(screen.getByRole('button', { name: 'Submit application' }));
  expect(await screen.findByText('Application received')).toBeInTheDocument();
  expect(fetched).toHaveBeenCalledTimes(1);
  expect(mocks.apply).toHaveBeenLastCalledWith(
    expect.objectContaining({ evidenceFileId: 'file-1', website: undefined, ein: undefined })
  );
});
it('starts a resubmission from the earlier answers and the document on file', async () => {
  const user = userEvent.setup();
  mocks.application = {
    status: 'needs_info',
    businessName: 'Harbor Inn',
    reviewNote: 'Show your connection',
    returnTo: null,
    tax,
    details,
  };
  render(<TradeApplication {...props} />);
  expect(screen.getByText('Show your connection')).toBeInTheDocument();
  await next(user);
  expect(screen.getByLabelText('Business name')).toHaveValue('Harbor Inn');
  expect(screen.getByLabelText('State, province or territory, and country')).toHaveValue('Ontario, Canada');
  await next(user);
  expect(screen.getByText(/still on file/)).toBeInTheDocument();
  await next(user);
  expect(screen.getByRole('heading', { name: 'Project and tax details (optional)' })).toHaveFocus();
});
it('labels an outstanding tax review and accepts a certificate without a new application', async () => {
  const user = userEvent.setup();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ storageId: 'cert-1' })));
  mocks.upload.mockResolvedValue('https://upload.example');
  mocks.application = {
    status: 'approved',
    businessName: 'Studio',
    reviewNote: null,
    returnTo: null,
    tax: { ...tax, status: 'needs_info', note: 'The signature is missing' },
    details,
  };
  render(<TradeApplication {...props} me={{ signedIn: true, verified: true }} />);
  expect(screen.getByText(/Tax review outstanding/)).toBeInTheDocument();
  expect(screen.getByText('The signature is missing')).toBeInTheDocument();
  await user.upload(
    screen.getByLabelText(/Replace the certificate/),
    new File(['fixture'], 'certificate.pdf', { type: 'application/pdf' })
  );
  await user.click(screen.getByRole('button', { name: 'Send certificate for review' }));
  expect(await screen.findByText(/Certificate received/)).toBeInTheDocument();
  expect(mocks.certificate).toHaveBeenCalledWith({ certificateId: 'cert-1' });
  expect(mocks.apply).not.toHaveBeenCalled();
});
it('sends a business whose access was withdrawn to its trade contact', () => {
  mocks.application = {
    status: 'revoked',
    businessName: 'Studio',
    reviewNote: 'Business closed',
    returnTo: null,
    tax,
    details,
  };
  render(<TradeApplication {...props} />);
  expect(screen.getByText('Business closed')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Monica@louiemae.com' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Continue' })).not.toBeInTheDocument();
});
it('validates typed locations and oversized or unsupported files before upload', () => {
  const values: ApplicationValues = {
    ...BLANK_APPLICATION,
    businessType: 'pm',
    buyingFor: 'employer',
    businessName: 'Fixture',
    contactName: 'Ava',
    city: 'Toronto',
    state: 'Other',
    credential: 'Buyer',
    company: 'Fixture company',
    workEmail: 'invalid@',
    taxRequested: true,
    certificate: new File(['fixture'], 'fixture.pdf', { type: 'application/pdf' }),
    evidenceFile: new File(['fixture'], 'fixture.exe', { type: 'application/x-msdownload' }),
  };
  Object.defineProperty(values.certificate, 'size', { value: 11 * 1024 * 1024 });
  expect(applicationErrors(values)).toEqual({
    region: 'Enter the state, province or territory and the country.',
    workEmail: 'Enter a valid company email.',
    evidenceFile: 'Use a PDF or a photo.',
    certificate: 'Use a file no larger than 10 MB.',
  });
  expect(
    applicationErrors({
      ...values,
      region: 'Ontario, Canada',
      workEmail: 'fixture@example.com',
      evidenceFile: null,
      taxRequested: false,
    })
  ).toEqual({});
});
