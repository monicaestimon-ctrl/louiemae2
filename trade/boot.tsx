import { loadModule, showStartupFailure } from '../lib/moduleRecovery';
import { yieldToMain } from '../lib/yieldToMain';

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
  // Kick off app.css and all startup chunks eagerly in parallel so they download together,
  // while staging awaits across yielded macrotasks and bounding every chunk with the 10s timeout.
  const appCssPromise = loadEager(() => import('./app.css'));
  const reactPromise = loadEager(() => import('react'));
  const reactDomPromise = loadEager(() => import('react-dom/client'));
  const convexPromise = loadEager(() => import('../lib/convexBoot'));
  const shellPromise = loadEager(() => import('./LiveShell'));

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

  if (isCoveredByStartupShell()) {
    // On home with #holm-shell, critical.css covers the visible hero while app.css finishes;
    // still surface stylesheet load failures cleanly with no unhandled rejection.
    void appCssPromise.catch(showStartupFailure);
  } else {
    await appCssPromise;
  }

  startTransition(() => {
    createRoot(document.getElementById('root')!).render(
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
