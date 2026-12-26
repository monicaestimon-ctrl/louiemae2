export const DEFAULT_HOUSE_REP = {
  repKey: 'monica',
  name: 'Monica',
  email: 'Monica@louiemae.com',
} as const;

export const DEFAULT_APPROVED_SENDER = 'Louie Mae <withlove@louiemae.com>';
export const HOUSE_STAFF_URL = 'https://louiemae.com/trade#admin';
export const HOUSE_TRADE_URL = 'https://louiemae.com/trade';
export const HOUSE_SOURCING_URL = 'https://louiemae.com/trade#sourcing';
export const HOUSE_HUB_URL = 'https://louiemae.com/trade#hub';

export type HouseRepresentative = {
  repKey: string;
  name: string;
  email: string;
};

export type SupportKind =
  | 'order_delivery'
  | 'project_followup'
  | 'specification'
  | 'application_help'
  | 'sourcing_followup'
  | 'account_support';

export type SupportPriority = 'urgent_order' | 'approved_project' | 'standard' | 'applicant';

export type SupportStatus =
  | 'open'
  | 'in_progress'
  | 'awaiting_customer'
  | 'options_sent'
  | 'resolved'
  | 'closed';

export type AccountSupportState =
  | 'approved'
  | 'pending'
  | 'needs_info'
  | 'rejected'
  | 'revoked'
  | 'partner'
  | 'none'
  | 'guest';

export type EmailDeliveryStatus =
  | 'queued'
  | 'sending'
  | 'accepted'
  | 'delivered'
  | 'bounced'
  | 'failed';

export type EmailRoute = 'house' | 'shared';

export type CuratedAlternative = {
  title: string;
  sku?: string;
  specifications: string;
  packQuantity: string;
  availability: string;
  leadTime: string;
  projectLink?: string;
  note?: string;
};

export const SUPPORT_KIND_LABELS: Record<SupportKind, string> = {
  order_delivery: 'Active order or delivery issue',
  project_followup: 'Project follow-up',
  specification: 'Specification or commercial use question',
  application_help: 'Application or account assistance',
  sourcing_followup: 'Sourcing question',
  account_support: 'General trade support',
};

export const SUPPORT_PRIORITY_LABELS: Record<SupportPriority, string> = {
  urgent_order: 'Priority 1 · Active order / delivery',
  approved_project: 'Priority 2 · Approved project deadline',
  standard: 'Priority 3 · Trade & partner support',
  applicant: 'Priority 4 · Applicant inquiry',
};

export const SUPPORT_STATUS_LABELS: Record<SupportStatus, string> = {
  open: 'Open',
  in_progress: 'In progress',
  awaiting_customer: 'Awaiting customer',
  options_sent: 'Curated options sent',
  resolved: 'Resolved',
  closed: 'Closed',
};

