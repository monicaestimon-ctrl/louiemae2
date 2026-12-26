import React, { useEffect, useId, useRef, useState } from 'react';
import { useMutation, useQuery } from 'convex/react';
import type { FunctionReturnType } from 'convex/server';
import { api } from '../convex/_generated/api';
import type { Id } from '../convex/_generated/dataModel';
import { CommerceError, customerMessage } from '../lib/errors';
import {
  APPLY_RETURN_KEY,
  BUYING_FOR,
  EXPECTED_SPEND,
  OTHER_LOCATION,
  PROJECT_TIMING,
  US_JURISDICTIONS,
  looksLikeSsn,
  tradeReturnRoute,
  type BuyingFor,
} from '../lib/tradeApplication';
import { DEFAULT_HOUSE_REP } from '../lib/holmSupport';
import { useFormValidation } from '../components/forms/useFormValidation';
import { ValidationSummary } from '../components/forms/ValidationSummary';
import {
  applicationErrors,
  applicationLocation,
  BLANK_APPLICATION,
  BUSINESS_TYPES,
  fileProblem,
  matchBusinessTypes,
  type ApplicationField,
  type ApplicationValues,
} from './application';
import '../components/delivery/forms.css';

type Props = {
  me: { signedIn: boolean; verified: boolean };
  onNavigate: (route: string) => void;
  onSignIn: (route: string) => void;
};
type Application = NonNullable<FunctionReturnType<typeof api.holm.myApplication>>;

const STEPS = ['Your business', 'Business details', 'Verification', 'Optional details', 'Review'];
const HEADINGS = [
  'What kind of business are you buying for?',
  'Tell us about the business',
  'One way to verify the business',
  'Project and tax details (optional)',
  'Review and submit',
];
const LABELS: Partial<Record<ApplicationField, string>> = {
  businessType: 'Business type',
  buyingFor: 'Who you are buying for',
  businessName: 'Business name',
  contactName: 'Contact name',
  city: 'City',
  state: 'State',
  region: 'Location',
  ein: 'EIN',
  website: 'Evidence link',
  evidenceFile: 'Evidence document',
  credential: 'Your connection to the business',
  company: 'Client or company',
  workEmail: 'Company email',
  expectedSpend: 'Expected spend',
  projectTiming: 'Project timing',
  referralSource: 'How you heard about us',
  certificate: 'Certificate',
};
const TAX_STATUS: Record<Application['tax']['status'], string> = {
  not_requested: 'No tax certificate on file. Applicable sales tax is charged at checkout.',
  certificate_needed:
    'Tax review outstanding: add your certificate. Applicable sales tax is charged until it is reviewed.',
  in_review:
    'Tax review outstanding: we are checking your certificate. Applicable sales tax is charged until it is reviewed.',
  needs_info:
    'Tax review outstanding: we need more information. Applicable sales tax is charged until it is reviewed.',
  declined: 'Your certificate was not accepted. Applicable sales tax is charged at checkout.',
  verified: 'Your certificate is on file. Checkout applies it to eligible trade orders.',
  expired: 'Your certificate is no longer in force. Applicable sales tax is charged at checkout.',
};
const FILE_TYPES = 'image/*,.pdf';
const eligible = Object.values(BUSINESS_TYPES).map((type) => type.l);

/** Uploads a private document and remembers it, so a retry never sends the same file twice. */
function useTradeUpload() {
  const uploadUrl = useMutation(api.holm.uploadUrl);
  const sent = useRef(new Map<File, Id<'_storage'>>());
  return async (file: File) => {
    const known = sent.current.get(file);
    if (known) return known;
    const failed = () =>
      new CommerceError(
        'TEMPORARILY_UNAVAILABLE',
        undefined,
        `${file.name} did not upload. Please try again.`
      );
    const response = await fetch(await uploadUrl({}), {
      method: 'POST',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
    });
    if (!response.ok) throw failed();
    const result: unknown = await response.json();
    if (
      !result ||
      typeof result !== 'object' ||
      !('storageId' in result) ||
      typeof result.storageId !== 'string'
    )
      throw failed();
    const id = result.storageId as Id<'_storage'>;
    sent.current.set(file, id);
    return id;
  };
}

