import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { parseCss } from './verify-holm-css-split.mjs';
const manifest = JSON.parse(await readFile('dist/.vite/manifest.json', 'utf8'));
const boot = manifest['index.html']?.dynamicImports;
assert.equal(boot?.length, 1, 'Expected one immediately loaded retail boot entry');
const bootStartup = boot.flatMap((key) => manifest[key]?.dynamicImports || []);
assert.ok(
  bootStartup.includes('lib/convexBoot.ts'),
  'Expected boot.tsx dynamic startup graph to include lib/convexBoot.ts'
);
assert.ok(
  bootStartup.includes('components/ErrorBoundary.tsx'),
  'Expected boot.tsx dynamic startup graph to include components/ErrorBoundary.tsx'
);
const routes = [
  'components/HomePage.tsx',
  'components/StorePage.tsx',
  'components/ProductPage.tsx',
  'components/ShopLandingPage.tsx',
  'components/StoryPage.tsx',
  'components/BlogPage.tsx',
  'components/BlogPostView.tsx',
];
const results = [];
for (const route of routes) {
  const seen = new Set();
  function visit(key) {
    if (seen.has(key)) return;
    assert.ok(manifest[key], `Missing entry ${key}`);
    seen.add(key);
    for (const dependency of manifest[key].imports || []) visit(dependency);
  }
  for (const key of ['index.html', ...boot, ...bootStartup, route]) visit(key);
  for (const deferred of [
    'lib/quality/fieldBootstrap.ts',
    'components/AdminPage.tsx',
    'components/cart/CartDrawer.tsx',
    'components/ConciergePanel.tsx',
    'components/ProductQuickView.tsx',
    'components/ProductLightbox.tsx',
    'components/RelatedPieces.tsx',
  ]) {
    assert.ok(!seen.has(deferred), `${deferred} leaked into the initial ${route} graph`);
  }
  if (route !== 'components/StoryPage.tsx') {
    assert.ok(
      !seen.has('components/DynamicPage.tsx'),
      'Custom page renderer must remain deferred on ' + route
    );
  }
  const js = [...new Set([...seen].map((key) => manifest[key].file))];
  const css = [...new Set([...seen].flatMap((key) => manifest[key].css || []))];
  const compressed = async (files) =>
    Promise.all(
      files.map(async (file) => ({
        file,
        gzipBytes: gzipSync(await readFile('dist/' + file)).length,
      }))
    );
  const jsFiles = await compressed(js),
    cssFiles = await compressed(css);
  results.push({
    route,
    jsGzipBytes: jsFiles.reduce((n, f) => n + f.gzipBytes, 0),
    cssGzipBytes: cssFiles.reduce((n, f) => n + f.gzipBytes, 0),
    jsFiles,
    cssFiles,
  });
}

// Verify the lazy AdminPage stylesheet is strictly scoped under .lm-admin-root so
// loading /#admin can never override storefront responsive utilities on return.
const adminCssFiles = (manifest['components/AdminPage.tsx']?.css || []).filter((file) =>
  /AdminPage-.*\.css$/.test(file)
);
assert.equal(adminCssFiles.length, 1, 'Expected one built AdminPage-*.css stylesheet');
const adminCssPath = `dist/${adminCssFiles[0]}`;
const adminCssSource = await readFile(adminCssPath, 'utf8');
const adminParsed = parseCss(adminCssSource);
assert.ok(adminParsed.rules.length > 0, `${adminCssPath} unexpectedly has no CSS rules`);
const unscopedAdminSelectors = [];
for (const rule of adminParsed.rules) {
  for (const selector of rule.selectors) {
    if (!/^\.lm-admin-root(?:\s|$|>|\+|~|:|\.)/.test(selector)) {
      unscopedAdminSelectors.push(rule.context ? `${rule.context} -> ${selector}` : selector);
    }
  }
}
assert.deepEqual(
  unscopedAdminSelectors,
  [],
  `Unscoped selector(s) in ${adminCssPath} would override storefront styles: ${unscopedAdminSelectors.slice(0, 10).join(', ')}`
);

await mkdir('artifacts/lighthouse', { recursive: true });
await writeFile(
  'artifacts/lighthouse/retail-bundles.json',
  JSON.stringify(
    {
      scope:
        'Static JS/CSS closure for the registered public retail route components, including immediately imported boot, boot dynamic startup modules (App, convexBoot, react, ErrorBoundary), and requested page; excludes subsequent interactions and private/referral/checkout routes. Gzip size, not runtime timing or full-spec acceptance.',
      budgets: { jsGzipBytes: 150 * 1024, cssGzipBytes: 35 * 1024 },
      adminCssVerified: { file: adminCssFiles[0], scopedRules: adminParsed.rules.length },
      results,
    },
    null,
    2
  )
);
for (const result of results) {
  assert.ok(
    result.jsGzipBytes <= 150 * 1024,
    `${result.route}: ${result.jsGzipBytes} bytes exceeds 150KiB initial JS`
  );
  assert.ok(
    result.cssGzipBytes <= 35 * 1024,
    `${result.route}: ${result.cssGzipBytes} bytes exceeds 35KiB CSS`
  );
}
console.log(
  JSON.stringify(
    results.map(({ route, jsGzipBytes, cssGzipBytes }) => ({ route, jsGzipBytes, cssGzipBytes }))
  )
);
