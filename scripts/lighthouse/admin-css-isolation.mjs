/* global document, location, getComputedStyle, requestAnimationFrame */
import { createServer } from 'node:http';
import { once } from 'node:events';
import path from 'node:path';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';

const assets = await readdir('dist/assets').catch((cause) => {
  throw new Error('Missing production assets. Run "npm run build" first.', { cause });
});
const mainCssFile = assets.find((file) => /^main-.*\.css$/.test(file));
const adminCssFile = assets.find((file) => /^AdminPage-.*\.css$/.test(file));
assert.ok(mainCssFile, 'Missing dist/assets/main-*.css. Run "npm run build" first.');
assert.ok(adminCssFile, 'Missing dist/assets/AdminPage-*.css. Run "npm run build" first.');
const [mainCss, adminCss] = await Promise.all([
  readFile(`dist/assets/${mainCssFile}`, 'utf8'),
  readFile(`dist/assets/${adminCssFile}`, 'utf8'),
]);

const stubs = {
  auth: `export const useAuthActions=()=>({signIn:async()=>{throw Error('No auth permitted')},signOut:async()=>{throw Error('No auth permitted')}});export const useAuthToken=()=>null;`,
  convex: `import{getFunctionName}from'convex/server';export const useConvexAuth=()=>({isLoading:false,isAuthenticated:false});export const useQuery=(ref,args)=>{if(args==='skip')return undefined;const name=getFunctionName(ref);if(name==='customPages:list')return[];if(name==='blogPosts:publicSummaries')return[];if(name==='catalogReadiness:status')return{ready:true};return undefined;};const card=i=>({_id:'fixture-'+i,name:'Fixture Lounge Chair With A Long Name '+i,images:['data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'],price:1290,category:'Chairs',isNew:i<2,variantCount:2,inStock:true,collection:'furniture'});export const useQueries=q=>Object.fromEntries(Object.entries(q).map(([k,v])=>[k,getFunctionName(v.query)==='retailLaunch:storefrontPreview'?Array.from({length:v.args.limit},(_,i)=>card(i)):undefined]));export const useMutation=()=>async()=>{throw Error('No mutation permitted')};export const useAction=useMutation;export const useConvex=()=>({query:async()=>{throw Error('No direct query')}});export const usePaginatedQuery=()=>({results:[],status:'Exhausted',loadMore(){}});`,
};

