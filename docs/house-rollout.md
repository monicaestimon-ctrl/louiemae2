# House catalog release

Use the December 26 checklist as an identity list. The 74 original Ashcroft options include the two historically below minimum. The 21 additional options are monitored separately and cannot be activated here. The 204 Zuo planning entries each require their own review. Historical status never authorizes a sale.

## Owner review of original Ashcroft content

In the signed-in store admin, open **Commerce v2 → Operations & decisions → Catalog & import → Product review and publication → Review original Ashcroft photos and categories**. Review each matched selling unit and its public images. Check the SKU, color, quantity sold as a set, category, rights and descriptions before selecting the product. Save the selections on each page before moving on. A changed photo or revision requires another review.

Each saved product uses one transaction for preparation, retail and House identity, category and pending photo approvals. The existing manual and financial holds remain. Products with changed or missing evidence, conflicting identities, previously completed reviews or a later publication stage require the usual individual review. An empty page does not establish checkout eligibility.

Keep the original sold-out listings published. The default House catalog shows confirmed shortages as **Out of stock** and unconfirmed inventory as **Check availability**. Neither offers checkout. Recheck release eligibility against a fresh feed when stock returns.

## Private, read-only review

Deploy the reviewed Convex build to a controlled environment first. Set `HOUSE_CONVEX_URL` to the exact Convex deployment origin and supply `HOUSE_STAFF_TOKEN` through a protected environment with a current signed-in finance or owner session. Use a protected folder outside source control for reports, decisions and logs. Never send a token, deployment key, supplier data or report to a customer. The CLI accepts a normal user token. It cannot approve terms, fabricate products, send supplier orders or set deployment flags.

```powershell
node scripts/v2/house-rollout.mjs --zip 95206 --out "$env:USERPROFILE\Private\house-review.json"
```

Replace the example ZIP with an actual pilot lane. The default operation performs queries only. Its output includes inventory health, a row for every checklist pair, current status, reasons, owner and a proposed daily review time in epoch milliseconds. An absent product on a different deployment is a blocker. Reconcile any read errors before release. Reports are independent per-item reads. Re-run after every batch.

The finance query `houseRollout:review` accepts `productId`, `variantId`, `zip`, optional `packs` and optional `creditMinor` per selling unit. A non-default scenario is read-only. The report applies the current single-line project tier at the requested quantity, caps reductions at the economic floor, checks MAP and models credits after reductions. Zuo never receives a stacked project reduction. Credit modeling does not establish a customer balance.

Dollar amounts use integer USD cents and rates use basis points. Divide cents by 100 for dollars and basis points by 100 for percent. Prices, reduction and contribution are per selling unit. Ashcroft uses selling units even for a set. Zuo uses whole packs of physical pieces. The approved price comparison is internal and does not assert an available retail offer. Missing or stale evidence can leave the margin unavailable. Inspect the reasons before relying on any numbers.

The order section covers all requested units together. Ashcroft uses its approved base including handling, fixed processing and the net delivery subsidy exactly once. Zuo uses its approved pack allowance for SKU qualification. The separate ZIP calculation uses the delivery engine, actual order fee and fixed charge once, then allocates uncovered freight after processing on delivery. The modeled handling allowance and subsidy budget are shown for context and are never subtracted again. No retail commission is charged to trade. Contribution is an estimate before address-specific tax processing. Checkout must reprice the actual basket, address, service, credits and tax. Unconfirmed lanes, including live carrier rates unavailable during this offline review, require separate freight confirmation.

## Release controls

Resolve identity conflicts with the existing canonical identity workflow. Use catalog review for active mappings, category, verified image rights and derivatives, dated cost and price approvals, source holds, supplier policies, and reviewed stage advancement. Verify the House access and project paths and complete the controlled payment pilot first. The operator must independently verify the channel rights and customer-facing documents for every selected option. This tool leaves manual holds, missing evidence and proposals untouched.

The report checks the effective publication, trade-only, trade checkout and delivery automation flags. Ashcroft also requires the shared retail checkout flag. Zuo requires documented trade rights, manual fulfillment, disabled EDI, confirmed warehouse available-to-sell quantities and approved curbside evidence. Investigate `stock-held`, `quote-required` and `blocked` reasons. A listing can remain published while a current hold prevents activation. Do not enable automatic supplier payment or EDI. Preserve existing commitments.

