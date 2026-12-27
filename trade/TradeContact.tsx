import React, { useId, useMemo, useState } from 'react';
import { useMutation, useQuery } from 'convex/react';
import { api } from '../convex/_generated/api';
import {
  DEFAULT_HOUSE_REP,
  SUPPORT_KIND_LABELS,
  SUPPORT_STATUS_LABELS,
  sanitizeHouseProjectLink,
  type SupportKind,
} from '../lib/holmSupport';
import {
  holmSupportApi,
  type MyContactResult,
  type MySupportRequestItem,
  type SupportSubmitResult,
} from '../lib/holmSupportRefs';

export type TradeContactProps = {
  context?: 'account' | 'sourcing' | 'project' | 'product';
  defaultKind?: SupportKind;
  projectId?: string;
  projectName?: string;
  productId?: string;
  productName?: string;
  orderReference?: string;
  signedIn?: boolean;
  email?: string;
  displayName?: string;
  businessName?: string;
  tradeStatus?: string;
  showHistory?: boolean;
  compact?: boolean;
  onSubmitted?: (result: SupportSubmitResult) => void;
};

function defaultKindForContext(
  context?: TradeContactProps['context'],
  explicit?: SupportKind
): SupportKind {
  if (explicit) return explicit;
  if (context === 'project') return 'project_followup';
  if (context === 'product') return 'specification';
  if (context === 'sourcing') return 'sourcing_followup';
  return 'account_support';
}

