// S40: read-only rollback fallback verification (docs/production-v2/05-release-decisions-runbooks.md §6).
// Queries only public read-only Convex endpoints to verify launch flags are off and the store
// has fallen back safely without mutating data or invoking Stripe.
//
// Usage:
//   node scripts/v2/verify-rollback-fallback.mjs --convex-url https://<deployment>.convex.cloud
//     [--expect-off zuoCheckout,delivery,tradeCheckout,...]
//     [--allow-planning]
//     [--check-v2-endpoint]
//     [--site-url https://<deployment>.convex.site]

import { URL, fileURLToPath } from 'node:url';

export const DEFAULT_OFF_FLAGS = [
  'zuoCheckout',
  'delivery',
  'tradeCheckout',
  'tradeOnly',
  'creatorEnrollment',
  'retailLinks',
  'ledger',
  'credit',
  'payouts',
];

export function parseArgs(argv) {
  const opts = {
    convexUrl: process.env.CONVEX_URL || process.env.VITE_CONVEX_URL || '',
    siteUrl: '',
    expectOff: [...DEFAULT_OFF_FLAGS],
    allowPlanning: false,
    checkV2Endpoint: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--convex-url') opts.convexUrl = argv[++i] || '';
    else if (arg === '--site-url') opts.siteUrl = argv[++i] || '';
    else if (arg === '--expect-off') {
      const raw = argv[++i] || '';
      opts.expectOff = raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === '--allow-planning') opts.allowPlanning = true;
    else if (arg === '--check-v2-endpoint') opts.checkV2Endpoint = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

function normalizeOrigin(raw, label) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Invalid ${label}: expected an https URL`);
  }
  if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
    throw new Error(`${label} must use https`);
  }
  return url.origin;
}

async function convexQuery(fetchImpl, convexOrigin, path, args = {}) {
  const res = await fetchImpl(`${convexOrigin}/api/query`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, args, format: 'json' }),
  });
  if (!res.ok) {
    throw new Error(`Query ${path} failed with HTTP ${res.status}`);
  }
  const body = await res.json();
  if (body?.status !== 'success') {
    throw new Error(`Query ${path} returned ${body?.status || 'error'}: ${body?.errorMessage || 'unknown'}`);
  }
  return body.value;
}

export async function verifyRollbackFallback(options, fetchImpl = globalThis.fetch) {
  if (!options.convexUrl) {
    throw new Error('Provide --convex-url https://<deployment>.convex.cloud (or set CONVEX_URL)');
  }
  const convexOrigin = normalizeOrigin(options.convexUrl, 'convex-url');
  const siteOrigin = options.siteUrl
    ? normalizeOrigin(options.siteUrl, 'site-url')
    : convexOrigin.replace('.convex.cloud', '.convex.site');

  const checks = [];
  const expectOff = options.expectOff?.length ? options.expectOff : DEFAULT_OFF_FLAGS;

  // 1. Read public v2 flag states.
  const flags = await convexQuery(fetchImpl, convexOrigin, 'v2Admin:publicFlags', {});
  const stillOn = expectOff.filter((key) => flags?.[key] !== false);
  checks.push({
    name: 'public_flags_off',
    passed: stillOn.length === 0,
    detail:
      stillOn.length === 0
        ? `All ${expectOff.length} expected rollback flags are false.`
        : `Flags still enabled or missing: ${stillOn.join(', ')}`,
  });

  // 2. Verify delivery estimator availability matches fallback when delivery is expected off.
  if (expectOff.includes('delivery')) {
    const deliveryEnabled = await convexQuery(fetchImpl, convexOrigin, 'dlvEstimates:enabled', {});
    const passed = options.allowPlanning ? true : deliveryEnabled === false;
    checks.push({
      name: 'delivery_estimates_disabled',
      passed,
      detail:
        deliveryEnabled === false
          ? 'dlvEstimates:enabled is false.'
          : options.allowPlanning
            ? 'dlvEstimates:enabled is true (allowed via --allow-planning).'
            : 'dlvEstimates:enabled is still true; check DELIVERY_AUTOMATION_ENABLED and DELIVERY_PLANNING_ENABLED.',
    });
  }

  // 3. Verify public retail storefront serves cleanly and exposes zero Zuo checkout items when zuoCheckout is off.
  const page = await convexQuery(fetchImpl, convexOrigin, 'retailLaunch:storefrontPage', {
    paginationOpts: { numItems: 50, cursor: null },
  });
  const items = Array.isArray(page?.page) ? page.page : [];
  const zuoItems = items.filter((item) => item?.fulfillmentProvider === 'zuo');
  const ashcroftItems = items.filter((item) => item?.fulfillmentProvider === 'ashcroft');
  const zuoExpectedOff = expectOff.includes('zuoCheckout');
  checks.push({
    name: 'retail_storefront_fallback',
    passed: !zuoExpectedOff || options.allowPlanning || zuoItems.length === 0,
    detail: `Storefront query succeeded (${items.length} items: ${ashcroftItems.length} Ashcroft, ${zuoItems.length} Zuo).`,
  });

  // 4. Optional fail-closed check on /v2/checkout only when both checkout flags are confirmed off.
  if (options.checkV2Endpoint) {
    if (flags?.zuoCheckout !== false || flags?.tradeCheckout !== false) {
      checks.push({
        name: 'v2_checkout_endpoint_blocked',
        passed: false,
        detail: 'Skipped probing /v2/checkout because a v2 checkout flag is still on.',
      });
    } else {
      const res = await fetchImpl(`${siteOrigin}/v2/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const body = await res.json().catch(() => ({}));
      const passed = res.status === 403 && body?.code === 'FEATURE_DISABLED';
      checks.push({
        name: 'v2_checkout_endpoint_blocked',
        passed,
        detail: passed
          ? 'POST /v2/checkout returned 403 FEATURE_DISABLED.'
          : `Unexpected /v2/checkout response: HTTP ${res.status} (${body?.code || 'no code'}).`,
      });
    }
  }

  return {
    passed: checks.every((c) => c.passed),
    checkedAt: new Date().toISOString(),
    convexOrigin,
    flags,
    checks,
  };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
      console.log(
        'Usage: node scripts/v2/verify-rollback-fallback.mjs --convex-url https://<deployment>.convex.cloud [--expect-off zuoCheckout,delivery] [--allow-planning] [--check-v2-endpoint] [--site-url https://<deployment>.convex.site]'
      );
      process.exit(0);
    }
    const report = await verifyRollbackFallback(opts);
    console.log(JSON.stringify(report, null, 2));
    if (!report.passed) process.exit(1);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
