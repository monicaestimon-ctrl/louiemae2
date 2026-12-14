import { showStartupFailure } from './lib/moduleRecovery';
import { yieldToMain } from './lib/yieldToMain';

async function start() {
  // Evaluate runtime chunks in yielded macrotasks so V8 cannot coalesce React,
  // Convex, and App module evaluation into a single long task on mobile CPUs.
  const [{ StrictMode, createElement, startTransition }, { createRoot }] = await Promise.all([
    import('react'),
    import('react-dom/client'),
  ]);
  await yieldToMain();

  const { createConvexClient, ConvexAuthProvider } = await import('./lib/convexBoot');
  await yieldToMain();

  const convex = createConvexClient();
  await yieldToMain();

  const [{ default: App }, { ErrorBoundary }] = await Promise.all([
    import('./App'),
    import('./components/ErrorBoundary'),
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
