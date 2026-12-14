/* global window, document, performance, MutationObserver, EventTarget, localStorage, getComputedStyle, btoa, setTimeout */
// Boots the real Vite-built HOLM entry (dist/trade/index.html + dist/assets) and proves, per route,
// that app-*.css is applied before React's first #root mutation, that the route's own UI renders and
// that no startup failure is shown. app-*.css is delayed or failed with request interception.
// Only two things are synthetic: the Convex deployment URL in the built convexBoot chunk (CI builds
// without one) is pointed at a fixture host, and the page's WebSocket is an in-page Convex sync fake
// answering queries with one signed-out catalog fixture. No request leaves 127.0.0.1.
import { createServer } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { URL } from 'node:url';
import puppeteer from 'puppeteer-core';
import { APP_ONLY_SELECTOR, readBuiltHolmStartupStyles } from './holm-css.mjs';

const DIST = path.resolve('dist');
const { appFile } = await readBuiltHolmStartupStyles();
const tradeHtml = await readFile(path.join(DIST, 'trade/index.html'), 'utf8');
assert.ok(tradeHtml.includes('id="holm-shell"'), 'dist/trade/index.html must contain the #holm-shell startup shell');

const FIXTURE_CONVEX_URL = 'https://holm-fixture.convex.cloud';
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

