import React, { useId, useRef, useState } from 'react';
import { useMutation } from 'convex/react';
import type { FunctionArgs, FunctionReturnType } from 'convex/server';
import { api } from '../../convex/_generated/api';
import { useRecoverableQuery } from '../../contexts/useRecoverableQuery';
import { BUYING_FOR, evidenceHref, type BuyingFor } from '../../lib/tradeApplication';
import { BUSINESS_TYPES, type BusinessType } from '../application';
import { StaffQueryState } from './StaffQueryState';
import { errText } from './media';
import type { StaffContext } from './types';

type View = NonNullable<FunctionArgs<typeof api.holm.adminApplications>['status']>;
type Decision = FunctionArgs<typeof api.holm.reviewApplication>['decision'];
type TaxDecision = FunctionArgs<typeof api.holm.reviewTaxCertificate>['decision'];
type Row = FunctionReturnType<typeof api.holm.adminApplications>[number];

const VIEWS: [View, string][] = [
  ['pending', 'In review'],
  ['needs_info', 'Needs info'],
  ['approved', 'Approved'],
  ['rejected', 'Not approved'],
  ['revoked', 'Revoked'],
  ['tax_review', 'Tax certificates'],
];
const DECISIONS: Record<Decision, string> = {
  approved: 'Approved',
  needs_info: 'Asked for information',
  rejected: 'Not approved',
  revoked: 'Revoked',
};
const ACTIONS: Record<Row['status'], [Decision, string][]> = {
  pending: [
    ['approved', 'Approve'],
    ['needs_info', 'Ask for more information'],
    ['rejected', "Don't approve"],
  ],
  needs_info: [
    ['approved', 'Approve'],
    ['needs_info', 'Ask again'],
    ['rejected', "Don't approve"],
  ],
  approved: [['revoked', 'Revoke trade access']],
  rejected: [['approved', 'Approve']],
  revoked: [['approved', 'Restore trade access']],
};
const TAX_STATUS: Record<Row['tax']['status'], string> = {
  not_requested: 'Not requested',
  certificate_needed: 'Requested, no file yet',
  in_review: 'Certificate waiting for review',
  needs_info: 'Waiting for an updated certificate',
  declined: 'Certificate declined',
  verified: 'Certificate verified',
  expired: 'Certificate no longer in force',
};
const typeLabel = (type: string) => BUSINESS_TYPES[type as BusinessType]?.l || type;
const purposeLabel = (purpose?: string) => BUYING_FOR[purpose as BuyingFor] || 'Not recorded';

/** Runs one command at a time and reports its outcome. */
function useCommand(toast: StaffContext['toast']) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const run = async (command: () => Promise<unknown>, after?: () => void) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      await command();
      after?.();
      toast('Saved');
    } catch (cause) {
      toast(errText(cause));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return { busy, run };
}

/** Records the certificate's own decision. Trade access never changes here. */
function TaxReview({ row, toast }: { row: Row; toast: StaffContext['toast'] }) {
  const id = useId();
  const review = useMutation(api.holm.reviewTaxCertificate);
  const { busy, run } = useCommand(toast);
  const [states, setStates] = useState('');
  const [until, setUntil] = useState('');
  const [reason, setReason] = useState('');
  const certificateId = row.certificateId;
  if (!certificateId) return null;
  const approved = row.status === 'approved';
  const decide = (decision: TaxDecision) =>
    run(() =>
      review({
        id: row._id,
        certificateId,
        decision,
        reason,
        ...(decision === 'verified'
          ? {
              states: states.split(/[\s,]+/).filter(Boolean),
              // In force through the end of the expiry date.
              validUntil: until ? new Date(`${until}T23:59:59`).getTime() : undefined,
            }
          : {}),
      })
    );
  return (
    <fieldset disabled={busy} style={{ display: 'grid', gap: 10, minWidth: 0 }}>
      <legend>
        <b>Tax certificate review</b>
      </legend>
      <p className="help">
        Separate from trade approval. Until it is verified, tax is calculated normally.
        {!approved && ' A certificate can be verified after the trade account is approved.'}
      </p>
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <label htmlFor={`${id}-states`}>
          Destination states, two letters each
          <input
            id={`${id}-states`}
            className="field"
            placeholder="TX, OK"
            value={states}
            onChange={(event) => setStates(event.target.value)}
          />
        </label>
        <label htmlFor={`${id}-until`}>
          Valid until
          <input
            id={`${id}-until`}
            className="field"
            type="date"
            value={until}
            onChange={(event) => setUntil(event.target.value)}
          />
        </label>
      </div>
      <label htmlFor={`${id}-reason`}>
        What the certificate shows, or what is missing (sent if declined or more is needed)
        <textarea
          id={`${id}-reason`}
          className="field"
          rows={2}
          maxLength={1000}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </label>
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <button
          type="button"
          className="btn btn-ink"
          disabled={!approved || !reason.trim() || !states.trim() || !until}
          onClick={() => decide('verified')}
        >
          Verify certificate
        </button>
        <button
          type="button"
          className="btn btn-line"
          disabled={!reason.trim()}
          onClick={() => decide('needs_info')}
        >
          Ask for an updated certificate
        </button>
        <button
          type="button"
          className="btn btn-line"
          disabled={!reason.trim()}
          onClick={() => decide('declined')}
        >
          Decline certificate
        </button>
      </div>
    </fieldset>
  );
}

