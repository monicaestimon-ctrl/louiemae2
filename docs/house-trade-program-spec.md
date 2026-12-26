# House of Louie Mae | Trade program and purchasing

**Implementation specification · December 26, 2026 · Assigned representative — Monica**

## 1. Customer experience

Keep Louie Mae as the consumer store and House of Louie Mae at `/trade` as the professional storefront. Both use the same product identities and inventory. Anyone can explore House. A signed-in buyer with a currently approved business account can buy through House.

**Recommended pricing policy, pending owner decision.** Show the same public retail price on both sites when the identical option and selling unit are available. Reveal the exact trade price, savings and project terms only after approval. A designer can send a client a product link without disclosing their buying cost. A prospective applicant can still set a budget. If there is no public retail offer, show “Trade pricing available with approval.” Never invent a retail comparison.

| Visitor | Product page | Next action |
| --- | --- | --- |
| Guest or signed in without an application | Retail price, product details, specification PDF | Sign in or apply for trade pricing. Offer a direct link to the matching retail option when available. |
| Pending | Retail price and application status | View application. Keep saved selections. |
| More information required or declined | Retail price and private decision details in the account | Submit requested information or contact Monica. |
| Approved | Actual trade price per selling unit, applicable minimum, retail comparison and savings only when valid | Add to project or buy now. Offer a quote for exceptional projects. |
| Approval withdrawn | Public view and access to the buyer’s own historical receipts | Contact Monica. No new trade commitments. |

**Example copy** for the Bramwell sofa using the December 26 comparison. Guests see “Retail $2,549” and “Apply to see your trade price.” An approved buyer would see “Trade $1,911.75 · Save $637.25” only while that offer is valid. These are example amounts, not approved future pricing. If Monica chooses public comparisons instead, expose only supplier-permitted comparisons and keep every purchasing restriction below.

## 2. What needs to change

Production readback on December 26, build `cf09fc25`. The [product and option checklist](./house-trade-catalog-20261226.json) records the starting population. It contains no cost or private price data. Recheck the live catalog at release.

| Group | Evidence | Release requirement |
| --- | --- | --- |
| Original 74 Ashcroft products | Reconstructed using the December 20 inventory record, listing SKU and minimum. All 72 currently visible are quote-only. Of these, 62 disclose a 25% comparison and 10 omit it. | Migrate and test all 74 for approved-account checkout, retaining product URLs, saved items and variant identities. |
| Two of those 74 currently below minimum | Marlowick tan leather ottoman and Arden ivory bouclé sofa | Prepare both for checkout. Show unavailable or offer a restock inquiry until sufficient verified stock returns. |
| Other 21 Ashcroft products | Outside the original 74 and currently unavailable | Track separately for future eligibility. They cannot replace missing original items in acceptance counts. |
| 204 Zuo products | Retail planning listings only. No corresponding published House offers found. | Review each for House, publish qualified listings and record each remaining blocker. Planning entries confer no right to purchase. |

The latest Ashcroft observation expires **December 27 at 1:00:15 a.m. Chicago time** unless superseded. Monitor successful refreshes and remaining validity. Alert operations on a missed daily import, approaching expiry and expiry. A repeated old file must never extend validity. Keep browsing and documentation available independently of purchasing where publication rights allow.

## 3. Account controls and privacy

1. Enable `HOLM_TRADE_ONLY_ENABLED=true` in the production Convex deployment during rollout and verify its effective value. It was unset at inspection. Today it controls the older House quote request path. It does not hide prices or secure every other path by itself.
2. Use the authenticated **original buyer’s** current approval for protected reads, estimates, project quotes, checkout, invoice creation, payment initiation and payment confirmation. Recheck after role changes and before fulfillment. Staff, partners and client-link recipients acquire no buying entitlement. Reject unapproved requests on the server even if a client supplies a trade channel, amount or stale session. If a payment races revocation, hold fulfillment for reconciliation. Keep existing paid orders and retail service intact.
3. Under the recommended policy, remove both `displayTrade` and `trade` values from every unapproved response, including search, saved items, catalog pages and individual variant lookups. Use retail for public filters and sorting. Check page metadata, structured data, shared boards, sample quotes, analytics, caches and PDFs. Clear private state on logout, account switch or revocation. A shared client proposal shows only the designer’s intended selling amounts, including an explicit pass-through when chosen.
4. Allow public browsing, applications, authorized sourcing inquiries and normal retail checkout. Provide a path to recover saved projects after approval. Preserve valid legacy invoices for prior commitments under explicit review, without opening a route for new unapproved House orders.

Primary implementation points include [catalog reads](../convex/holmCatalogRead.ts), [discovery](../convex/holmDiscoveryQuery.ts), [House accounts and quotes](../convex/holm.ts), [product cards](../trade/CatalogProductCard.tsx), [product and project views](../trade/app.ts), [invoicing](../convex/commerceProjects.ts) and [payments](../convex/ordPayments.ts).

## 4. Application and eligibility

**Recommended form.** Ask “What kind of business are you buying for?” using a searchable single choice. Ask separately whether the applicant buys for their own business, clients, an employer or resale. A project manager can then represent a hotel without losing either detail. Keep one approval process and one pricing policy across industries.

