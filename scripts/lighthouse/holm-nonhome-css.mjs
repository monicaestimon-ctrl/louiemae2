/* global window, document, performance, MutationObserver, localStorage, setTimeout */
import { createServer } from 'node:http';
import { once } from 'node:events';
import path from 'node:path';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';
import { APP_ONLY_SELECTOR, editorStylesLoaded, readBuiltHolmStartupStyles } from './holm-css.mjs';

const { criticalCss, appCss, criticalFile, appFile } = await readBuiltHolmStartupStyles();
const tradeHtml = await readFile('trade/index.html', 'utf8');
const shellMatch = tradeHtml.match(/<div id="holm-shell">[\s\S]*?<\/script>/);
assert.ok(shellMatch, 'Missing #holm-shell and inline shell script in trade/index.html');
const shellMarkup = shellMatch[0];

const stubs = {
  convexBoot: `export const createConvexClient=()=>({});export const ConvexAuthProvider=({children})=>children;`,
  auth: `export const useAuthActions=()=>({signIn:async()=>{throw Error('No auth permitted')},signOut:async()=>{throw Error('No auth permitted')}});export const useAuthToken=()=>null;`,
  convex: `import{getFunctionName}from'convex/server';export const useConvexAuth=()=>({isLoading:false,isAuthenticated:false});export const useQuery=(ref)=>{const name=getFunctionName(ref);if(name==='holm:me')return{signedIn:false,verified:false,admin:false,tradeStatus:'none'};if(name==='holm:catalogItems')return[];if(name==='holmDiscoveryQuery:readiness')return{ready:false};if(name==='holm:signInOptions')return{google:true};return null;};export const useQueries=()=>({});export const useMutation=()=>async()=>{throw Error('No mutation permitted')};export const useAction=useMutation;export const usePaginatedQuery=()=>({results:[{id:'fixture-1',name:'Fixture Chair',price:100,images:['data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'],category:'Chair',material:'leather'}],status:'Exhausted',loadMore(){}});`,
  recovery: `export const useRecoverableQuery=()=>({status:'ready',data:null,retry(){}});`,
};

const bundle = await build({
  entryPoints: ['trade/boot.tsx'],
  bundle: true,
  outdir: 'tmp/holm-nonhome-css-fixture',
  write: false,
  format: 'esm',
  splitting: true,
  metafile: true,
  define: {
    'process.env.NODE_ENV': '"production"',
    'import.meta.env': '{}',
    'import.meta.url': '"http://fixture.invalid/module.js"',
  },
  plugins: [
    {
      name: 'holm-nonhome-css-fixture',
      setup(b) {
        b.onResolve({ filter: /(^|\/)app\.css$/ }, () => ({
          path: 'delayed-app-css',
          namespace: 'fixture',
        }));
        b.onResolve({ filter: /(^|\/)convexBoot$/ }, () => ({
          path: 'convexBoot',
          namespace: 'fixture',
        }));
        b.onResolve({ filter: /^convex\/react$/ }, () => ({
          path: 'convex',
          namespace: 'fixture',
        }));
        b.onResolve({ filter: /^@convex-dev\/auth\/react$/ }, () => ({
          path: 'auth',
          namespace: 'fixture',
        }));
        b.onResolve({ filter: /useRecoverableQuery$/ }, () => ({
          path: 'recovery',
          namespace: 'fixture',
        }));
        b.onResolve({ filter: /\.css$/ }, () => ({
          path: 'empty-css',
          namespace: 'fixture',
        }));
        b.onLoad({ filter: /.*/, namespace: 'fixture' }, (a) => {
          if (a.path === 'delayed-app-css') {
            return {
              loader: 'js',
              contents: `export default await new Promise((resolve, reject) => {
                const link = document.createElement('link');
                link.rel = 'stylesheet';
                link.href = '/app.css';
                link.onload = () => resolve({});
                link.onerror = () => reject(new Error('Failed to load /app.css'));
                document.head.append(link);
              });`,
            };
          }
          if (a.path === 'empty-css') return { loader: 'js', contents: '' };
          return { contents: stubs[a.path], loader: 'js', resolveDir: process.cwd() };
        });
      },
    },
  ],
});