/** The route this buyer applied from, kept for this visit by the page that sent them here. */
function storedReturnRoute() {
  try {
    return tradeReturnRoute(sessionStorage.getItem(APPLY_RETURN_KEY));
  } catch {
    return undefined; // Applying must work with storage disabled.
  }
}

const Contact = () => (
  <p className="help">
    Questions? Contact {DEFAULT_HOUSE_REP.name} at{' '}
    <a href={`mailto:${DEFAULT_HOUSE_REP.email}`}>{DEFAULT_HOUSE_REP.email}</a>.
  </p>
);

/** Certificate review is separate from trade access, so it can be added at any time. */
function TaxStatus({ tax }: { tax: Application['tax'] }) {
  const submit = useMutation(api.holm.submitTaxCertificate);
  const upload = useTradeUpload();
  const id = useId();
  const pending = useRef(false);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const send = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending.current) return;
    const problem = file ? fileProblem(file) : 'Choose your certificate file.';
    setMessage('');
    setError(problem ?? '');
    if (!file || problem) return;
    pending.current = true;
    setBusy(true);
    try {
      await submit({ certificateId: await upload(file) });
      setMessage('Certificate received. We will email you when it has been reviewed.');
    } catch (cause) {
      setError(customerMessage(cause));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return (
    <section aria-labelledby={`${id}-tax`}>
      <h3 id={`${id}-tax`}>Tax certificate</h3>
      <p>{TAX_STATUS[tax.status]}</p>
      {tax.states.length > 0 && <p>Certificate on file for: {tax.states.join(', ')}.</p>}
      {tax.note && <p className="note">{tax.note}</p>}
      <form className="delivery-ui" noValidate onSubmit={send} aria-busy={busy}>
        <label className="lbl" htmlFor={`${id}-file`}>
          {tax.status === 'not_requested' || tax.status === 'certificate_needed'
            ? 'Add a resale or exemption certificate'
            : 'Replace the certificate'}{' '}
          (PDF or photo, up to 10 MB)
        </label>
        <input
          id={`${id}-file`}
          type="file"
          accept={FILE_TYPES}
          disabled={busy}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(event) => {
            setFile(event.target.files?.[0] ?? null);
            setError('');
          }}
        />
        {error && (
          <p id={`${id}-error`} className="delivery-error" role="alert">
            {error}
          </p>
        )}
        <p role="status">{message}</p>
        <button className="btn btn-line" disabled={busy}>
          {busy ? 'Sending…' : 'Send certificate for review'}
        </button>
      </form>
    </section>
  );
}