const bundle = await build({
  stdin: {
    contents: `import React from 'react';import { createRoot } from 'react-dom/client';import App from './App';createRoot(document.getElementById('root')).render(<App />);`,
    resolveDir: process.cwd(),
    loader: 'tsx',
  },
  bundle: true,
  outdir: 'tmp/admin-css-isolation-fixture',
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
      name: 'admin-css-isolation-fixture',
      setup(b) {
        b.onResolve({ filter: /(^|\/)admin-tailwind\.css$/ }, () => ({
          path: 'admin-css',
          namespace: 'fixture',
        }));
        b.onResolve({ filter: /\.css$/ }, () => ({
          path: 'empty-css',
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
        b.onLoad({ filter: /.*/, namespace: 'fixture' }, (a) => {
          if (a.path === 'admin-css') {
            return {
              loader: 'js',
              contents: `if(!document.querySelector('link[data-admin-css]')){const link=document.createElement('link');link.rel='stylesheet';link.href='/admin.css';link.dataset.adminCss='1';document.head.append(link);}`,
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
const mainEntry = Object.entries(bundle.metafile.outputs).find(
  ([file, v]) => file.endsWith('.js') && v.entryPoint === '<stdin>'
)?.[0];
assert.ok(mainEntry, 'Missing bundled main entry');

const server = createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.url === '/') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Admin CSS isolation fixture</title><style>${mainCss}</style></head><body><div id="skip-navigation"></div><div id="root"></div><script type="module" src="/${path.basename(mainEntry)}"></script></body></html>`
    );
    return;
  }
  if (req.url === '/admin.css') {
    res.setHeader('Content-Type', 'text/css; charset=utf-8');
    res.end(adminCss);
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

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    if (req.url().startsWith(origin) || req.url().startsWith('data:')) req.continue();
    else req.abort();
  });

  await page.goto(`${origin}/`, { waitUntil: 'networkidle2' });
  await page.waitForSelector('header nav a');

  const measureHeader = () =>
    page.evaluate(() => {
      const header = document.querySelector('header');
      const inner = header?.firstElementChild;
      const navWrap = header?.querySelector('nav')?.parentElement;
      const mobileBtn = header?.querySelector('button[aria-label="Open menu"]');
      const navLinks = [...(header?.querySelectorAll('nav a') || [])].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      const adminSheet = [...document.styleSheets].find((s) => s.href?.endsWith('/admin.css'));
      return {
        headerPaddingTop: header ? getComputedStyle(header).paddingTop : null,
        headerPaddingBottom: header ? getComputedStyle(header).paddingBottom : null,
        innerPaddingLeft: inner ? getComputedStyle(inner).paddingLeft : null,
        innerPaddingRight: inner ? getComputedStyle(inner).paddingRight : null,
        navWrapDisplay: navWrap ? getComputedStyle(navWrap).display : null,
        navWrapWidth: navWrap ? Math.round(navWrap.getBoundingClientRect().width) : 0,
        navWrapHeight: navWrap ? Math.round(navWrap.getBoundingClientRect().height) : 0,
        visibleDesktopNavLinks: navLinks.length,
        mobileBtnDisplay: mobileBtn ? getComputedStyle(mobileBtn).display : null,
        adminSheetLoaded: Boolean(adminSheet && adminSheet.cssRules.length > 0),
      };
    });

  const before = await measureHeader();
  assert.equal(before.adminSheetLoaded, false, 'Admin CSS must not be loaded before visiting #admin');
  assert.equal(before.navWrapDisplay, 'flex', 'Desktop nav must be flex at 1280px before #admin');
  assert.ok(before.visibleDesktopNavLinks > 0, 'Desktop nav links must be visible before #admin');
  assert.equal(before.mobileBtnDisplay, 'none', 'Mobile menu button must be hidden at 1280px before #admin');

  // Visit /#admin so AdminPage chunk + AdminPage-*.css load and remain in document.head.
  await page.evaluate(() => {
    location.hash = '#admin';
  });
  await page.waitForSelector('.lm-admin-root');
  await page.waitForFunction(() =>
    [...document.styleSheets].some((s) => s.href?.endsWith('/admin.css') && s.cssRules.length > 0)
  );
  const adminMetrics = await page.evaluate(() => {
    const root = document.querySelector('.lm-admin-root');
    const panel = root?.firstElementChild;
    return {
      hasAdminRoot: Boolean(root),
      panelDisplay: panel ? getComputedStyle(panel).display : null,
      adminHeading: root?.querySelector('h1')?.textContent?.trim() || null,
    };
  });
  assert.equal(adminMetrics.hasAdminRoot, true);
  assert.equal(adminMetrics.panelDisplay, 'flex', 'Admin scoped utilities must style AdminPage');

  // Return to storefront at 1280px with AdminPage-*.css still loaded in document.head.
  await page.evaluate(() => {
    location.hash = '';
  });
  await page.waitForSelector('header nav a');
  const after = await measureHeader();

  assert.equal(after.adminSheetLoaded, true, 'Admin CSS must remain loaded in session to prove isolation');
  assert.equal(after.navWrapDisplay, 'flex', 'Desktop nav vanished after visiting #admin (unscoped .hidden override)');
  assert.ok(after.navWrapWidth > 0 && after.navWrapHeight > 0, 'Desktop nav has zero dimensions after visiting #admin');
  assert.equal(after.visibleDesktopNavLinks, before.visibleDesktopNavLinks, 'Desktop nav link count changed after #admin');
  assert.equal(after.mobileBtnDisplay, 'none', 'Mobile menu button visibility regressed at 1280px after #admin');
  assert.equal(after.headerPaddingTop, before.headerPaddingTop, 'Header paddingTop changed after visiting #admin');
  assert.equal(after.headerPaddingBottom, before.headerPaddingBottom, 'Header paddingBottom changed after visiting #admin');
  assert.equal(after.innerPaddingLeft, before.innerPaddingLeft, 'Header container paddingLeft changed after visiting #admin');
  assert.equal(after.innerPaddingRight, before.innerPaddingRight, 'Header container paddingRight changed after visiting #admin');
  assert.deepEqual(errors, []);

  await mkdir('artifacts/lighthouse', { recursive: true });
  await mkdir('outputs', { recursive: true });
  await page.screenshot({ path: 'artifacts/lighthouse/admin-css-isolation-1280.png' });
  await page.screenshot({ path: 'outputs/admin-css-isolation-1280.png' });
  const report = {
    scope: 'Built storefront main-*.css + lazy AdminPage-*.css isolation across / -> #admin -> / at 1280px; .below-fold-tall home sections measured at 320/390/412/600/700/767/900/1023/1350px',
    mainCssFile,
    adminCssFile,
    before,
    adminMetrics,
    after,
  };
  // Tall homepage sections (Recommended Products, Louie Kids & Co.) must stay shorter than the
  // .below-fold-tall placeholder at every phone width, down to 320px, so a skipped section never
  // reports a box smaller than its real content (and never overlaps the next section's targets).
  const tallSections = [];
  for (const [width, height] of [[320, 740], [390, 844], [412, 823], [600, 900], [700, 900], [767, 900], [900, 900], [1023, 900], [1350, 940]]) {
    const home = await browser.newPage();
    await home.setViewport({ width, height });
    const homeErrors = [];
    home.on('pageerror', (e) => homeErrors.push(e.message));
    await home.setRequestInterception(true);
    home.on('request', (req) => {
      if (req.url().startsWith(origin) || req.url().startsWith('data:')) req.continue();
      else req.abort();
    });
    await home.goto(`${origin}/`, { waitUntil: 'networkidle2' });
    await home.waitForSelector('[data-catalog-ready="true"]');
    const measured = await home.evaluate(async () => {
      const sections = [...document.querySelectorAll('section.below-fold-tall')];
      const out = [];
      for (const section of sections) {
        section.scrollIntoView({ block: 'start' });
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const placeholder = parseFloat(getComputedStyle(section).containIntrinsicHeight.replace('auto', ''));
        out.push({ heading: section.querySelector('h2')?.textContent?.trim().slice(0, 24), height: Math.round(section.getBoundingClientRect().height), placeholder });
      }
      return out;
    });
    assert.equal(measured.length, 2, 'Expected Recommended Products and Kids as the two .below-fold-tall sections');
    for (const section of measured)
      assert.ok(section.height * 1.05 <= section.placeholder, `${section.heading} at ${width}px is ${section.height}px; .below-fold-tall (${section.placeholder}px) must exceed it by 5%`);
    assert.deepEqual(homeErrors, []);
    if (width === 320) await home.screenshot({ path: 'outputs/retail-home-tall-sections-320.png' });
    tallSections.push({ width, sections: measured });
    await home.close();
  }
  report.tallSections = tallSections;
  await writeFile('artifacts/lighthouse/admin-css-isolation-browser.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally {
  await browser.close();
  server.close();
}