function makeDraftKey() {
  return `hs-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function readContact(raw: unknown): MyContactResult {
  if (
    raw &&
    typeof raw === 'object' &&
    typeof (raw as MyContactResult).name === 'string' &&
    typeof (raw as MyContactResult).email === 'string'
  ) {
    const c = raw as MyContactResult;
    return {
      repKey: typeof c.repKey === 'string' ? c.repKey : DEFAULT_HOUSE_REP.repKey,
      name: c.name,
      email: c.email,
      label: typeof c.label === 'string' ? c.label : `Your trade contact · ${c.name}`,
      isDefault: Boolean(c.isDefault),
    };
  }
  return {
    repKey: DEFAULT_HOUSE_REP.repKey,
    name: DEFAULT_HOUSE_REP.name,
    email: DEFAULT_HOUSE_REP.email,
    label: `Your trade contact · ${DEFAULT_HOUSE_REP.name}`,
    isDefault: true,
  };
}

function errorMessage(err: unknown): string {
  if (err && typeof err === 'object') {
    const e = err as { data?: unknown; message?: unknown };
    if (typeof e.data === 'string' && e.data.trim()) return e.data;
    if (e.data && typeof e.data === 'object' && typeof (e.data as { message?: unknown }).message === 'string') {
      return (e.data as { message: string }).message;
    }
    if (typeof e.message === 'string' && e.message.trim()) {
      return e.message.replace(/^.*Uncaught (?:Convex)?Error:\s*/, '').split('\n')[0];
    }
  }
  return 'We could not save your request. Please try again.';
}

const CONTEXT_SUBTITLE: Record<NonNullable<TradeContactProps['context']>, string> = {
  account: 'Get help with your account, trade application, projects or orders.',
  sourcing: 'Sourcing questions, curated alternatives, pack counts and lead times.',
  project: 'Project follow-up, deadlines, delivery questions and curated alternatives.',
  product: 'Specification questions, commercial suitability, fire ratings and project planning.',
};

/**
 * Displays the account's assigned House trade representative ("Your trade contact · Monica")
 * with a tracked support request form. Safe to mount with zero required props on any House screen.
 */
export function TradeContact({
  context,
  defaultKind,
  projectId,
  projectName,
  productId,
  productName,
  orderReference,
  signedIn,
  email,
  displayName,
  businessName,
  showHistory = false,
  compact = false,
  onSubmitted,
}: TradeContactProps = {}) {
  const formId = useId();
  const meFromServer = useQuery(api.holm.me, signedIn === undefined ? {} : 'skip');
  const resolvedSignedIn =
    signedIn !== undefined ? signedIn : Boolean(meFromServer && meFromServer.signedIn);
  const resolvedEmail =
    email ?? (meFromServer && meFromServer.signedIn ? meFromServer.email : '');
  const resolvedDisplayName =
    displayName ?? (meFromServer && meFromServer.signedIn ? meFromServer.displayName : '');
  const resolvedBusinessName =
    businessName ?? (meFromServer && meFromServer.signedIn ? meFromServer.businessName || '' : '');

  const accountSupport = context === 'account';
  const contactQuery = useQuery(holmSupportApi.myContact, accountSupport ? 'skip' : {});
  const contact = useMemo(() => accountSupport ? null : readContact(contactQuery), [accountSupport, contactQuery]);
  const heading = contact?.label ?? 'Account support';
  const historyQuery = useQuery(
    holmSupportApi.mine,
    showHistory && resolvedSignedIn ? {} : 'skip'
  );
  const history: MySupportRequestItem[] = Array.isArray(historyQuery) ? historyQuery : [];
  const submitSupport = useMutation(holmSupportApi.submit);

  const initialKind = defaultKindForContext(context, defaultKind);
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<SupportKind>(initialKind);
  const [subject, setSubject] = useState(
    productName ? `Question about ${productName}` : projectName ? `Follow-up: ${projectName}` : ''
  );
  const [message, setMessage] = useState('');
  const [visitorName, setVisitorName] = useState(resolvedDisplayName || '');
  const [visitorEmail, setVisitorEmail] = useState(resolvedEmail || '');
  const [visitorBusiness, setVisitorBusiness] = useState(resolvedBusinessName || '');
  const [projectField, setProjectField] = useState(projectName || '');
  const [orderField, setOrderField] = useState(orderReference || '');
  const [deadline, setDeadline] = useState('');
  const [draftKey, setDraftKey] = useState(makeDraftKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<SupportSubmitResult | null>(null);

  const resetForm = () => {
    setSaved(null);
    setError('');
    setKind(initialKind);
    setSubject(
      productName ? `Question about ${productName}` : projectName ? `Follow-up: ${projectName}` : ''
    );
    setMessage('');
    setProjectField(projectName || '');
    setOrderField(orderReference || '');
    setDeadline('');
    setDraftKey(makeDraftKey());
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const result = await submitSupport({
        kind,
        subject,
        message,
        ...(resolvedSignedIn
          ? {}
          : {
              name: visitorName || undefined,
              email: visitorEmail || undefined,
              businessName: visitorBusiness || undefined,
            }),
        ...(projectId ? { projectId } : {}),
        ...(projectField.trim() ? { projectName: projectField.trim() } : {}),
        ...(productId ? { productId } : {}),
        ...(productName ? { productName } : {}),
        ...(orderField.trim() ? { orderReference: orderField.trim() } : {}),
        ...(deadline.trim() ? { deadline: deadline.trim() } : {}),
        idempotencyKey: draftKey,
      });
      setSaved(result);
      onSubmitted?.(result);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const subtitle = context
    ? CONTEXT_SUBTITLE[context]
    : 'Specification questions, project follow-up, sourcing and trade account support.';

  return (
    <section
      className="panel"
      aria-label={heading}
      style={{
        display: 'grid',
        gap: compact ? 10 : 12,
        padding: compact ? '14px 16px' : undefined,
      }}
    >
      <div
        className="row"
        style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}
      >
        <div style={{ display: 'grid', gap: 3 }}>
          <strong style={{ fontSize: compact ? 15 : 17, fontWeight: 500 }}>{heading}</strong>
          <span className="help" style={{ margin: 0 }}>
            {subtitle}
          </span>
          {contact && <span className="mono mute" style={{ fontSize: 12 }}>
            {contact.email}
          </span>}
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-ink btn-sm"
            aria-expanded={open}
            onClick={() => {
              setOpen((wasOpen) => !wasOpen);
              setError('');
            }}
          >
            {open ? 'Hide form' : contact ? `Contact ${contact.name}` : 'Contact support'}
          </button>
        </div>
      </div>

      {open && (
        <div style={{ borderTop: '1px solid var(--line)', paddingTop: 12, display: 'grid', gap: 10 }}>
          {saved ? (
            <div role="status" style={{ display: 'grid', gap: 8 }}>
              <p style={{ margin: 0, fontWeight: 500 }}>
                Request saved · Reference <span className="mono">{saved.reference}</span>
              </p>
              <p className="help" style={{ margin: 0 }}>
                {contact
                  ? `Assigned to ${saved.ownerName} (${saved.ownerEmail}). Notification and acknowledgment emails have been queued. Replies go directly to ${saved.ownerName}.`
                  : 'Your confirmation email has been queued. Reply to it to add details.'}
              </p>
              <div className="row" style={{ gap: 8 }}>
                <button type="button" className="btn btn-line btn-sm" onClick={resetForm}>
                  Send another request
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 10 }}>
              <div className="g2f">
                <div>
                  <label className="lbl" htmlFor={`${formId}-kind`}>
                    How can {contact?.name ?? 'we'} help?
                  </label>
                  <select
                    id={`${formId}-kind`}
                    className="field"
                    value={kind}
                    onChange={(e) => {
                      setKind(e.target.value as SupportKind);
                      setError('');
                    }}
                  >
                    {(Object.entries(SUPPORT_KIND_LABELS) as [SupportKind, string][]).map(
                      ([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      )
                    )}
                  </select>
                </div>
                <div>
                  <label className="lbl" htmlFor={`${formId}-subject`}>
                    Subject
                  </label>
                  <input
                    id={`${formId}-subject`}
                    className="field"
                    required
                    minLength={3}
                    maxLength={160}
                    value={subject}
                    onChange={(e) => {
                      setSubject(e.target.value);
                      setError('');
                    }}
                    placeholder={accountSupport ? 'What do you need help with?' : 'Project timeline, finish check or commercial code'}
                  />
                </div>
              </div>

              {!resolvedSignedIn && (
                <div className="g2f">
                  <div>
                    <label className="lbl" htmlFor={`${formId}-name`}>
                      Your name
                    </label>
                    <input
                      id={`${formId}-name`}
                      className="field"
                      value={visitorName}
                      maxLength={150}
                      onChange={(e) => setVisitorName(e.target.value)}
                      placeholder="Full name"
                    />
                  </div>
                  <div>
                    <label className="lbl" htmlFor={`${formId}-email`}>
                      Email address
                    </label>
                    <input
                      id={`${formId}-email`}
                      className="field"
                      type="email"
                      required
                      maxLength={254}
                      value={visitorEmail}
                      onChange={(e) => setVisitorEmail(e.target.value)}
                      placeholder="you@studio.com"
                    />
                  </div>
                </div>
              )}

              {!resolvedSignedIn && (
                <div>
                  <label className="lbl" htmlFor={`${formId}-biz`}>
                    Business or studio (optional)
                  </label>
                  <input
                    id={`${formId}-biz`}
                    className="field"
                    value={visitorBusiness}
                    maxLength={200}
                    onChange={(e) => setVisitorBusiness(e.target.value)}
                    placeholder="Business name"
                  />
                </div>
              )}

              <div className="g2f">
                {kind === 'order_delivery' ? (
                  <div>
                    <label className="lbl" htmlFor={`${formId}-order`}>
                      Order or quote reference
                    </label>
                    <input
                      id={`${formId}-order`}
                      className="field"
                      value={orderField}
                      maxLength={120}
                      onChange={(e) => setOrderField(e.target.value)}
                      placeholder="Order or invoice reference"
                    />
                  </div>
                ) : (
                  <div>
                    <label className="lbl" htmlFor={`${formId}-project`}>
                      Project name (optional)
                    </label>
                    <input
                      id={`${formId}-project`}
                      className="field"
                      value={projectField}
                      maxLength={160}
                      onChange={(e) => setProjectField(e.target.value)}
                      placeholder="Project or room name"
                    />
                  </div>
                )}
                <div>
                  <label className="lbl" htmlFor={`${formId}-deadline`}>
                    Project deadline (optional)
                  </label>
                  <input
                    id={`${formId}-deadline`}
                    className="field"
                    type="date"
                    value={deadline}
                    onChange={(e) => setDeadline(e.target.value)}
                  />
                </div>
              </div>

              <div>
                <label className="lbl" htmlFor={`${formId}-msg`}>
                  Details
                </label>
                <textarea
                  id={`${formId}-msg`}
                  className="field"
                  rows={3}
                  required
                  minLength={5}
                  maxLength={3000}
                  value={message}
                  onChange={(e) => {
                    setMessage(e.target.value);
                    setError('');
                  }}
                  placeholder={accountSupport ? 'Tell us what happened and how we can help.' : 'Share quantities, destination city, venue requirements or questions'}
                />
              </div>

              <p className="help" style={{ margin: 0 }}>
                Your request is saved with a reference before we notify {contact?.name ?? 'the support team'}. Do not
                include tax identifiers, resale certificates or private uploads here.
              </p>

              {error && (
                <p className="help" role="alert" style={{ color: 'var(--bad)', margin: 0 }}>
                  {error}
                </p>
              )}

              <div className="row" style={{ gap: 8 }}>
                <button type="submit" className="btn btn-ink btn-sm" disabled={busy}>
                  {busy ? 'Saving request…' : contact ? `Send to ${contact.name}` : 'Send request'}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {showHistory && resolvedSignedIn && history.length > 0 && (
        <div style={{ borderTop: '1px solid var(--line)', paddingTop: 12, display: 'grid', gap: 8 }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>Your support requests</h3>
          {history.map((item) => (
            <div
              key={item.id}
              style={{
                border: '1px solid var(--line)',
                borderRadius: 12,
                padding: '10px 12px',
                display: 'grid',
                gap: 6,
              }}
            >
              <div
                className="row"
                style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}
              >
                <span>
                  <span className="mono">{item.reference}</span> · <strong>{item.subject}</strong>
                </span>
                <span className="tv-status">{SUPPORT_STATUS_LABELS[item.status]}</span>
              </div>
              <span className="help" style={{ margin: 0 }}>
                {SUPPORT_KIND_LABELS[item.kind]}
                {contact && ` · Assigned to ${item.ownerName} (${item.ownerEmail})`}
                {item.projectName ? ` · ${item.projectName}` : ''}
                {item.orderReference ? ` · Order ${item.orderReference}` : ''}
                {item.deadline ? ` · Deadline ${item.deadline}` : ''}
              </span>
              {item.curatedAlternatives.length > 0 && (
                <div style={{ display: 'grid', gap: 6, marginTop: 4 }}>
                  <span className="mono mute" style={{ fontSize: 11 }}>
                    {contact ? `Curated alternatives from ${item.ownerName}` : 'Curated alternatives'}
                  </span>
                  {item.curatedAlternatives.map((alt, idx) => {
                    const safeHref = sanitizeHouseProjectLink(alt.projectLink);
                    return (
                      <div
                        key={idx}
                        style={{
                          background: 'var(--surface, rgba(0,0,0,0.02))',
                          borderRadius: 8,
                          padding: '8px 10px',
                          display: 'grid',
                          gap: 2,
                        }}
                      >
                        <strong style={{ fontWeight: 500 }}>
                          {alt.title}
                          {alt.sku ? ` (${alt.sku})` : ''}
                        </strong>
                        <small className="mute">
                          {[
                            alt.specifications,
                            alt.packQuantity && `Pack: ${alt.packQuantity}`,
                            alt.availability && `Availability: ${alt.availability}`,
                            alt.leadTime && `Lead time: ${alt.leadTime}`,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </small>
                        {alt.note && <small className="mute">{alt.note}</small>}
                        {safeHref && (
                          <a href={safeHref} className="lnk" style={{ justifySelf: 'start' }}>
                            Open in House of Louie Mae
                          </a>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
