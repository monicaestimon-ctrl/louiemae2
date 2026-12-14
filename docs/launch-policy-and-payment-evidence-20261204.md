# Launch policy and payment verification preparation

December 4, 2026. Prepared evidence and execution gates; not completed acceptance.

## Zuo source terms

Source: supplier-provided Returns Policy and Drop Ship Policy, retained in the private November 5 dealer-document packet. These are supplier-to-dealer terms, not automatically an approved Louie Mae customer policy.

- Unopened product in original packaging: return request within 30 days of delivery, with 30% restocking fee.
- Supplier return authorization is required before shipping; include authorization on the return label or box.
- Retain packaging, parts and hardware. Louie Mae handles the supplier request; the end customer contacts the seller.
- Return freight is the retailer/customer's responsibility except defects or processing irregularities preapproved by Zuo. Do not promise an automatic free return for every complaint.
- Supplier credit is issued to the dealer account after inspection, stated within seven business days of return delivery. This is not a customer cash-refund timing promise.
- The drop-ship policy describes a limited one-year structural warranty against manufacturing defects and requests photographs for missing/broken parts.
- The supplied documents do not establish a damage-claim deadline or original outbound delivery refund treatment. These remain unresolved; do not invent configuration values.
- EDI contact: erika@zuomod.com. Inventory contact: inventory@zuomod.com. Draft inquiry retained separately; neither contacted.

Implementation deployed in PR390: `ordReturns.request` supports an explicit `windowBasis: 'delivered_at'` policy with selected shipment-item quantities. It checks each selected delivery's recorded timestamp and reserves quantities against prior pending/completed returns. Missing delivery evidence fails closed; rejected returns release their quantities. Omitted basis retains the existing payment-date behavior. This still requires an approved supplier/category policy before use; a 30-day configuration alone still defaults to payment date.

Operational limitation: the current delivery timestamp is recorded when staff confirm delivery, not independently received from the carrier. Confirm deliveries promptly and retain supplier/carrier proof; late recording can shift the return deadline. Selection IDs are available through the staff shipment-detail API; this increment does not add a customer self-service returns form. The customer damage-report deadline is approved below; supplier damage deadlines and outbound-freight treatment remain unresolved. Production configuration and acceptance remain pending.

Ashcroft return/damage terms still need current supplier evidence. Do not copy Zuo's terms to Ashcroft.

## Approved Louie Mae customer policy

Owner decision, December 4, 2026: "we will offer 15-day return and full refund/replacement for damage within 48 hours, we will absorb any differences".

Preserve the existing customer promise: returns within 15 days of delivery, and a full refund or replacement for damage reported within 48 hours of delivery. The 48 hours is the reporting window, not a refund-processing deadline. Louie Mae absorbs differences between this promise and supplier reimbursement, including supplier restocking fees; do not pass Zuo's 30% fee through to customers. Supplier authorization and packaging requirements guide Louie Mae's recovery process and must not silently narrow the approved customer promise.

Activation requirements: use a 15-day delivery-based policy and no customer restocking deduction, retain delivery and damage-report timestamps, and follow the documented manual remedy workflow. The owner deferred refund/replacement execution testing on December 5; see [manual customer remedies](manual-customer-remedies.md). The existing optional damageClaimDays field alone does not enforce the reporting window. Supplier recovery and customer remedy must be tracked separately. The owner subsequently confirmed that customers pay return shipping for ordinary furniture returns. The owner also explicitly approved refunding the original delivery charge. Set refundOriginalDelivery: true for the approved furniture return policy; customer-paid return freight is separate from that refund. The full refund/replacement damage remedy is unchanged. Production policy activation and authenticated acceptance remain open.

## Stripe test-mode verification

User explicitly authorized test-mode purchases and refunds December 4. Real charges, transfers, payouts and supplier orders remain outside authorization.

Read-only discovery: existing development deployment `kindred-squid-489` is distinct from production `diligent-jay-261`. Its environment listing contains no configured Stripe secret/webhook key. It cannot yet run an actual Stripe lifecycle. Local mocked tests do not substitute for this acceptance.

Before executing:

1. Obtain a Stripe test-mode secret through private credential delivery; verify its test prefix locally without printing it. Use a dedicated staging deployment or confirm the existing development deployment is reserved for this test.
2. Configure only that isolated backend and preview build. Never replace production's Stripe key or enable unsigned webhook acceptance.
3. Keep EDI, CJ auto-fulfillment/balance payment, payouts, commercial invoice sending and supplier dispatch off. Verify all order-created schedulers and email paths before paying. Use controlled test contacts and no customer data.
4. Seed a minimal synthetic catalog, inventory, approved test economics/delivery/tax configuration and test identities. Do not bulk-copy production users, addresses, orders or credentials.
5. Register an authenticated Stripe test webhook for the isolated backend and retain identifiers privately. Confirm the event and retrieved payment both have `livemode=false` and belong to the platform account.
6. Run guest purchase, cancellation, same-attempt retry and receipt access; check one payment maps to one order and one set of inventory commitments. Exercise a replay without duplicate orders or stock deductions.
7. Owner update December 5: refund/replacement testing is deferred for launch. Follow [manual customer remedies](manual-customer-remedies.md); do not claim provider refund or replacement execution was tested. The purchase/cancel/retry/receipt checks above remain required.
8. Record commit, environment, configuration versions, redacted session/payment identifiers (refund/replacement execution testing deferred), observed outcomes and dispatch count. Label provider calls, webhook transport, backend assertions and browser journeys separately.

Outstanding access: Zoho mailbox sign-in for fresh Ashcroft report, authenticated store admin for source-bound Zuo stock acceptance, and isolated Stripe test credentials. Private sign-in cards expired unanswered during this continuation; no credential was obtained or used.

## Launch operations ownership

The owner volunteered as primary owner for the support inbox, daily supplier inventory refresh, and payment/fulfillment alerts. No backup was named. Authentication, delivery/reply verification, and execution receipts are still required; naming an owner does not establish completed acceptance.

## Owner-approved scope update - December 5

The owner requested informed manual refund/replacement documentation and explicitly deferred testing those remedies. [Manual customer remedies](manual-customer-remedies.md) is the operating procedure. This exception does not waive stock/policy activation, purchase acceptance, support inbox receipt/reply, or other launch checks. Supplier orders and real refunds are not authorized merely by documenting the procedure.
