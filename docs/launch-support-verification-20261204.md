# Support intake correction and production verification — December 4, 2026

Production revision e612d499d3e823d42260bffedf02909a05012f42 is verified in lm-build-commit on both the public retail and trade pages. Main CI run 47438797765 completed successfully, including deploy-convex. Retail furniture still shows Coming Soon; trade still reports no available products. Deployment is complete; shopping acceptance is not.

The contact form simulated a successful send after a timer without persisting or delivering the message. Replace it with an explicit email link, a copyable address, and instructions to send from the customer's email service. Never report receipt from opening a mail client. The support inbox still requires receipt/reply verification and named ownership.

Remove the obsolete universal per-item delivery-fee claim: charges and service depend on the assortment and destination, and are shown at checkout or on the final quote. Align the terms' damage remedy with the owner's replacement/full-refund decision. Link to the canonical privacy policy instead of retaining a second outdated policy on the support page; keep performance preferences available there.

Validation: root TypeScript, scoped ESLint, production build, client-secret scan and diff whitespace checks passed. Local browser verification at desktop 1280 and mobile 390 confirmed the email destination, removal of the fake form/success state, visible focus on the contact link and no horizontal overflow. No email was sent and no inbox delivery is claimed.

Remaining gates: authenticated source-bound Zuo stock acceptance and manual-review release, fresh Ashcroft source, approved customer-policy configuration, Stripe test-mode purchase/refund/replay, authenticated retail/trade/staff acceptance, privacy erasure procedure, privileged financial reauthentication, named notification/runbook owners, delivery evidence, rollback rehearsal, manual assistive-technology review and post-activation observation. The 102 pilot rows already have published listings; publication flags alone do not establish sellability. SKU 110207 remains unavailable. Prepared source-bound stock payloads expire December 5 at 18:44:03 UTC.

Council readiness audit (different scopes; not code-approval scores): Sol 5/10 for policy operations; Gemini 3.5/10 for operations/security; Grok 4/10 for catalog acceptance. All identify open launch gates. Their previous approval of the refund correction remains scoped to that correction.

Focused correction review: Sol 8/10 (House subtotal wording corrected), Gemini 8/10 (contact focus contrast and terms date corrected), Grok 9/10 approval (evidence encoding corrected). These small findings were addressed directly without expanding the change.
