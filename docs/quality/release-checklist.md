# Production quality release checklist

This is an evidence checklist, not a declaration that the platform is complete. A green PR validates that change; it does not override incomplete route coverage, supplier evidence, accessibility review or operational gates in `lighthouse-spec.md`.

## Record the release

Create one dated release record under `outputs/lighthouse-audit-20261109` with the proposed commit, PR, reviewed head, CI run, frontend deployment, backend deployment run, configuration version and previous compatible production deployment. Record UTC times and exact paths to retained reports. Record no credentials, session cookies, customer records or private supplier documents in public CI artifacts.

- [ ] Read current branch status and confirm unrelated changes are excluded.
- [ ] Verify all review comments against the current head; link fixes or explain stale findings.
- [ ] Record required CI results for that head, not an earlier green commit.
- [ ] Confirm frontend and backend order. Deploy additive contracts before consumers; migrations need verified readiness before cutover.
- [ ] Record previous healthy deployment and compatible backend/schema range. A previous frontend is not automatically compatible with newer eligibility rules.

## Before merge

- [ ] Application types, strict backend types, relevant unit/integration tests and build pass.
- [ ] Existing bundle, API boundary, repository-secret, catalog-writer and immutable-ledger checks pass without weakening limits.
- [ ] Verify changed public endpoints expose only public fields. Authenticated trade, account and project data remain access-controlled.
- [ ] Test errors, timeouts, denied storage, late responses, retries, navigation/unmount and keyboard focus where the change introduces asynchronous state.
- [ ] Review actual mobile and desktop screenshots, including long labels, missing media and error states.
- [ ] Test the exact preview commit and report synthetic fixtures separately from live data. Production credentials must never be sent to an unrelated origin.
- [ ] Confirm private routes retain noindex and private cache policy. Do not turn a login wall into an apparently successful authenticated test.
- [ ] Confirm no test requires a real charge, transfer, payout or supplier dispatch. Existing restrictions still apply.

## Deploy and verify

- [ ] Merge the reviewed head after required checks pass.
- [ ] Wait for frontend readiness and any required backend deployment/configuration checks; a Vercel success alone does not prove Convex deployed.
- [ ] Read `/build-info.json` before and after verification and require the expected full commit. Preserve evidence if identity changes during a run.
- [ ] Exercise changed public read contracts and real eligible records. Use independent privacy assertions on responses and HTML.
- [ ] Exercise applicable browser journeys without submitting prohibited commands. Verify preserved cart/project contents, visible prices, availability gates and focus after transitions.
- [ ] Verify unavailable variants cannot proceed on either storefront. A source quantity read is not a reservation; authoritative checkout remains required.
- [ ] Verify product images match the selected product/variant. A successful image response alone is insufficient visual review.
- [ ] Record live, synthetic, blocked and not-tested states explicitly. Never replace an unknown with a passing result.

## Repeated Lighthouse acceptance

> **Status — blocked: Convex prod disabled.** Production Convex (`diligent-jay-261`) is currently disabled due to an owner plan limit, so live and preview deployments cannot serve catalog, journal, or site-content data. The full 5×5 mobile/desktop Lighthouse acceptance matrix (`npm run audit:lighthouse` across all 12 registered routes in `docs/quality/routes.json`) and live-origin smoke/metadata runs are **blocked: Convex prod disabled** and intentionally not run or faked. Do not create `outputs/lighthouse-audit-launch/` until Convex production is restored, deployed, and verified via `/build-info.json`.

- [ ] **blocked: Convex prod disabled** — Use the pinned runner, browser, Node and lockfile and retain all raw reports, health assertions, screenshots and environment metadata under `outputs/lighthouse-audit-launch/`.
- [ ] **blocked: Convex prod disabled** — Run every applicable registered route on mobile and desktop: five fresh runs each. A selected subset or one diagnostic run cannot pass the release gate.
- [ ] Every scored run must show healthy intended content. An error, login or placeholder page cannot establish acceptance.
- [ ] Accessibility, Best Practices and applicable SEO must be 100 in each valid public run. Performance must display 100 in at least four of five runs, median 100, with no run below 98.
- [ ] Report remaining `pendingCoverage` entries; registered routes passing is not full-spec acceptance while required personas or states are absent.
- [ ] Include interaction tests for filters, search, cart and delivery changes; navigation scores do not measure those states.
- [ ] Retain failed runs and the reason for a subsequent batch. Do not select only favorable reports or silently relax thresholds.

