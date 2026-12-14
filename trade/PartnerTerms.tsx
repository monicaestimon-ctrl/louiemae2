import { useQuery } from 'convex/react';
import { api } from '../convex/_generated/api';
import { partnerTerms, rateRows } from '../lib/holmPartners';

/** Written from the program rules (lib/holmPartners), so the terms can't promise what the code doesn't do. */
export function PartnerTerms() {
  // v2 (S37): once v2 enrollment is on and every policy the terms describe is approved, the terms
  // are generated from that configuration; until then the current terms stay up.
  const v2 = useQuery(api.v2Admin.publicFlags);
  const v2t = useQuery(api.v2Admin.programTermsView, v2?.creatorEnrollment ? {} : 'skip');

  if (v2?.creatorEnrollment && v2t?.ready) {
    return (
      <main className="wrap" style={{ maxWidth: 820, marginInline: 'auto', paddingTop: 48, paddingBottom: 80 }}>
        <h1 style={{ fontSize: 'clamp(40px,5vw,64px)' }}>Partner terms</h1>
        <p className="mute" style={{ marginTop: 10 }}>
          Creator Program and House of Louie Mae Trade Program: shared retail-referral terms.
        </p>
        {v2t.sections.map((section) => (
          <section key={section.title} style={{ margin: '30px 0' }}>
            <h2 style={{ fontSize: 24 }}>{section.title}</h2>
            <ul style={{ margin: '8px 0 0', paddingLeft: 20, display: 'grid', gap: 6 }}>
              {section.items.map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          </section>
        ))}
      </main>
    );
  }

  const rows = rateRows();
  return (
    <main className="wrap" style={{ maxWidth: 820, marginInline: 'auto', paddingTop: 48, paddingBottom: 80 }}>
      <h1 style={{ fontSize: 'clamp(40px,5vw,64px)' }}>Partner terms</h1>
      <p className="mute" style={{ marginTop: 10 }}>
        For creators and trade partners who share Louie Mae and House of Louie Mae through their own links.
      </p>
      <table className="t" style={{ margin: '28px 0' }}>
        <caption className="sr">Rates by tier and product type</caption>
        <thead>
          <tr>
            <th>Tier · 12-month sales</th>
            {rows[0].rates.map((rate) => (
              <th key={rate.type} className="r">
                {rate.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.tier}>
              <td>
                <b style={{ fontWeight: 500 }}>{row.name}</b> <span className="mute">{row.sales}</span>
              </td>
              {row.rates.map((rate) => (
                <td key={rate.type} className="r num">
                  {rate.rate}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {partnerTerms().map((section) => (
        <section key={section.title} style={{ margin: '30px 0' }}>
          <h2 style={{ fontSize: 24 }}>{section.title}</h2>
          <ul style={{ margin: '8px 0 0', paddingLeft: 20, display: 'grid', gap: 6 }}>
            {section.items.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        </section>
      ))}
      <p className="help">
        Questions: <a href="mailto:withlove@louiemae.com">withlove@louiemae.com</a>.
      </p>
    </main>
  );
}
