import React, { useState } from 'react';
import { useMutation } from 'convex/react';
import { useRecoverableQuery } from '../../contexts/useRecoverableQuery';
import { StaffQueryState } from './StaffQueryState';
import type { StaffContext } from './types';
import { errText } from './media';
import {
  EMAIL_DELIVERY_STATUS_LABELS,
  SUPPORT_KIND_LABELS,
  SUPPORT_PRIORITY_LABELS,
  SUPPORT_STATUS_LABELS,
  type CuratedAlternative,
  type EmailDeliveryStatus,
  type SupportStatus,
} from '../../lib/holmSupport';
import {
  holmSupportApi,
  type AdminSupportQueueItem,
} from '../../lib/holmSupportRefs';

type SubView = 'inbox' | 'deliveries' | 'reps';
type DeliveryFilter = 'needs_attention' | 'all' | EmailDeliveryStatus;

type RequestDraft = {
  status: SupportStatus;
  ownerKey: string;
  staffNote: string;
  followUpMessage: string;
  curatedAlternatives: CuratedAlternative[];
};

function blankAlternative(): CuratedAlternative {
  return {
    title: '',
    sku: '',
    specifications: '',
    packQuantity: '',
    availability: '',
    leadTime: '',
    projectLink: '',
    note: '',
  };
}

