import { loadModule, showStartupFailure } from './lib/moduleRecovery';
import { yieldToMain } from './lib/yieldToMain';

function loadEager<T>(load: () => Promise<T>): Promise<T> {
  const promise = loadModule(load);
  // Prevent unhandledrejection if an earlier startup stage fails before this promise is awaited.
  promise.catch(() => {});
  return promise;
}

async function start() {
  // Kick off all startup chunk fetches eagerly in parallel so there is no network waterfall,
  // while staging awaits across yielded macrotasks so V8 cannot coalesce React, Convex, and
  // App evaluation into a single long task on mobile CPUs. Every chunk is bounded by loadModule.
  const reactPromise = loadEager(() => import('react'));
  const reactDomPromise = loadEager(() => import('react-dom/client'));
  const convexPromise = loadEager(() => import('./lib/convexBoot'));
  const appPromise = loadEager(() => import('./App'));
  const errorBoundaryPromise = loadEager(() => import('./components/ErrorBoundary'));

  const [{ StrictMode, createElement, startTransition }, { createRoot }] = await Promise.all([
    reactPromise,
    reactDomPromise,
  ]);
  await yieldToMain();

  const { createConvexClient, ConvexAuthProvider } = await convexPromise;
  await yieldToMain();

  const convex = createConvexClient();
  await yieldToMain();

  const [{ default: App }, { ErrorBoundary }] = await Promise.all([
    appPromise,
    errorBoundaryPromise,
  ]);
  await yieldToMain();

  // A transition renders in short slices that give the browser back its main thread in between,
  // so taps and scrolls on the already-painted hero stay responsive while the app builds.
  startTransition(() => {
    createRoot(document.getElementById('root')!).render(
      createElement(
        StrictMode,
        null,
        createElement(
          ErrorBoundary,
          null,
          createElement(ConvexAuthProvider, { client: convex, children: createElement(App) })
        )
      )
    );
  });
}

void start().catch(showStartupFailure);
