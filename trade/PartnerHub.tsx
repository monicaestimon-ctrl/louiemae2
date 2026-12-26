import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { useAction, useMutation, useQuery } from 'convex/react';
import type { FunctionReturnType } from 'convex/server';
import { api } from '../convex/_generated/api';
import type { Id } from '../convex/_generated/dataModel';
import { useRecoverableQuery } from '../contexts/useRecoverableQuery';
import { partnerCopy } from '../lib/holmPartners';
import { products as PRODUCTS } from './catalogStore';
import { deferredFeature } from './deferredFeature';
import { bundleUrl, copyText, errText } from './editorShared';
import { formatHolmPrice as fmt } from './formatHolmPrice';

const ProgramHubV2 = deferredFeature(() => import('../components/partner/ProgramHubV2'), 'Referrals and earnings');
const TeamPanel = deferredFeature(
  () => import('../components/partner/ProgramHubV2').then((m) => ({ default: m.TeamPanel })),
  'Team settings'
);

export type HubContext = {
  me: {
    signedIn: boolean;
    verified?: boolean;
    businessName?: string | null;
    displayName?: string | null;
  };
  go: (route: string) => void;
  toast: (message: string) => void;
};

type PartnerHubData = NonNullable<FunctionReturnType<typeof api.holmPartners.hub>>;

async function uploadBlob(getUrl: () => Promise<string>, blob: Blob): Promise<Id<'_storage'>> {
  const url = await getUrl();
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': blob.type || 'application/octet-stream' },
    body: blob,
  });
  if (!response.ok) throw new Error('The file did not upload. Try again.');
  const data = (await response.json()) as { storageId: Id<'_storage'> };
  return data.storageId;
}

/** The trade pass in the Hub: rendered from the account's business name, issued automatically on approval. */
function TradePass({ name, since }: { name: string; since: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const tilt = (e: PointerEvent<HTMLDivElement>) => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    el.style.setProperty('--tx', (((e.clientX - r.left) / r.width) * 2 - 1).toFixed(3));
    el.style.setProperty('--ty', (((e.clientY - r.top) / r.height) * 2 - 1).toFixed(3));
  };
  const rest = () => {
    const el = ref.current;
    if (el) {
      el.style.setProperty('--tx', '0');
      el.style.setProperty('--ty', '0');
    }
  };
  return (
    <div className="tp-wrap" onPointerMove={tilt} onPointerLeave={rest}>
      <div ref={ref} className="tc-card tp-card" role="img" aria-label={`Trade pass for ${name}`}>
        <span className="tc-face tc-front">
          <span className="tc-sheen" />
          <span className="tc-mark foil">HL</span>
          <span className="tc-brand foil">House of Louie Mae</span>
          <span className="tc-tier">Trade</span>
          <span className="tc-name foil">{name}</span>
          <span className="tc-meta">
            <span>Verified {since}</span>
            <span className="num">Approved pricing</span>
          </span>
        </span>
      </div>
    </div>
  );
}

const CHANNEL_NAMES: readonly [string, string][] = [
  ['story', 'Instagram Story'],
  ['pin', 'Pinterest'],
  ['post', 'Social post'],
  ['pdf', 'PDF'],
  ['link', 'Link'],
  ['share', 'Shared from a phone or email'],
  ['qr', 'QR code'],
];