Only the deployment owner may execute. Create a separate private JSON decision file containing only explicitly reviewed ready rows. Copy the exact deployment, ZIP, IDs and review hash from the dry run and record the actual release decision for each row. A dry-run report alone cannot execute.

```json
{
  "deployment": "https://example.convex.cloud",
  "zip": "95206",
  "items": [
    {
      "productId": "<reviewed product ID>",
      "variantId": "<reviewed public option ID>",
      "reviewHash": "<64-character server hash>",
      "reason": "<reviewer decision and pilot evidence reference>"
    }
  ]
}
```

```powershell
node scripts/v2/house-rollout.mjs --zip 95206 --execute "$env:USERPROFILE\Private\house-selected.json" --confirm-deployment https://example.convex.cloud --out "$env:USERPROFILE\Private\house-release.jsonl"
```

Each item has its own transaction. The server recomputes the review, rejects drift and unreviewed siblings, calls the original publication workflow, refreshes discovery and checks the indexed option. Ashcroft updates retail and House together to `approved_v2`. Zuo publishes House alone. A current listing with missing discovery rows can be reindexed without replacing the rollback snapshot. The CLI stops on the first failure. Check the server audit and rerun the dry run before retrying, since a lost response can follow a successful commit. Existing live rows do not receive another execution hash.

Verify each published option in logged-out and approved views. Reconcile availability, checkout totals, discovery and PDFs separately. Use the normal catalog rollback for a verified prior snapshot or unpublish affected channels if none is safe. Keep access restrictions enabled and reconcile reservations before reopening.

## Inventory and tests

`houseRolloutInventory:health` is operations-only. The half-hourly monitor warns once per feed after 32 hours without a fresh observation/import and again at 12 hours remaining. Existing `sysAlerts.check` handles missing and expired feeds. Both use the operations review queue and notification outbox. Verify actual delivery separately. Reconcile a genuinely newer dated attachment and check the new observation and expiry. Never redate an old file.

```powershell
npx.cmd vitest run convex/houseRollout.test.ts scripts/v2/house-rollout.test.ts convex/ashcroftInventory.test.ts convex/catalogV2.test.ts
```

Fixtures use synthetic local records, all 74 original Ashcroft public option IDs, approved-buyer checkout line resolution and a representative counted Zuo pack. The CLI test checks all 299 pairs. A separate local run exercised all 74 original option IDs and one Zuo two-piece pack with synthetic stock, tax and payment events. Each passed a signed estimate, trade checkout intent, session attachment, payment processing and a duplicate notification with exactly one order. These checks do not establish live evidence, real payments, customer delivery or supplier acceptance.

## Documents and communication

House publication schedules an option-level PDF refresh. The daily 09:15 UTC sweep backfills published listings, retries failed renders and replaces changed templates and use evidence. Customer downloads recheck the approved source and image rights. Project sets and cache misses render from the current public data in the browser. A generated file may still have incomplete supplier information.

Run the following read-only review after the backend deploys. Omit the production flag for the development deployment.

```powershell
node scripts/review-spec-sheets.mjs --prod
```

Keep the dated local report and page images private. Inspect missing fields, use evidence, cache errors and any stale or failed revision. An incomplete report exits nonzero. Correct the approved listing or exact-revision use evidence before repeating the review. Never infer contract use from account approval.

House defaults to Monica at Monica@louiemae.com. Check the House representatives and delivery queues before launch. Configure the Resend subscription for delivered and bounced events at the deployment's HTTP action URL ending in /house/email-events. Set HOLM_RESEND_WEBHOOK_SECRET to that subscription's signing secret. Leave unrelated mail settings unchanged. A provider acceptance is not a delivery receipt. Use controlled mailboxes for both reply directions before confirming delivery, and reconcile exceptions against the saved request.

## December 26 verification

A local renderer processed a read-only production snapshot of 197 published House listing records. This includes listings outside the current saleable catalog. All 197 rendered with product photos, selectable text and product links. None had documented warranty terms. Of 95 Ashcroft checklist options, 89 had usable assembled dimensions. All commercial-use classifications remain unconfirmed. This snapshot does not verify deployed downloads or certify the missing fields.

The production trade-only flag and trade checkout flag read true. The original 74 do not yet have approved V2 pricing for both channels. The 204 Zuo planning entries still need supplier clearance. Keep purchase disabled where any approval, stock, cost, shipping or media evidence is missing. Record actual buyer checkout, webhook, delivery and refund results separately from fixture tests.
