import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueries } from 'convex/react';
import type { FunctionReturnType } from 'convex/server';
import { api } from '../convex/_generated/api';
import type { DiscoveryRequest } from '../lib/holmDiscoveryFilters';
import { discoveryPageChain } from '../lib/holmDiscoveryPages';

type Page = FunctionReturnType<typeof api.holmDiscoveryQuery.page>;
const LEGACY_SERVER_DEFAULT_REFRESH_MS = 30_000;
const MIN_IDLE_REFRESH_MS = 300_000;
const MAX_REFRESH_MS = 900_000;

/**
 * Bound idle client refresh to 5–15 minutes while preserving real imminent
 * scheduled offer expiries (< 5 min). Server price authority remains intact at
 * quote and checkout.
 */
function clientRefreshDelayMs(serverRefreshAfterMs: number): number {
  if (!Number.isFinite(serverRefreshAfterMs)) return MIN_IDLE_REFRESH_MS;
  if (serverRefreshAfterMs < MIN_IDLE_REFRESH_MS && serverRefreshAfterMs !== LEGACY_SERVER_DEFAULT_REFRESH_MS) {
    return Math.max(100, serverRefreshAfterMs);
  }
  return Math.min(Math.max(MIN_IDLE_REFRESH_MS, serverRefreshAfterMs), MAX_REFRESH_MS);
}

const isDocumentVisible = () =>
  typeof document === 'undefined' ? true : !document.hidden && document.visibilityState !== 'hidden';

/** The caller must mount this under the viewer-owned catalog boundary. The key
 * also prevents an old filter's results from appearing during a state reset. */
export function useDiscoveryPages(request: DiscoveryRequest, viewerKey: string, enabled: boolean) {
  const requestKey = JSON.stringify(request);
  const stableRequest = useMemo(() => JSON.parse(requestKey) as DiscoveryRequest, [requestKey]);
  const key = JSON.stringify([requestKey, viewerKey, enabled]);
  // This token only invalidates query caching. The server's own clock remains
  // the sole price authority; new visitors must not reuse a long-lived token 0.
  const [state, setState] = useState(() => ({ key, cursors: [null] as (string | null)[], refresh: Date.now() }));
  const [visible, setVisible] = useState(isDocumentVisible);
  const nextRefreshAtRef = useRef<number>(Infinity);
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const handleVisibilityChange = () => {
      const nextVisible = isDocumentVisible();
      setVisible(nextVisible);
      if (nextVisible && nextRefreshAtRef.current <= Date.now()) {
        nextRefreshAtRef.current = Infinity;
        setState(previous => previous.key !== key ? previous : { ...previous, refresh: Math.max(Date.now(), previous.refresh + 1) });
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [key]);
  const current = state.key === key ? state : { key, cursors: [null], refresh: state.refresh + 1 };
  if (state.key !== key) setState(current);
  const queries = useMemo(() => Object.fromEntries(enabled ? current.cursors.map((cursor, index) => [String(index), {
    query: api.holmDiscoveryQuery.page,
    args: { request: stableRequest, cursor, pageSize: 24, refreshToken: current.refresh },
  }]) : []), [enabled, current.cursors, current.refresh, stableRequest]);
  const results = useQueries(queries);
  const chain = discoveryPageChain(current.cursors, current.cursors.map((_, index) => results[String(index)] as Page | Error | undefined));
  // A suffix request must not restart the lifetime of already accepted prices.
  // Each immutable response gets one receipt deadline for this query epoch.
  const deadlineState = useRef<{ key: string; refresh: number; responses: WeakMap<object, number> } | null>(null);
  // Subscriptions whose upstream continuation changed must be discarded; the
  // pure chain evaluator already excludes their rows in this same render.
  if (state.key === key && !chain.pending && !chain.error && !chain.unavailable && chain.accepted < current.cursors.length) {
    setState({ ...current, cursors: current.cursors.slice(0, Math.max(1, chain.accepted)) });
  }
  useEffect(() => {
    if (!enabled || chain.error || chain.unavailable || !chain.accepted) {
      nextRefreshAtRef.current = Infinity;
      return;
    }
    if (deadlineState.current?.key !== key || deadlineState.current.refresh !== current.refresh)
      deadlineState.current = { key, refresh: current.refresh, responses: new WeakMap() };
    const deadlines = deadlineState.current.responses;
    let refreshAt = Infinity;
    for (let index = 0; index < chain.accepted; index++) {
      const page = results[String(index)] as Page;
      let deadline = deadlines.get(page);
      if (deadline === undefined) {
        deadline = Date.now() + clientRefreshDelayMs(page.refreshAfterMs);
        deadlines.set(page, deadline);
      }
      refreshAt = Math.min(refreshAt, deadline);
    }
    nextRefreshAtRef.current = refreshAt;
    if (!visible) return;
    const timer = window.setTimeout(() => setState(previous => previous.key !== key ? previous : { ...previous, refresh: Math.max(Date.now(), previous.refresh + 1) }), Math.max(0, refreshAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [enabled, visible, key, current.refresh, chain.error, chain.unavailable, chain.accepted, results]);
  const loadMore = () => {
    if (!enabled || chain.pending || chain.error || chain.unavailable || chain.nextCursor === null) return;
    const next = chain.nextCursor;
    setState(previous => previous.key !== key ? previous : { ...previous, cursors: [...previous.cursors.slice(0, chain.accepted), next] });
  };
  const retry = () => setState(previous => ({ key, cursors: [null], refresh: Math.max(Date.now(), previous.refresh + 1) }));
  return { ...chain, loadMore, retry, enabled };
}
