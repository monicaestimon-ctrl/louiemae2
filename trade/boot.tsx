import { loadModule, showStartupFailure } from '../lib/moduleRecovery';
import { yieldToMain } from '../lib/yieldToMain';
import type { Root } from 'react-dom/client';

function loadEager<T>(load: () => Promise<T>): Promise<T> {
  const promise = loadModule(load);
  // Prevent unhandledrejection if an earlier startup stage fails before this promise is awaited.
  promise.catch(() => {});
  return promise;
}

/**
 * Only the home route with the pre-rendered #holm-shell is styled by inline critical.css.
 * Any non-home hash (#discover, #boards, #account, #hub, #partner-terms, etc.) or missing
 * #holm-shell must await app.css before rendering to prevent FOUC.
 */
function isCoveredByStartupShell(): boolean {
  const route = window.location.hash.slice(1).split('?')[0];
  const isHomeRoute = !route || route === 'home';
  return isHomeRoute && document.getElementById('holm-shell') !== null;
}

async function start() {
  // Request app.css and every startup chunk at once so they download in parallel; each stage
  // below then awaits its chunk (JS chunks bounded by loadModule's 10s timeout) and yields to the main
  // thread (scheduler.yield, else a setTimeout(0) task) before the next stage's work.
  // Decide once, before any await: the home route with #holm-shell renders on critical.css
  // and must not wait for app.css, but a later app.css failure must still win over React.
  const coveredByShell = isCoveredByStartupShell();
  // On the shell-covered home route the page is already usable on critical.css, so a merely
  // slow app.css must not tear it down: only a real load error (HTTP/network) is fatal there,
  // with no stall timeout. Every other route waits for app.css under loadModule's timeout.
  const appCssPromise = coveredByShell ? import('./app.css') : loadEager(() => import('./app.css'));
  const reactPromise = loadEager(() => import('react'));
  const reactDomPromise = loadEager(() => import('react-dom/client'));
  const convexPromise = loadEager(() => import('../lib/convexBoot'));
  const shellPromise = loadEager(() => import('./LiveShell'));

  let appCssFailed = false;
  let reactRoot: Root | null = null;
  if (coveredByShell) {
    // Whether app.css fails before or after React commits, tear React down first so the
    // recovery screen is the only content left in #root and React never re-renders over it.
    void appCssPromise.catch((error: unknown) => {
      appCssFailed = true;
      try {
        reactRoot?.unmount();
      } finally {
        reactRoot = null;
        showStartupFailure(error);
      }
    });
  }

  const [{ StrictMode, createElement, startTransition }, { createRoot }] = await Promise.all([
    reactPromise,
    reactDomPromise,
  ]);
  await yieldToMain();

  const { createConvexClient, ConvexAuthProvider } = await convexPromise;
  const client = createConvexClient();
  await yieldToMain();

  const { LiveShell, TradeBoundary } = await shellPromise;
  await yieldToMain();

  // Every non-home route (and home without #holm-shell) is unstyled until app.css applies.
  if (!coveredByShell) await appCssPromise;
  if (appCssFailed) return;

  startTransition(() => {
    if (appCssFailed) return;
    reactRoot = createRoot(document.getElementById('root')!);
    reactRoot.render(
      createElement(
        StrictMode,
        null,
        createElement(
          TradeBoundary,
          null,
          createElement(ConvexAuthProvider, { client, children: createElement(LiveShell) })
        )
      )
    );
  });
}

void start().catch(showStartupFailure);