/** The built client is constructed with the build-time VITE_CONVEX_URL (undefined in CI). */
function pointConvexBootAtFixture(source) {
  const constructions = [...source.matchAll(/new (\w+)\((void 0|"[^"]*")\)/g)];
  assert.equal(constructions.length, 1, 'Expected exactly one ConvexReactClient construction in convexBoot');
  return source.replace(constructions[0][0], `new ${constructions[0][1]}(${JSON.stringify(FIXTURE_CONVEX_URL)})`);
}

const server = createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, 'http://fixture.invalid');
    const relative = pathname === '/trade/' ? 'trade/index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
    const file = path.resolve(DIST, relative);
    if (!file.startsWith(DIST + path.sep) || !(await stat(file)).isFile()) throw Error('Not found');
    let body = await readFile(file);
    if (/^assets\/convexBoot-[\w-]+\.js$/.test(relative)) body = pointConvexBootAtFixture(body.toString('utf8'));
    res.setHeader('Content-Type', TYPES[path.extname(file)] ?? 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end();
  }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;

/** Runs in the page before any script: Convex sync fake, error capture, first-#root-mutation probe. */
function installPageFixture({ selector, space, convexHost }) {
  if (space) localStorage.setItem('hol:space', JSON.stringify(space));
  window.__fixture = { rejections: [], commands: [], firstRootMutation: null };
  window.addEventListener('unhandledrejection', (event) => window.__fixture.rejections.push(String(event.reason)));

  const image = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const product = {
    id: 'fixture-chair',
    name: 'Fixture Lounge Chair',
    description: 'Fixture only',
    category: 'Chair',
    images: [image],
    facts: 'Leather. 60 x 70 x 80 cm',
    inStock: true,
    variants: [{ id: 'fixture-chair-v1', name: 'Default', minimum: 1, increment: 1, retail: 45000, trade: null }],
  };
  const resolveQuery = (udfPath, args) => {
    switch (udfPath.replace('.js:', ':')) {
      case 'holm:me':
        return { signedIn: false, verified: false, admin: false, tradeStatus: 'none' };
      case 'holm:catalogPage':
        return { page: [product], isDone: true, continueCursor: 'fixture-end' };
      case 'holm:catalogItems':
        return (args.productIds ?? []).map((productId) => ({ productId, item: null }));
      case 'holmDiscoveryQuery:readiness':
        return { ready: false };
      default:
        return null;
    }
  };
  const u64 = (n) => {
    const bytes = new Uint8Array(8);
    new DataView(bytes.buffer).setUint32(0, n, true);
    return btoa(String.fromCharCode(...bytes));
  };
  const encodeVersion = (v) => ({ querySet: v.querySet, identity: v.identity, ts: u64(v.ts) });

  class FakeConvexSocket extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url) {
      super();
      if (!String(url).includes(convexHost)) throw new Error(`Fixture forbids WebSocket ${url}`);
      this.url = String(url);
      this.readyState = 0;
      this.binaryType = 'blob';
      this.onopen = this.onmessage = this.onclose = this.onerror = null;
      this.sent = { querySet: 0, identity: 0, ts: 0 };
      this.next = { querySet: 0, identity: 0 };
      this.pending = [];
      this.scheduled = false;
      setTimeout(() => {
        this.readyState = 1;
        this.onopen?.({ type: 'open' });
      }, 0);
    }
    send(raw) {
      const message = JSON.parse(raw);
      if (message.type === 'ModifyQuerySet') {
        this.next.querySet = message.newVersion;
        for (const change of message.modifications) {
          if (change.type === 'Add')
            this.pending.push({ type: 'QueryUpdated', queryId: change.queryId, value: resolveQuery(change.udfPath, change.args[0] ?? {}), logLines: [], journal: null });
          else if (change.type === 'Remove') this.pending.push({ type: 'QueryRemoved', queryId: change.queryId });
        }
        this.flush();
      } else if (message.type === 'Authenticate') {
        this.next.identity = message.baseVersion + 1;
        this.flush();
      } else if (message.type === 'Mutation' || message.type === 'Action') {
        window.__fixture.commands.push(message.udfPath);
        this.reply({ type: `${message.type}Response`, requestId: message.requestId, success: false, result: 'Fixture forbids commands', logLines: [] });
      }
    }
    flush() {
      if (this.scheduled) return;
      this.scheduled = true;
      setTimeout(() => {
        this.scheduled = false;
        const end = { ...this.next, ts: this.sent.ts + 1 };
        const transition = { type: 'Transition', startVersion: encodeVersion(this.sent), endVersion: encodeVersion(end), modifications: this.pending.splice(0) };
        this.sent = end;
        this.reply(transition);
      }, 0);
    }
    reply(message) {
      if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify(message) });
    }
    close(code = 1000, reason = '') {
      if (this.readyState === 3) return;
      this.readyState = 3;
      setTimeout(() => this.onclose?.({ code, reason, wasClean: true }), 0);
    }
  }
  window.WebSocket = FakeConvexSocket;

  // Computed style of an element only app.css styles (.pin-open { cursor: zoom-in }).
  const appStylesApplied = () => {
    const probe = document.createElement('div');
    probe.className = selector.slice(1);
    probe.style.setProperty('display', 'none', 'important');
    document.documentElement.append(probe);
    const cursor = getComputedStyle(probe).cursor;
    probe.remove();
    return cursor === 'zoom-in';
  };
  window.__fixtureAppStylesApplied = appStylesApplied;
  new MutationObserver((records, observer) => {
    const root = document.getElementById('root');
    if (!root || !records.some((r) => (r.target === root || root.contains(r.target)) && r.addedNodes.length)) return;
    window.__fixture.firstRootMutation = {
      atMs: Math.round(performance.now()),
      appStylesApplied: appStylesApplied(),
      startupError: document.getElementById('startup-error-heading') !== null,
      markup: root.innerHTML.slice(0, 160),
    };
    observer.disconnect();
  }).observe(document, { childList: true, subtree: true });
}

/** Leftover React ownership anywhere under #root (container marker or fiber/props keys). */
function reactManagedNodes() {
  const root = document.getElementById('root');
  const owned = (node) => Object.keys(node).some((key) => key.startsWith('__react') && node[key]);
  return [root, ...root.querySelectorAll('*')].filter(owned).map((node) => node.tagName + (node.id ? '#' + node.id : ''));
}

const browser = await puppeteer.launch({
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
  headless: true,
});