export const EMAIL_DELIVERY_STATUS_LABELS: Record<EmailDeliveryStatus, string> = {
  queued: 'Queued',
  sending: 'Sending',
  accepted: 'Accepted by provider (delivery unconfirmed)',
  delivered: 'Delivered (confirmed)',
  bounced: 'Bounced',
  failed: 'Failed',
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HOUSE_KEY_PREFIXES = [
  'sourcing:',
  'sourcing-ack:',
  'sourcing-choice:',
  'sourcing-choice-ack:',
  'sourcing-status:',
  'trade-application:',
  'trade-decision:',
  'client-quote-',
  'support:',
  'support-followup:',
  'house:',
  'commerce-house:',
] as const;

export function isValidEmailAddress(email: string): boolean {
  const trimmed = email.trim();
  return trimmed.length > 0 && trimmed.length <= 254 && EMAIL_RE.test(trimmed);
}

/**
 * Resolves the fallback House representative from environment configuration.
 * DB-backed `holmRepresentatives` records override this when configured.
 */
export function resolveEnvHouseRepresentative(
  env: Record<string, string | undefined> = {}
): HouseRepresentative {
  const email =
    env.HOLM_SUPPORT_EMAIL?.trim() ||
    env.HOUSE_SUPPORT_EMAIL?.trim() ||
    DEFAULT_HOUSE_REP.email;
  const name =
    env.HOLM_SUPPORT_NAME?.trim() ||
    env.HOUSE_SUPPORT_NAME?.trim() ||
    DEFAULT_HOUSE_REP.name;
  const repKey =
    env.HOLM_SUPPORT_REP_KEY?.trim().toLowerCase() || DEFAULT_HOUSE_REP.repKey;
  return {
    repKey,
    name,
    email: isValidEmailAddress(email) ? email : DEFAULT_HOUSE_REP.email,
  };
}

/** Preserves the approved sender identity across House and retail email flows. */
export function resolveApprovedSender(env: Record<string, string | undefined> = {}): string {
  return env.FURNITURE_EMAIL_FROM?.trim() || DEFAULT_APPROVED_SENDER;
}

/**
 * Classifies whether a `holmEmail.send` key belongs to House trade/support routing (Monica)
 * or unrelated shared/partner/billing routing (`FURNITURE_QUOTE_EMAIL`).
 */
export function resolveHolmEmailRoute(
  key: string,
  to: string,
  explicitRoute?: EmailRoute
): EmailRoute {
  if (explicitRoute) return explicitRoute;
  if (to === 'house') return 'house';
  if (HOUSE_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))) return 'house';
  return 'shared';
}

export function inferEntityKind(
  key: string
): 'support' | 'sourcing' | 'project' | 'application' | 'client_quote' | 'other' {
  if (key.startsWith('support')) return 'support';
  if (key.startsWith('sourcing')) return 'sourcing';
  if (key.startsWith('commerce-house:') || key.startsWith('project:')) return 'project';
  if (key.startsWith('trade-application:') || key.startsWith('trade-decision:')) return 'application';
  if (key.startsWith('client-quote-')) return 'client_quote';
  return 'other';
}

/**
 * Prioritizes active order/delivery issues first, then approved-account project deadlines,
 * then standard trade/partner requests, while keeping applicant inquiries visible.
 */
export function classifySupportPriority(input: {
  kind: SupportKind;
  accountStatus: AccountSupportState;
  orderReference?: string;
  deadline?: string;
  projectName?: string;
  projectId?: string;
}): { priority: SupportPriority; priorityRank: number } {
  const hasOrder = Boolean(input.orderReference?.trim());
  if (input.kind === 'order_delivery' || hasOrder) {
    return { priority: 'urgent_order', priorityRank: 1 };
  }
  const hasProjectContext = Boolean(
    input.kind === 'project_followup' ||
      input.deadline?.trim() ||
      input.projectName?.trim() ||
      input.projectId?.trim()
  );
  if (input.accountStatus === 'approved' && hasProjectContext) {
    return { priority: 'approved_project', priorityRank: 2 };
  }
  if (input.accountStatus === 'approved' || input.accountStatus === 'partner') {
    return { priority: 'standard', priorityRank: 3 };
  }
  return { priority: 'applicant', priorityRank: 4 };
}

/**
 * Validates that a curated project link stays within House of Louie Mae / louiemae.com
 * (never allows javascript:, data:, or third-party phishing URLs).
 */