/** Accessible step-based application. Validation precedes uploads; eligibility and approval stay server-owned. */
export function TradeApplication({ me, onNavigate, onSignIn }: Props) {
  const application = useQuery(api.holm.myApplication, me.signedIn ? {} : 'skip');
  const apply = useMutation(api.holm.applyTrade);
  const upload = useTradeUpload();
  const [values, setValues] = useState<ApplicationValues>(BLANK_APPLICATION);
  const [search, setSearch] = useState('');
  const [step, setStep] = useState(0);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const filled = useRef(false);
  const id = useId();
  const heading = useRef<React.ComponentRef<'h2'>>(null);
  const lastStep = useRef(step);
  const feedback = useFormValidation<ApplicationField>();
  const details = values.businessType ? BUSINESS_TYPES[values.businessType] : null;
  const previous = application?.details;
  const evidenceOnFile = Boolean(previous?.hasEvidenceFile);
  const certificateOnFile = Boolean(previous?.hasCertificate);
  useEffect(() => {
    if (lastStep.current !== step) {
      heading.current?.focus();
      lastStep.current = step;
    }
  }, [step]);
  // Start a resubmission from the earlier answers, once, without overwriting later edits.
  useEffect(() => {
    if (!application || filled.current) return;
    filled.current = true;
    if (application.status !== 'needs_info' && application.status !== 'rejected') return;
    const saved = application.details;
    const listed = !saved.state || US_JURISDICTIONS.includes(saved.state);
    setValues({
      ...BLANK_APPLICATION,
      ...saved,
      buyingFor: saved.buyingFor ?? '',
      businessName: application.businessName,
      state: listed ? saved.state : OTHER_LOCATION,
      region: listed || saved.state === OTHER_LOCATION ? '' : saved.state,
    });
  }, [application]);

  const fieldId = (field: ApplicationField) => `${id}-${field}`;
  const change = <K extends keyof ApplicationValues>(field: K, value: ApplicationValues[K]) => {
    setValues((current) => ({ ...current, [field]: value }));
    feedback.clear(field);
    feedback.clear('_form');
  };
  const fieldProps = (field: ApplicationField, help = false) => ({
    id: fieldId(field),
    'aria-invalid': Boolean(feedback.errors[field]),
    'aria-describedby':
      [
        help && `${fieldId(field)}-help`,
        feedback.errors[field] && `${fieldId(field)}-error`,
      ]
        .filter(Boolean)
        .join(' ') || undefined,
  });
  const error = (field: ApplicationField) =>
    feedback.errors[field] && (
      <p id={`${fieldId(field)}-error`} className="delivery-error">
        {feedback.errors[field]}
      </p>
    );
  type TextField =
    | 'businessName'
    | 'contactName'
    | 'city'
    | 'region'
    | 'website'
    | 'company'
    | 'workEmail'
    | 'referralSource';
  const text = (
    field: TextField,
    label: string,
    options: React.InputHTMLAttributes<React.ComponentRef<'input'>> & { help?: string } = {}
  ) => {
    const { help, ...input } = options;
    return (
      <div>
        <label className="lbl" htmlFor={fieldId(field)}>
          {label}
        </label>
        <input
          className="field"
          maxLength={200}
          {...input}
          {...fieldProps(field, Boolean(help))}
          value={values[field]}
          onChange={(event) => change(field, event.target.value)}
        />
        {error(field)}
        {help && (
          <p id={`${fieldId(field)}-help`} className="help">
            {help}
          </p>
        )}
      </div>
    );
  };
  const select = (
    field: 'buyingFor' | 'state' | 'expectedSpend' | 'projectTiming',
    label: string,
    options: [string, string][],
    placeholder: string,
    props: React.SelectHTMLAttributes<React.ComponentRef<'select'>> = {}
  ) => (
    <div>
      <label className="lbl" htmlFor={fieldId(field)}>
        {label}
      </label>
      <select
        className="field"
        {...props}
        {...fieldProps(field)}
        value={values[field]}
        onChange={(event) => change(field, event.target.value as BuyingFor)}
      >
        <option value="">{placeholder}</option>
        {options.map(([value, name]) => (
          <option key={value} value={value}>
            {name}
          </option>
        ))}
      </select>
      {error(field)}
    </div>
  );
  const fileInput = (field: 'evidenceFile' | 'certificate', label: string, onFile: boolean) => (
    <div>
      <label className="lbl" htmlFor={fieldId(field)}>
        {label}
      </label>
      <input
        {...fieldProps(field)}
        type="file"
        accept={FILE_TYPES}
        onChange={(event) => {
          const file = event.target.files?.[0] ?? null;
          const problem = file && fileProblem(file);
          if (problem) {
            event.target.value = '';
            change(field, null);
            feedback.report({ [field]: problem });
          } else {
            change(field, file);
            if (field === 'evidenceFile') feedback.clear('website');
          }
        }}
      />
      {values[field] ? (
        <p className="help">Attached: {values[field].name}</p>
      ) : (
        onFile && <p className="help">The document you sent before is still on file.</p>
      )}
      {error(field)}
    </div>
  );

  /** Guard duplicate dispatch and preserve the draft if upload or application submission fails. */
  const submit = async () => {
    if (pending.current || !values.businessType || !values.buyingFor) return;
    pending.current = true;
    setBusy(true);
    feedback.reset();
    try {
      const evidenceFileId = values.evidenceFile ? await upload(values.evidenceFile) : undefined;
      const certificateId =
        values.taxRequested && values.certificate ? await upload(values.certificate) : undefined;
      await apply({
        businessType: values.businessType,
        buyingFor: values.buyingFor,
        businessName: values.businessName,
        contactName: values.contactName,
        city: values.city,
        state: applicationLocation(values),
        ein: values.ein || undefined,
        website: values.website || undefined,
        credential: values.credential,
        evidenceFileId,
        company: values.company || undefined,
        workEmail: values.workEmail || undefined,
        expectedSpend: values.expectedSpend || undefined,
        projectTiming: values.projectTiming || undefined,
        referralSource: values.referralSource || undefined,
        returnTo: storedReturnRoute(),
        taxRequested: values.taxRequested,
        certificateId,
      });
      setDone(true);
    } catch (cause) {
      feedback.report({ _form: customerMessage(cause) });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  /** Link validation to the active step and revalidate the complete draft before any external command. */
  const advance = (event: React.FormEvent) => {
    event.preventDefault();
    if (pending.current) return;
    const errors = applicationErrors(values, step === 4 ? undefined : step, evidenceOnFile);
    if (Object.keys(errors).length) {
      feedback.report(errors);
      return;
    }
    feedback.reset();
    if (step < 4) setStep(step + 1);
    else void submit();
  };
  const showSteps = me.signedIn && !me.verified && application?.status !== 'pending' && !done;
  const intro = (
    <div>
      <h1 style={{ fontSize: 'clamp(44px,5.6vw,76px)' }}>
        Trade pricing for <em style={{ color: 'var(--cognac)' }}>businesses that build rooms.</em>
      </h1>
      <p className="mute" style={{ marginTop: 18, maxWidth: '46ch', fontSize: 16 }}>
        Membership is free, with no minimum spend. Tell us about the business and share one way to
        verify it.
      </p>
      {showSteps && (
        <ol className="steps" aria-label="Application progress">
          {STEPS.map((label, index) => (
            <li
              key={label}
              aria-current={index === step ? 'step' : undefined}
              className={`stepi${index === step ? ' on' : ''}${index < step ? ' done' : ''}`}
            >
              <i aria-hidden="true">{index + 1}</i>
              {label}
            </li>
          ))}
        </ol>
      )}
      <div className="note" style={{ marginTop: 20 }}>
        <span>
          Trade approval and tax exemption are reviewed separately. Applicable sales tax is charged
          until a valid resale or exemption certificate has been reviewed.
        </span>
      </div>
    </div>
  );
  const frame = (content: React.ReactNode) => (
    <main className="wrap">
      <div className="apply">
        {intro}
        {content}
      </div>
    </main>
  );
  if (!me.signedIn)
    return frame(
      <div className="formcard">
        <h2>How trade membership works</h2>
        <dl className="specs" style={{ gridTemplateColumns: '1fr' }}>
          <div>
            <dt>Who can apply</dt>
            <dd>{eligible.join('; ')}. Sole proprietors are welcome.</dd>
          </div>
          <div>
            <dt>Pricing</dt>
            <dd>
              Trade prices vary by piece and are shown on eligible pieces once you are approved.
            </dd>
          </div>
          <div>
            <dt>Project tools</dt>
            <dd>Saved projects, client proposals, specifications and a digital trade pass.</dd>
          </div>
          <div>
            <dt>Sourcing</dt>
            <dd>
              Ask {DEFAULT_HOUSE_REP.name}, your trade contact, for help finding pieces for a project.
            </dd>
          </div>
          <div>
            <dt>Review</dt>
            <dd>
              Create an account, apply, and we check the business. We email you with a decision or a
              request for more information.
            </dd>
          </div>
        </dl>
        <button className="btn btn-ink btn-lg" onClick={() => onSignIn('trade')}>
          Sign in or create an account
        </button>
        <Contact />
      </div>
    );
  if (application === undefined)
    return frame(
      <div className="formcard" role="status">
        Loading your application…
      </div>
    );
  if (application?.status === 'revoked' && !me.verified)
    return frame(
      <div className="formcard">
        <h2>Trade access has ended</h2>
        {application.reviewNote && <p className="note">{application.reviewNote}</p>}
        <p>Your past receipts stay in your account. Contact us if anything has changed.</p>
        <Contact />
      </div>
    );
  if (me.verified || application?.status === 'pending' || done) {
    const back = me.verified && tradeReturnRoute(application?.returnTo);
    return frame(
      <div className="formcard">
        <div role="status">
          <h2>{me.verified ? 'You are verified' : 'Application received'}</h2>
          <p>
            {me.verified
              ? 'Your approved trade prices are available.'
              : `We're checking ${application?.businessName || values.businessName}. We'll email you with a decision or a request for more information.`}
          </p>
        </div>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          {back && (
            <button className="btn btn-ink" onClick={() => onNavigate(back)}>
              Return to where you left off
            </button>
          )}
          <button
            className={`btn ${back ? 'btn-line' : 'btn-ink'}`}
            onClick={() => onNavigate('home')}
          >
            {me.verified ? 'Shop at trade' : 'Browse while you wait'}
          </button>
          {me.verified && (
            <>
              <button className="btn btn-line" onClick={() => onNavigate('hub')}>
                Trade pass and projects
              </button>
              <button className="btn btn-line" onClick={() => onNavigate('sourcing')}>
                Request sourcing
              </button>
            </>
          )}
        </div>
        {application && (me.verified || application.status === 'pending') && (
          <TaxStatus tax={application.tax} />
        )}
        <Contact />
      </div>
    );
  }
  const matches = matchBusinessTypes(search);
  return frame(
    <form
      className="formcard delivery-ui"
      noValidate
      onSubmit={advance}
      aria-labelledby={`${id}-heading`}
      aria-busy={busy}
    >
      <span className="mono mute">Step {step + 1} of 5</span>
      {(application?.status === 'needs_info' || application?.status === 'rejected') &&
        step === 0 && (
          <p className="note">
            {application.reviewNote ||
              (application.status === 'needs_info'
                ? 'We need a little more information. Update your details and submit again.'
                : 'Your last application was not approved. Update your details if something has changed.')}
          </p>
        )}
      <h2 id={`${id}-heading`} ref={heading} tabIndex={-1} style={{ fontSize: 36 }}>
        {HEADINGS[step]}
      </h2>
      <ValidationSummary
        summaryRef={feedback.summaryRef}
        entries={Object.entries(feedback.errors).map(([field, message]) => ({
          message,
          label: LABELS[field as ApplicationField],
          fieldId: field === '_form' ? undefined : fieldId(field as ApplicationField),
        }))}
      />
      <fieldset disabled={busy} style={{ border: 0, padding: 0, minWidth: 0 }}>
        <legend className="sr">
          Step {step + 1}: {STEPS[step]}
        </legend>
        {step === 0 && (
          <>
            <div>
              <label className="lbl" htmlFor={`${id}-search`}>
                Search business types
              </label>
              <input
                className="field"
                id={`${id}-search`}
                type="search"
                autoComplete="off"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                // Enter picks from the list rather than moving to the next step.
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return;
                  event.preventDefault();
                  if (matches.length === 1) change('businessType', matches[0]);
                }}
                placeholder="Hotel, designer, property manager…"
              />
              <p className="help" role="status">
                {search.trim()
                  ? matches.length
                    ? `${matches.length} ${matches.length === 1 ? 'match' : 'matches'}`
                    : 'No match. Clear the search and choose Other professional business.'
                  : ''}
              </p>
            </div>
            <div
              className="types"
              role="group"
              aria-label="Business type"
              {...fieldProps('businessType')}
              tabIndex={-1}
            >
              {matches.map((type) => (
                <button
                  key={type}
                  type="button"
                  className={`typec${values.businessType === type ? ' on' : ''}`}
                  aria-pressed={values.businessType === type}
                  onClick={() => change('businessType', type)}
                >
                  <b>{BUSINESS_TYPES[type].l}</b>
                </button>
              ))}
            </div>
            {details && <p className="help">Selected: {details.l}</p>}
            {error('businessType')}
            {select(
              'buyingFor',
              'Who are you buying for?',
              Object.entries(BUYING_FOR),
              'Choose one',
              { required: true }
            )}
          </>
        )}
        {step === 1 && (
          <>
            {text('businessName', 'Business name', {
              autoComplete: 'organization',
              required: true,
              help: 'Sole proprietors can use the name they do business under.',
            })}
            {text('contactName', 'Contact name', {
              autoComplete: 'name',
              required: true,
              maxLength: 120,
            })}
            <div className="g2f">
              {text('city', 'City', {
                autoComplete: 'address-level2',
                required: true,
                maxLength: 100,
              })}
              {select(
                'state',
                'State',
                [
                  ...US_JURISDICTIONS.map((state): [string, string] => [state, state]),
                  [OTHER_LOCATION, 'Another location'],
                ],
                'Choose a state',
                { autoComplete: 'address-level1', required: true }
              )}
            </div>
            {values.state === OTHER_LOCATION &&
              text('region', 'State, province or territory, and country', {
                required: true,
                maxLength: 100,
                help: 'You can apply from anywhere. Delivery to every location is not guaranteed.',
              })}
            <div>
              <label className="lbl" htmlFor={fieldId('ein')}>
                EIN (optional)
              </label>
              <input
                className="field num"
                {...fieldProps('ein', true)}
                inputMode="numeric"
                autoComplete="off"
                value={values.ein}
                onChange={(event) => {
                  if (looksLikeSsn(event.target.value)) {
                    change('ein', '');
                    feedback.report({
                      ein: 'That looks like a Social Security number. Leave this blank.',
                    });
                    return;
                  }
                  const digits = event.target.value.replace(/\D/g, '').slice(0, 9);
                  change(
                    'ein',
                    digits.length > 2 ? `${digits.slice(0, 2)}-${digits.slice(2)}` : digits
                  );
                }}
              />
              {error('ein')}
              <p id={`${fieldId('ein')}-help`} className="help">
                No EIN? Leave this blank and verify the business in the next step. Never enter a
                Social Security number. We keep only the last four digits of an EIN.
              </p>
            </div>
          </>
        )}
        {step === 2 && details && (
          <>
            <p className="note">
              <span>
                Share a link or a document, whichever is easier. For example: {details.evidence}. We
                ask for more only if something is unclear.
              </span>
            </p>
            {text('website', 'Link to the business', {
              maxLength: 300,
              placeholder: 'yourbusiness.com or a listing',
              help: 'A website, directory profile, listing or business social page.',
            })}
            {fileInput(
              'evidenceFile',
              'Or upload a document (PDF or photo, up to 10 MB)',
              evidenceOnFile
            )}
            <div>
              <label className="lbl" htmlFor={fieldId('credential')}>
                Your connection to the business
              </label>
              <textarea
                className="field"
                {...fieldProps('credential')}
                rows={2}
                required
                maxLength={500}
                placeholder={
                  values.businessType === 'other'
                    ? 'What the business does, your role and the project'
                    : 'For example: owner, purchasing manager, lead designer'
                }
                value={values.credential}
                onChange={(event) => change('credential', event.target.value)}
              />
              {error('credential')}
            </div>
            {(values.businessType === 'pm' ||
              values.buyingFor === 'clients' ||
              values.buyingFor === 'employer') && (
              <>
                {text(
                  'company',
                  values.businessType === 'pm'
                    ? 'Client or company, and project'
                    : 'Client or company (optional)',
                  { required: values.businessType === 'pm' }
                )}
                {text('workEmail', 'Company email (optional)', {
                  type: 'email',
                  autoComplete: 'email',
                  maxLength: 254,
                })}
              </>
            )}
          </>
        )}
        {step === 3 && (
          <>
            <p className="mute">Everything here is optional.</p>
            <div className="g2f">
              {select(
                'expectedSpend',
                'Expected spend',
                EXPECTED_SPEND.map((option) => [option, option]),
                'Prefer not to say'
              )}
              {select(
                'projectTiming',
                'Project timing',
                PROJECT_TIMING.map((option) => [option, option]),
                'Prefer not to say'
              )}
            </div>
            {text('referralSource', 'How did you hear about us?')}
            <label className="delivery-check">
              <input
                type="checkbox"
                checked={values.taxRequested}
                onChange={(event) => change('taxRequested', event.target.checked)}
              />
              <span>I have a resale or exemption certificate to review</span>
            </label>
            {values.taxRequested &&
              fileInput(
                'certificate',
                'Certificate (PDF or photo, up to 10 MB)',
                certificateOnFile
              )}
            <p className="help">
              We review certificates separately, and this does not affect your trade approval. You
              can add one later.
            </p>
          </>
        )}
        {step === 4 && (
          <>
            <dl className="specs" style={{ gridTemplateColumns: '1fr 1fr' }}>
              {[
                ['Business type', details?.l],
                ['Buying for', values.buyingFor && BUYING_FOR[values.buyingFor]],
                ['Business name', values.businessName],
                ['Contact', values.contactName],
                ['Location', `${values.city}, ${applicationLocation(values)}`],
                ['EIN', values.ein ? `••-•••${values.ein.slice(-4)}` : 'Not provided'],
                ['Link', values.website || 'None'],
                [
                  'Document',
                  values.evidenceFile
                    ? values.evidenceFile.name
                    : evidenceOnFile
                      ? 'On file'
                      : 'None',
                ],
                ['Your connection', values.credential],
                ...(values.company ? [['Client or company', values.company]] : []),
                ...(values.workEmail ? [['Company email', values.workEmail]] : []),
                ...(values.expectedSpend ? [['Expected spend', values.expectedSpend]] : []),
                ...(values.projectTiming ? [['Project timing', values.projectTiming]] : []),
                [
                  'Tax certificate',
                  !values.taxRequested
                    ? 'Not requested'
                    : values.certificate
                      ? 'Attached, reviewed separately'
                      : certificateOnFile
                        ? 'On file, reviewed separately'
                        : 'Still needed, can be added later',
                ],
              ].map(([label, value]) => (
                <div key={label} style={{ overflowWrap: 'anywhere' }}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            <p className="help">
              By submitting you agree to the trade terms and confirm you are authorized to buy for
              this business.
            </p>
          </>
        )}
      </fieldset>
      <div className="row" style={{ justifyContent: 'space-between', marginTop: 6 }}>
        {step > 0 ? (
          <button
            type="button"
            className="btn btn-line"
            disabled={busy}
            onClick={() => {
              feedback.reset();
              setStep(step - 1);
            }}
          >
            Back
          </button>
        ) : (
          <span />
        )}
        <button className="btn btn-ink btn-lg" disabled={busy}>
          {busy ? 'Submitting…' : step === 4 ? 'Submit application' : 'Continue'}
        </button>
      </div>
    </form>
  );
}
