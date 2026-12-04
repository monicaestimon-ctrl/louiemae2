import React, { useState } from 'react';
import { useMutation, useQuery } from 'convex/react';
import type { Id } from '../../convex/_generated/dataModel';
import { api } from '../../convex/_generated/api';
import { customerMessage } from '../../lib/errors';

type Selection =
  | { reservationId: Id<'ordInventoryReservations'> }
  | { legacyHoldId: Id<'legacyAshcroftInventoryHolds'>; sku: string; units: number };

export default function InventoryCommitments(props: { variantId: Id<'catVariants'> } | { legacySku: string }) {
  const data = useQuery(api.ordInventory.pending, props);
  const reconcile = useMutation(api.ordInventory.reconcile);
  const [selected, setSelected] = useState<Selection | null>(null);
  const [revision, setRevision] = useState<Id<'catStockRevisions'> | null>(null);
  const [feedId, setFeedId] = useState<Id<'ashcroftInventoryFeeds'> | null>(null);
  const [evidence, setEvidence] = useState(''),
    [note, setNote] = useState('');
  const [acknowledgedAt, setAcknowledgedAt] = useState('');
  const [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [retry, setRetry] = useState<{ payload: string; key: string } | null>(null);
  if (!data) return <p role="status">Loading inventory commitments…</p>;
  const legacySelection = selected && 'legacyHoldId' in selected ? selected : null;
  const legacyRows = data.legacyRows;
  const selectionExists = selected && ('legacyHoldId' in selected
    ? legacyRows.some(r => r.id === selected.legacyHoldId && r.sku === selected.sku && r.units === selected.units)
    : data.rows.some(r => r.id === selected.reservationId));
  const stale = !!selected && (!selectionExists || revision !== data.currentRevisionId || feedId !== data.currentAshcroftFeedId);
  const ashcroft = data.supplierCode === 'ashcroft';
  const sourceReady = (ashcroft ? !!feedId : !!revision) && (!legacySelection || data.ashcroftSource?.quantity != null);
  const acknowledgementTime = Date.parse(acknowledgedAt);
  const select = (selection: Selection) => {
    setSelected(selection);
    setRevision(data.currentRevisionId);
    setFeedId(data.currentAshcroftFeedId);
    setEvidence('');
    setNote('');
    setAcknowledgedAt('');
    setConfirmed(false);
    setMessage('');
    setRetry(null);
  };
  const allocations = [
    ...legacyRows.map(row => ({
      id: row.id,
      selection: { legacyHoldId: row.id, sku: row.sku, units: row.units },
      label: `${row.units} selling unit(s) · legacy checkout ${row.retailCheckoutId} · SKU ${row.sku}${row.paymentReference ? ` · payment ref ${row.paymentReference}` : ''}`,
    })),
    ...data.rows.map(row => ({
      id: row.id,
      selection: { reservationId: row.id },
      label: `${row.packs} ${ashcroft ? 'selling unit(s)' : 'pack(s)'} · checkout ${row.intentId} · ${ashcroft
        ? row.inventoryBasis === 'ashcroft_selling_unit' ? `SKU ${row.supplierSku}` : 'Selling-unit basis needs review'
        : `${row.piecesPerPack ?? 'Unknown'} pieces per pack`}`,
    })),
  ];
  return (
    <details className="border p-3 mt-4 break-words">
      <summary>Paid inventory commitments awaiting supplier reconciliation</summary>
      <p>
        Paid quantities remain deducted until a newer verified supplier count accounts for the
        allocation. An internal checkout hold does not reserve supplier stock. A new feed alone does
        not release these commitments.
      </p>
      {ashcroft && (data.ashcroftSource ? <p>
        Latest supplier feed: {data.ashcroftSource.source} · observed {new Date(data.ashcroftSource.observedAt).toLocaleString()}
        {' · '}expires {new Date(data.ashcroftSource.validUntil).toLocaleString()}
        {' · '}supplier count: {data.ashcroftSource.quantity ?? 'Unknown'} selling units before our commitments.
      </p> : <p>No Ashcroft supplier feed is available. Missing inventory cannot establish availability.</p>)}
      {!allocations.length && <p>No unreconciled paid commitments for this {'legacySku' in props ? 'SKU' : 'variant'}.</p>}
      <ul>
        {allocations.map((row) => (
          <li key={row.id}>
            {row.label}
            {data.canReconcile && (
              <button
                className="border p-1 m-1 max-w-full break-all"
                disabled={busy}
                onClick={() => select(row.selection)}
              >
                Review allocation {row.id}
              </button>
            )}
          </li>
        ))}
      </ul>
      {(data.hasMore || data.legacyHasMore) && (
        <p>
          Up to 50 pending allocations from each checkout flow are shown. Further entries appear as these are
          reconciled.
        </p>
      )}
      {selected && data.canReconcile && (
        <form
          className="space-y-2"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!sourceReady || stale || !confirmed || (legacySelection && !Number.isFinite(acknowledgementTime))) return;
            setBusy(true);
            setMessage('');
            try {
              const args = {
                ...('legacyHoldId' in selected ? {
                  legacyHoldId: selected.legacyHoldId,
                  legacyAcknowledgement: { sku: selected.sku, units: selected.units, acknowledgedAt: acknowledgementTime },
                } : selected),
                ...(ashcroft ? { expectedAshcroftFeedId: feedId! } : { expectedRevisionId: revision! }),
                evidence,
                note,
                confirmed,
              };
              const payload = JSON.stringify(args);
              const key = retry?.payload === payload ? retry.key : globalThis.crypto.randomUUID();
              setRetry({ payload, key });
              await reconcile({ ...args, requestKey: key });
              setSelected(null);
              setConfirmed(false);
              setMessage('Supplier allocation reconciled.');
            } catch (error) {
              setMessage(customerMessage(error));
            } finally {
              setBusy(false);
            }
          }}
        >
          <p>
            Selected allocation: {'legacyHoldId' in selected ? selected.legacyHoldId : selected.reservationId}. Current {ashcroft ? 'Ashcroft feed' : 'stock revision'}: {(ashcroft ? feedId : revision) ?? 'Missing'}.
          </p>
          {legacySelection && <p>
            Review Ashcroft’s acknowledgement of {legacySelection.units} selling unit(s) of SKU {legacySelection.sku} for this order.
          </p>}
          <label className="block">
            Supplier allocation evidence reference
            <input
              className="border block"
              required
              minLength={3}
              maxLength={1000}
              value={evidence}
              onChange={(e) => setEvidence(e.target.value)}
            />
          </label>
          {legacySelection && <label className="block">
            Supplier acknowledgement date and time (local time)
            <input
              type="datetime-local"
              step={1}
              className="border block"
              required
              value={acknowledgedAt}
              onChange={e => setAcknowledgedAt(e.target.value)}
            />
          </label>}
          <label className="block">
            Reconciliation note
            <textarea
              className="border block"
              required
              minLength={3}
              maxLength={1000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <label className="block">
            <input
              type="checkbox"
              required
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />{' '}
            I verified that this newer {ashcroft ? 'Ashcroft selling-unit inventory' : 'warehouse available-to-sell'} count already accounts for this exact paid allocation.
          </label>
          {stale && (
            <p role="alert">
              Stock or allocation changed. Review the allocation again before saving; your current
              notes remain above.
            </p>
          )}
          <button disabled={busy || stale || !sourceReady || !confirmed || (!!legacySelection && !Number.isFinite(acknowledgementTime))} className="border p-2">
            {busy ? 'Saving…' : 'Reconcile supplier allocation'}
          </button>
        </form>
      )}
      {message && <p role="status">{message}</p>}
    </details>
  );
}


export function LegacyInventoryLookup() {
  const [draft, setDraft] = useState('');
  const [sku, setSku] = useState('');
  return <section className="space-y-3">
    <h3>Legacy Ashcroft inventory commitments</h3>
    <form onSubmit={event => { event.preventDefault(); setSku(draft.trim()); }}>
      <label>Ashcroft SKU<input className="block border p-2" required maxLength={100} value={draft} onChange={event => setDraft(event.target.value)} /></label>
      <button className="border p-2" type="submit" disabled={!draft.trim()}>Find paid commitments</button>
    </form>
    {sku && <InventoryCommitments key={sku} legacySku={sku} />}
  </section>;
}
