import { showStartupFailure } from '../lib/moduleRecovery';
import { yieldToMain } from '../lib/yieldToMain';

async function start() {
  // Load secondary HOLM stylesheet in parallel without blocking WebSocket/app boot:
  // critical.css is already inlined for the header, hero film, and mobile tab bar.
  void import('./app.css');

  const reactPromise = import('react');
  const reactDomPromise = import('react-dom/client');
  const convexPromise = import('../lib/convexBoot');
  const shellPromise = import('./LiveShell');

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
