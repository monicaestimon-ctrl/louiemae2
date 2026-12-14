import { readFile, mkdir, writeFile, stat } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
const manifest = JSON.parse(await readFile('dist/.vite/manifest.json', 'utf8'));
const tools = ['trade/TradeWelcome.tsx', 'trade/editors.ts', 'trade/admin/HouseStaff.ts', 'trade/TradeApplication.tsx', 'trade/TradeAccount.tsx',
  'trade/DiscoverCatalog.tsx', 'components/delivery/TradeDeliveryCalculator.tsx', 'components/delivery/ProjectDeliveryPanel.tsx',
  'components/delivery/ProductDeliveryEstimate.tsx', 'components/partner/ProgramHubV2.tsx', 'components/partner/ProductRetailReferral.tsx', 'components/delivery/DeliveryQuoteStatus.tsx',
  'trade/HolmManage.tsx', 'trade/holmCloudSync.ts'];
const tradeBoot = manifest['trade/index.html']?.dynamicImports || [];
assert.deepEqual(tradeBoot, ['trade/boot.tsx'], 'Expected trade/boot.tsx as HOLM boot entry');
const roots = Object.keys(manifest).filter(key => manifest[key].dynamicImports?.includes(tools[0]));
assert.equal(roots.length, 1, 'Expected one HOLM application chunk');
const initial = new Set();
function visit(key) {
  if (initial.has(key)) return;
  assert.ok(manifest[key], `Missing manifest record ${key}`);
  initial.add(key);
  for (const dependency of manifest[key].imports || []) visit(dependency);
}
visit('trade/index.html');
for (const key of tradeBoot) {
  visit(key);
  for (const startupDep of manifest[key].dynamicImports || []) visit(startupDep);
}
visit(roots[0]);
assert.ok(initial.has('trade/boot.tsx'), 'HOLM closure must include trade/boot.tsx');
assert.ok(initial.has('lib/convexBoot.ts'), 'HOLM closure must include lib/convexBoot.ts');
for (const key of tools) {
  assert.ok(manifest[key]?.isDynamicEntry, `${key} must remain a dynamic entry`);
  assert.ok(!initial.has(key), `${key} leaked into HOLM startup`);
}
// boot.tsx also dynamically imports app.css; stylesheets are listed for context but never counted toward the JS budget.
const startupCss = [...initial].filter(key => manifest[key].file.endsWith('.css')).map(key => manifest[key].file);
const chunks = await Promise.all([...initial].filter(key => manifest[key].file.endsWith('.js')).map(async key => ({ key, file: manifest[key].file, bytes: (await stat(`dist/${manifest[key].file}`)).size, gzipBytes: gzipSync(await readFile(`dist/${manifest[key].file}`)).length })));
const report = { scope: 'HOLM HTML entry, trade/boot.tsx, and dynamic startup JS closures (react, convexBoot, LiveShell); JS only: excludes interaction-loaded tools, CSS (startupCss is listed, not counted) and images; gzip is a reproducible build budget, not a network timing measurement', tools, startupCss, chunks, bytes: chunks.reduce((n, c) => n + c.bytes, 0), gzipBytes: chunks.reduce((n, c) => n + c.gzipBytes, 0), gzipBudgetBytes: 200 * 1024 };
assert.ok(report.gzipBytes <= report.gzipBudgetBytes, `HOLM startup exceeds 200 KiB gzip: ${report.gzipBytes}`);
await mkdir('artifacts/lighthouse', { recursive: true });
await writeFile('artifacts/lighthouse/deferred-bundles.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify(report));

// Opening the cart or admin studio is an explicit interaction, never part of a public page's startup graph.
initial.clear();
visit('index.html');
const retailBoot = manifest['index.html']?.dynamicImports || [];
assert.deepEqual(retailBoot, ['boot.tsx'], 'Expected boot.tsx as retail boot entry');
for (const key of retailBoot) {
  visit(key);
  for (const startupDep of manifest[key].dynamicImports || []) visit(startupDep);
}
assert.ok(initial.has('boot.tsx'), 'Retail closure must include boot.tsx');
assert.ok(initial.has('lib/convexBoot.ts'), 'Retail closure must include lib/convexBoot.ts');
assert.ok(initial.has('components/ErrorBoundary.tsx'), 'Retail closure must include components/ErrorBoundary.tsx');
const cart = 'components/cart/CartDrawer.tsx';
assert.ok(manifest[cart]?.isDynamicEntry, 'Retail cart must remain an interaction-loaded entry');
assert.ok(!initial.has(cart), 'Retail cart leaked into public startup');

for (const key of ['components/AdminPage.tsx', 'components/ProductQuickView.tsx', 'components/ProductLightbox.tsx', 'components/RelatedPieces.tsx', 'components/delivery/DeliveryQuoteStatus.tsx']) {
  assert.ok(manifest[key]?.isDynamicEntry, `${key} must remain a dynamic entry`);
  assert.ok(!initial.has(key), `${key} leaked into retail startup`);
}