function WebLink({ value }: { value?: string }) {
  const href = value && evidenceHref(value);
  if (!href) return <>{value || 'None'}</>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {value}
    </a>
  );
}

function ApplicationCard({
  row,
  note,
  setNote,
  toast,
}: {
  row: Row;
  note: string;
  setNote: (note: string) => void;
  toast: StaffContext['toast'];
}) {
  const review = useMutation(api.holm.reviewApplication);
  const { busy, run } = useCommand(toast);
  const type = BUSINESS_TYPES[row.businessType];
  const actions = row.superseded ? [] : (ACTIONS[row.status] ?? []);
  const facts: [string, React.ReactNode][] = [
    ['Type', typeLabel(row.businessType)],
    ['Buying for', purposeLabel(row.buyingFor)],
    ['Contact', row.contactName || 'Not recorded'],
    ['Location', [row.city, row.state].filter(Boolean).join(', ')],
    ['EIN', row.einLast4 ? `••-•••${row.einLast4}` : 'Not provided'],
    ['Link', <WebLink key="link" value={row.website} />],
    [
      'Document',
      row.evidenceUrl ? (
        <a key="file" href={row.evidenceUrl} target="_blank" rel="noopener noreferrer">
          View document
        </a>
      ) : (
        'None'
      ),
    ],
    // Older applications gave a license or credential here.
    [row.buyingFor ? 'Connection' : 'Credential', row.credential || 'None'],
    ...(row.company || row.workEmail
      ? [
          [
            'Client or company',
            [row.company, row.workEmail].filter(Boolean).join(' · '),
          ] as [string, string],
        ]
      : []),
    ...(row.expectedSpend ? [['Expected spend', row.expectedSpend] as [string, string]] : []),
    ...(row.projectTiming ? [['Timing', row.projectTiming] as [string, string]] : []),
    ...(row.referralSource ? [['Heard about us', row.referralSource] as [string, string]] : []),
    [
      'Account email',
      `${row.email}${row.emailVerified ? ' (verified)' : ' (not verified, confirm by email)'}`,
    ],
    [
      'Tax',
      <React.Fragment key="tax">
        {TAX_STATUS[row.tax?.status] ?? 'Not requested'}
        {row.tax?.states.length ? ` for ${row.tax.states.join(', ')}` : ''}
        {row.certificateUrl && (
          <>
            {' · '}
            <a href={row.certificateUrl} target="_blank" rel="noopener noreferrer">
              View certificate
            </a>
          </>
        )}
      </React.Fragment>,
    ],
  ];
  return (
    <div className="panel" style={{ display: 'grid', gap: 10 }}>
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <h3>{row.businessName}</h3>
        <span className="mono mute">{new Date(row.submittedAt).toLocaleString()}</span>
      </div>
      <dl
        className="specs"
        style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))' }}
      >
        {facts.map(([label, value]) => (
          <div key={label} style={{ overflowWrap: 'anywhere' }}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {type && <p className="help">Example evidence: {type.evidence}.</p>}
      {row.businessType === 'retail' && (
        <p className="help">Check supplier resale rights separately before approving resale.</p>
      )}
      {row.decisions?.length ? (
        <details>
          <summary>Decision history</summary>
          <ul>
            {row.decisions.map((d) => (
              <li key={`${d.at}-${d.decision}`}>
                {DECISIONS[d.decision]} · {new Date(d.at).toLocaleString()} · {d.reviewerEmail}
                {d.reason && ` · ${d.reason}`}
              </li>
            ))}
          </ul>
        </details>
      ) : (
        row.reviewNote && <p className="help">{row.reviewNote}</p>
      )}
      {row.superseded && (
        <p className="note">
          This business has a newer application, which controls its access. This one is kept as
          history.
        </p>
      )}
      {actions.length > 0 && (
        <>
          <textarea
            className="field"
            rows={2}
            maxLength={1000}
            aria-label="Reason for this decision"
            placeholder={
              row.status === 'approved'
                ? 'Reason for revoking (sent to the business)'
                : 'Reason: what you checked, or a note to the applicant (sent unless approved)'
            }
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
          <div className="row" style={{ flexWrap: 'wrap' }}>
            {actions.map(([decision, label]) => (
              <button
                key={decision}
                className={`btn ${decision === 'approved' ? 'btn-ink' : 'btn-line'}`}
                disabled={busy || !note.trim()}
                onClick={() =>
                  run(
                    () => review({ id: row._id, decision, note: note.trim() }),
                    () => setNote('')
                  )
                }
              >
                {label}
              </button>
            ))}
          </div>
        </>
      )}
      {!row.superseded && row.tax?.status === 'in_review' && (
        <TaxReview key={row.certificateId} row={row} toast={toast} />
      )}
    </div>
  );
}

/** Subscribes only while open. */
function ApplicantSummary() {
  const query = useRecoverableQuery(api.holm.adminApplicationSummary, {});
  const summary = query.data;
  if (!summary) return <StaffQueryState query={query} />;
  return (
    <>
      <p className="help">
        {summary.accounts} accounts, counting each one&apos;s newest application
        {summary.partial && ' among the latest 1,000'}.
      </p>
      <table className="t">
        <thead>
          <tr>
            <th>Business type</th>
            <th className="r">Applicants</th>
            <th className="r">Approved</th>
          </tr>
        </thead>
        <tbody>
          {Object.entries(summary.byType)
            .sort((a, b) => b[1].total - a[1].total)
            .map(([type, count]) => (
              <tr key={type}>
                <td>{typeLabel(type)}</td>
                <td className="r num">{count.total}</td>
                <td className="r num">{count.approved}</td>
              </tr>
            ))}
        </tbody>
      </table>
      <p className="help">
        Buying for:{' '}
        {Object.entries(summary.byPurpose)
          .map(([purpose, count]) => `${purposeLabel(purpose)} ${count}`)
          .join(' · ')}
      </p>
    </>
  );
}

export function TradeApplicationsAdmin({ ctx }: { ctx: StaffContext }) {
  const [view, setView] = useState<View>('pending');
  const [summary, setSummary] = useState(false);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const query = useRecoverableQuery(
    api.holm.adminApplications,
    ctx.me.admin ? { status: view } : 'skip'
  );
  const rows = query.data;
  if (!ctx.me.admin) return null;
  return (
    <div>
      <div className="ph-head">
        <div className="seg" role="group" aria-label="Application status">
          {VIEWS.map(([key, label]) => (
            <button
              key={key}
              className={view === key ? 'on' : ''}
              aria-pressed={view === key}
              onClick={() => setView(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <button className="btn btn-line" aria-expanded={summary} onClick={() => setSummary(!summary)}>
          Applicants by industry
        </button>
      </div>
      {summary && (
        <div className="panel" style={{ marginBottom: 14 }}>
          <ApplicantSummary />
        </div>
      )}
      {rows === undefined ? (
        <StaffQueryState query={query} />
      ) : !rows.length ? (
        <div className="empty">
          <h3>Nothing here</h3>
          <p>
            {view === 'tax_review'
              ? 'No approved accounts have a certificate waiting for review.'
              : 'No applications with this status.'}
          </p>
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 14 }}>
          {rows.map((row) => (
            <ApplicationCard
              key={row._id}
              row={row}
              note={notes[row._id] || ''}
              setNote={(note) => setNotes((current) => ({ ...current, [row._id]: note }))}
              toast={ctx.toast}
            />
          ))}
        </div>
      )}
    </div>
  );
}