### Pending coverage audit (`docs/quality/routes.json`)

Every entry in `docs/quality/routes.json` (`pendingCoverage`, 11 groups) remains open for full-spec live deployment acceptance (`blocked: Convex prod disabled`). Each row below distinguishes CI-executed scripts (`.github/workflows/ci.yml` `lint-test-build`) from manual local-only scripts, and notes explicitly where `axe-core` runs versus where it does not:

| `pendingCoverage` key | Local browser / runtime fixture coverage | Local unit / API / Convex test coverage (in CI) | Live acceptance status |
| --- | --- | --- | --- |
| `collection-filter-and-empty-states` | **In CI (axe-core):** `scripts/lighthouse/collection-states.mjs` (15 states), `scripts/lighthouse/collection-signup.mjs`, `scripts/lighthouse/collection-assets.mjs`; **In CI (no axe-core):** `scripts/lighthouse/collection-formats.mjs` | `components/__tests__/StorePage.catalog.test.tsx`, `tests/api/collection.test.ts`, `convex/catalogFilterContracts.test.ts`, `lib/catalogCategoryFilter.test.ts` | Local covered; live **blocked: Convex prod disabled** |
| `eligible-zuo-ground-and-ltl` | Covered by unit/Convex tests + generic parcel/LTL browser fixtures (**In CI, axe-core:** `scripts/lighthouse/delivery-estimator.mjs`, `scripts/lighthouse/product-navigation.mjs`, `scripts/lighthouse/lazy-cart.mjs`); **no dedicated Zuo LTL browser fixture** | `convex/zuoStaging.test.ts`, `lib/zuoStagedCatalog.test.ts`, `lib/delivery/modeledParcel.test.ts`, `lib/delivery/engine.test.ts`, `lib/delivery/fedex.test.ts`, `convex/deliveryRelease.test.ts`, `components/delivery/DeliveryEstimate.test.tsx`, `components/delivery/CheckoutJourneys.test.tsx` | Unit + generic fixture covered (no Zuo LTL browser fixture); live **blocked: Convex prod disabled** (+ fresh Zuo FTP feed) |
| `product-variants` | **In CI (axe-core):** `scripts/lighthouse/product-navigation.mjs`, `scripts/lighthouse/product-preview.mjs`, `scripts/lighthouse/tray-request.mjs` | `components/__tests__/ProductPage.test.tsx`, `components/__tests__/ProductPreview.test.tsx`, `lib/serverProductDocument.test.ts`, `tests/api/product.test.ts`, `convex/productVariantDetail.test.ts`, `convex/storefrontDetail.test.ts` | Local covered; live **blocked: Convex prod disabled** |
| `search` | **In CI (axe-core):** `scripts/lighthouse/product-navigation.mjs` (retail `SearchModal`), `scripts/lighthouse/discovery.mjs` (HOLM `DiscoverCatalog`) | `components/__tests__/SearchModal.resilience.test.tsx`, `components/__tests__/PaginatedSearchResults.test.tsx`, `trade/HeaderSearch.test.tsx`, `trade/DiscoverCatalog.test.tsx`, `trade/ServerDiscoveryResults.test.tsx`, `trade/photoSearch.test.ts`, `convex/publicSearch.test.ts`, `convex/holmDiscoveryQuery.test.ts`, `lib/holmDiscoverySearch.test.ts` | Local covered; live native Convex search parity **blocked: Convex prod disabled** |
| `cart` | **In CI (axe-core):** `scripts/lighthouse/lazy-cart.mjs` (`LazyCartDrawer`, quantity rules, expiry, `CheckoutCancel`) | `components/__tests__/CartDrawer.current.test.tsx`, `components/__tests__/CartDrawer.resilience.test.tsx`, `components/__tests__/CartItem.accessibility.test.tsx`, `components/__tests__/AddToCart.quantity.test.tsx`, `components/__tests__/LazyCartDrawer.test.tsx`, `components/__tests__/LazyCartDrawer.failure.test.tsx`, `contexts/__tests__/CartContext.storage.test.tsx`, `lib/cartCurrentReview.test.ts`, `lib/cartQuantityReview.test.ts`, `lib/cartStorage.test.ts`, `convex/checkoutCatalog.test.ts`, `convex/checkoutV2.test.ts` | Local covered; live Stripe test-mode acceptance **blocked: Convex prod disabled** |
| `delivery` | **In CI (axe-core):** `scripts/lighthouse/delivery-estimator.mjs`, `scripts/lighthouse/trade-calculator.mjs` | `components/delivery/DeliveryEstimate.test.tsx`, `components/delivery/DeliveryQuoteStatus.test.tsx`, `components/delivery/DeliveryAccess.test.tsx`, `components/delivery/DeliveryValidation.test.tsx`, `components/delivery/LazyDeliveryQuoteAccess.test.tsx`, `components/delivery/LazyDeliveryQuoteAccess.failure.test.tsx`, `components/delivery/ProjectDeliveryPanel.test.tsx`, `components/delivery/TradeDeliveryCalculator.test.tsx`, `lib/delivery/engine.test.ts`, `lib/delivery/gateway.test.ts`, `lib/delivery/quoteAccess.test.ts`, `convex/dlvPerimeter.test.ts`, `convex/deliveryRelease.test.ts` | Local covered; live `/api/delivery` gateway verification **blocked: Convex prod disabled** |
| `authenticated-trade` | **In CI (axe-core):** `scripts/lighthouse/holm.mjs`, `scripts/lighthouse/tray-request.mjs`, `scripts/lighthouse/application.mjs`, `scripts/lighthouse/trade-hub-entry.mjs`, `scripts/lighthouse/board-controls.mjs`; **Manual (not in CI):** `scripts/lighthouse/quote-dialog.mjs` (axe-core), `scripts/lighthouse/credentials.mjs` (no axe-core) | `trade/AccountEntry.test.tsx`, `trade/TradeAccount.test.tsx`, `trade/TradeApplication.test.tsx`, `trade/LiveShell.test.tsx`, `trade/holmCloudSync.test.ts`, `convex/authenticatedJourneys.test.ts`, `convex/holmMe.test.ts`, `convex/holmIdentity.test.ts`, `convex/holmSync.test.ts`, `convex/holmPriceEligibility.test.ts`, `convex/holmPlans.test.ts` | Local covered; live authenticated session check **blocked: Convex prod disabled** |
| `projects` | **In CI (axe-core):** `scripts/lighthouse/tray-request.mjs`, `scripts/lighthouse/trade-calculator.mjs`, `scripts/lighthouse/planner-dialogs.mjs`, `scripts/lighthouse/editor-keyboard.mjs`, `scripts/lighthouse/tools.mjs` | `trade/HolmManage.test.tsx`, `trade/projectIdentity.test.ts`, `trade/projectLines.test.ts`, `trade/useProjectCatalog.test.tsx`, `components/delivery/ProjectDeliveryPanel.test.tsx`, `convex/commerceWorkflow.test.ts`, `convex/holmQuoteFeedback.test.ts` | Local covered; live multi-device cloud project sync **blocked: Convex prod disabled** |
| `referrals` | **In CI (axe-core):** `scripts/lighthouse/product-referral.mjs`, `scripts/lighthouse/legacy-creator.mjs`; **Manual (not in CI):** `scripts/lighthouse/portal.mjs` (axe-core), `scripts/lighthouse/enrollment.mjs` (axe-core) | `components/partner/ProductRetailReferral.test.tsx`, `components/__tests__/ProgramHubV2.test.tsx`, `components/__tests__/CreatorHub.test.tsx`, `contexts/__tests__/referralAssociation.test.tsx`, `lib/partnerLink.test.ts`, `lib/referralPrivacy.test.ts`, `lib/programsV2.test.ts`, `convex/referralSelection.test.ts`, `convex/creatorProgramLaunch.test.ts`, `convex/programsV2.test.ts`, `convex/holmCommission.test.ts`, `convex/holmStorefrontCommission.test.ts` | Local covered; live `/r/:linkId` attribution **blocked: Convex prod disabled** |
| `outages` | **In CI (axe-core):** `scripts/lighthouse/collection-states.mjs`, `scripts/lighthouse/delivery-estimator.mjs`, `scripts/lighthouse/trade-calculator.mjs`, `scripts/lighthouse/discovery.mjs`, `scripts/lighthouse/private-surfaces.mjs`; **In CI (no axe-core):** `scripts/lighthouse/startup-recovery.mjs` | `components/__tests__/ErrorBoundary.recovery.test.tsx`, `components/__tests__/DynamicPage.resilience.test.tsx`, `components/__tests__/SearchModal.resilience.test.tsx`, `components/__tests__/CartDrawer.resilience.test.tsx`, `contexts/__tests__/editorialResilience.test.tsx`, `contexts/__tests__/siteContentResilience.test.tsx`, `contexts/__tests__/recoverableQuery.subscription.test.tsx`, `lib/moduleRecovery.test.ts`, `tests/api/{product,collection,page,journal,sitemap,board}.test.ts` | Local covered; live origin 503 failover observation **blocked: Convex prod disabled** |
| `metadata` | **In CI (axe-core):** `scripts/lighthouse/private-surfaces.mjs`; **In CI (no axe-core):** `scripts/verify-metadata-runtime.mjs`, `scripts/verify-product-runtime.mjs`, `scripts/lighthouse/security-headers.mjs`, `scripts/lighthouse/document-identity-browser.mjs` | `tests/api/cache-policy.test.ts`, `tests/api/{product,collection,page,journal,sitemap,not-found,og,board}.test.ts`, `lib/serverProductDocument.test.ts`, `lib/privateIndexing.test.ts`, `components/__tests__/usePrivateIndexing.test.tsx`, `scripts/lighthouse/smoke-policy.node.mjs` | Local covered; live deployed crawl & edge cache-header check **blocked: Convex prod disabled**. Note: the live smoke (`scripts/lighthouse/smoke.mjs`) proves public SSR first responses are not private/no-store/BYPASS, then repeats an anonymous GET of each public SSR route and requires `x-vercel-cache` HIT\|STALE or `Age` > 0 on that second response (`assessEdgeCacheProof` in `smoke-policy.mjs`), so edge caching being live is proven on the deployment itself, not only by the handler unit tests. |

