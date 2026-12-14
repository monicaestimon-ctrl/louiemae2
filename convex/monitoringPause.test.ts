// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });
const paused = ['refresh-due-product-health', 'monitor-cj-pricing'];
const cjWorkers = ['backfill-cj-sourcing-jobs', 'dispatch-cj-sourcing-jobs', 'sync-cj-inventory'];
const preserved = ['sync-klaviyo-waitlist', 'reconcile-klaviyo-consent', 'sync-cj-tracking', 'recover-stale-cj-webhooks', 'data-lifecycle-cleanup', 'v2-alerts', 'v2-variant-alerts'];
it.each([undefined, 'false'])('pauses monitoring with flag %s while preserving operational jobs and defaulting CJ workers off', async (value) => {
  vi.stubEnv('BACKGROUND_MONITORING_ENABLED', value);
  vi.stubEnv('CJ_WORKERS_ENABLED', undefined);
  vi.stubEnv('CONVEX_SITE_URL', 'https://blessed-rabbit-457.convex.site');
  vi.resetModules();
  const { default: crons } = await import('./crons');
  const jobs = JSON.parse((crons as unknown as { export(): string }).export());
  for (const name of [...paused, ...cjWorkers]) expect(jobs).not.toHaveProperty(name);
  for (const name of preserved) expect(jobs).toHaveProperty(name);
});
it('can explicitly resume monitoring and CJ workers without changing operational jobs', async () => {
  vi.stubEnv('BACKGROUND_MONITORING_ENABLED', 'true');
  vi.stubEnv('CJ_WORKERS_ENABLED', 'true');
  vi.stubEnv('CONVEX_SITE_URL', 'https://blessed-rabbit-457.convex.site');
  vi.stubEnv('CHAT_UPLOAD_CANARY_ENABLED', 'true');
  vi.stubEnv('CHAT_QUALITY_CANARY_ENABLED', 'true');
  vi.resetModules();
  const { default: crons } = await import('./crons');
  const jobs = JSON.parse((crons as unknown as { export(): string }).export());
  for (const name of [...paused, ...cjWorkers, ...preserved]) expect(jobs).toHaveProperty(name);
});