/**
 * Open /trade/<hash> with app-*.css (and optionally other assets) controlled by `plan`:
 * plan.css = { delayMs, fail, hold }; plan.hold = RegExp of asset requests to hold until released.
 */
async function openTrade({ hash = '', space = null, css = {}, holdAsset = null, viewport = { width: 390, height: 844 } }) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport(viewport);
  const consoleErrors = [];
  const pageErrors = [];
  const foreign = [];
  const held = { css: null, asset: [], cssSettled: false };
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const url = request.url();
    if (url.startsWith('data:')) return void request.continue();
    if (!url.startsWith(origin)) {
      foreign.push(url);
      return void request.abort();
    }
    const { pathname } = new URL(url);
    if (pathname === `/assets/${appFile}`) {
      const settle = () => {
        held.cssSettled = true;
        return css.fail ? request.respond({ status: 503, contentType: 'text/plain', body: 'Unavailable' }) : request.continue();
      };
      if (css.hold) held.css = settle;
      else if (css.delayMs) setTimeout(settle, css.delayMs);
      else settle();
      return;
    }
    if (holdAsset?.test(pathname)) return void held.asset.push(() => request.continue());
    request.continue();
  });
  await page.evaluateOnNewDocument(installPageFixture, {
    selector: APP_ONLY_SELECTOR,
    space,
    convexHost: new URL(FIXTURE_CONVEX_URL).host,
  });
  await page.goto(`${origin}/trade/${hash}`, { waitUntil: 'domcontentloaded' });
  return {
    page,
    consoleErrors,
    pageErrors,
    foreign,
    released: () => held,
    async close() {
      await context.close();
    },
  };
}

const settle = async (page) => {
  await page.waitForNetworkIdle({ idleTime: 250, timeout: 15000 });
  await new Promise((resolve) => setTimeout(resolve, 500));
};
const fixtureState = (page) => page.evaluate(() => window.__fixture);
const EXPECTED_FAILURE_ERRORS = [/^Storefront startup failed/, /status of 503/];

async function assertStartupFailureOnly(page, consoleErrors, label) {
  await settle(page);
  const state = await page.evaluate(() => {
    const root = document.getElementById('root');
    return {
      heading: document.getElementById('startup-error-heading')?.textContent ?? null,
      rootChildren: [...root.children].map((n) => `${n.tagName}[${n.getAttribute('aria-labelledby') ?? ''}]`),
      liveShellMarkup: document.querySelectorAll('#root .holm-boot, #root main.home, #root nav, #root .pin-open, #root header, #holm-shell').length,
    };
  });
  assert.equal(state.heading, 'This page could not be loaded', `${label}: startup failure must stay visible`);
  assert.deepEqual(state.rootChildren, ['MAIN[startup-error-heading]'], `${label}: #root must hold only the recovery screen`);
  assert.equal(state.liveShellMarkup, 0, `${label}: no LiveShell/startup-shell markup may remain`);
  assert.deepEqual(await page.evaluate(reactManagedNodes), [], `${label}: no React-managed DOM may remain under #root`);
  assert.ok(consoleErrors.some((text) => EXPECTED_FAILURE_ERRORS[0].test(text)), `${label}: startup failure must be reported`);
  const unexpected = consoleErrors.filter((text) => !EXPECTED_FAILURE_ERRORS.some((pattern) => pattern.test(text)));
  assert.deepEqual(unexpected, [], `${label}: unexpected console errors`);
  return state;
}

