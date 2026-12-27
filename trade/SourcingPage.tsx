/* eslint-disable */
// @ts-nocheck
import { useState } from 'react';
import { useMutation, useQuery } from 'convex/react';
import { api } from '../convex/_generated/api';
import { dataUrlBlob, errText, html, I, uid } from './editorShared';
import { formatHolmPrice as fmt } from './formatHolmPrice';
import { TradeContact } from './TradeContact';
import { sanitizeHouseProjectLink } from '../lib/holmSupport';

async function uploadBlob(getUrl, blob) {
  const url = await getUrl();
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': blob.type || 'application/octet-stream' }, body: blob });
  if (!r.ok) throw new Error('The file did not upload. Try again.');
  return (await r.json()).storageId;
}

const fileToJpeg = f => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => {
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, 900 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * s);
      c.height = Math.round(img.height * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      res({ id: uid(), src: c.toDataURL('image/jpeg', .82) });
    };
    img.onerror = rej;
    img.src = r.result;
  };
  r.onerror = rej;
  r.readAsDataURL(f);
});

const SR_STEPS = ['received', 'sourcing', 'options_ready', 'ordered'];
const SR_LABEL = { received: 'Received', sourcing: 'Sourcing', options_ready: 'Options ready', ordered: 'Ordered', closed: 'Closed' };

function SourcingList({ ctx, compact }) {
  const rows = useQuery(api.holmSourcing.mine, ctx.me.signedIn ? {} : 'skip');
  const choose = useMutation(api.holmSourcing.choose);
  if (!ctx.me.signedIn) return html`<p className="help">Sign in to see your requests.</p>`;
  if (rows === undefined) return html`<p className="help">Loading…</p>`;
  const list = compact ? rows.slice(0, 3) : rows;
  if (!list.length) return html`<p className="help">No requests yet.</p>`;
  return html`<div className="sr-list">${list.map(r => html`<div key=${r.id} className="sr-row" style=${{ alignItems: 'flex-start' }}>
    <span className="sr-th" style=${r.image ? { backgroundImage: `url(${r.image})` } : {}}>${r.image ? '' : I('search', { width: 18 })}</span>
    <div style=${{ minWidth: 0 }}><b>${r.title}</b><div className="meta"><span className="mono">${r.number}</span><span>${r.quantity} × ${r.targetCents ? fmt(r.targetCents / 100) + ' target' : 'no target price'}</span>${r.project && html`<span>${r.project}</span>`}${r.ownerName && html`<span>Contact: ${r.ownerName}</span>`}<span>${new Date(r.createdAt).toLocaleDateString()}</span></div>
      ${!compact && html`<div className="sr-steps">${SR_STEPS.map((s, i) => html`<i key=${s} className=${i <= SR_STEPS.indexOf(r.status) ? 'on' : ''} title=${SR_LABEL[s]}></i>`)}</div>`}
      ${!compact && r.options.length > 0 && html`<div style=${{ display: 'grid', gap: 6, marginTop: 10 }}>${r.options.map((o, i) => html`<div key=${i} className="sumrow" style=${{ border: '1px solid var(--line)', borderRadius: 12, padding: '10px 12px' }}><span><b style=${{ fontWeight: 500 }}>${o.title}</b><br/><small className="mute">${o.unitCents != null ? fmt(o.unitCents / 100) + ' each' : 'Trade pricing available with approval'}${o.leadTime ? ' · ' + o.leadTime : ''}${o.note ? ' · ' + o.note : ''}</small></span>${r.chosenOption === i ? html`<span className="tv-status">Chosen</span>` : r.status === 'options_ready' && html`<button className="btn btn-line btn-sm" onClick=${() => choose({ id: r.id, option: i }).then(() => ctx.toast(`Option saved. ${r.ownerName || 'Monica'} has been queued for notification.`)).catch(e => ctx.toast(errText(e)))}>Choose</button>`}</div>`)}</div>`}
      ${!compact && r.curatedAlternatives?.length > 0 && html`<div style=${{ display: 'grid', gap: 6, marginTop: 10 }}>${r.curatedAlternatives.map((alt, i) => {
        const href = sanitizeHouseProjectLink(alt.projectLink);
        return html`<div key=${i} style=${{ border: '1px solid var(--line)', borderRadius: 12, padding: '10px 12px', display: 'grid', gap: 3 }}>
          <b style=${{ fontWeight: 500 }}>${alt.title}${alt.sku ? ` (${alt.sku})` : ''}</b>
          <small className="mute">${[alt.specifications, alt.packQuantity && `Pack: ${alt.packQuantity}`, alt.availability && `Availability: ${alt.availability}`, alt.leadTime && `Lead time: ${alt.leadTime}`].filter(Boolean).join(' · ')}</small>
          ${alt.note && html`<small className="mute">${alt.note}</small>`}
          ${href && html`<a className="lnk" href=${href} style=${{ justifySelf: 'start' }}>Open project link</a>`}
        </div>`;
      })}</div>`}
    </div>
    <span className=${'tv-status' + (r.status === 'options_ready' ? ' warn' : '')}>${SR_LABEL[r.status]}</span>
  </div>`)}</div>`;
}