const outputs = new Map(bundle.outputFiles.map((f) => ['/' + path.basename(f.path), f]));
const bootEntry = Object.entries(bundle.metafile.outputs).find(
  ([file, v]) => file.endsWith('.js') && v.entryPoint?.endsWith('trade/boot.tsx')
)?.[0];
assert.ok(bootEntry, 'Missing bundled trade/boot.tsx entry');

let cssDelayMs = 500;
let failAppCss = false;
const server = createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.url === '/trade/' || req.url === '/') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(
      `<!doctype html><html lang="en" style="--hero-fg:#211912;--hero-inv:#FBF8F2"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>HOLM non-home CSS fixture</title><style>${criticalCss}</style></head><body><div id="root"></div>${shellMarkup}<script type="module" src="/${path.basename(bootEntry)}"></script></body></html>`
    );
    return;
  }
  if (req.url === '/app.css') {
    const respond = () => {
      if (failAppCss) {
        res.writeHead(503);
        res.end('Unavailable');
        return;
      }
      res.setHeader('Content-Type', 'text/css; charset=utf-8');
      res.end(appCss);
    };
    if (cssDelayMs > 0) setTimeout(respond, cssDelayMs);
    else respond();
    return;
  }
  const file = outputs.get(req.url);
  if (file) {
    res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
    res.end(file.contents);
    return;
  }
  res.writeHead(404);
  res.end();
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;

const browser = await puppeteer.launch({
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
  headless: true,
});