const results = [];
try {
  await mkdir('artifacts/lighthouse', { recursive: true });
  await mkdir('outputs', { recursive: true });

  // 1. Every non-home route, and home without #holm-shell (saved non-bar space), with app-*.css
  // delayed 700ms: React must not touch #root until app styles apply, then the real route renders.
  const routes = [
    { name: 'discover', hash: '#discover', ready: '#root main.wrap .filters, #root .pin-open', text: null },
    { name: 'boards', hash: '#boards', ready: '#root main', text: /board/i },
    { name: 'account', hash: '#account', ready: '#root nav[aria-label="Account navigation"] a[aria-current="page"][href="#account"]', text: /sign in/i },
    { name: 'hub', hash: '#hub', ready: '#root nav[aria-label="Account navigation"] a[aria-current="page"][href="#hub"]', text: null },
    { name: 'partner-terms', hash: '#partner-terms', ready: '#root nav[aria-label="Terms navigation"] + main h1', text: /Partner terms/ },
    { name: 'home-no-shell', hash: '#home', space: 'cafe', ready: '#root main.home', text: null },
  ];
  for (const route of routes) {
    const run = await openTrade({ hash: route.hash, space: route.space ?? null, css: { delayMs: 700 } });
    const { page } = run;
    await page.waitForSelector(route.ready, { timeout: 15000 });
    if (route.text) await page.waitForFunction((t) => new RegExp(t.source, t.flags).test(document.getElementById('root').innerText), { timeout: 15000 }, { source: route.text.source, flags: route.text.flags });
    await settle(page);
    const state = await fixtureState(page);
    const first = state.firstRootMutation;
    assert.ok(first, `${route.name}: React never rendered into #root`);
    assert.equal(first.startupError, false, `${route.name}: first #root mutation was the startup failure screen (${first.markup})`);
    assert.equal(first.appStylesApplied, true, `FOUC on ${route.name}: #root mutated at ${first.atMs}ms before app.css applied`);
    assert.equal(await page.$('#startup-error-heading'), null, `${route.name}: startup failure screen is present`);
    assert.equal(await page.evaluate(() => window.__fixtureAppStylesApplied()), true);
    assert.deepEqual(run.pageErrors, [], `${route.name}: page errors`);
    assert.deepEqual(run.consoleErrors, [], `${route.name}: console errors`);
    assert.deepEqual(state.rejections, [], `${route.name}: unhandled rejections`);
    assert.deepEqual(state.commands, [], `${route.name}: commands are prohibited`);
    assert.deepEqual(run.foreign, [], `${route.name}: requests left the fixture origin`);
    const heading = await page.evaluate(() => document.querySelector('#root h1, #root h2')?.textContent?.trim() ?? null);
    await page.screenshot({ path: `outputs/holm-no-fouc-${route.name}.png` });
    await page.screenshot({ path: `artifacts/lighthouse/holm-no-fouc-${route.name}.png` });
    results.push({ case: route.name, hash: route.hash, firstRootMutation: { atMs: first.atMs, appStylesApplied: true, startupError: false }, heading });
    await run.close();
  }

  // 2. Non-home route with app-*.css 503: the startup failure appears and stays, nothing else renders.
  {
    const run = await openTrade({ hash: '#discover', css: { delayMs: 100, fail: true } });
    await run.page.waitForSelector('#startup-error-heading', { timeout: 15000 });
    await assertStartupFailureOnly(run.page, run.consoleErrors, 'discover app.css 503');
    assert.deepEqual(run.foreign, [], 'discover app.css 503: requests left the fixture origin');
    assert.deepEqual(await run.page.evaluate(() => window.__fixture.commands), [], 'discover app.css 503: commands are prohibited');
    const state = await fixtureState(run.page);
    assert.deepEqual(run.pageErrors, []);
    assert.deepEqual(state.rejections, []);
    await run.page.screenshot({ path: 'outputs/holm-app-css-503-discover.png' });
    results.push({ case: 'discover-app-css-503', startupFailurePersists: true, liveShellMarkup: 0 });
    await run.close();
  }

  // 3. Home WITH #holm-shell is not blocked by app-*.css: React commits before it applies.
  {
    const run = await openTrade({ css: { delayMs: 2500 } });
    await run.page.waitForSelector('#root main.home', { timeout: 15000 });
    const first = (await fixtureState(run.page)).firstRootMutation;
    assert.equal(first.appStylesApplied, false, 'Home with #holm-shell waited for app.css before rendering');
    assert.equal(first.startupError, false);
    await run.page.waitForFunction(() => window.__fixtureAppStylesApplied(), { timeout: 15000 });
    await settle(run.page);
    const state = await fixtureState(run.page);
    assert.equal(await run.page.$('#startup-error-heading'), null);
    assert.deepEqual(run.pageErrors, []);
    assert.deepEqual(run.consoleErrors, []);
    assert.deepEqual(state.rejections, []);
    assert.deepEqual(run.foreign, []);
    await run.page.screenshot({ path: 'outputs/holm-home-with-shell.png' });
    results.push({ case: 'home-with-shell-nonblocking', firstRootMutationMs: first.atMs, appStylesAtFirstRender: false });
    await run.close();
  }

  // 4. Home WITH #holm-shell, app-*.css fails BEFORE React commits: the LiveShell chunk is held
  // until the 503 has landed, then released so React is ready to render right after the failure.
  // React must never render over (or clear) the recovery screen.
  {
    const run = await openTrade({ css: { fail: true }, holdAsset: /^\/assets\/LiveShell-[\w-]+\.js$/ });
    const held = run.released();
    for (let i = 0; i < 150 && !(held.cssSettled && held.asset.length); i++) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(held.cssSettled, 'app.css request never arrived');
    assert.ok(held.asset.length >= 1, 'LiveShell chunk was not held, so the race was not exercised');
    await new Promise((resolve) => setTimeout(resolve, 300));
    for (const release of held.asset.splice(0)) release();
    await run.page.waitForSelector('#startup-error-heading', { timeout: 15000 });
    await assertStartupFailureOnly(run.page, run.consoleErrors, 'home app.css fails before commit');
    assert.deepEqual(run.foreign, [], 'home app.css fails before commit: requests left the fixture origin');
    assert.deepEqual(await run.page.evaluate(() => window.__fixture.commands), [], 'home app.css fails before commit: commands are prohibited');
    const state = await fixtureState(run.page);
    assert.deepEqual(run.pageErrors, []);
    assert.deepEqual(state.rejections, []);
    results.push({ case: 'home-app-css-fails-before-commit', startupFailurePersists: true, reactManagedNodes: 0 });
    await run.close();
  }

  // 5. Home WITH #holm-shell, app-*.css fails AFTER React commits: React is unmounted first,
  // then the recovery screen replaces #root and stays.
  {
    const run = await openTrade({ css: { fail: true, hold: true } });
    await run.page.waitForSelector('#root main.home', { timeout: 15000 });
    assert.ok((await run.page.evaluate(reactManagedNodes)).length > 0, 'React had not committed before app.css failed');
    run.released().css();
    await run.page.waitForSelector('#startup-error-heading', { timeout: 15000 });
    await assertStartupFailureOnly(run.page, run.consoleErrors, 'home app.css fails after commit');
    assert.deepEqual(run.foreign, [], 'home app.css fails after commit: requests left the fixture origin');
    assert.deepEqual(await run.page.evaluate(() => window.__fixture.commands), [], 'home app.css fails after commit: commands are prohibited');
    const state = await fixtureState(run.page);
    assert.deepEqual(run.pageErrors, []);
    assert.deepEqual(state.rejections, []);
    await run.page.screenshot({ path: 'outputs/holm-app-css-503-home-after-commit.png' });
    results.push({ case: 'home-app-css-fails-after-commit', startupFailurePersists: true, reactManagedNodes: 0 });
    await run.close();
  }

  const report = {
    scope:
      'Real Vite-built dist/trade (index.html, boot, LiveShell, React, app-*.css) with app-*.css delayed/held/503 via request interception; Convex deployment URL pointed at an in-page sync fake (signed-out, one product); no request leaves 127.0.0.1',
    appFile,
    results,
  };
  await writeFile('artifacts/lighthouse/holm-nonhome-css-browser.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally {
  await browser.close();
  server.close();
}