/** Payouts: monthly on the 15th through Stripe once set up; by hand until automatic payouts are on. */
function PayoutSetup({ ctx, ph }: { ctx: HubContext; ph: PartnerHubData }) {
  const start = useAction(api.holmConnect.startPayoutSetup);
  const refresh = useAction(api.holmConnect.refreshPayoutStatus);
  const [busy, setBusy] = useState(false);
  const s = ph.payoutSetup;
  const min = fmt(ph.payoutMinCents / 100, true);

  useEffect(() => {
    if (s.enabled && s.connected && !s.ready) {
      refresh().catch(() => {});
    }
  }, [s.enabled, s.connected, s.ready, refresh]);

  const go = async () => {
    setBusy(true);
    try {
      location.href = await start({ returnTo: 'trade' });
    } catch (e) {
      ctx.toast(errText(e));
      setBusy(false);
    }
  };

  return (
    <div style={{ marginTop: 12, display: 'grid', gap: 6 }}>
      <h3>Payouts</h3>
      {!s.enabled ? (
        <p className="help" style={{ margin: 0 }}>
          Commission is paid monthly once your cleared balance is {min} or more. Until automatic payouts open, we pay by
          hand after your W-9 is approved.
        </p>
      ) : s.ready ? (
        <p className="help" style={{ margin: 0 }}>
          Payouts ready. Paid on the 15th to your bank through Stripe when your cleared balance is {min} or more;
          smaller balances carry over.
        </p>
      ) : (
        <>
          <p className="help" style={{ margin: 0 }}>
            {s.connected
              ? s.due
                ? 'Stripe needs a few more details before it can pay you.'
                : 'Finishing setup with Stripe.'
              : 'Connect a bank account through Stripe to be paid automatically on the 15th. Stripe collects your tax details; we never see your bank information.'}
          </p>
          <button className="btn btn-ink btn-sm" style={{ justifySelf: 'start' }} disabled={busy} onClick={go}>
            {s.connected ? 'Continue with Stripe' : 'Set up payouts'}
          </button>
        </>
      )}
    </div>
  );
}

/** The store-credit setting: apply it to the next order automatically, or save it up. */
function CreditToggle({ ctx }: { ctx: HubContext }) {
  const credit = useQuery(api.holmCredit.myCredit);
  const setAutoApply = useMutation(api.holmCredit.setCreditAutoApply);
  if (!credit) return null;
  return (
    <label className="toggle" style={{ marginTop: 6 }}>
      <span>
        {credit.autoApply ? 'Apply to my next order' : 'Save it for later'}
        <br />
        <small className="mute">
          Credit comes off merchandise only, never delivery or tax, and is never paid out as cash.
        </small>
      </span>
      <input
        type="checkbox"
        className="sr"
        checked={credit.autoApply}
        onChange={(e) => {
          void setAutoApply({ on: e.target.checked }).catch((err) => ctx.toast(errText(err)));
        }}
      />
      <span className={`sw${credit.autoApply ? ' on' : ''}`} />
    </label>
  );
}

