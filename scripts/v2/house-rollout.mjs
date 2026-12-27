import { ConvexHttpClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL, URL } from 'node:url';

export const catalog = JSON.parse(readFileSync(new URL('../../docs/house-trade-catalog-20261226.json', import.meta.url))).products;
const counts = { ashcroft_original: 74, ashcroft_additional: 21, zuo_planning: 204 };
const index = new Map(catalog.map(row => [row.productId, row]));
if (index.size !== 299 || catalog.length !== 299 ||
  Object.entries(counts).some(([group, count]) => catalog.filter(row => row.group === group).length !== count))
  throw Error('Unexpected checklist population. Reconcile the source before rollout.');

export function validateRelease(file, deployment, zip) {
  if (file.deployment !== deployment || file.zip !== zip || !Array.isArray(file.items) || !file.items.length ||
      file.items.length > 278 || new Set(file.items.map(item => item.productId)).size !== file.items.length)
    throw Error('Release must explicitly select distinct options for the same deployment and ZIP');
  return file.items.map(({ productId, variantId, reviewHash, reason }) => {
    const row = index.get(productId);
    if (!row || row.variantId !== variantId || row.group === 'ashcroft_additional' ||
        typeof reviewHash !== 'string' || !/^[a-f0-9]{64}$/.test(reviewHash) ||
        typeof reason !== 'string' || reason.trim().length < 10 || reason.length > 1000)
      throw Error('Every selected option requires its original IDs, ready review hash and release note');
    return { productId, variantId, expectedHash: reviewHash, reason, zip };
  });
}

const ref = makeFunctionReference;
export async function dryRun(client, zip) {
  const inventory = await client.query(ref('houseRolloutInventory:health'), {});
  const rows = [];
  for (const { productId, variantId, name, group } of catalog) {
    try {
      const row = await client.query(ref('houseRollout:review'), { productId, variantId, zip });
      if (row.productId !== productId || row.variantId !== variantId || row.group !== group) throw Error('Checklist mismatch');
      rows.push(row);
    } catch (error) {
      // Never treat a failed read as a valid qualification decision.
      if (!rows.length) throw error;
      rows.push({ productId, variantId, name, group, status: 'read-error', reasons: [error.message], reviewHash: null });
    }
  }
  return { inventory, rows };
}

async function main() {
  const { values } = parseArgs({ options: { zip: { type: 'string' }, out: { type: 'string' },
    execute: { type: 'string' }, 'confirm-deployment': { type: 'string' } } });
  const { zip, out, execute } = values;
  const deployment = process.env.HOUSE_CONVEX_URL;
  if (!/^https:\/\/[a-z0-9-]+\.convex\.cloud$|^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(deployment ?? '') ||
      !process.env.HOUSE_STAFF_TOKEN || !/^\d{5}$/.test(zip ?? '') || !out ||
      (execute !== undefined && (!execute || values['confirm-deployment'] !== deployment)) ||
      (!execute && values['confirm-deployment'] !== undefined))
    throw Error('Set HOUSE_CONVEX_URL and HOUSE_STAFF_TOKEN. Use --zip 12345 --out PRIVATE_FILE. Execution also requires --execute FILE --confirm-deployment URL.');
  const client = new ConvexHttpClient(deployment, { logger: false });
  client.setAuth(process.env.HOUSE_STAFF_TOKEN);
  const header = { deployment, zip, startedAt: new Date().toISOString() };
  if (!execute) {
    const result = await dryRun(client, zip);
    writeFileSync(out, JSON.stringify({ ...header, ...result }, null, 2), { flag: 'wx', mode: 0o600 });
    for (const group of Object.keys(counts)) {
      const summary = {};
      for (const row of result.rows.filter(r => r.group === group)) summary[row.status] = (summary[row.status] ?? 0) + 1;
      console.log(group, summary);
    }
    if (result.rows.some(row => row.status === 'read-error')) process.exitCode = 1;
    return;
  }
  const items = validateRelease(JSON.parse(readFileSync(execute, 'utf8')), deployment, zip);
  writeFileSync(out, JSON.stringify(header) + '\n', { flag: 'wx', mode: 0o600 });
  for (const item of items) {
    let result;
    try {
      result = await client.mutation(ref('houseRollout:activate'), item);
    } catch (error) {
      result = { productId: item.productId, error: error.message, reconcileBeforeRetry: true };
      process.exitCode = 1;
    }
    writeFileSync(out, JSON.stringify(result) + '\n', { flag: 'a' });
    if (result.reconcileBeforeRetry) break;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
