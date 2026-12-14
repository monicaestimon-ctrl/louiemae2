# 24-hour launch execution specification

Recorded December 4, 2026, approximately 18:50 UTC / 12:50 Central. Target: live, purchasable and functional within the next 24 hours (approximately December 5, 12:50 Central). This is a target, not a claim that acceptance has passed.

## User direction and permissions

- Move efficiently through the remaining launch list from start to finish. Continue ordinary implementation, review, deployment and evidence-backed eligible-product rollout under existing authorization.
- Fresh stock comes from **Ashcroft and Zuo supplier reports**. Obtain and reconcile those reports separately. Do not manufacture availability, change their observation dates, pool warehouses or treat a freshness scan as a supplier import.
- Draft a Zuo EDI integration inquiry. Draft only; sending has not been authorized.
- Explicit December 4 approval: **Stripe test-mode purchases and refunds are authorized.** No real charges, transfers, payouts or supplier orders are authorized. Isolate test keys, mode, webhooks and records from live financial obligations; prevent supplier dispatch.
- Save the specification, audit evidence and continuity memory. Existing original workspace C:/Users/Amelia/Documents/louiemae contains unrelated dirty work and must not be modified.

## Starting point

PR389 merged/deployed at 3915503ce2c19d647b8c35959ff92f545a39cc4d. Production CI and Convex deployment succeeded; ledger parity completed with zero mismatches. Four review rounds closed the prior payment/inventory defects. Do not repeat that entire review for unchanged code.

December4 read-only audit: public Ashcroft/Zuo census returned 95 Ashcroft and 204 Zuo planning products, none in stock. 102 previously qualified Zuo retail offers still saved but excluded by current qualification. All882 canonical variants STOCK_UNVERIFIED;803 COST_STALE. Latest stock observations November27; Ashcroft424-row feed expired November30. Current HOLM health run47358199330 fails readiness on mobile/desktop. No published v2 terms or active supplier return policies found. Delivery monitoring and catalog freshness are enabled; approved configuration exists. Partner financial flags and HOLM trade-only remain off. See artifacts/launch-audit-20261204/launch-readiness-audit.md for complete evidence and limitations.

## Scope and release policy

Prioritize a real purchasable catalog and complete retail/trade journeys before catalog breadth or new automation. Keep existing unsupported products unavailable/quote-only. Do not assume the owner has waived trade, accessibility, privacy or any launch gate. Seek a named scope exception only if a requirement cannot be completed within the target; report it early with evidence.

Keep currently disabled creator enrollment, referrals, commissions, credit and payouts disabled until their own prerequisites pass. Their broader activation is not needed to restore ordinary cash shopping. EDI onboarding proceeds in parallel; manual supplier fulfillment remains the launch path. No EDI fee, contract or supplier order is accepted by drafting an inquiry.

## Work sequence and acceptance

| Window from start | Work | Done means |
| --- | --- | --- |
| 0–3 hours | Locate newest Ashcroft email/report and Zuo report/FTP source; inspect dates, SKU identities, piece/pack basis, warehouse and stock fields. Use existing guarded import workflows with dry-run/readback and retain private receipts. Refresh cost/MAP evidence where legitimately available. | Fresh named sources retained with hashes/timestamps; eligible pilot requalified; public products actually in stock; existing holds remain for unsupported items. |
| 0–4 hours, parallel | Diagnose HOLM readiness failure against real deployed page and health selector; fix actual failure or demonstrated test mismatch. Preserve privacy and authentication gates. | Mobile/desktop HOLM health passes with intended content and useful failure diagnostics; no unconditional HTTP-only replacement. |
| 3–7 hours | Complete selected Ashcroft/Zuo offer qualification, funded retail/trade prices, delivery controls and source-specific return/damage policies. Reuse approved terms and existing owner decisions; do not invent legal terms or unsupported supplier promises. | Each launch SKU has an evidence-backed price, available quantity, delivery/quote path and customer return/support promise; approved return workflow can operate. |
| 4–10 hours | Exercise guest retail, returning customer, verified trade and staff flows: variants, quantities, cart persistence, ZIP/address/service changes, estimates/tax, quote recovery and unavailable paths. Repair defects with focused proof. | Real browser-to-backend journeys pass on mobile/desktop; denied users cannot read private prices or use trade checkout; no placeholder/empty-page acceptance. |
| 7–13 hours | Run authorized isolated Stripe test-mode purchase lifecycle; refund/replacement testing deferred by owner December 5. Test webhook replay, success/cancel/retry/receipt and stock/credit bookkeeping. Reconcile pre-rollout live open-session exposure by read-only Stripe evidence. | Test payment creates exactly one correct order and expected supplier tasks, manual remedy runbook documented, no duplicate purchase obligations; no live money or supplier dispatch. Existing live holds never cleared by timer alone. |
| 8–15 hours | Close essential security/operations gaps: privileged finance reauthentication where exposed, tested privacy/retention procedure, notification configuration and named operational ownership. Draft remaining operator/program terms from verified details; keep unavailable programs off. | Required controls match launch scope; no invented legal identity; notification/alert evidence distinguishes provider acceptance from delivery. |
| 12–20 hours | Focused regression, types/lint/build/guards, review changed behavior, ready PR, CI, merge and backend/frontend identity verification. Use existing checks; no repeated full suites absent changes/failures. | Reviewed commit passes CI and deploys; source/config receipts reference the actual revision. |
| 16–24 hours | Complete current-release route/interaction/performance evidence, manual keyboard/AT review, alerts and compatible rollback rehearsal; monitor rollout and document exact launch scope. | Final release record names products, channels, devices/personas, payment proof, monitor owner, rollback target and remaining scoped exclusions. Missing evidence remains explicit, never silently waived. |

