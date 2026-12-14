// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });
async function jobs(background: string | undefined, catalog: string | undefined, cjWorkers?: string) {
  vi.stubEnv('BACKGROUND_MONITORING_ENABLED', background);
  vi.stubEnv('CATALOG_FRESHNESS_ENABLED', catalog);
  vi.stubEnv('CJ_WORKERS_ENABLED', cjWorkers);
  vi.resetModules();
  const { default: crons } = await import('./crons');
  // Convex uses this internal serializer when registering schedules; it is omitted from public typings.
  return JSON.parse((crons as unknown as { export(): string }).export());
}
it('enables catalog freshness without resuming paused supplier monitoring', async () => {
  const configured = await jobs('false', 'true');
  expect(configured).toHaveProperty('refresh-catalog-freshness');
  expect(configured).not.toHaveProperty('monitor-cj-pricing');
  expect(configured).not.toHaveProperty('refresh-due-product-health');
  expect(configured).toHaveProperty('expire-checkout-intents');
});
it('preserves existing behavior when the catalog override is unset', async () => {
  expect(await jobs('true', undefined)).toHaveProperty('refresh-catalog-freshness');
  expect(await jobs('false', undefined)).not.toHaveProperty('refresh-catalog-freshness');
});
it('allows a scoped catalog pause without stopping other enabled monitoring', async () => {
  const configured = await jobs('true', 'false');
  expect(configured).not.toHaveProperty('refresh-catalog-freshness');
  expect(configured).toHaveProperty('monitor-cj-pricing');
});
it('defaults CJ worker crons OFF, enables them explicitly with CJ_WORKERS_ENABLED=true, and registers right-sized schedules', async () => {
  const defaultJobs = await jobs('false', 'false', undefined);
  expect(defaultJobs).not.toHaveProperty('backfill-cj-sourcing-jobs');
  expect(defaultJobs).not.toHaveProperty('dispatch-cj-sourcing-jobs');
  expect(defaultJobs).not.toHaveProperty('sync-cj-inventory');
  expect(defaultJobs).toHaveProperty('data-lifecycle-cleanup');
  expect(defaultJobs['data-lifecycle-cleanup'].schedule).toEqual({ type: 'interval', hours: 6 });
  expect(defaultJobs['delivery-request-retention'].schedule).toEqual({ type: 'interval', hours: 1 });
  expect(defaultJobs['v2-alerts'].schedule).toEqual({ type: 'interval', minutes: 30 });
  expect(defaultJobs['v2-variant-alerts'].schedule).toEqual({ type: 'interval', hours: 4 });
  expect(defaultJobs['sync-klaviyo-waitlist'].schedule).toEqual({ type: 'interval', minutes: 10 });
  expect(defaultJobs['tier-daily-chicago'].schedule).toEqual({ type: 'cron', cron: '15 5,6 * * *' });
  expect(defaultJobs['payout-run-chicago'].schedule).toEqual({ type: 'cron', cron: '0 14,15 * * *' });

  const cjEnabledJobs = await jobs('false', 'false', 'true');
  expect(cjEnabledJobs).toHaveProperty('backfill-cj-sourcing-jobs');
  expect(cjEnabledJobs['backfill-cj-sourcing-jobs'].schedule).toEqual({ type: 'interval', hours: 1 });
  expect(cjEnabledJobs).toHaveProperty('dispatch-cj-sourcing-jobs');
  expect(cjEnabledJobs).toHaveProperty('sync-cj-inventory');
});