Accept one credible way to verify the business and the applicant’s connection to it. The following are examples. Request additional evidence only if unclear. Do not require a professional license for an occupation that does not need one.

| Application option | Example evidence |
| --- | --- |
| Interior design and decorating | Studio portfolio, business site or professional directory |
| Architecture and design firms | Firm profile, staff listing or professional registration |
| Home staging and real estate | Staging portfolio, brokerage profile or active listing |
| Builders, contractors and remodelers | Company site with projects or contractor registration |
| Developers and multifamily housing | Development project page or company authorization |
| Property management | Management company profile or managed property portfolio |
| Hotels, resorts and lodging | Property site and connection to the operator |
| Vacation and short-term rentals | Active property listing plus evidence of hosting or management |
| Restaurants, cafés, bars and venues | Venue site, business listing or operating permit |
| Offices and other commercial spaces | Business domain, company directory or workplace purchasing authorization |
| Procurement and project management | Company email or authorization identifying the client and project |
| Furniture retailers and resellers | Business storefront and evidence of resale activity. Check supplier resale rights separately. |
| Other professional business | Business description, project and supporting business link or document for manual review |

Keep business name, business location, contact name, verified email and an evidence link or secure upload. Support all US states and DC plus manual entry for other jurisdictions without promising delivery. Recommend an alternative to mandatory EIN or social profile for sole proprietors. Never request an SSN. If retaining EIN collection, preserve last-four-only storage. Keep expected spend, project timing and referral source optional. No minimum spend is proposed.

Extend [business types](../trade/application.ts), [application UI](../trade/TradeApplication.tsx), [schema](../convex/holmTables.ts), server validation, staff review, notifications and reporting together. Preserve the six existing values and decisions. Keep ambiguous historical records unchanged. When resubmitting, preserve history and have the newest application control access. Provide approve, request information, decline and revoke actions with recorded reviewer, date and reason.

**Onboarding.** The application page should explain eligibility, free membership, variable pricing, project tools, sourcing and review steps before sign-in. On approval, send a welcome email with a direct sign-in link, Monica’s contact, the digital trade pass and shortcuts to saved projects, specifications and sourcing. Return a buyer who applied from a product to the saved option. Clearly label any outstanding tax review.

**Tax status is independent.** The existing application decision can mark a profile exempt based on a requested exemption and attached file. Replace this shortcut with a separate documented certificate review. Check buyer, destination, validity and applicable scope at quote and checkout. Review existing exemptions for supporting records. If unresolved, keep the account approved for trade and calculate applicable tax normally. Keep evidence private and accessible only to authorized reviewers.

## 5. Checkout, pricing and supplier readiness

**Standard purchase.** Choose variant and quantity → confirm pack and piece counts → enter destination and receiving requirements → review delivery, lead time, applicable tax, credits and final total → pay → receive order confirmation and tracking. No routine staff quote for an eligible standard order. Allow saved projects, client markup, shareable proposals, client change requests and itemized project invoices alongside checkout. Client approval alone never charges anyone.

- **Ashcroft.** Follow the [approved checkout workflow](./ashcroft-approved-checkout.md) and [inventory rules](./ashcroft-inventory-reservations.md). Reconcile canonical identities, approved imagery, category, costs, current retail and trade price revisions, inventory and delivery for each original option. Publish approved offers using `approved_v2`. Rebuild discovery. Verify customer delivery charges and freight are each counted once. The old quote engine rejects migrated lines, so adapt designer proposals and mixed projects to use current authoritative offers before migrating.
- **Zuo.** Review all 204 candidates for exact SKU, pack size, order increments, permitted sales channels, imagery, minimum advertised price terms, cost, approved trade price and applicable delivery evidence. Verify warehouse availability and whether counts represent pieces or packs. Deduct commitments once. Publish a distinct House listing and index it. Support approved-account purchases when valid, clearly labeled inquiries when freight requires confirmation, and documented holds otherwise. Preserve manual supplier order approval and prevent duplicate purchase orders. Do not enable EDI or automatic supplier payment as part of this release.
- **Mixed orders.** Show split shipments, service and cost by supplier before payment. Offer separate checkout for ready lines when another requires a quote. Never silently drop items, substitute products or charge unconfirmed freight. Recheck stock, price, eligibility and delivery at payment. Require renewed acceptance of changes. Reserve once, handle retries once and reconcile failed payments, cancellations and refunds.
- **Exceptions.** For custom materials, unsupported destinations or unresolved delivery, collect a project request with an explicit reason and next step. Missing costs, rights or inventory must block purchase. Show stock uncertainty separately from confirmed unavailability. A manual quote cannot bypass approval, stock or economics.

### Margin review

Produce a private per-option report showing current retail, trade, actual reduction, delivered cost, supplier fees, freight and delivery subsidy, handling, processing, returns/damage allowance, applicable commissions, overhead, credits and remaining contribution in dollars and percent. Use approved supplier assumptions and [SKU review](./sku-pricing-approval.md). Flag missing inputs, stale evidence, terms violations and below-floor outcomes. Recalculate after any project reduction. Do not count commissions or freight twice.

