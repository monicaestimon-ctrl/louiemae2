// Customer-facing copy that must read the same everywhere it appears (spec S21, v2 §13).
// The split-shipment disclosure is shown before payment, on the confirmation page, in the
// confirmation email and in order details; a test asserts every surface uses these strings.

export const SPLIT_MAY =
  'Your order may arrive in separate shipments. Items may ship from different locations and arrive on different dates. ' +
  "We'll send tracking updates as each shipment ships. Splitting your order will not add delivery charges beyond the amount confirmed at checkout.";

export const SPLIT_WILL =
  'Your order will arrive in separate shipments. Items may ship from different locations and arrive on different dates. ' +
  "We'll send tracking updates as each shipment ships. Splitting your order will not add delivery charges beyond the amount confirmed at checkout.";

/** The disclosure for an order: "will" once the split is known, "may" otherwise. */
export const splitDisclosure = (splitKnown: boolean) => (splitKnown ? SPLIT_WILL : SPLIT_MAY);

export const DELIVERY_TIMING_CAVEAT =
  'Dispatch and transit timing are confirmed separately when your order ships.';
export const ZIP_ESTIMATE_NOTE =
  'Estimate for this ZIP code. Your final delivery charge is confirmed with your full address before you pay.';
export const QUOTE_CTA = 'Request a delivery quote';

/** Status words used by both sites (spec S37 vocabulary). */
export const ORDER_STATUS_LABEL: Record<string, string> = {
  paid: 'Order confirmed',
  partially_shipped: 'Partially shipped',
  shipped: 'Shipped',
  partially_delivered: 'Partially delivered',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  exception: 'Needs attention',
};

/**
 * Product-page policy copy. Quoted from the approved Terms (public/terms.html#returns) and the
 * Support page's Shipping & Returns section; a test keeps these in step with the Terms page.
 */
export const RETURNS_WINDOW =
  'Retail items may be returned within 15 days of delivery in their original condition and packaging; email withlove@louiemae.com with your order number to start a return.';
export const RETURNS_SHIPPING =
  'Customers pay return shipping for ordinary furniture returns. Louie Mae covers return shipping for ordinary home décor and clothing returns. We refund the original delivery charge. Refunds are issued to your original payment method once the returned item arrives and we confirm its condition.';
export const DAMAGE_GUARANTEE =
  'If something arrives damaged, contact us within 48 hours of delivery with photos and we will arrange a replacement or a full refund.';
export const DELIVERY_CHARGES =
  'Delivery service and charges depend on your items and destination. Review the delivery charge at checkout or on your final quote before payment. Some orders require a delivery quote.';
export const DELIVERY_TIMING =
  'Timing depends on availability, order processing, destination, and carrier scheduling. Contact us before ordering if you need a specific arrival date or special delivery arrangements.';
export const PRODUCT_AVAILABLE_TO_ORDER = 'Available to order';
export const PRODUCT_UNAVAILABLE_TO_ORDER = 'Currently unavailable to order';
