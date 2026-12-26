import { defineTable } from 'convex/server';
import { v } from 'convex/values';
export const provider = v.union(v.literal('cj'), v.literal('ashcroft'), v.literal('owner_managed'), v.literal('zuo'));
export const channel = v.union(v.literal('retail'), v.literal('house'));
export const variant = v.object({
  id: v.string(),
  name: v.string(),
  sku: v.string(),
  image: v.optional(v.string()),
  cost: v.number(),
  minimum: v.number(),
  increment: v.number(),
  retail: v.number(),
  commercial: v.number(),
  cjVariantId: v.optional(v.string()),
  cjSku: v.optional(v.string()),
});
export const draft = v.object({
  name: v.string(),
  description: v.string(),
  category: v.string(),
  images: v.array(v.string()),
  referenceImages: v.array(v.string()),
  sourceUrl: v.string(),
  supplierName: v.string(),
  supplierContact: v.string(),
  facts: v.string(),
  packaging: v.string(),
  currency: v.string(),
  usdRate: v.number(),
  variants: v.array(variant),
  conflicts: v.array(v.string()),
  factsApproved: v.boolean(),
  imagesApproved: v.boolean(),
  referencePermission: v.boolean(),
});
export const snapshot = v.object({
  name: v.string(),
  description: v.string(),
  category: v.string(),
  images: v.array(v.string()),
  imageMedia: v.optional(v.array(v.object({
    url: v.string(), altText: v.string(), variantIds: v.array(v.string()),
    renditions: v.array(v.object({ url: v.string(), width: v.number() })),
  }))),
  facts: v.string(),
  variants: v.array(
    v.object({
      id: v.string(),
      name: v.string(),
      image: v.optional(v.string()),
      minimum: v.number(),
      increment: v.number(),
      price: v.number(),
    })
  ),
});
export const address = v.object({
  line1: v.string(),
  city: v.string(),
  state: v.string(),
  postalCode: v.string(),
  country: v.string(),
});
export const projectLine = v.object({
  productId: v.id('commerceProducts'),
  variantId: v.string(),
  name: v.string(),
  variantName: v.string(),
  quantity: v.number(),
  unitPrice: v.number(),
  provider,
  sku: v.string(),
  cjProductId: v.optional(v.id('products')),
  cjVariantId: v.optional(v.string()),
  cjSku: v.optional(v.string()),
});
export const commerceTables = {
  ashcroftInventoryFeeds: defineTable({
    source: v.string(), sha256: v.string(), observedAt: v.number(), validUntil: v.number(), importedAt: v.number(),
    rows: v.array(v.object({ sku: v.string(), quantity: v.number() })),
  }).index('by_observed', ['observedAt']).index('by_sha256', ['sha256']),
  retailCheckouts: defineTable({
    items: v.array(v.object({ productId: v.string(), variantId: v.string(), variantName: v.string(), name: v.string(), price: v.number(), quantity: v.number(), image: v.optional(v.string()), supplierSku: v.string(), fulfillmentProvider: v.literal('ashcroft') })),
    subtotal: v.number(), shipping: v.number(), createdAt: v.number(),
    stripeSessionId: v.optional(v.string()),
    // the partner whose link brought this buyer (checked again when the payment completes)
    partner: v.optional(v.object({ partnerId: v.id('users'), refCode: v.string(), visitorId: v.string(), channel: v.string(), board: v.optional(v.string()) })),
    // store credit held for this checkout (taken off as a one-time Stripe discount)
    creditCents: v.optional(v.number()),
    creditUserId: v.optional(v.id('users')),
  }),
  legacyAshcroftInventoryHolds: defineTable({
    retailCheckoutId: v.id('retailCheckouts'),
    sku: v.string(),
    units: v.number(),
    status: v.union(v.literal('held'), v.literal('consumed'), v.literal('released'), v.literal('reconciled')),
    ashcroftFeedId: v.optional(v.id('ashcroftInventoryFeeds')),
    createdAt: v.number(),
    reconciliation: v.optional(v.object({
      feedId: v.id('ashcroftInventoryFeeds'),
      orderId: v.id('orders'),
      acknowledgedAt: v.number(),
      evidence: v.string(),
      reconciledAt: v.number(),
      reconciledBy: v.string(),
    })),
  }).index('by_checkout', ['retailCheckoutId']).index('by_sku_status', ['sku', 'status']),
  commercePaymentLinks: defineTable({
    paymentIntentId: v.string(),
    projectId: v.id('commerceProjects'),
  }).index('by_payment', ['paymentIntentId']),
  commerceProjects: defineTable({
    tradeBuyerId: v.optional(v.id('users')),
    token: v.string(),
    creditCents: v.optional(v.number()), // store credit held for this quote; comes off the invoice as its own line
    channel,
    name: v.string(),
    email: v.string(),
    phone: v.string(),
    business: v.string(),
    address,
    notes: v.string(),
    requested: v.array(projectLine),
    lines: v.array(projectLine),
    delivery: v.number(),
    tax: v.number(),
    revision: v.number(),
    status: v.string(),
    acceptance: v.optional(v.string()),
    readiness: v.optional(v.string()),
    maxCjCost: v.optional(v.number()),
    cjLogistics: v.optional(v.string()),
    cjApprovedUntil: v.optional(v.number()),
    coordinatedRelease: v.optional(v.boolean()),
    cjShippingAllowance: v.optional(v.number()),
    invoiceAttemptAt: v.optional(v.number()),
    stripeInvoiceId: v.optional(v.string()),
    invoiceUrl: v.optional(v.string()),
    invoiceError: v.optional(v.string()),
    customerEmailStatus: v.optional(v.string()),
    ownerEmailStatus: v.optional(v.string()),
    paymentIntentIds: v.optional(v.array(v.string())),
    paidAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_token', ['token'])
    .index('by_email', ['email'])
    .index('by_trade_buyer', ['tradeBuyerId'])
    .index('by_invoice', ['stripeInvoiceId']),
  commerceFulfillments: defineTable({
    projectId: v.id('commerceProjects'),
    provider,
    status: v.string(),
    orderId: v.optional(v.id('orders')),
    supplierReference: v.optional(v.string()),
    tracking: v.optional(v.string()),
    note: v.string(),
    updatedAt: v.number(),
  }).index('by_project', ['projectId']),
  commerceGenerations: defineTable({
    productId: v.id('commerceProducts'),
    revision: v.number(),
    kind: v.union(v.literal('copy'), v.literal('image')),
    instruction: v.string(),
    reference: v.optional(v.string()),
    model: v.string(),
    status: v.string(),
    actor: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
    result: v.optional(v.string()),
    storageId: v.optional(v.id('_storage')),
    error: v.optional(v.string()),
    tokens: v.optional(v.number()),
    requestKey: v.string(),
  })
    .index('by_product', ['productId'])
    .index('by_request', ['requestKey']),
  commerceProducts: defineTable({
    provider,
    sourceKey: v.string(),
    cjProductId: v.optional(v.id('products')),
    zuoStaging: v.optional(v.object({
      sku: v.string(), pack: v.number(), unitsPerSellUnit: v.number(), runId: v.string(), manifestSha256: v.string(),
      sourceEvidence: v.string(), excluded: v.boolean(), exclusionReasons: v.array(v.string()),
      holdReasons: v.array(v.string()), payload: v.string(),
      status: v.literal('staged_not_orderable'),
    })),
    draft,
    revision: v.number(),
    updatedAt: v.number(),
  })
    .index('by_source', ['sourceKey'])
    .index('by_cj', ['cjProductId'])
    .index('by_provider', ['provider']),
  commerceListings: defineTable({
    planningOnly: v.optional(v.boolean()),
    pricingMode: v.optional(v.literal('approved_v2')),
    // Additive retail collection key for indexed storefront previews; legacy rows without it remain supported.
    // 'none' marks non-storefront retail listings (e.g. cj, owner_managed) so they leave the legacy undefined range.
    collection: v.optional(v.union(v.literal('furniture'), v.literal('decor'), v.literal('none'))),
    // Retained exact legacy identities survive selective publication; never a payable offer.
    ashcroftIdentityOptions: v.optional(v.array(v.object({ id: v.string(), sku: v.string(), minimum: v.number(), increment: v.number() }))),
    productId: v.id('commerceProducts'),
    channel,
    published: v.boolean(),
    revision: v.number(),
    snapshot,
    fulfillment: v.optional(v.array(variant)),
    updatedAt: v.number(),
  })
    .index('by_product_channel', ['productId', 'channel'])
    .index('by_channel_published', ['channel', 'published'])
    .index('by_channel_published_collection', ['channel', 'published', 'collection']),
  commerceAudit: defineTable({
    entityId: v.string(),
    actor: v.string(),
    action: v.string(),
    revision: v.number(),
    createdAt: v.number(),
  }).index('by_entity', ['entityId']),
};
