// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { catalog, dryRun, validateRelease } from './house-rollout.mjs';

it('reads each original, additional and planning option once without mutations', async () => {
  const query = vi.fn(async (_ref, args) => args.productId ? catalog.find((r: { productId: string }) => r.productId === args.productId) : {});
  const mutation = vi.fn();
  const report = await dryRun({ query, mutation }, '95206');
  expect(report.rows).toEqual(catalog);
  expect(new Set(report.rows.map(r => r.productId)).size).toBe(299);
  expect(query).toHaveBeenCalledTimes(300);
  expect(mutation).not.toHaveBeenCalled();
  for (const [group, count] of [['ashcroft_original', 74], ['ashcroft_additional', 21], ['zuo_planning', 204]] as const) {
    expect(report.rows.filter(r => r.group === group)).toHaveLength(count);
  }
});

it('accepts explicit reviewed options only, rejecting duplicates, substitutions, wrong targets and additional items', () => {
  const deployment = 'https://fixture.convex.cloud', zip = '95206';
  const reviewed = catalog.map((row: { group: string }) => ({ ...row, reason: 'Fixture owner decision', reviewHash: 'a'.repeat(64) }));
  const items = reviewed.filter((r: { group: string }) => r.group !== 'ashcroft_additional');
  const file = { deployment, zip, items };
  expect(validateRelease(file, deployment, zip)).toHaveLength(278);
  for (const invalid of [{ ...file, deployment: 'wrong' }, { ...file, zip: '10001' }, { ...file, items: [] },
    { ...file, items: reviewed.slice(0, 1) }, { ...file, items: [items[0], items[0]] },
    { ...file, items: [{ ...items[0], variantId: 'other' }] }, { ...file, items: [{ ...items[0], reviewHash: null }] }])
    expect(() => validateRelease(invalid, deployment, zip)).toThrow();
});
