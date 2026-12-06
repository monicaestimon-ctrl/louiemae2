# Launch continuation verification — December 4, 2026

This is an incremental verification record, not a launch approval. The execution requirements remain in `launch-execution-20261204.md` and the production-v2 and quality release checklists.

## Recovered and corrected implementation

Recovered the interrupted return allocation work without modifying the original dirty workspace. Return requests reserve original credit and tax/freight shares, including nonrefundable freight, so rejecting an earlier request cannot reuse a later request's rounding cents. Existing refunded rows remain unchanged. Invalid historical balances require reconciliation.

Review exposed legacy-tax cases involving a one-cent under-refund, a one-cent over-refund, valid excluded-freight retries being blocked, and invalid tax history being accepted. The regressions reproduced all of these before correction. The allocator now reconciles both component and combined minimum/maximum reservations against the original tax balances, rather than treating every historical upper bound as exact. Focused checkout/config verification passes 152 tests. A separate read-only arithmetic replay verified 7,168 combinations of two-to-five-piece legacy returns, rejected subsets, small tax amounts and freight inclusion/exclusion with no tax-conservation failures. This grid does not replace the mutation integration tests or external payment acceptance.

The delivery-date policy remains opt-in and requires shipment-item evidence. Goodwill can bypass the deadline while retaining supplied shipment attribution. This does not activate a supplier policy or authenticate a carrier delivery date. Health diagnostics verify document identity on both sides of reading an empty-catalog recovery state.

## Observed public browser behavior

Observed through the shared browser on December 4, at desktop width 1280 and selected mobile flows at width 390. These checks used the deployed release, not the unmerged correction, and do not represent every feature or authenticated persona.

- Home loaded; featured furniture displayed Coming Soon.
- Furniture, decor, fashion and kids landing routes rendered their expected headings. Shop, story, journal, terms and privacy pages rendered. Initial landing renders alone do not prove all collection data finished loading.
- Mobile furniture hydration completed. Shop all Furniture opened the product list without document-wide horizontal overflow.
- Bramwell quick view opened and disabled purchasing for unavailable inventory. Escape closed the dialog. Its standalone product page also showed unavailable stock and disabled purchasing.
- Empty cart opened and focused its close control. Search accepted Bramwell and returned the matching product link with Currently unavailable.
- Trade displayed No products are available to browse right now on desktop and mobile. Recovery navigation reached the account view and then the sign-in form. No authenticated session or trade purchase was established.
- Contact/support rendered its form without horizontal overflow. No message, newsletter subscription, purchase or supplier order was submitted.

## Unresolved launch gates

1. **Catalog:** source-bound stock acceptance still requires authenticated operations access. The prior 102-offer source import is not stock approval or publication. Refresh the supplier source before its December 5, 18:44:03 UTC expiry. Fresh Ashcroft inventory still requires mailbox access.
2. **Payment:** no isolated Stripe test key was supplied. Authorized test-mode purchases/refunds remain unexecuted; synthetic tests are not provider acceptance.
3. **Customer promises:** the live support page advertises per-item category delivery fees, universal 15-day returns, and replacement/full refund for damage reported within 48 hours. These claims need reconciliation with current delivery estimates and supplier-specific return/damage evidence. Zuo's dealer terms do not automatically authorize a consumer promise. The owner approved 15-day returns from delivery and full refund/replacement for damage reported within 48 hours, with Louie Mae absorbing supplier differences. The decision is resolved; production policy activation, workflow acceptance and shipping-copy reconciliation remain open.
4. **Operations/security:** current authenticated retail/trade/staff acceptance, privacy/deletion procedure, privileged financial reauthentication, named alert/runbook ownership, notification delivery, compatible rollback rehearsal, manual assistive-technology evidence and required post-activation observation remain open. Disabled partner financial programs remain disabled.
5. **Release:** council approved the final financial correction (Sol 9/10, Gemini 10/10, Grok 9/10). PR #390 passed lint-test-build and Vercel preview at 1c9fc681. Merge and production deployment identity remain open. Earlier interrupted test runs do not count as passing proof.

## Verification boundaries

Observed before the latest small shared-tax correction: root/Convex/staff types, build, client-secret scan, catalog-writer and append-only guards, tracked repository-secret scan, API source boundary, metadata runtime and product runtime passed. Full lint excluding the unrelated nested `sites` repository passed with zero errors and 554 existing warnings. Five health diagnostic tests passed. Recheck changed behavior and final types before release.

The default recursive local test command initially picked up unrelated nested repositories; that run was stopped. A scoped full run on `d9ec6761` completed: 354 files and 2,530 tests passed, one test skipped. At final code revision 1c9fc681, the complete suite passed 354 files / 2,534 tests with one skip; final root and backend types, production build and client-secret scan also passed. Twelve health/identity/policy tests passed. Interrupted runs are not counted as proof. A clean checkout is used for final release verification. Private logs and supplier receipts remain outside Git.

## December 5 scope correction

Earlier refund/replacement workflow acceptance requirements are superseded by the owner's explicit deferral of those execution tests. Follow [manual customer remedies](manual-customer-remedies.md); stock/policy activation, isolated purchase/cancel/retry/receipt checks, and support-inbox verification remain open until proven. No remedy test is claimed.
