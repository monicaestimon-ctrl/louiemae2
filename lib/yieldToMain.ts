/** Yield back to the browser event loop between heavy startup stages so input and paint stay responsive. */
export function yieldToMain(): Promise<void> {
  const sched = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (typeof sched?.yield === 'function') return sched.yield();
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}