/** Partner program panel on the "Your quotes" page. */
function PartnerPanel({ ctx }: { ctx: HubContext }) {
  const ph = useQuery(api.holmPartners.hub, ctx.me.signedIn ? {} : 'skip');
  const join = useMutation(api.holmPartners.join);
  const w9Url = useMutation(api.holmPartners.w9UploadUrl);
  const submitW9 = useMutation(api.holmPartners.submitW9);
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ch, setCh] = useState('link');
  const bs = useQuery(api.holmPartners.boardStats, ctx.me.signedIn ? {} : 'skip');
  const [target, setTarget] = useState('home');
  const w9Ref = useRef<HTMLInputElement>(null);

  if (!ctx.me.signedIn || ph === undefined) return null;

  if (!ph) {
    return (
      <section className="panel" style={{ marginBottom: 24, display: 'grid', gap: 12 }}>
        <h3>Partner program</h3>
        <p className="help" style={{ margin: 0 }}>
          Share pieces and boards and earn commission on retail-priced orders placed through your links.{' '}
          {partnerCopy().ratesLine}, rising with your sales. Trade-priced orders don&apos;t earn commission. You also
          earn {partnerCopy().referralHeadline} in store {partnerCopy().referralLine}.
        </p>
        <label className="cq-check">
          <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
          <span>
            I agree to the{' '}
            <a href="#partner-terms" target="_blank" rel="noopener">
              partner terms
            </a>
            , and I&apos;ll label posts that include my link, for example &quot;#ad&quot; or &quot;I earn a
            commission&quot;.
          </span>
        </label>
        <button
          className="btn btn-ink"
          style={{ justifySelf: 'start' }}
          disabled={!agree || busy}
          onClick={async () => {
            setBusy(true);
            try {
              await join({ acceptTerms: true });
              ctx.toast('Welcome to the partner program');
            } catch (e) {
              ctx.toast(errText(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          Join the partner program
        </button>
      </section>
    );
  }

  const base = `${location.origin}/trade`;
  const hash = target === 'home' ? '' : target.startsWith('p:') ? `#p/${target.slice(2)}` : `#${target}`;
  const link = `${base}?ref=${ph.refCode}&ch=${ch}${hash}`;
  const money = (c: number) => fmt(c / 100, true);
  const status: Record<string, string> = {
    signed_up: 'Signed up',
    verified: 'Verified, awaiting first order',
    credited: 'Credit earned',
  };

  return (
    <section style={{ display: 'grid', gap: 18, marginBottom: 24 }}>
      <div className="ph-head" style={{ margin: 0 }}>
        <div>
          <h2 style={{ fontSize: 38 }}>Partner Hub</h2>
          <p className="mute">
            {partnerCopy(ph.tier).ratesLine}
            {ph.tierProgress ? ` · ${ph.tierProgress}` : ''}
          </p>
          <p className="help" style={{ margin: '4px 0 0' }}>
            Commission on each piece is capped at {partnerCopy().profitCap} of our profit on it.{' '}
            {partnerCopy().typesNote}
          </p>
        </div>
      </div>

      <div className="kpis">
        {(
          [
            ['Link visits · 30 days', ph.clicks30],
            ['Quote requests', ph.quotes],
            ['Orders', ph.orders],
            ['Pending', money(ph.pendingCents)],
            ['Cleared, ready to pay', money(ph.clearedCents)],
            ['Paid', money(ph.paidCents)],
          ] as const
        ).map(([label, value]) => (
          <div key={label} className="kpi">
            <span className="mono mute">{label}</span>
            <div className="v">{value}</div>
          </div>
        ))}
      </div>

      <div className="g2">
        <div className="panel" style={{ display: 'grid', gap: 10, alignContent: 'start' }}>
          <h3>Your link</h3>
          <div className="g2f" style={{ gap: 8 }}>
            <select
              className="field"
              aria-label="Link to"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
            >
              <option value="home">House of Louie Mae home</option>
              <option value="discover">Discover</option>
              <optgroup label="Pieces">
                {PRODUCTS.slice(0, 60).map((p) => (
                  <option key={p.id} value={`p:${p.id}`}>
                    {p.name} {p.line}
                  </option>
                ))}
              </optgroup>
            </select>
            <select className="field" aria-label="Channel" value={ch} onChange={(e) => setCh(e.target.value)}>
              {CHANNEL_NAMES.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="linkbox">
            <code>{link}</code>
            <button className="btn btn-ink btn-sm" onClick={() => copyText(link, ctx.toast)}>
              Copy
            </button>
          </div>
          <div className="kv">
            <span className="mono mute">Code</span>
            <b style={{ fontWeight: 500 }}>{ph.refCode}</b>
            <span className="mono mute">Window</span>
            <span>{partnerCopy().attributionDays} days from a visit through your link</span>
            <span className="mono mute">Clearing</span>
            <span>{partnerCopy().clearingDays} days after payment</span>
            <span className="mono mute">Tax form</span>
            <span>
              {ph.w9Status === 'approved' ? (
                'W-9 approved'
              ) : ph.w9Status === 'pending' ? (
                'W-9 in review'
              ) : (
                <button className="lnk" onClick={() => w9Ref.current?.click()}>
                  Upload your W-9
                </button>
              )}
            </span>
          </div>
          <input
            ref={w9Ref}
            type="file"
            accept=".pdf,image/*"
            hidden
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              try {
                const fileId = await uploadBlob(w9Url, file);
                await submitW9({ fileId });
                ctx.toast('W-9 received');
              } catch (err) {
                ctx.toast(errText(err));
              }
            }}
          />
          <p className="help" style={{ margin: 0 }}>
            Add &quot;I earn a commission&quot; or #ad when you post. Orders you place yourself don&apos;t earn
            commission; your trade account is always the better price.
          </p>
        </div>

        <div className="panel" style={{ display: 'grid', gap: 8, alignContent: 'start' }}>
          <h3>Referrals and credit</h3>
          {ph.referrals.length ? (
            ph.referrals.map((r, i) => (
              <div key={i} className="sumrow" style={{ borderBottom: '1px solid var(--line)', padding: '8px 0' }}>
                <span>
                  {r.name}
                  <br />
                  <small className="mute">{status[r.status]}</small>
                </span>
                <span>{r.creditCents ? money(r.creditCents) : ''}</span>
              </div>
            ))
          ) : (
            <p className="help" style={{ margin: 0 }}>
              Businesses who sign up through your link appear here.
            </p>
          )}
          <div className="sumrow total">
            <span>Store credit</span>
            <span>{money(ph.creditCents)}</span>
          </div>
          <CreditToggle ctx={ctx} />
          <PayoutSetup ctx={ctx} ph={ph} />
          {ph.payouts.length > 0 && (
            <>
              <h3 style={{ marginTop: 10 }}>Payouts</h3>
              {ph.payouts.map((x, i) => (
                <div key={i} className="sumrow">
                  <span>
                    {new Date(x.paidAt).toLocaleDateString()}
                    <br />
                    <small className="mute">{x.reference}</small>
                  </span>
                  <span>{money(x.amountCents)}</span>
                </div>
              ))}
            </>
          )}
        </div>
      </div>

      <div className="panel" style={{ display: 'grid', gap: 10 }}>
        <h3>Orders through your links</h3>
        {ph.commissions.length ? (
          <div className="pstats" role="table" aria-label="Orders through your links">
            <div className="pstats-r head" role="row">
              <span>Order</span>
              <span>From</span>
              <span>Order total</span>
              <span>Commission</span>
              <span>Status</span>
            </div>
            {ph.commissions.map((c, i) => (
              <div key={i} className="pstats-r" role="row">
                <span>
                  <b>{new Date(c.createdAt).toLocaleDateString()}</b>
                  <small className="mute">
                    {c.lines.length
                      ? c.lines
                          .map(
                            (l) =>
                              `${l.type === 'decor' ? 'Décor' : l.type[0].toUpperCase() + l.type.slice(1)} ${l.rateBps / 100}%${l.capped ? ' (capped)' : ''}`
                          )
                          .join(' · ')
                      : c.note || ''}
                  </small>
                </span>
                <span>
                  {c.source === 'storefront_order'
                    ? 'louiemae.com'
                    : c.source === 'adjustment'
                      ? 'Adjustment'
                      : 'House quote'}
                  {c.channel ? (
                    <small className="mute">
                      {(CHANNEL_NAMES.find((x) => x[0] === c.channel) || [c.channel, c.channel])[1]}
                      {c.board ? ' · board' : ''}
                    </small>
                  ) : null}
                </span>
                <span className="num">{c.baseCents ? money(c.baseCents) : ''}</span>
                <span className="num">{money(c.amountCents)}</span>
                <span>
                  {
                    {
                      pending: `Pending · clears ${new Date(c.clearsAt).toLocaleDateString()}`,
                      cleared: 'Cleared',
                      paid: 'Paid',
                      void: 'Void',
                    }[c.status]
                  }
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="help" style={{ margin: 0 }}>
            Orders people place through your links show up here, with what you earned on each.
          </p>
        )}
      </div>

      {bs && bs.length > 0 && (
        <div className="panel" style={{ display: 'grid', gap: 10 }}>
          <h3>Your shared boards</h3>
          <div className="pstats" role="table" aria-label="Shared board stats">
            <div className="pstats-r head" role="row">
              <span>Board</span>
              <span>Views</span>
              <span>Visits by channel</span>
              <span>Orders</span>
              <span>Commission</span>
            </div>
            {bs.map((x) => (
              <div key={x.slug} className="pstats-r" role="row">
                <span>
                  <b>{x.title}</b>
                  <small className="mute">
                    {x.mode === 'shop' ? 'Shoppable' : 'Presentation'} ·{' '}
                    <button className="lnk" onClick={() => copyText(bundleUrl(x.slug, 'link'), ctx.toast)}>
                      Copy link
                    </button>
                  </small>
                </span>
                <span className="num">{x.views}</span>
                <span>
                  {Object.keys(x.byChannel).length ? (
                    Object.entries(x.byChannel)
                      .sort((a, b) => b[1] - a[1])
                      .map(([k, n]) => `${(CHANNEL_NAMES.find((c) => c[0] === k) || [k, k])[1]} ${n}`)
                      .join(' · ')
                  ) : (
                    <span className="mute">None yet</span>
                  )}
                </span>
                <span className="num">{x.orders}</span>
                <span className="num">{money(x.commissionCents)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <p className="help" style={{ margin: 0 }}>
        <a href="#partner-terms">Partner terms</a> · Share any louiemae.com page from the{' '}
        <a href="/#creators">Creator Hub</a>.
      </p>
    </section>
  );
}

/** Present trade account and quote states under a primary page heading. */
export function Hub({ ctx }: { ctx: HubContext }) {
  const me = ctx.me;
  const args = me.signedIn ? ({} as const) : ('skip' as const);
  const quotesQuery = useRecoverableQuery(api.holm.myQuoteRequests, args);
  const clientQuery = useRecoverableQuery(api.holm.myClientQuotes, args);
  const applicationQuery = useRecoverableQuery(api.holm.myApplication, args);
  const flagsQuery = useRecoverableQuery(api.v2Admin.publicFlags, args);
  const reads = [quotesQuery, clientQuery, applicationQuery, flagsQuery];
  const quotes = quotesQuery.data || [];
  const cqs = clientQuery.data || [];
  const app = applicationQuery.data;
  const v2 = flagsQuery.data;

  if (!me.signedIn) {
    return (
      <main className="wrap">
        <div className="empty" style={{ padding: '80px 0' }}>
          <h1>Sign in to see your quotes</h1>
          <p>Quote requests, client quote links and your trade pass live here.</p>
          <button className="btn btn-ink" onClick={() => ctx.go('welcome')}>
            Sign in
          </button>
        </div>
      </main>
    );
  }

  if (reads.some((q) => q.status === 'unavailable')) {
    return (
      <main className="wrap">
        <h1>Trade Hub</h1>
        <section role="alert">
          <p>Your quotes and membership details are temporarily unavailable. Your saved records are unchanged.</p>
          <button className="btn btn-line" onClick={() => reads.forEach((q) => q.retry())}>
            Try Hub again
          </button>
        </section>
      </main>
    );
  }

  if (reads.some((q) => q.status !== 'ready')) {
    return (
      <main className="wrap" aria-busy="true">
        <h1>Trade Hub</h1>
        <p role="status">Loading your quotes and membership…</p>
      </main>
    );
  }

  const status: Record<string, string> = {
    requested: 'Requested',
    quoted: 'Quote ready',
    accepted: 'Accepted',
    invoiced: 'Invoiced',
    paid: 'Paid',
    fulfilled: 'Delivered',
    cancelled: 'Cancelled',
  };
  const cqStatus: Record<string, string> = {
    sent: 'Sent',
    viewed: 'Viewed',
    approved: 'Approved',
    changes_requested: 'Changes requested',
  };

  return (
    <main className="wrap">
      <h1 className="sr">Trade Hub</h1>
      {me.verified ? (
        <section className="tp-row">
          <TradePass name={me.businessName || me.displayName || 'Member'} since="trade" />
          <div className="tp-copy">
            <h2>Your trade pass</h2>
            <p>
              Created automatically when your trade account was approved. Approved prices and eligible project savings
              are shown before ordering. Product eligibility, minimum prices and supplier restrictions apply.
            </p>
          </div>
        </section>
      ) : (
        <section className="panel" style={{ margin: '40px 0 18px', display: 'grid', gap: 10 }}>
          <h2 style={{ fontSize: 34 }}>
            {app?.status === 'pending'
              ? 'Your trade application is in review'
              : app?.status === 'needs_info'
                ? 'We need a little more information'
                : app?.status === 'revoked' ? 'Trade approval withdrawn' : 'Trade pricing for businesses'}
          </h2>
          <p className="mute">
            {app?.status === 'pending'
              ? `We're checking ${app.businessName}. Trade prices appear here after approval.`
              : app?.status === 'needs_info'
                ? app.reviewNote || 'Check your email for what we need.'
                : app?.status === 'revoked' ? 'Contact Monica to discuss your account.' : 'Verified trade accounts see approved prices on eligible pieces, qualifying project savings and client quotes.'}
          </p>
          {app?.status !== 'pending' && app?.status !== 'revoked' && (
            <button className="btn btn-ink" style={{ justifySelf: 'start' }} onClick={() => ctx.go('trade')}>
              Apply for trade
            </button>
          )}
        </section>
      )}

      <div className="g2" style={{ margin: '18px 0 60px' }}>
        <div className="panel">
          <h3>Quote requests</h3>
          {quotes.length ? (
            <table className="t" style={{ marginTop: 8 }}>
              <thead>
                <tr>
                  <th>Reference</th>
                  <th>Project</th>
                  <th className="r">Subtotal</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {quotes.map((r) => (
                  <tr key={r.reference}>
                    <td className="mono">{r.reference}</td>
                    <td>{r.projectName}</td>
                    <td className="r num">{fmt(r.subtotal / 100)}</td>
                    <td>
                      {r.invoiceUrl ? (
                        <a href={r.invoiceUrl} target="_blank" rel="noopener">
                          {status[r.status] || r.status}
                        </a>
                      ) : (
                        status[r.status] || r.status
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="help">No quote requests yet. Fill a project in your tray and request a final quote.</p>
          )}
        </div>

        <div className="panel">
          <h3>Client quotes</h3>
          {cqs.length ? (
            <div style={{ display: 'grid', gap: 2, marginTop: 8 }}>
              {cqs.map((q) => (
                <div
                  key={q.slug}
                  className="sumrow"
                  style={{ borderBottom: '1px solid var(--line)', padding: '10px 0' }}
                >
                  <span>
                    {q.title}
                    <br />
                    <small className="mute">
                      {q.number} · {q.clientName} · {cqStatus[q.status]}
                      {q.approval ? ` by ${q.approval.name}` : ''}
                    </small>
                  </span>
                  <span className="row" style={{ gap: 6 }}>
                    <button
                      className="btn btn-line btn-sm"
                      onClick={() => copyText(`${location.origin}/trade#q/${q.slug}`, ctx.toast)}
                    >
                      Copy link
                    </button>
                    <button
                      className="btn btn-line btn-sm"
                      onClick={() => {
                        location.hash = `q/${q.slug}`;
                      }}
                    >
                      Open
                    </button>
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="help">
              {me.verified
                ? 'Create one from your tray: price a project, add your markup, send one link.'
                : 'Client quotes open with a verified trade account.'}
            </p>
          )}
        </div>
      </div>

      {v2?.creatorEnrollment ? (
        <section style={{ display: 'grid', gap: 18, marginBottom: 24 }}>
          <h2 style={{ fontSize: 38 }}>Referrals &amp; earnings</h2>
          <ProgramHubV2 site="trade" />
          <TeamPanel />
        </section>
      ) : (
        <PartnerPanel ctx={ctx} />
      )}
      <div style={{ height: 40 }} />
    </main>
  );
}