export function sanitizeHouseProjectLink(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('/trade') || trimmed.startsWith('#')) {
    return trimmed.startsWith('#') ? `${HOUSE_TRADE_URL}${trimmed}` : `https://louiemae.com${trimmed}`;
  }
  try {
    const url = new URL(trimmed);
    const host = url.hostname.toLowerCase();
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      (host === 'louiemae.com' || host === 'www.louiemae.com')
    ) {
      return url.href;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function normalizeDeadline(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : undefined;
}

export function formatCuratedAlternativesForEmail(alternatives: CuratedAlternative[]): string {
  if (!alternatives.length) return '';
  const blocks = alternatives.map((alt, index) => {
    const lines = [`${index + 1}. ${alt.title}${alt.sku ? ` (${alt.sku})` : ''}`];
    if (alt.specifications) lines.push(`   Specifications: ${alt.specifications}`);
    if (alt.packQuantity) lines.push(`   Pack / selling quantity: ${alt.packQuantity}`);
    if (alt.availability) lines.push(`   Availability: ${alt.availability}`);
    if (alt.leadTime) lines.push(`   Lead time: ${alt.leadTime}`);
    const safeLink = sanitizeHouseProjectLink(alt.projectLink);
    if (safeLink) lines.push(`   Project link: ${safeLink}`);
    if (alt.note) lines.push(`   Note: ${alt.note}`);
    return lines.join('\n');
  });
  return [
    'Curated alternatives:',
    ...blocks,
    '',
    `Sign in to your House of Louie Mae account to view approved trade pricing: ${HOUSE_TRADE_URL}`,
  ].join('\n');
}

export function formatOwnerSupportEmail(input: {
  reference: string;
  priority: SupportPriority;
  kind: SupportKind;
  accountStatus: AccountSupportState;
  requesterName: string;
  requesterEmail: string;
  emailVerified: boolean;
  businessName?: string;
  projectName?: string;
  projectId?: string;
  productName?: string;
  orderReference?: string;
  deadline?: string;
  subject: string;
  message: string;
  ownerName: string;
  createdAt: number;
}): string {
  const lines = [
    `House of Louie Mae — support request ${input.reference}`,
    `Assigned representative: ${input.ownerName}`,
    `Priority: ${SUPPORT_PRIORITY_LABELS[input.priority]}`,
    `Category: ${SUPPORT_KIND_LABELS[input.kind]}`,
    `Account status: ${input.accountStatus}`,
    `Requester: ${input.requesterName}${input.businessName ? ` (${input.businessName})` : ''}`,
    `Reply email: ${input.requesterEmail} (${input.emailVerified ? 'verified account email' : 'unverified visitor email — verify before sharing account details'})`,
    `Submitted: ${new Date(input.createdAt).toISOString()}`,
  ];
  if (input.orderReference) lines.push(`Order reference: ${input.orderReference}`);
  if (input.projectName || input.projectId) {
    lines.push(
      `Project: ${[input.projectName, input.projectId].filter(Boolean).join(' · ')}`
    );
  }
  if (input.deadline) lines.push(`Project deadline: ${input.deadline}`);
  if (input.productName) lines.push(`Product: ${input.productName}`);
  lines.push('', `Subject: ${input.subject}`, '', input.message);
  lines.push(
    '',
    `Review and respond in House staff queue: ${HOUSE_STAFF_URL}`,
    'Note: Certificates, tax identifiers, private uploads and trade prices are kept in the signed-in portal, not in email.'
  );
  return lines.join('\n');
}

export function formatCustomerSupportAckEmail(input: {
  reference: string;
  kind: SupportKind;
  subject: string;
  projectName?: string;
  orderReference?: string;
  ownerName: string;
  ownerEmail: string;
}): string {
  const lines = [
    `Your House of Louie Mae request has been saved under reference ${input.reference}.`,
    '',
    `Topic: ${SUPPORT_KIND_LABELS[input.kind]}`,
    `Subject: ${input.subject}`,
  ];
  if (input.orderReference) lines.push(`Order reference: ${input.orderReference}`);
  if (input.projectName) lines.push(`Project: ${input.projectName}`);
  lines.push(
    `Assigned trade contact: ${input.ownerName} (${input.ownerEmail})`,
    '',
    `Reply directly to this email to add details for ${input.ownerName}.`,
    'Please do not send tax identifiers, certificates or private documents by email; use your signed-in House account instead.',
    `View your account and saved requests: ${HOUSE_TRADE_URL}#account`
  );
  return lines.join('\n');
}

export function formatCustomerFollowUpEmail(input: {
  reference: string;
  subject: string;
  status: SupportStatus;
  ownerName: string;
  ownerEmail: string;
  note?: string;
  curatedAlternatives: CuratedAlternative[];
}): string {
  const lines = [
    `Update on your House of Louie Mae request ${input.reference} (${input.subject})`,
    `Status: ${SUPPORT_STATUS_LABELS[input.status]}`,
    `Trade contact: ${input.ownerName} (${input.ownerEmail})`,
  ];
  if (input.note?.trim()) lines.push('', input.note.trim());
  const altBlock = formatCuratedAlternativesForEmail(input.curatedAlternatives);
  if (altBlock) lines.push('', altBlock);
  lines.push(
    '',
    `Reply directly to this email to follow up with ${input.ownerName}.`,
    `Sign in to your House account for approved pricing and project tools: ${HOUSE_TRADE_URL}`
  );
  return lines.join('\n');
}

export type ParsedProviderDeliveryEvent = {
  providerId: string;
  status: 'delivered' | 'bounced' | 'failed';
  reason?: string;
  occurredAt: number;
};

/**
 * Parses Resend webhook event payloads (`email.delivered`, `email.bounced`, `email.complained`, `email.failed`)
 * into normalized delivery state transitions.
 */
export function parseResendDeliveryEvent(payload: unknown): ParsedProviderDeliveryEvent | null {
  if (!payload || typeof payload !== 'object') return null;
  const record = payload as {
    type?: unknown;
    created_at?: unknown;
    data?: {
      email_id?: unknown;
      id?: unknown;
      bounce?: { message?: unknown; type?: unknown };
      reason?: unknown;
    };
  };
  const type = typeof record.type === 'string' ? record.type : '';
  const providerId =
    typeof record.data?.email_id === 'string'
      ? record.data.email_id.trim()
      : typeof record.data?.id === 'string'
        ? record.data.id.trim()
        : '';
  if (!providerId || !/^[a-zA-Z0-9_-]{1,200}$/.test(providerId)) return null;
  const parsedTime =
    typeof record.created_at === 'string' ? Date.parse(record.created_at) : NaN;
  const occurredAt = Number.isFinite(parsedTime) ? parsedTime : Date.now();
  if (type === 'email.delivered') {
    return { providerId, status: 'delivered', occurredAt };
  }
  if (type === 'email.bounced' || type === 'email.complained') {
    const rawReason =
      typeof record.data?.bounce?.message === 'string'
        ? record.data.bounce.message
        : typeof record.data?.bounce?.type === 'string'
          ? record.data.bounce.type
          : typeof record.data?.reason === 'string'
            ? record.data.reason
            : type === 'email.complained'
              ? 'Recipient reported spam'
              : 'Email bounced';
    return {
      providerId,
      status: 'bounced',
      reason: rawReason.slice(0, 240),
      occurredAt,
    };
  }
  if (type === 'email.failed') {
    const rawReason =
      typeof record.data?.reason === 'string' ? record.data.reason : 'Provider reported delivery failure';
    return {
      providerId,
      status: 'failed',
      reason: rawReason.slice(0, 240),
      occurredAt,
    };
  }
  return null;
}

/** Sorts support queue items by priorityRank asc, earliest project deadline asc, then newest/oldest createdAt. */
export function compareSupportQueueItems<
  T extends { priorityRank: number; deadline?: string; createdAt: number },
>(a: T, b: T): number {
  if (a.priorityRank !== b.priorityRank) return a.priorityRank - b.priorityRank;
  if (a.priorityRank === 2) {
    const da = a.deadline || '9999-12-31';
    const db = b.deadline || '9999-12-31';
    if (da !== db) return da.localeCompare(db);
  }
  return b.createdAt - a.createdAt;
}
