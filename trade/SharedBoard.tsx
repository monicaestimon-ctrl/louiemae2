/* eslint-disable */
// @ts-nocheck
import { useEffect, useRef } from 'react';
import { useMutation, useQuery } from 'convex/react';
import { api } from '../convex/_generated/api';
import { holmLegacyId } from '../lib/holmProductIdentity';
import { rememberRef, visitorId } from '../lib/partnerLink';
import { products as PRODUCTS, productsById as BY_ID } from './catalogStore';
import { editorOrderQuantity } from './editorSelections';
import { BoardPreview, dimsText, html, I, pr } from './editorShared';
import { formatHolmPrice as fmt } from './formatHolmPrice';
import { projectItemKey, resolveProjectItems } from './projectIdentity';
import { projectResolutionMessage, useProjectCatalog } from './useProjectCatalog';

/** A board someone shared by link: the board on top, then every piece with live prices. */
export function SharedBoard({ ctx, slug }) {
  const b = useQuery(api.holmSync.sharedBoard, { slug });
  const opened = useMutation(api.holmSync.boardOpened);
  const seen = useRef(false);
  const identities = (b?.items || b?.productIds?.map(productId => ({ productId, qty: 1 })) || []).map(i => ({ pid: holmLegacyId(i.productId), lid: i.productId, vid: i.variantId || undefined, qty: i.qty || 1 }));
  const savedCatalog = useProjectCatalog([...identities, ...(b?.doc?.els || []).filter(e => e.kind === 'img')], BY_ID);
  const resolved = resolveProjectItems(identities, savedCatalog.products);
  const channel = new URLSearchParams(location.search).get('c') || 'link';
  useEffect(() => {
    if (!b || seen.current) return;
    seen.current = true;
    if (b.refCode) rememberRef(b.refCode, channel);
    opened({ slug, channel, visitorId: visitorId() }).catch(() => {});
  }, [b]);
  if (b === undefined) return html`<main className="wrap"><p className="help" style=${{ padding: '80px 0' }}>Opening the board…</p></main>`;
  if (!b) return html`<main className="wrap"><div className="empty" style=${{ padding: '80px 0' }}><h3>This board link isn't complete</h3><p>Ask for the link again.</p><button className="btn btn-line" onClick=${() => ctx.go('home')}>Visit House of Louie Mae</button></div></main>`;
  const shop = b.mode === 'shop';
  const trade = ctx.mode === 'trade';
  const lines = resolved.resolved.map(row => ({ ...row, requestedQty: row.qty, qty: editorOrderQuantity(row.qty, row.p) }));
  const buyable = lines.filter(l => !l.p.oos);
  const total = buyable.reduce((s, l) => s + pr(l.p, ctx.mode) * l.qty, 0);
  const similar = p => PRODUCTS.find(x => x.type === p.type && x.id !== p.id && !x.oos);
  const addAll = () => {
    buyable.forEach(l => ctx.addToTray(l.p.id, l.qty, null, true, l.p));
    ctx.toast(`${buyable.reduce((s, l) => s + l.qty, 0)} pieces added to ${ctx.activeProject.name}`, { label: 'Open tray', fn: () => ctx.setTray(true) });
  };
  return html`<main className="wrap bundle" style=${{ paddingBottom: 60 }}>
    <div className="bundle-head">
      <div className="bundle-board">${b.coverUrl ? html`<img src=${b.coverUrl} alt=${b.title}/>` : b.doc ? html`<${BoardPreview} els=${b.doc.els || []} bg=${b.doc.bg || { color: '#EFE6D8' }} page=${b.doc.page} shape=${b.doc.shape} poly=${b.doc.poly} products=${savedCatalog.products}/>` : null}</div>
      <div className="bundle-sum"><span className="eyebrow">Shared by ${b.by}</span><h1>${b.title}</h1><p className="mute">${identities.length} piece${identities.length === 1 ? '' : 's'}</p>
        ${shop && html`<div className="sumrow total"><span>${trade ? 'Trade' : 'Retail'} total</span><span className="num">${resolved.missing.length ? 'Checking saved items' : fmt(total)}</span></div>
          <button className="btn btn-ink btn-lg" disabled=${!buyable.length || !!resolved.missing.length} onClick=${addAll}>${I('tray', { width: 17 })} ${trade ? 'Add to project' : 'Add all to cart'}</button>
          <p className="help">Prices are live. Delivery and tax are confirmed with your quote.</p>`}</div>
    </div>
    ${resolved.missing.map(item => html`<p key=${projectItemKey(item)} role="status">${projectResolutionMessage(item, savedCatalog.states)}</p>`)}
    <div className="bundle-list">${lines.map(({ p, qty, requestedQty }) => {
      const alt = p.oos && similar(p);
      return html`<article key=${projectItemKey({ pid: p.id, lid: p.lid, vid: p.vid })} className=${'bundle-row' + (p.oos ? ' oos' : '')}>
        <button className="bundle-th" onClick=${() => ctx.openPin(p.id, { pid: p.id, lid: p.lid, vid: p.vid })} aria-label=${'View ' + p.name}><img src=${p.cutout || p.img} alt="" loading="lazy"/></button>
        <div className="bundle-t"><b>${p.name}</b><span>${p.line}${qty !== requestedQty ? ` · ${requestedQty} planned; supplier minimum/increment requires ${qty}` : ''}</span>${dimsText(p) && html`<small className="mute">${dimsText(p)}</small>`}
          ${p.oos && html`<small className="bundle-oos">Sold out${alt ? html` · try <button className="lnk" onClick=${() => ctx.openPin(alt.id)}>${alt.name}</button>` : ''}</small>`}</div>
        ${shop && html`<span className="mono">× ${qty}</span><span className="num bundle-p">${fmt(pr(p, ctx.mode) * qty)}</span>
          <button className="ib" disabled=${p.oos} aria-label=${'Add ' + p.name} onClick=${e => ctx.addToTray(p.id, qty, e.currentTarget.closest('.bundle-row').querySelector('img'), false, p)}>${I('plus', { width: 16 })}</button>`}
      </article>`;
    })}</div>
  </main>`;
}