export function Sourcing({ ctx }) {
  const submit = useMutation(api.holmSourcing.submit);
  const uploadUrl = useMutation(api.holmSourcing.uploadUrl);
  const me = ctx.me;
  const blank = { type: 'specific', title: '', link: '', cat: 'Seating', material: '', w: '', d: '', h: '', qty: 1, budget: '', date: '', project: ctx.activeProject?.name || '', notes: '', imgs: [] };
  const [f, setF] = useState(blank);
  const [sent, setSent] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k, v) => { setF({ ...f, [k]: v }); setErr(''); };
  const ok = f.title.trim().length > 2 && f.qty > 0;
  const can = me.verified || me.partner || me.admin;
  const send = async () => {
    setBusy(true); setErr('');
    try {
      const imageIds = [];
      for (const src of f.imgs.slice(0, 8)) imageIds.push(await uploadBlob(uploadUrl, await dataUrlBlob(src)));
      const n = await submit({ type: f.type, title: f.title, link: f.link, category: f.cat, material: f.material, dims: [f.w && `W ${f.w} cm`, f.d && `D ${f.d} cm`, f.h && `H ${f.h} cm`].filter(Boolean).join(' · '), quantity: +f.qty, targetCents: f.budget ? Math.round(+f.budget * 100) : undefined, neededBy: f.date, project: f.project, notes: f.notes, imageIds });
      setSent(n);
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  const contactCard = html`<div style=${{ marginTop: 18 }}><${TradeContact}
    context="sourcing"
    signedIn=${Boolean(me.signedIn)}
    email=${me.email}
    displayName=${me.displayName}
    businessName=${me.businessName || undefined}
    tradeStatus=${me.tradeStatus}
    projectName=${ctx.activeProject?.name || undefined}
    compact=${true}
  /></div>`;
  const intro = html`<div><h1 style=${{ fontSize: 'clamp(44px,5.6vw,76px)' }}>Can't find it? <em style=${{ fontStyle: 'italic', color: 'var(--cognac)' }}>We'll source it.</em></h1>
      <p className="mute" style=${{ marginTop: 18, maxWidth: '48ch', fontSize: 16 }}>Tell us the piece your project needs. Monica searches our suppliers and follows up with curated options, specifications, availability and lead times.</p>
      <ol className="tv-time" style=${{ marginTop: 26 }}>${[['Request', 'Send a link, photo or spec'], ['Sourcing', 'Monica searches our supplier network and checks stock'], ['Options', 'Curated alternatives with specifications, pack counts and lead times'], ['Ordered', 'Choose an option and move forward in your project']].map(([t, d], i) => html`<li key=${t} className=${i === 0 ? 'on' : ''}><i></i><b>${t}</b><span>${d}</span></li>`)}</ol>
      <div className="note" style=${{ marginTop: 6 }}>${I('pin', { width: 18 })}<span>Open to verified trade accounts and partners. Sourcing is free to request; you only pay if you order.</span></div>
      ${contactCard}
    </div>`;
  if (!can) return html`<main className="wrap"><div className="apply">${intro}<div className="formcard" style=${{ textAlign: 'center', justifyItems: 'center', padding: '48px 28px' }}><h2 style=${{ fontSize: 38 }}>For trade accounts and partners</h2><p className="mute" style=${{ maxWidth: '38ch' }}>${me.signedIn ? 'Apply for trade or join the partner program to request sourcing, or use the contact card to reach Monica.' : 'Sign in, then apply for trade or join the partner program. You can also send Monica an inquiry using the contact card.'}</p><div className="row" style=${{ flexWrap: 'wrap', justifyContent: 'center' }}><button className="btn btn-ink" onClick=${() => me.signedIn ? ctx.go('trade') : ctx.signInThen('sourcing')}>${me.signedIn ? 'Apply for trade' : 'Sign in'}</button>${me.signedIn && html`<button className="btn btn-line" onClick=${() => ctx.go('hub')}>Partner program</button>`}</div></div></div></main>`;
  return html`<main className="wrap"><div className="apply">
    ${intro}
    ${sent ? html`<div className="formcard" style=${{ textAlign: 'center', justifyItems: 'center', padding: '48px 28px' }}><span className="pulse" style=${{ background: 'var(--ok)' }}>${I('check')}</span><h2 style=${{ fontSize: 42 }}>Request saved</h2><p className="mono">${sent}</p><p className="mute" style=${{ maxWidth: '42ch' }}>Your sourcing request is saved and assigned to Monica. Notification and acknowledgment emails have been queued, and curated options will appear under "Your requests".</p><div className="row"><button className="btn btn-ink" onClick=${() => { setSent(null); setF(blank); }}>Request another</button></div></div>` :
    html`<form className="formcard" onSubmit=${e => { e.preventDefault(); if (ok && !busy) send(); }}>
      <span className="pp-lbl">What do you need?</span>
      <div className="types" style=${{ gridTemplateColumns: 'repeat(3,minmax(0,1fr))' }}>${[['specific', 'A specific product', 'You know the exact item'], ['similar', 'Something similar', 'Like a photo or reference'], ['custom', 'A custom spec', 'Size, material or finish']].map(([k, l, s]) => html`<button type="button" key=${k} className=${'typec' + (f.type === k ? ' on' : '')} onClick=${() => set('type', k)} aria-pressed=${f.type === k}><b>${l}</b><small>${s}</small></button>`)}</div>
      <div><label className="lbl" htmlFor="sr-t">Product or description</label><input id="sr-t" className="field" value=${f.title} onInput=${e => set('title', e.target.value)} placeholder="Cane-back counter stools in walnut"/></div>
      <div className="g2f"><div><label className="lbl" htmlFor="sr-l">Link (optional)</label><input id="sr-l" className="field" value=${f.link} onInput=${e => set('link', e.target.value)} placeholder="Product page or Pinterest pin"/></div>
        <div><label className="lbl" htmlFor="sr-c">Category</label><select id="sr-c" className="field" value=${f.cat} onChange=${e => set('cat', e.target.value)}>${['Seating', 'Tables', 'Lighting', 'Rugs & textiles', 'Storage', 'Outdoor', 'Decor', 'Other'].map(c => html`<option key=${c}>${c}</option>`)}</select></div></div>
      <div><span className="lbl">Photos or references</span><label className="drop" style=${{ cursor: 'pointer' }}>${I('upload', { width: 22 })}<span>${f.imgs.length ? f.imgs.length + ' image' + (f.imgs.length > 1 ? 's' : '') + ' added' : 'Upload photos, screenshots or spec sheets'}</span><input type="file" accept="image/*" multiple hidden onChange=${async e => { const out = []; for (const x of e.target.files) { try { out.push((await fileToJpeg(x)).src); } catch (err) {} } set('imgs', [...f.imgs, ...out].slice(0, 8)); }}/></label>
        ${f.imgs.length > 0 && html`<div className="pl-mini" style=${{ marginTop: 8 }}>${f.imgs.map((s, i) => html`<button type="button" key=${i} onClick=${() => set('imgs', f.imgs.filter((_, k) => k !== i))} title="Remove"><img src=${s} alt=""/></button>`)}</div>`}</div>
      <div><label className="lbl" htmlFor="sr-m">Material, finish or colour</label><input id="sr-m" className="field" value=${f.material} onInput=${e => set('material', e.target.value)} placeholder="Walnut frame, cognac leather seat"/></div>
      <div className="pl-dims">${[['w', 'Width (cm)'], ['d', 'Depth (cm)'], ['h', 'Height (cm)']].map(([k, l]) => html`<label key=${k}><span className="mono mute">${l}</span><input className="field num" type="number" min="0" value=${f[k]} onInput=${e => set(k, e.target.value)}/></label>`)}</div>
      <div className="g2f"><div><label className="lbl" htmlFor="sr-q">Quantity</label><input id="sr-q" className="field num" type="number" min="1" value=${f.qty} onInput=${e => set('qty', Math.max(1, Math.floor(+e.target.value) || 1))}/></div>
        <div><label className="lbl" htmlFor="sr-b">Target price per unit (optional)</label><input id="sr-b" className="field num" type="number" min="0" value=${f.budget} onInput=${e => set('budget', e.target.value)} placeholder="$"/></div></div>
      <div className="g2f"><div><label className="lbl" htmlFor="sr-d">Needed by</label><input id="sr-d" className="field" type="date" value=${f.date} onInput=${e => set('date', e.target.value)}/></div>
        <div><label className="lbl" htmlFor="sr-p">For project</label><input id="sr-p" className="field" value=${f.project} onInput=${e => set('project', e.target.value)} placeholder="Project or room name"/></div></div>
      <div><label className="lbl" htmlFor="sr-n">Notes for Monica</label><textarea id="sr-n" className="field" rows="3" value=${f.notes} onInput=${e => set('notes', e.target.value)} placeholder="Commercial use, fire code, colour matching, anything we should know"></textarea></div>
      ${err && html`<p className="help" style=${{ color: 'var(--bad)' }}>${err}</p>`}
      <button className="btn btn-ink btn-lg" disabled=${!ok || busy} style=${{ justifySelf: 'start' }}>${busy ? 'Saving…' : 'Send sourcing request'} ${I('arrow', { width: 16 })}</button>
    </form>`}
  </div>
  <section style=${{ paddingBottom: 60 }}>
    <h2 style=${{ fontSize: 38, marginBottom: 14 }}>Your <em style=${{ fontStyle: 'italic', color: 'var(--cognac)' }}>requests</em></h2>
    <${SourcingList} ctx=${ctx}/>
  </section></main>`;
}