const results = [];
try {
  await mkdir('artifacts/lighthouse', { recursive: true });
  await mkdir('outputs', { recursive: true });

  // 1. Fresh loads on all 5 non-home routes + home with missing #holm-shell (saved non-bar space):
  // app.css is delayed 500ms and MUST be loaded BEFORE React inserts the first child into #root.
  const nonHomeCases = [
    { name: 'discover', hash: '#discover', space: null },
    { name: 'boards', hash: '#boards', space: null },
    { name: 'account', hash: '#account', space: null },
    { name: 'hub', hash: '#hub', space: null },
    { name: 'partner-terms', hash: '#partner-terms', space: null },
    { name: 'home-no-shell', hash: '#home', space: 'cafe' },
  ];

  for (const item of nonHomeCases) {
    cssDelayMs = 500;
    failAppCss = false;
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    await page.setViewport({ width: 390, height: 844 });
    const errors = [];
    const rejections = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (req.url().startsWith(origin) || req.url().startsWith('data:')) req.continue();
      else req.abort();
    });
    await page.evaluateOnNewDocument(
      (selector, space) => {
        if (space) localStorage.setItem('hol:space', JSON.stringify(space));
        window.__unhandledRejections = [];
        window.addEventListener('unhandledrejection', (e) => {
          window.__unhandledRejections.push(String(e.reason));
        });
        const hasAppStyles = () =>
          [...document.styleSheets].some((sheet) => {
            try {
              return [...sheet.cssRules].some((rule) => rule.selectorText === selector);
            } catch {
              return false;
            }
          });
        window.__firstRender = null;
        window.addEventListener('DOMContentLoaded', () => {
          const root = document.getElementById('root');
          if (!root) return;
          const obs = new MutationObserver(() => {
            if (root.childNodes.length > 0 && !window.__firstRender) {
              window.__firstRender = {
                atMs: Math.round(performance.now()),
                appStylesLoaded: hasAppStyles(),
              };
              obs.disconnect();
            }
          });
          obs.observe(root, { childList: true, subtree: true });
        });
      },
      APP_ONLY_SELECTOR,
      item.space
    );

    await page.goto(`${origin}/trade/${item.hash}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__firstRender !== null, { timeout: 10000 });
    await page.waitForNetworkIdle({ idleTime: 100, timeout: 10000 });

    const firstRender = await page.evaluate(() => window.__firstRender);
    const pageRejections = await page.evaluate(() => window.__unhandledRejections);
    rejections.push(...pageRejections);

    assert.equal(
      firstRender.appStylesLoaded,
      true,
      `FOUC on ${item.name}: #root rendered at ${firstRender.atMs}ms before app.css arrived`
    );
    assert.ok(
      firstRender.atMs >= 450,
      `${item.name} rendered too early (${firstRender.atMs}ms) despite 500ms delayed app.css`
    );
    assert.deepEqual(errors, [], `Page errors on ${item.name}`);
    assert.deepEqual(rejections, [], `Unhandled rejections on ${item.name}`);

    await page.screenshot({ path: `outputs/holm-no-fouc-${item.name}.png` });
    await page.screenshot({ path: `artifacts/lighthouse/holm-no-fouc-${item.name}.png` });
    results.push({ case: item.name, hash: item.hash, firstRender, noFouc: true });
    await context.close();
  }

  // 2. Home WITH #holm-shell: non-blocking app.css (renders before delayed CSS completes, then CSS loads cleanly).
  {
    cssDelayMs = 800;
    failAppCss = false;
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    await page.setViewport({ width: 390, height: 844 });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (req.url().startsWith(origin) || req.url().startsWith('data:')) req.continue();
      else req.abort();
    });
    await page.evaluateOnNewDocument(() => {
      window.__unhandledRejections = [];
      window.addEventListener('unhandledrejection', (e) => {
        window.__unhandledRejections.push(String(e.reason));
      });
      window.__firstRenderMs = null;
      window.addEventListener('DOMContentLoaded', () => {
        const root = document.getElementById('root');
        if (!root) return;
        const obs = new MutationObserver(() => {
          if (root.childNodes.length > 0 && window.__firstRenderMs === null) {
            window.__firstRenderMs = Math.round(performance.now());
            obs.disconnect();
          }
        });
        obs.observe(root, { childList: true, subtree: true });
      });
    });

    await page.goto(`${origin}/trade/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__firstRenderMs !== null, { timeout: 10000 });
    const firstRenderMs = await page.evaluate(() => window.__firstRenderMs);
    assert.ok(
      firstRenderMs < 750,
      `Home with #holm-shell blocked on 800ms delayed app.css (rendered at ${firstRenderMs}ms)`
    );
    await page.waitForFunction(editorStylesLoaded, { timeout: 10000 }, APP_ONLY_SELECTOR);
    const rejections = await page.evaluate(() => window.__unhandledRejections);
    assert.deepEqual(errors, []);
    assert.deepEqual(rejections, []);
    results.push({ case: 'home-with-shell-nonblocking', firstRenderMs, appCssEventuallyLoaded: true });
    await context.close();
  }

  // 3. Home WITH #holm-shell when app.css fails (503): surfaces startup failure, zero unhandled rejections.
  {
    cssDelayMs = 50;
    failAppCss = true;
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    await page.setViewport({ width: 390, height: 844 });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (req.url().startsWith(origin) || req.url().startsWith('data:')) req.continue();
      else req.abort();
    });
    await page.evaluateOnNewDocument(() => {
      window.__unhandledRejections = [];
      window.addEventListener('unhandledrejection', (e) => {
        window.__unhandledRejections.push(String(e.reason));
      });
    });

    await page.goto(`${origin}/trade/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#startup-error-heading', { timeout: 10000 });
    const rejections = await page.evaluate(() => window.__unhandledRejections);
    assert.deepEqual(errors, []);
    assert.deepEqual(rejections, [], 'Failed app.css on home produced an unhandled rejection');
    results.push({ case: 'home-app-css-failure-recovery', recoveryShown: true, unhandledRejections: 0 });
    await context.close();
  }

  const report = {
    scope: 'Actual trade/boot.tsx with built trade-*.css and delayed/failed app-*.css',
    criticalFile,
    appFile,
    results,
  };
  await writeFile('artifacts/lighthouse/holm-nonhome-css-browser.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally {
  await browser.close();
  server.close();
}
