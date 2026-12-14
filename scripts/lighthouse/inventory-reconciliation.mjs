/* global window, document */
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir } from 'node:fs/promises';
const fixture = { canReconcile:true,currentRevisionId:null,currentAshcroftFeedId:'feed-fixture',supplierCode:'ashcroft',ashcroftSource:{source:'Synthetic supplier feed',observedAt:Date.now(),validUntil:Date.now()+86400000,quantity:10},hasMore:false,legacyHasMore:false,rows:[],legacyRows:[{id:'hold-fixture',retailCheckoutId:'checkout-fixture',sku:'BEN123',units:3,paymentReference:'PAYMENTREF'}] };
const built = await build({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import {LegacyInventoryLookup} from './components/admin/InventoryCommitments';createRoot(document.getElementById('root')).render(<main><h1>Inventory reconciliation</h1><LegacyInventoryLookup/></main>);`,resolveDir:process.cwd(),loader:'tsx'},bundle:true,write:false,format:'iife',define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'synthetic',setup(b){b.onResolve({filter:/^convex\/react$/},()=>({path:'query',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`export const useQuery=()=>window.fixture;export const useMutation=()=>async a=>{window.saved=a;return 'hold-fixture'};` }));}}]});
const assets = await readdir('dist/assets');
const css = await readFile('dist/assets/'+assets.find(n=>/^main-.*\.css$/.test(n)),'utf8');
const browser = await puppeteer.launch({headless:true,...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:'chrome'})});
try {
 await mkdir('artifacts/lighthouse/inventory-reconciliation',{recursive:true});
 for(const width of [390,1440]) {
  const page=await browser.newPage();await page.setViewport({width,height:900});
  await page.setRequestInterception(true);
  page.on('request', request => request.respond({ status: 200, contentType: 'text/html', body: '<!doctype html><html lang="en"><head><title>Inventory fixture</title></head><body><div id="root"></div></body></html>' }));
  await page.goto('https://inventory.fixture.invalid/');
  await page.addStyleTag({content:css});await page.evaluate(f=>{window.fixture=f;},fixture);
  await page.addScriptTag({content:built.outputFiles[0].text});await page.waitForSelector('input');await page.type('input','BEN123');await page.click('form button');await page.waitForSelector('summary');await page.click('summary');
  await page.evaluate(()=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes('Review allocation hold-fixture')).click());
  await page.waitForSelector('input[type="datetime-local"]');
  await page.type('details input:not([type])','Ashcroft acknowledgement AC-001');
  await page.type('textarea','Reviewed supplier acknowledgement and fresh count.');
  assert.equal(await page.$eval('details form button',b=>b.disabled),true);
  await page.$eval('input[type="datetime-local"]',el=>{const setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;setter.call(el,'2026-12-03T10:00:00');el.dispatchEvent(new window.Event('input',{bubbles:true}));});
  await page.click('input[type="checkbox"]');
  await page.screenshot({path:`artifacts/lighthouse/inventory-reconciliation/${width}.png`,fullPage:true});
  await page.click('details form button');await page.waitForFunction(()=>!!window.saved);
  const saved=await page.evaluate(()=>window.saved);assert.equal(saved.legacyHoldId,'hold-fixture');assert.equal(saved.confirmed,true);assert.ok(saved.requestKey);
  await page.close();
 }
 console.log('Legacy reconciliation form passed at 390 and 1440 px; mutations were synthetic.');
} finally {await browser.close();}
