import { defineTable } from 'convex/server';
import { v } from 'convex/values';

export const supportKindValidator = v.union(
  v.literal('order_delivery'),
  v.literal('project_followup'),
  v.literal('specification'),
  v.literal('application_help'),
  v.literal('sourcing_followup'),
  v.literal('account_support')
);

export const supportPriorityValidator = v.union(
  v.literal('urgent_order'),
  v.literal('approved_project'),
  v.literal('standard'),
  v.literal('applicant')
);

export const supportStatusValidator = v.union(
  v.literal('open'),
  v.literal('in_progress'),
  v.literal('awaiting_customer'),
  v.literal('options_sent'),
  v.literal('resolved'),
  v.literal('closed')
);

export const accountSupportStateValidator = v.union(
  v.literal('approved'),
  v.literal('pending'),
  v.literal('needs_info'),
  v.literal('rejected'),
  v.literal('revoked'),
  v.literal('partner'),
  v.literal('none'),
  v.literal('guest')
);

export const curatedAlternativeValidator = v.object({
  title: v.string(),
  sku: v.optional(v.string()),
  specifications: v.string(),
  packQuantity: v.string(),
  availability: v.string(),
  leadTime: v.string(),
  projectLink: v.optional(v.string()),
  note: v.optional(v.string()),
});

export const emailDeliveryStatusValidator = v.union(
  v.literal('queued'),
  v.literal('sending'),
  v.literal('accepted'),
  v.literal('delivered'),
  v.literal('bounced'),
  v.literal('failed')
);

export const emailEntityKindValidator = v.union(
  v.literal('support'),
  v.literal('sourcing'),
  v.literal('project'),
  v.literal('application'),
  v.literal('client_quote'),
  v.literal('other')
);

/**
 * Dedicated tables for Section 7: House representative assignment, tracked support requests,
 * sourcing metadata/curated alternatives, and durable email delivery/bounce tracking.
 */
export const holmSupportTables = {
  holmRepresentatives: defineTable({
    repKey: v.string(),
    name: v.string(),
    email: v.string(),
    active: v.boolean(),
    isDefault: v.boolean(),
    updatedAt: v.number(),
    updatedBy: v.optional(v.string()),
  })
    .index('by_rep_key', ['repKey'])
    .index('by_default', ['isDefault', 'active']),

  holmAccountRepresentatives: defineTable({
    userId: v.id('users'),
    repKey: v.string(),
    assignedAt: v.number(),
    assignedBy: v.string(),
    note: v.optional(v.string()),
  })
    .index('by_user', ['userId'])
    .index('by_rep_key', ['repKey']),

  holmSupportRequests: defineTable({
    reference: v.string(),
    idempotencyKey: v.optional(v.string()),
    kind: supportKindValidator,
    priority: supportPriorityValidator,
    priorityRank: v.number(),
    status: supportStatusValidator,
    userId: v.optional(v.id('users')),
    accountStatus: accountSupportStateValidator,
    requesterName: v.string(),
    requesterEmail: v.string(),
    emailVerified: v.boolean(),
    businessName: v.optional(v.string()),
    projectId: v.optional(v.string()),
    projectName: v.optional(v.string()),
    productId: v.optional(v.string()),
    productName: v.optional(v.string()),
    orderReference: v.optional(v.string()),
    sourcingId: v.optional(v.id('holmSourcing')),
    deadline: v.optional(v.string()),
    subject: v.string(),
    message: v.string(),
    ownerKey: v.string(),
    ownerName: v.string(),
    ownerEmail: v.string(),
    curatedAlternatives: v.array(curatedAlternativeValidator),
    staffNote: v.optional(v.string()),
    lastResponseAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_reference', ['reference'])
    .index('by_idempotency', ['idempotencyKey'])
    .index('by_user', ['userId', 'createdAt'])
    .index('by_requester_email', ['requesterEmail', 'createdAt'])
    .index('by_status_priority', ['status', 'priorityRank', 'createdAt'])
    .index('by_owner', ['ownerKey', 'status', 'createdAt'])
    .index('by_sourcing', ['sourcingId']),

  // Supplemental metadata for holmSourcing rows without modifying holmTables.ts.
  holmSourcingDetails: defineTable({
    sourcingId: v.id('holmSourcing'),
    ownerKey: v.string(),
    ownerName: v.string(),
    ownerEmail: v.string(),
    accountStatus: accountSupportStateValidator,
    priority: supportPriorityValidator,
    priorityRank: v.number(),
    curatedAlternatives: v.array(curatedAlternativeValidator),
    updatedAt: v.number(),
  })
    .index('by_sourcing', ['sourcingId'])
    .index('by_owner', ['ownerKey', 'updatedAt']),

  // Durable notification tracking: provider acceptance is recorded as 'accepted',
  // never 'delivered' until confirmed by a delivery event.
  holmEmailDeliveries: defineTable({
    key: v.string(),
    route: v.union(v.literal('house'), v.literal('shared')),
    audience: v.union(v.literal('owner'), v.literal('customer')),
    entityKind: v.optional(emailEntityKindValidator),
    entityId: v.optional(v.string()),
    reference: v.optional(v.string()),
    ownerKey: v.optional(v.string()),
    from: v.string(),
    to: v.string(),
    replyTo: v.optional(v.string()),
    subject: v.string(),
    text: v.string(),
    status: emailDeliveryStatusValidator,
    attempts: v.number(),
    generation: v.number(),
    providerId: v.optional(v.string()),
    lastError: v.optional(v.string()),
    bounceReason: v.optional(v.string()),
    needsAttention: v.boolean(),
    firstAttemptAt: v.optional(v.number()),
    nextRetryAt: v.optional(v.number()),
    acceptedAt: v.optional(v.number()),
    deliveredAt: v.optional(v.number()),
    bouncedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_key', ['key'])
    .index('by_provider_id', ['providerId'])
    .index('by_status', ['status', 'updatedAt'])
    .index('by_attention', ['needsAttention', 'updatedAt'])
    .index('by_entity', ['entityKind', 'entityId']),
};
