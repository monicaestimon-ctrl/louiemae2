/* global window, document, PageTransitionEvent */
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir } from 'node:fs/promises';
const built = await build({
  stdin: { contents: `import React from 'react';import{createRoot}from'react-dom/client';import{DeliveryCheckout}from'./components/delivery/CheckoutV2';createRoot(document.getElementById('root')).render(<main><h1>Checkout</h1><DeliveryCheckout lines={[{productId:'fixture',variantId:'fixture',packs:1}]}/></main>);`, resolveDir: process.cwd(), loader: 'tsx' },
  bundle: true, write: false, outdir: 'tmp/checkout-return-build', format: 'iife',
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.VITE_CONVEX_URL': '"https://fixture.convex.cloud"' },
  plugins: [{ name: 'synthetic-checkout', setup(b) {
    b.onResolve({ filter: /^(convex\/react|@convex-dev\/auth\/react)$/ }, a => ({ path: a.path, namespace: 'fixture' }));
    b.onResolve({ filter: /(useDeliveryRequest|partnerLink|checkoutReturn)$/ }, a => ({ path: a.path.split('/').pop(), namespace: 'fixture' }));
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, a => ({ loader: 'js', contents: {
      'convex/react': 'export const useQuery=()=>undefined;export const useMutation=()=>async()=>{throw Error("No live mutations")};',
      '@convex-dev/auth/react': 'export const useAuthToken=()=>null;',
      partnerLink: "export const visitorId=()=> 'fixture';",
      checkoutReturn: 'export const rememberCheckout=()=>{};',
      useDeliveryRequest: `export const useDeliveryRequest=()=>async()=>({estimateId:'fixture',expiresAt:Date.now()+60000,status:'ok',merchandiseMinor:10000,deliveryChargeMinor:5999,taxMinor:0,totalMinor:15999,serviceName:'Curbside delivery',serviceDetails:[],timingCaveat:''});`,
    }[a.path] }));
  } }],
});
const assets = await readdir('dist/assets');
const css = await readFile('dist/assets/' + assets.find(n => /^main-.*\.css$/.test(n)), 'utf8');
const browser = await puppeteer.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }) });
try {
  await mkdir('artifacts/lighthouse/checkout-return', { recursive: true });
  for (const width of [390, 1440]) {
    const page = await browser.newPage();
    await page.setViewport({ width, height: 900 });
    await page.setContent('<!doctype html><html lang="en"><head><title>Checkout fixture</title></head><body><div id="root"></div></body></html>');
    await page.addStyleTag({ content: css + '\n' + built.outputFiles.filter(f => f.path.endsWith('.css')).map(f => f.text).join('\n') });
    await page.evaluate(() => { window.calls = 0; window.fetch = async () => { window.calls++; return { ok: true, json: async () => ({ url: '#synthetic-stripe', sessionId: 'cs_fixture' }) }; }; });
    await page.addScriptTag({ content: built.outputFiles.find(f => f.path.endsWith('.js')).text });
    await page.waitForSelector('input');
    for (const [label, value] of Object.entries({ 'Recipient name': 'Test recipient', 'Delivery contact phone': '5555550100', 'Street address': '123 Test St', City: 'Stockton', 'ZIP code': '95206', Email: 'test@example.com' })) {
      const id = await page.evaluate(label => Array.from(document.querySelectorAll('label')).find(l => l.textContent.trim() === label)?.htmlFor, label);
      assert.ok(id, label);
      await page.type(`[id="${id}"]`, value);
    }
    await page.evaluate(() => Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Review delivery and total')).click());
    await page.waitForFunction(() => Array.from(document.querySelectorAll('button')).some(b => b.textContent.includes('Pay $159.99')));
    await page.evaluate(() => { const button = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Pay $159.99')); button.dataset.fixturePay = 'true'; button.click(); });
    await page.waitForFunction(() => window.calls === 1);
    assert.equal(await page.evaluate(() => document.querySelector('[data-fixture-pay]').disabled), true);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await page.waitForFunction(() => !document.querySelector('[data-fixture-pay]').disabled);
    await page.screenshot({ path: `artifacts/lighthouse/checkout-return/${width}.png`, fullPage: true });
    await page.close();
  }
  console.log('Checkout redirect and restored-page recovery passed at 390 and 1440 px (synthetic payment only).');
} finally { await browser.close(); }
