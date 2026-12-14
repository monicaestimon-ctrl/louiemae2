# Production readiness audit — December 3, 2026

This increment fixes observed commerce and recovery defects. It is not a blanket production launch sign-off. Audit base: `6457a1a037954db9e947e5ba238b66c9ea179cdc`.

## Live availability

The initial public home and trade requests returned HTTP 402 with `DEPLOYMENT_DISABLED`. After the owner resolved the Vercel account block, the home returned HTTP 200 and `/build-info.json` matched the audit base. That proves hosting recovery and release identity, not paid shopping or supplier fulfillment.

## Fixed behavior

- S1 / G1: legacy paid checkout verifies the exact frozen credit discount and the resulting cash total before creating an order.
- S2: legacy Ashcroft baskets reserve selling units atomically by SKU. Legacy and v2 checkouts deduct each other's outstanding holds and paid commitments. A signed payment consumes the reservation idempotently; confirmed expiration releases inventory and credit together. An ambiguous Stripe response retains both obligations, including during stale-credit cleanup. A verified payment after a released reservation retains the paid inventory obligation and opens a review exception instead of creating an order. Staff can find paid legacy commitments directly by SKU without a canonical variant. They can be reconciled by an approver against a newer current feed and exact, dated supplier acknowledgement; replayed payment events preserve that reconciliation.
- S3: signed refund/dispute evidence is stored before acknowledgment and checked transactionally before either v2 or legacy order creation. Early reversals, including successful refund updates and lost dispute closures delivered first, create a review exception instead of supplier work. A partial reversal or later-won dispute does not automatically authorize fulfillment; finance must reconcile it.
- S4: a manual quote resumes its existing unexpired payment attempt before calculating stock again, avoiding rejection caused by its own reservation. The original receipt capability remains valid; exact guest retries derive a stable additional capability for the same intent, preserving receipt access across tabs. At most 32 distinct authorized quote-capability retries are retained; exceeding that bound asks the guest to resume an existing payment link instead of revoking any issued access. Authorization and final payment checks remain in force.
- S5: a supplier group with only delivered and cancelled allocations finishes as delivered; an entirely cancelled group stays cancelled.
- G2: available credit is capped to merchandise consistently at estimate and checkout. Supplier MAP, margin, credit-policy and delivery constraints are unchanged.
- G3: purchasable Zuo product estimates use the checkout estimator and its carrier cache/telemetry. Only planning listings use the planning path and flag; routing respects the requested channel.
- G4: tax gets its own bounded time budget after carrier work, within the gateway's overall deadline.
- G5: unavailable shared-board backends produce uncached 503 responses, distinct from missing boards. Reads have a deadline and unsupported methods are rejected. Error pages retain links to the board and House of Louie Mae.
- C1–C5: result headings reflect payment state; cancelled checkout opens the saved cart; partner terms load independently of catalog data; non-JSON checkout failures show a usable message; payment stays busy during redirect and recovers when restored from the browser back/forward cache. Browser verification also corrected partner-terms heading hierarchy.

## Rollout and operational constraints

- Open legacy Stripe sessions created **before** this code have no proactive inventory reservation. Reconcile those sessions against their immutable retail snapshots, or confirm they have expired, before treating reservation coverage as complete. Their verified paid events backfill consumed commitments. Do not infer that a supplier feed refresh has already deducted a paid order.
- Uncertain legacy session creation holds remain active until conclusive Stripe evidence. They must not be released merely because a local timer elapsed. Paid and uncertain obligations need operational reconciliation, not a blanket database cleanup.
- Legacy supplier ordering remains manual: the approver must review a real supplier acknowledgement and source reference before reconciling a paid commitment. The code checks identity, quantities and dates; it does not independently contact Ashcroft to authenticate that document.
- A legacy reversal exception retains inventory/credit obligations and requires finance investigation in Stripe. This change does not add an automated refund or financial reconciliation wizard.
- New schema fields/indexes are additive. Verify backend deployment before declaring the new payment protections live, then verify the matching frontend build identity.
- Historical launch ledgers contain superseded catalog and shipping counts. Current eligibility/configuration requires a fresh authorized read; this audit does not clear product holds, approve prices or rights, enable supplier automation, or send real orders.
- Complete the existing quality release checklist for authenticated retail/trade journeys, permitted payment lifecycle tests, repeated controlled Lighthouse runs, manual assistive-technology review, and operational monitoring/rollback evidence. Local fixtures are not proof of those live integrations.

## Verification

The audit-base suite passed 2,458 tests with one skipped. TypeScript, lint (zero errors; existing warnings), catalog writer and append-only checks, API boundaries, bundle generation, client-secret scan and build identity generation passed. Final change verification is recorded in the pull request. Focused fixtures cover paid credit, stock competition, replayed and out-of-order financial events, quote retry, terminal fulfillment, delivery routing/deadlines, and recovery UI. Browser fixtures exercise actual components with synthetic data and no production writes.


## Council follow-up

| Delegate | Round 1 | Round 2 | Round 3 | Round 4 |
| --- | --- | --- | --- | --- |
| GPT Sol | 6/10, changes | 7/10, changes | 8/10, changes | 9/10, approve |
| Claude Opus | 7/10, changes | 8/10, changes | 9/10, approve | 9/10, approve |
| Gemini | 5/10, changes | 9/10, approve | 9/10, approve | 9/10, approve |

Round 2 confirmed S1/S5, G1-G5 and C1-C5. Follow-up fixes cover legacy paid-stock reconciliation, definitive Stripe rejection cleanup, paginated credit cleanup, early successful refund/lost-dispute evidence, guest retry receipt access, board recovery links and back/forward-cache button recovery. Round 3 approved the recovery and release fixes. Sol requested SKU-only staff lookup and preservation of cross-tab receipt access; both are implemented with 140 focused tests passing and the SKU lookup browser fixture passing at both widths. All three delegates approved the limited fourth review, including those state/access findings. The remaining empty-state wording nit was corrected; default expansion and SKU case guidance are optional follow-ups.

Additional focused verification: 125 tests across quote checkout, credit and editor input passed; 42 reversal/legacy webhook/board tests passed; 23 recovery UI/reversal tests passed; existing refund-webhook tests passed. Browser checkout fixtures at 390 and 1440 px confirm the redirect button remains disabled and a persisted pageshow restores it, with synthetic payment transport only. This simulates the browser restore event; it is not a real Stripe purchase or an iOS Safari bfcache acceptance test.

An intermediate full-suite run was stopped after subsequent source changes; it also saw an unchanged editor-input test time out under machine load. That editor test passed in the focused rerun. This interrupted run is not counted as final full-suite proof.

The legacy inventory reconciliation form also passed browser fixtures at 390 and 1440 px, with a secure synthetic origin and intercepted mutations. It requires the supplier acknowledgement date and explicit confirmation before submission.

All 22 tests in the three files that failed during the second resource-contended full run passed in an isolated rerun. Interrupted runs are not accepted as release proof.

Final root, strict Convex and strict HOLM staff TypeScript checks passed. Full lint completed with zero errors and 554 warnings. Production bundle generation, build identity generation and client-secret scan passed. Staged repository-secret scan (2,477 files), append-only checks (207 Convex files), API boundaries and unbundled metadata runtime checks passed.

The completed final local suite ran 354 files: 353 passed and one file had a single five-second timeout in the existing address-field validation test (2,506 tests passed, one failed, one skipped). Rerunning the affected DeliveryValidation file with the same default timeout passed all 12 tests in 6.61 seconds. No test timeout or assertion was relaxed. The local full run is reported as failed, with the affected file green on rerun; clean CI remains required before merge.