Windows overlap deliberately; elapsed time never substitutes for a passing gate. The existing requirement for24-hour observation after activation may extend beyond this target; report that honestly and obtain a named scoped exception if needed. No promise of full nationwide coverage or fully launched partner programs.

## Supplier refresh operational contract

1. Identify the newest original supplier report and its source-effective date. Keep private supplier documents and credentials out of Git/public artifacts.
2. Import Ashcroft and Zuo separately using exact SKU mappings and current source formats. Respect Ashcroft selling units and Zuo assigned CA/FL warehouse/pack conversions.
3. Reuse existing owner-provisional Zuo piece/on-hand approval only within its documented source-bound workflow; new acceptance must record the new exact observation and preserve unconfirmed supplier status.
4. Preserve paid/reserved commitments across imports. Reconcile supplier-confirmed paid commitments only with matching evidence; no blanket inventory reset.
5. Recompute qualification and verify public readback/cart availability. Price changes need actual approved source/economics; do not change prices merely to hide missing costs.
6. Establish a daily report retrieval/import owner and failure alert. Show last successful source time and stale/unavailable state. Verify another refresh can run without duplicates. Freshness scans alone do not meet this requirement.

## Work tracking

- [x] Audit baseline saved and production state checked.
- [x] Launch specification written.
- [x] Zuo EDI email drafted locally (docs/zuo-edi-inquiry-draft-20261204.md).
- [x] Test-mode purchase/refund permission received and recorded.
- [ ] Current reports located, imported and independently read back.
- [ ] Sellable pilot restored and repeatable refresh process verified.
- [ ] HOLM health defect diagnosed/fixed and rerun green.
- [ ] Return/support/service policies valid for launch cohort.
- [ ] Retail and approved-trade end-to-end acceptance completed.
- [ ] Stripe test-mode purchase/cancel/retry/receipt acceptance completed without dispatch; refund/replacement execution testing deferred by owner December 5.
- [ ] Required security/privacy/notification gaps closed for enabled scope.
- [ ] Changed code reviewed, CI green, merged and deployment verified.
- [ ] Current quality, monitoring and rollback release evidence completed.
- [ ] Final go/no-go and named exclusions recorded.

## Continuity

Current execution update December 4:

- HOLM root cause confirmed: nine catalog pages contain zero eligible products. The diagnostic fix reports `holm-catalog-empty` without retaining page text; integrated commit `82183402`. Child verification: 147 passing focused tests, one skip, clean lint. Production recovery remains unverified.
- Today's Zuo inventory and current product workbooks were downloaded directly from the supplier source and retained privately with timestamps and checksums. All six pilot batch hashes matched the reviewed receipts; fresh dry runs and guarded source imports passed for all 102 offers. Post-import readback verified the exact new cost/inventory observations, unchanged approved price revisions, warehouse identity and pack basis. Prepared 102 authenticated stock payloads: 101 have at least one complete selling pack; SKU 110207 has zero and must remain unavailable. Stock acceptance and publication have not run. The other 432 source-import candidates were not applied in this pilot increment.
- Fresh Ashcroft retrieval requires Zoho authentication; source-bound Zuo stock acceptance needs authenticated store operations access. Private credential cards expired unanswered. Source imports preserve stock/manual holds and do not make these offers purchasable.
- Existing development deployment `kindred-squid-489` has no configured Stripe secret/webhook key. User authorization is recorded; no actual purchase or refund has run. A private test-key request was opened separately.
- Zuo return terms and EDI contact are verified from supplied dealer documents. `docs/launch-policy-and-payment-evidence-20261204.md` records exact terms, unresolved fields, the delivery-date return-window mismatch and the isolated payment verification procedure. No customer policy was activated; the email remains a draft.

Private pilot receipt: `C:/Users/Amelia/Documents/louiemae-launch-evidence-20261204/zuo/pilot-source-apply-20261204T191016Z.json`. Prepared stock payloads: sibling `pilot-stock-approval-inputs.json`. Supplier inventory validity ends December 5 at 12:44:03 p.m. Central, before the target launch deadline; fetch and reconcile another source before expiration. A release does not reset this deadline.

Durable local memory: C:/Users/Amelia/.codex/memories/louiemae-launch-20261204.md. Update this specification and memory as evidence changes. Do not mark a checkbox complete from implementation alone. No report, approval, paid test or notification has been executed merely because it appears in this plan.

## Source-access finding — December 4
Existing supplier monitor receipt at outputs/supplier-inventory-monitor/2026-12-04/inventory-check-report.json in the original workspace records access_failed: Zoho browser initialization failed December1–4. It did not search the mailbox or import stock. Last successful check November30; retained Ashcroft source2026-11-30/Ashc.xlsx and pending2026-11-30/inventory-change-report.json. Recover actual mailbox access and inspect pending/new sources; Gmail empty results are not evidence of no supplier updates.

## Customer policy decision recorded December 4

Owner approved 15-day returns from delivery and full refund/replacement for damage reported within 48 hours of delivery; Louie Mae absorbs supplier differences. See launch-policy-and-payment-evidence-20261204.md for activation requirements. The decision is settled; production configuration and authenticated workflow acceptance remain required.

## December 5 remedy-testing exception

The owner explicitly deferred refund/replacement execution testing for launch in favor of the [documented manual procedure](manual-customer-remedies.md). This supersedes earlier remedy-testing gates, not the purchase, policy activation, stock, inbox, or remaining launch checks. Do not claim the deferred workflows passed.