function SupportInboxPanel({ ctx }: { ctx: StaffContext }) {
  const [statusFilter, setStatusFilter] = useState<SupportStatus | 'all'>('open');
  const queueQuery = useRecoverableQuery(holmSupportApi.adminQueue, { status: statusFilter });
  const repsQuery = useRecoverableQuery(holmSupportApi.adminListRepresentatives, {});
  const respond = useMutation(holmSupportApi.adminRespond);
  const retryDelivery = useMutation(holmSupportApi.adminRetryDelivery);
  const [drafts, setDrafts] = useState<Record<string, RequestDraft | undefined>>({});
  const [busyId, setBusyId] = useState('');

  if (queueQuery.data === undefined) return <StaffQueryState query={queueQuery} />;
  const rows = queueQuery.data;
  const reps = repsQuery.data ?? [];

  const draftFor = (r: AdminSupportQueueItem): RequestDraft =>
    drafts[r.id] || {
      status: r.status,
      ownerKey: r.ownerKey,
      staffNote: r.staffNote || '',
      followUpMessage: '',
      curatedAlternatives: r.curatedAlternatives.map((a) => ({ ...a })),
    };

  const setDraft = (r: AdminSupportQueueItem, patch: Partial<RequestDraft>) => {
    setDrafts((current) => ({ ...current, [r.id]: { ...draftFor(r), ...patch } }));
  };

  const save = async (r: AdminSupportQueueItem, sendFollowUp: boolean) => {
    const d = draftFor(r);
    setBusyId(r.id);
    try {
      const cleaned = d.curatedAlternatives
        .filter((a) => a.title.trim())
        .map((a) => ({
          title: a.title.trim(),
          ...(a.sku?.trim() ? { sku: a.sku.trim() } : {}),
          specifications: a.specifications.trim(),
          packQuantity: a.packQuantity.trim(),
          availability: a.availability.trim(),
          leadTime: a.leadTime.trim(),
          ...(a.projectLink?.trim() ? { projectLink: a.projectLink.trim() } : {}),
          ...(a.note?.trim() ? { note: a.note.trim() } : {}),
        }));
      await respond({
        id: r.id,
        status: d.status,
        ownerKey: d.ownerKey,
        staffNote: d.staffNote,
        curatedAlternatives: cleaned,
        sendFollowUp,
        ...(sendFollowUp && d.followUpMessage.trim()
          ? { followUpMessage: d.followUpMessage.trim() }
          : {}),
      });
      ctx.toast(sendFollowUp ? 'Saved and follow-up queued' : 'Support request updated');
      setDrafts((current) =>
        current[r.id] === d ? { ...current, [r.id]: undefined } : current
      );
    } catch (error) {
      ctx.toast(errText(error));
    } finally {
      setBusyId('');
    }
  };

  return (
    <section style={{ display: 'grid', gap: 14, marginTop: 18 }}>
      <p className="help" style={{ margin: 0 }}>
        Ordered by active order and delivery issues first, then approved-account project deadlines,
        standard trade inquiries, and applicant inquiries. Trade prices are never sent in email.
      </p>
      <div className="seg">
        {(['all', 'open', 'in_progress', 'awaiting_customer', 'options_sent', 'resolved', 'closed'] as const).map(
          (k) => (
            <button
              key={k}
              type="button"
              className={statusFilter === k ? 'on' : ''}
              onClick={() => setStatusFilter(k)}
            >
              {k === 'all' ? 'All' : SUPPORT_STATUS_LABELS[k]}
            </button>
          )
        )}
      </div>

      {!rows.length ? (
        <div className="empty">
          <h3>No support requests</h3>
          <p>Nothing matches this status filter.</p>
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 14 }}>
          {rows.map((r) => {
            const d = draftFor(r);
            const failedDeliveries = r.deliveries.filter((x) => x.needsAttention);
            return (
              <article key={r.id} className="panel" style={{ display: 'grid', gap: 10 }}>
                <div
                  className="row"
                  style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}
                >
                  <div>
                    <h3 style={{ margin: 0 }}>
                      <span className="mono">{r.reference}</span> · {r.subject}
                    </h3>
                    <p className="help" style={{ margin: '4px 0 0' }}>
                      {SUPPORT_PRIORITY_LABELS[r.priority]} · {SUPPORT_KIND_LABELS[r.kind]} · Account:{' '}
                      {r.accountStatus} · Assigned: {r.ownerName}
                    </p>
                  </div>
                  <span className={`tv-status${r.priorityRank <= 2 ? ' warn' : ''}`}>
                    {SUPPORT_STATUS_LABELS[r.status]}
                  </span>
                </div>

                <p className="help" style={{ margin: 0 }}>
                  {r.requesterName}
                  {r.businessName ? ` (${r.businessName})` : ''} ·{' '}
                  <span className="mono">{r.requesterEmail}</span>{' '}
                  {r.emailVerified ? '(verified reply email)' : '(unverified visitor email)'}
                  {r.orderReference ? ` · Order ${r.orderReference}` : ''}
                  {r.projectName ? ` · Project ${r.projectName}` : ''}
                  {r.deadline ? ` · Deadline ${r.deadline}` : ''}
                  {r.productName ? ` · Product ${r.productName}` : ''}
                </p>

                <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{r.message}</p>

                {r.deliveries.length > 0 && (
                  <div style={{ display: 'grid', gap: 6 }}>
                    <span className="mono mute" style={{ fontSize: 11 }}>
                      Notification deliveries
                    </span>
                    {r.deliveries.map((del) => (
                      <div
                        key={del.id}
                        className="row"
                        style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}
                      >
                        <small className="mute">
                          {del.audience === 'owner' ? 'Owner alert' : 'Customer email'} →{' '}
                          <span className="mono">{del.to}</span> ·{' '}
                          {EMAIL_DELIVERY_STATUS_LABELS[del.status]}
                          {del.bounceReason ? ` (${del.bounceReason})` : ''}
                          {del.lastError ? ` (${del.lastError})` : ''}
                        </small>
                        {del.needsAttention && (
                          <button
                            type="button"
                            className="btn btn-line btn-sm"
                            onClick={() => {
                              void retryDelivery({ id: del.id })
                                .then(() => ctx.toast('Notification re-queued'))
                                .catch((err) => ctx.toast(errText(err)));
                            }}
                          >
                            Retry safely
                          </button>
                        )}
                      </div>
                    ))}
                    {failedDeliveries.length > 0 && (
                      <p className="help" role="alert" style={{ color: 'var(--bad)', margin: 0 }}>
                        {failedDeliveries.length} notification(s) need attention. The original
                        request is retained.
                      </p>
                    )}
                  </div>
                )}

                <div style={{ display: 'grid', gap: 8 }}>
                  <span className="lbl" style={{ margin: 0 }}>
                    Curated alternatives (specifications, pack quantities, availability, lead times,
                    House project link — no trade prices in email)
                  </span>
                  {d.curatedAlternatives.map((alt, i) => (
                    <div
                      key={i}
                      style={{
                        border: '1px solid var(--line)',
                        borderRadius: 10,
                        padding: 10,
                        display: 'grid',
                        gap: 6,
                      }}
                    >
                      <div className="g2f">
                        <input
                          className="field"
                          placeholder="Alternative title"
                          value={alt.title}
                          onChange={(e) => {
                            const next = [...d.curatedAlternatives];
                            next[i] = { ...alt, title: e.target.value };
                            setDraft(r, { curatedAlternatives: next });
                          }}
                        />
                        <input
                          className="field"
                          placeholder="SKU / item code (optional)"
                          value={alt.sku || ''}
                          onChange={(e) => {
                            const next = [...d.curatedAlternatives];
                            next[i] = { ...alt, sku: e.target.value };
                            setDraft(r, { curatedAlternatives: next });
                          }}
                        />
                      </div>
                      <input
                        className="field"
                        placeholder="Specifications (dimensions, material, commercial use)"
                        value={alt.specifications}
                        onChange={(e) => {
                          const next = [...d.curatedAlternatives];
                          next[i] = { ...alt, specifications: e.target.value };
                          setDraft(r, { curatedAlternatives: next });
                        }}
                      />
                      <div className="g2f">
                        <input
                          className="field"
                          placeholder="Pack / selling quantity"
                          value={alt.packQuantity}
                          onChange={(e) => {
                            const next = [...d.curatedAlternatives];
                            next[i] = { ...alt, packQuantity: e.target.value };
                            setDraft(r, { curatedAlternatives: next });
                          }}
                        />
                        <input
                          className="field"
                          placeholder="Availability"
                          value={alt.availability}
                          onChange={(e) => {
                            const next = [...d.curatedAlternatives];
                            next[i] = { ...alt, availability: e.target.value };
                            setDraft(r, { curatedAlternatives: next });
                          }}
                        />
                      </div>
                      <div className="g2f">
                        <input
                          className="field"
                          placeholder="Lead time"
                          value={alt.leadTime}
                          onChange={(e) => {
                            const next = [...d.curatedAlternatives];
                            next[i] = { ...alt, leadTime: e.target.value };
                            setDraft(r, { curatedAlternatives: next });
                          }}
                        />
                        <input
                          className="field"
                          placeholder="House project link (https://louiemae.com/trade#...)"
                          value={alt.projectLink || ''}
                          onChange={(e) => {
                            const next = [...d.curatedAlternatives];
                            next[i] = { ...alt, projectLink: e.target.value };
                            setDraft(r, { curatedAlternatives: next });
                          }}
                        />
                      </div>
                      <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
                        <input
                          className="field"
                          style={{ flex: 1 }}
                          placeholder="Note (no trade price)"
                          value={alt.note || ''}
                          onChange={(e) => {
                            const next = [...d.curatedAlternatives];
                            next[i] = { ...alt, note: e.target.value };
                            setDraft(r, { curatedAlternatives: next });
                          }}
                        />
                        <button
                          type="button"
                          className="btn btn-line btn-sm"
                          onClick={() =>
                            setDraft(r, {
                              curatedAlternatives: d.curatedAlternatives.filter((_, k) => k !== i),
                            })
                          }
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  ))}
                  <button
                    type="button"
                    className="btn btn-line btn-sm"
                    style={{ justifySelf: 'start' }}
                    onClick={() =>
                      setDraft(r, {
                        curatedAlternatives: [...d.curatedAlternatives, blankAlternative()],
                      })
                    }
                  >
                    + Add curated alternative
                  </button>
                </div>

                <div className="g2f">
                  <select
                    className="field"
                    aria-label={`Status for ${r.reference}`}
                    value={d.status}
                    onChange={(e) => setDraft(r, { status: e.target.value as SupportStatus })}
                  >
                    {(Object.entries(SUPPORT_STATUS_LABELS) as [SupportStatus, string][]).map(
                      ([k, label]) => (
                        <option key={k} value={k}>
                          {label}
                        </option>
                      )
                    )}
                  </select>
                  {reps.length > 0 && (
                    <select
                      className="field"
                      aria-label={`Assigned representative for ${r.reference}`}
                      value={d.ownerKey}
                      onChange={(e) => setDraft(r, { ownerKey: e.target.value })}
                    >
                      {reps.map((rep) => (
                        <option key={rep.repKey} value={rep.repKey}>
                          {rep.name} ({rep.email})
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                <input
                  className="field"
                  placeholder="Internal staff note (not emailed)"
                  value={d.staffNote}
                  onChange={(e) => setDraft(r, { staffNote: e.target.value })}
                />
                <textarea
                  className="field"
                  rows={2}
                  placeholder="Customer follow-up message (emailed only when you choose Save & email customer)"
                  value={d.followUpMessage}
                  onChange={(e) => setDraft(r, { followUpMessage: e.target.value })}
                />

                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-line btn-sm"
                    disabled={busyId === r.id}
                    onClick={() => void save(r, false)}
                  >
                    Save update
                  </button>
                  <button
                    type="button"
                    className="btn btn-ink btn-sm"
                    disabled={busyId === r.id}
                    onClick={() => void save(r, true)}
                  >
                    Save &amp; email customer
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

function EmailDeliveryPanel({ ctx }: { ctx: StaffContext }) {
  const [filter, setFilter] = useState<DeliveryFilter>('needs_attention');
  const query = useRecoverableQuery(holmSupportApi.adminEmailQueue, { filter });
  const retry = useMutation(holmSupportApi.adminRetryDelivery);
  const recordOutcome = useMutation(holmSupportApi.adminRecordDeliveryOutcome);
  const [overrideTo, setOverrideTo] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState('');

  if (query.data === undefined) return <StaffQueryState query={query} />;
  const { counts, items } = query.data;

  return (
    <section style={{ display: 'grid', gap: 14, marginTop: 18 }}>
      <div className="kpis">
        {[
          ['Needs attention', counts.needsAttention],
          ['Queued', counts.queued],
          ['Accepted (unconfirmed)', counts.accepted],
          ['Delivered (confirmed)', counts.delivered],
          ['Bounced', counts.bounced],
          ['Failed', counts.failed],
        ].map(([label, value]) => (
          <div key={String(label)} className="kpi">
            <span className="mono mute">{label}</span>
            <b className="num">{value}</b>
          </div>
        ))}
      </div>

      <p className="help" style={{ margin: 0 }}>
        Provider acceptance is recorded separately from confirmed delivery. Failed and bounced
        messages stay visible here while the original request is retained.
      </p>

      <div className="seg">
        {(
          [
            ['needs_attention', 'Needs attention'],
            ['all', 'All'],
            ['queued', 'Queued'],
            ['accepted', 'Accepted'],
            ['delivered', 'Delivered'],
            ['bounced', 'Bounced'],
            ['failed', 'Failed'],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            className={filter === k ? 'on' : ''}
            onClick={() => setFilter(k)}
          >
            {label}
          </button>
        ))}
      </div>

      {!items.length ? (
        <div className="empty">
          <h3>No notifications in this view</h3>
          <p>Nothing matches this delivery status filter.</p>
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 10 }}>
          {items.map((item) => (
            <div key={item.id} className="panel" style={{ display: 'grid', gap: 8 }}>
              <div
                className="row"
                style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}
              >
                <div>
                  <strong>{item.subject}</strong>
                  <p className="help" style={{ margin: '2px 0 0' }}>
                    {item.reference ? `${item.reference} · ` : ''}
                    Route: {item.route} · Audience: {item.audience} · To:{' '}
                    <span className="mono">{item.to}</span>
                    {item.replyTo ? ` · Reply-To: ${item.replyTo}` : ''}
                  </p>
                </div>
                <span className={`tv-status${item.needsAttention ? ' warn' : ''}`}>
                  {EMAIL_DELIVERY_STATUS_LABELS[item.status]}
                </span>
              </div>
              <p className="help" style={{ margin: 0 }}>
                Attempts: {item.attempts} · Generation: {item.generation}
                {item.providerId ? ` · Provider ID: ${item.providerId}` : ''}
                {item.bounceReason ? ` · Bounce: ${item.bounceReason}` : ''}
                {item.lastError ? ` · Error: ${item.lastError}` : ''}
              </p>

              {(item.status === 'failed' || item.status === 'bounced') && (
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <input
                    className="field"
                    style={{ maxWidth: 280 }}
                    aria-label={`Updated recipient for ${item.key}`}
                    placeholder="Optional corrected email"
                    value={overrideTo[item.id] ?? ''}
                    onChange={(e) =>
                      setOverrideTo((curr) => ({ ...curr, [item.id]: e.target.value }))
                    }
                  />
                  <button
                    type="button"
                    className="btn btn-ink btn-sm"
                    disabled={busyId === item.id}
                    onClick={() => {
                      setBusyId(item.id);
                      void retry({
                        id: item.id,
                        ...(overrideTo[item.id]?.trim()
                          ? { overrideTo: overrideTo[item.id].trim() }
                          : {}),
                      })
                        .then(() => ctx.toast('Notification queued for retry'))
                        .catch((err) => ctx.toast(errText(err)))
                        .finally(() => setBusyId(''));
                    }}
                  >
                    Retry safely
                  </button>
                </div>
              )}

              {item.status === 'accepted' && (
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-line btn-sm"
                    disabled={busyId === item.id}
                    onClick={() => {
                      setBusyId(item.id);
                      void recordOutcome({ id: item.id, status: 'delivered' })
                        .then(() => ctx.toast('Confirmed delivery recorded'))
                        .catch((err) => ctx.toast(errText(err)))
                        .finally(() => setBusyId(''));
                    }}
                  >
                    Confirm delivered
                  </button>
                  <button
                    type="button"
                    className="btn btn-line btn-sm"
                    disabled={busyId === item.id}
                    onClick={() => {
                      setBusyId(item.id);
                      void recordOutcome({
                        id: item.id,
                        status: 'bounced',
                        reason: 'Bounce confirmed in provider logs',
                      })
                        .then(() => ctx.toast('Bounce recorded'))
                        .catch((err) => ctx.toast(errText(err)))
                        .finally(() => setBusyId(''));
                    }}
                  >
                    Record bounce
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function RepresentativesPanel({ ctx }: { ctx: StaffContext }) {
  const query = useRecoverableQuery(holmSupportApi.adminListRepresentatives, {});
  const upsert = useMutation(holmSupportApi.adminUpsertRepresentative);
  const [repKey, setRepKey] = useState('monica');
  const [name, setName] = useState('Monica');
  const [email, setEmail] = useState('Monica@louiemae.com');
  const [active, setActive] = useState(true);
  const [isDefault, setIsDefault] = useState(true);
  const [busy, setBusy] = useState(false);

  if (query.data === undefined) return <StaffQueryState query={query} />;
  const reps = query.data;

  const saveRep = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      await upsert({ repKey, name, email, active, isDefault });
      ctx.toast(`Saved representative ${name}`);
    } catch (error) {
      ctx.toast(errText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section style={{ display: 'grid', gap: 14, marginTop: 18 }}>
      <p className="help" style={{ margin: 0 }}>
        Existing and new House accounts default to the active default representative (Monica ·
        Monica@louiemae.com). Add or switch representatives here when staffing changes.
      </p>
      <div style={{ display: 'grid', gap: 8 }}>
        {reps.map((r) => (
          <div
            key={r.repKey}
            className="panel row"
            style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}
          >
            <div>
              <strong>{r.name}</strong> · <span className="mono">{r.email}</span>
              <p className="help" style={{ margin: '2px 0 0' }}>
                Key: <span className="mono">{r.repKey}</span> · {r.active ? 'Active' : 'Inactive'}
                {r.isDefault ? ' · Default House contact' : ''}
              </p>
            </div>
            <button
              type="button"
              className="btn btn-line btn-sm"
              onClick={() => {
                setRepKey(r.repKey);
                setName(r.name);
                setEmail(r.email);
                setActive(r.active);
                setIsDefault(r.isDefault);
              }}
            >
              Edit
            </button>
          </div>
        ))}
      </div>

      <form className="panel" onSubmit={saveRep} style={{ display: 'grid', gap: 10 }}>
        <h3 style={{ margin: 0 }}>Add or update representative</h3>
        <div className="g2f">
          <div>
            <label className="lbl" htmlFor="rep-key">
              Key
            </label>
            <input
              id="rep-key"
              className="field"
              value={repKey}
              onChange={(e) => setRepKey(e.target.value)}
              placeholder="monica"
            />
          </div>
          <div>
            <label className="lbl" htmlFor="rep-name">
              Display name
            </label>
            <input
              id="rep-name"
              className="field"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Monica"
            />
          </div>
        </div>
        <div>
          <label className="lbl" htmlFor="rep-email">
            Inbox email
          </label>
          <input
            id="rep-email"
            className="field"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Monica@louiemae.com"
          />
        </div>
        <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
          <label className="row" style={{ gap: 6 }}>
            <input
              type="checkbox"
              checked={active}
              onChange={(e) => setActive(e.target.checked)}
            />
            <span>Active</span>
          </label>
          <label className="row" style={{ gap: 6 }}>
            <input
              type="checkbox"
              checked={isDefault}
              onChange={(e) => setIsDefault(e.target.checked)}
            />
            <span>Default for House accounts</span>
          </label>
        </div>
        <button
          type="submit"
          className="btn btn-ink btn-sm"
          style={{ justifySelf: 'start' }}
          disabled={busy}
        >
          {busy ? 'Saving…' : 'Save representative'}
        </button>
      </form>
    </section>
  );
}

/**
 * Staff queue for Monica's House support inbox, email delivery failures/bounces, and
 * configurable representative assignment. Designed to mount directly as a tab in HouseStaff.
 */
export function HouseSupportAdmin({ ctx }: { ctx: StaffContext }) {
  const [view, setView] = useState<SubView>('inbox');
  if (!ctx.me.admin) return null;
  return (
    <div style={{ marginTop: 18 }}>
      <div className="seg">
        {(
          [
            ['inbox', 'Support inbox'],
            ['deliveries', 'Email delivery'],
            ['reps', 'Representatives'],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            className={view === k ? 'on' : ''}
            onClick={() => setView(k)}
          >
            {label}
          </button>
        ))}
      </div>
      {view === 'inbox' ? (
        <SupportInboxPanel ctx={ctx} />
      ) : view === 'deliveries' ? (
        <EmailDeliveryPanel ctx={ctx} />
      ) : (
        <RepresentativesPanel ctx={ctx} />
      )}
    </div>
  );
}

export default HouseSupportAdmin;
