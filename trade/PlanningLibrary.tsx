import React, { useEffect, useLayoutEffect, useState } from 'react';
import { usePaginatedQuery } from 'convex/react';
import type { FunctionReturnType } from 'convex/server';
import { api } from '../convex/_generated/api';
import { formatPrice } from '../lib/formatPrice';
import { SpecSheetLink } from '../components/SpecSheetLink';
import { TradeContact } from './TradeContact';

// Use only currently public retail cards. Planning is a reference for an
// inquiry, never a House price, inventory confirmation or purchase offer.
export default function PlanningLibrary({ me }: { me: FunctionReturnType<typeof api.holm.me> }) {
  const { results, status, loadMore } = usePaginatedQuery(api.retailLaunch.storefrontPage, {}, { initialNumItems: 24 });
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState('');
  const query = search.toLowerCase().trim();
  const items = results.filter(p => !p.inStock && (p.name + ' ' + p.category).toLowerCase().includes(query));
  useLayoutEffect(() => { document.getElementById('holm-shell')?.remove(); }, []);
  useEffect(() => {
    if (status === 'CanLoadMore' && (items.length < 12 || query)) loadMore(24);
  }, [items.length, status, query, loadMore]);
  return <main className="wrap" style={{ paddingBlock: '32px 100px' }}>
    <nav aria-label="Project library"><a href="#home">House of Louie Mae</a> · <a href="#discover">Shop the collection</a> · <a href="#account">My account</a></nav>
    <div className="ph-head">
      <div>
        <span className="eyebrow">Project library</span>
        <h1>Plan a <em>special request.</em></h1>
        <p className="mute" style={{ maxWidth: '60ch' }}>Explore pieces awaiting availability or review. Retail prices are for planning. Ask us to check stock, finish, suitability and delivery before specifying a piece.</p>
      </div>
      <input className="field" type="search" aria-label="Search project library" placeholder="Search by piece or category"
        value={search} onChange={e => setSearch(e.target.value)} style={{ maxWidth: 420 }} />
    </div>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(min(100%,280px),1fr))', gap: '40px 24px', alignItems: 'start' }}>
      {items.map(p => <article key={p._id} style={{ minWidth: 0 }}>
        <a href={'/products/' + encodeURIComponent(p._id)}>
          <img loading="lazy" alt="" src={p.images[0]} style={{ width: '100%', aspectRatio: '1', objectFit: 'contain', background: 'white' }}/>
          <h2 style={{ fontSize: 24, marginBlock: 12 }}>{p.name}</h2>
        </a>
        <p className="help">Inquiry only · Retail {p.variants.length > 1 && 'from '}{formatPrice(p.price)}</p>
        {p.fulfillmentProvider === 'ashcroft' && p.variants.map(v =>
          <SpecSheetLink key={v.id} productId={p._id} variantId={v.id} label={p.variants.length > 1 ? 'Specifications · ' + v.name : undefined} />)}
        <div style={{ marginTop: 10 }}>
          <button type="button" className="btn btn-line btn-sm" aria-expanded={selected === p._id}
            onClick={() => setSelected(selected === p._id ? '' : p._id)}>
            {selected === p._id ? 'Close inquiry' : 'Ask about this piece'}
          </button>
          {selected === p._id && <TradeContact {...me} compact context="product" productId={p._id} productName={p.name} defaultKind="sourcing_followup" />}
        </div>
      </article>)}
    </div>
    <div style={{ marginTop: 32 }} role="status">
      {status === 'Exhausted' ? !items.length && 'No additional pieces match your search.'
        : status === 'CanLoadMore' ? <button className="btn btn-line" onClick={() => loadMore(24)}>Load more pieces</button> : 'Checking available references…'}
    </div>
  </main>;
}
