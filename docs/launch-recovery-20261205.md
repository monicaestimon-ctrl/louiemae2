# Launch recovery — December 5, 2026

Status: not launch-ready. Production CI for `23d3efc06b14f8f6dc3ccc8f971c7bdb386152c5` passed. Scheduled public health run `47537228369` verified that release but failed House mobile and desktop with `holm-catalog-empty`. Passing retail public health does not prove checkout.

## Catalog

Fresh supplier inventory timestamp: December 5, 19:14:03 UTC. All six source batches for the exact existing 102 pilot offers passed dry-run and were applied. Independent readback prepared 102 stock-approval payloads with complete packs before commitments. Product and image workbook hashes are unchanged; no cost, MAP, carton, or item-status differences were found.

Evidence is retained privately in `louiemae-launch-evidence-20261205/zuo`, including pre-apply snapshots, complete overlapping source-observation exports, batch hashes, apply receipts, and post-apply stock inputs. Yesterday's receipts remain intact. New inventory evidence expires December 6 at 19:14:03 UTC; release does not extend it.

Still required: authenticate as an operations approver; recheck source/stock revisions; record source-bound provisional evidence (`confirmed: false`); read it back; release manual review only when every other gate passes. Do not bypass holds. Verify public purchase availability and rerun House health. The historical zero-stock status of SKU 110207 must not be substituted for the new source, or vice versa.

## Customer remedies

Owner-approved furniture policy: 15 days from delivery, no restocking fee, refund original delivery, customer pays ordinary return freight. Damage reported within 48 hours receives full refund or replacement; Louie Mae absorbs supplier differences.

Activate and read back the exact supplier/category policy keys. Required furniture fields: `windowDays:15`, `windowBasis:'delivered_at'`, `restockingBps:0`, `refundOriginalDelivery:true`, `customerPaysReturnFreight:true`, `requiresAuthorization:true`, `damageClaimDays:2`. The last field records the policy but does not enforce it. December 6 update: the owner approved Louie Mae-paid ordinary return shipping for home décor and clothing and authorized release of the three décor pilot products (Winchcombe Mirror A12307, Somerley Ceiling Lamp 56016, Rousham Table Lamp 56172). Configure `returns-zuo-decor` with `customerPaysReturnFreight:false`; retain the approved general return terms. Release still requires current stock evidence and all publication gates. This authorization is not evidence that activation has occurred.

Staff must retain actual carrier delivery time and the first inbound report time, message/photo references, affected shipment items, and quantities in the private case/audit evidence. Confirm delivery before recording a blocking damage issue. Do not substitute staff entry time for the customer's report time. For a timely claim entered late, an approver can use the attributed goodwill path naming the exact delivered quantities, with an audit explanation.

Recording a return as refunded does not issue a Stripe refund. Finance must issue the approved amount against the original payment, retain the successful refund identifier, reconcile the amount, then record the local transition. Replacements require a separate manual fulfillment procedure and confirmed availability; the application does not automatically reserve or dispatch replacements. Do not count both remedies for the same quantity.

## Isolated payment acceptance

`CHECKOUT_SITE_URL` is a server-only HTTPS origin for Stripe success/cancel redirects. When unset, the existing production origin remains unchanged. For isolated acceptance, configure it on the isolated backend to the exact test storefront origin. Request headers and body cannot select it. Invalid configuration fails before inventory reservation or provider calls. Keep it stable while checkout sessions remain open: existing sessions retain their original redirect URLs.

Use an isolated Vercel preview and isolated Convex deployment with Stripe test keys, signed webhooks, test tax configuration, synthetic catalog/config records, and synthetic contacts. Never change production payment credentials. Verify supplier dispatch, payouts, marketing, and real notification credentials are disabled; cached supplier tokens and queued jobs must also be absent. Do not weaken the delivery gateway's signature or Vercel perimeter checks for testing.

Set the test redirect origin only on the isolated backend, never on production. Changing it during an open checkout also changes Stripe's idempotent request parameters and can break retries. The existing development deployment contains supplier tokens, sourcing jobs, and orders; use a fresh isolated deployment rather than assuming that environment is safe for acceptance.

Acceptance must prove cancel/retry, successful return to the same storefront origin, guest receipt/cart clearing, one order and one inventory commitment, webhook replay without duplication, and correct payment state. The owner subsequently deferred refund/replacement testing for launch; use the [manual remedy procedure](manual-customer-remedies.md) and retain the explicit untested status. Provider mocks are not this acceptance. No real purchase, supplier order, or customer email is authorized by the test plan.

## Ownership and remaining gates

The owner is primary for support, daily supplier refresh, and payment/fulfillment alerts. No backup is named. Verify actual inbox receipt/reply and alert delivery. Authenticated retail/trade/staff journeys, privacy/security acceptance, rollback rehearsal, and the required post-activation observation remain open. Do not declare readiness from source import, policy copy, or merged code alone.