### Follow-ups and recorded decisions

- **Tracking-parameter cache-key normalisation — decided not to implement.** Vercel offers no custom cache-key control, so `utm_*`/`fbclid`/`gclid`/`ref` variants of a public SSR URL are cached as separate entries. Stripping them with a redirect would add a round trip to every campaign landing and would drop `?ref=` before referral attribution reads it. Accept the lower hit rate on tagged URLs; revisit only if Vercel adds cache-key configuration.

## Commerce, accessibility and operations

- [ ] Confirm supplier evidence by effective date, SKU, warehouse, quantity basis and freshness. Distinguish available-to-sell from on-hand and preserve unknowns.
- [ ] Qualify approved prices, MAP, cost completeness, commissions, trade savings and delivery policy independently. Draft/unqualified records remain blocked; quality work cannot grant eligibility.
- [ ] Verify supplier split routing and customer shipment disclosure using permitted tests. Do not send an actual fulfillment order as a test.
- [ ] Complete manual keyboard and assistive-technology review, with reviewer, date, browser/AT version and results recorded. Axe alone cannot close this gate.
- [ ] Verify privacy-conscious field monitoring, consent behavior, retention, sample counts, duplicate handling and insufficient-data states before claiming field-health results.
- [ ] Verify read-only synthetic schedules, ownership and authorized alert delivery/recovery. A checked-in schedule without a completed run does not establish working monitoring.
- [ ] Record legal/terms, funding or account-owned blockers separately; do not claim that code changes resolved them.

## Rollback and completion

Stop rollout for an eligibility bypass, private-data leak, invalid price authority, persistent application error or broken core journey. Preserve the failed evidence. Restore a known compatible frontend or disable the affected feature only when doing so retains current inventory, authorization and pricing restrictions. Verify deployment identity and core journeys again. Do not delete or rewrite immutable orders, commissions, inventory evidence or pricing revisions to roll back a feature.

The final handoff must name all deployed commits, covered routes/devices/personas, repeated scores, functional and visual evidence, manual accessibility results, monitoring owner, rollback target and unresolved blockers. Mark full-spec completion only when every required gate is satisfied or the user has explicitly approved a named, scoped exception. No blanket exception is implied by merging an incremental phase.