The older calculation targets 25% off where funded. The newer Ashcroft 16% proposal and Zuo 10% schedule with a 5% exception are review inputs. Do not impose a new blanket rate, raise retail to manufacture savings or promise automatic volume discounts. Apply only approved supplier terms and eligible project reductions. Keep Zuo stacking off. Preserve approved customer commitments and log who approved price changes.

## 6. Automatic product specification sheets

The current product page refers to a sheet with the quote. No automatic per-option PDF workflow was verified. Build a reusable, price-free document for **every published House product and variant**, including Zuo, and link it on matching retail pages. Keep it available for temporarily unavailable products where permitted.

1. Generate on publication and whenever approved specifications, image, option, warranty, use classification or template changes. Backfill existing products. Track product, variant, source revision, generation time, current file, validation status and error. Retry failures and show missing or stale sheets in staff review. Withdraw incorrect revisions immediately.
2. Include approved image, name, customer-facing item code, finish, materials, verified dimensions in inches and centimeters, applicable seat measurements, unit and pack counts, care, assembly, use and warranty terms, revision date and product link. Add weight, rated capacity, drawings, certifications and installation details where documented. Distinguish assembled and packaged measurements. Never substitute room-planner estimates or invent missing values.
3. Use chocolate brown and linen, legible type, generous spacing and selectable text. Provide “Download spec sheet” beside product details, in projects and on quotes. Enable downloading a project set. No login for public documents. Exclude prices, buyer data, wholesale costs and private supplier materials.
4. Verify commercial suitability independently of trade membership. Use “Commercial use verified,” “Residential use only,” or “Commercial use unconfirmed” with source, date and warranty restrictions. Remove blanket commercial-grade claims. Do not recommend unverified pieces for contract use. Route venue-specific code and fire-rating questions to Monica.
5. Validate every PDF against its exact option, required fields, current revision and working download. Render every sheet and check for clipping, missing images and incorrect dimensions. Review representative mobile and printed examples. A request link is temporary fallback only. Report incomplete coverage until every published option passes.

## 7. Monica’s sourcing and support inbox

Assign existing and new House accounts to **Monica**. Use **Monica@louiemae.com** for House sourcing requests, sourcing choices, trade support, specification questions, application assistance and project follow-up. Display “Your trade contact · Monica” with a contact action in the account, sourcing and project screens. Keep the assignment configurable for future representatives.

- [Sourcing notifications](../convex/holmSourcing.ts) currently use the [shared owner inbox](../convex/holmEmail.ts), which did not match Monica’s address at review. Configure a House-specific recipient and reply address. Preserve unrelated retail, partner, legal, billing and supplier routing. Keep the approved sender identity.
- Save each request before confirming receipt. Assign a reference, account, project, owner, status and timestamp. Notify Monica once per event with a secure staff link and the customer’s verified reply address. Customer acknowledgments and follow-ups should accept replies to Monica. Keep certificates, tax identifiers and private uploads out of email.
- Prioritize active order and delivery issues, then approved-account project deadlines. Keep inquiries from applicants visible. Let Monica return curated alternatives with specifications, pack quantities, availability, lead times and a project link. Keep trade prices behind sign-in even when the recipient is approved.
- Track queued, delivered where confirmed, bounced and failed notifications. Retry safely, surface failures in the staff queue and retain the original request. Never claim an email arrived from a send attempt alone. Verify inbound receipt, customer acknowledgments and both reply directions with controlled test addresses before launch. No automatic response-time guarantee.

## 8. Rollout and acceptance

| Order | Evidence required before marking complete |
| --- | --- |
| 1. Access and routing | Test guest, pending, needs-information, declined, approved, revoked, partner-only and staff-only identities through UI and server calls. Confirm production trade-only setting, private responses, saved-link behavior and Monica’s routing. |
| 2. Application and documents | Submit each industry through review in a test environment. Test missing evidence, old records and separate tax decisions. Record current PDF coverage and commercial-use evidence by option. |
| 3. Supplier pilot | Test a standard Ashcroft order, Zuo pack, mixed project, designer proposal and freight exception with test payments. Verify confirmation, inventory, duplicate events, revocation, cancellation and refund. No real supplier orders. |
| 4. Catalog rollout | Reconcile every original ID, every additional Ashcroft item and all 204 Zuo candidates. Record ready, live, quote-required, stock-held or blocked status with reason, owner and next review date. Require checkout tests for all 74 original options using controlled stock fixtures. Report live availability separately. |
| 5. Production verification | Verify public and approved views on desktop and mobile, working PDFs, current totals and availability, notification routing and unchanged retail behavior. Track failed checkout, stale stock, missing documents and undelivered requests daily. |

Roll back affected offers to the last verified revisions or pause purchase if pricing, access, delivery or stock is wrong. Keep trade access restrictions in force, preserve paid orders and reconcile outstanding reservations before reopening. Record release evidence separately from this specification. Future direct sourcing and proprietary collections remain independent initiatives.
