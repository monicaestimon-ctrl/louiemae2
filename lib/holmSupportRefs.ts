import { makeFunctionReference } from 'convex/server';
import type {
  AccountSupportState,
  CuratedAlternative,
  EmailDeliveryStatus,
  EmailRoute,
  HouseRepresentative,
  SupportKind,
  SupportPriority,
  SupportStatus,
} from './holmSupport';

export type MyContactResult = HouseRepresentative & {
  label: string;
  isDefault: boolean;
};

export type SupportSubmitArgs = {
  kind: SupportKind;
  subject: string;
  message: string;
  name?: string;
  email?: string;
  businessName?: string;
  projectId?: string;
  projectName?: string;
  productId?: string;
  productName?: string;
  orderReference?: string;
  sourcingId?: string;
  deadline?: string;
  idempotencyKey?: string;
};

export type SupportSubmitResult = {
  id: string;
  reference: string;
  status: SupportStatus;
  priority: SupportPriority;
  ownerName: string;
  ownerEmail: string;
  createdAt: number;
};

export type MySupportRequestItem = {
  id: string;
  reference: string;
  kind: SupportKind;
  priority: SupportPriority;
  status: SupportStatus;
  subject: string;
  message: string;
  projectName: string | null;
  productName: string | null;
  orderReference: string | null;
  deadline: string | null;
  ownerName: string;
  ownerEmail: string;
  curatedAlternatives: CuratedAlternative[];
  createdAt: number;
  updatedAt: number;
  lastResponseAt: number | null;
};

export type EmailDeliverySummary = {
  id: string;
  key: string;
  route: EmailRoute;
  audience: 'owner' | 'customer';
  entityKind?: string;
  entityId?: string;
  reference?: string;
  to: string;
  replyTo?: string;
  subject: string;
  status: EmailDeliveryStatus;
  attempts: number;
  generation: number;
  providerId?: string;
  lastError?: string;
  bounceReason?: string;
  needsAttention: boolean;
  acceptedAt?: number;
  deliveredAt?: number;
  bouncedAt?: number;
  createdAt: number;
  updatedAt: number;
};

export type AdminSupportQueueItem = {
  id: string;
  reference: string;
  kind: SupportKind;
  priority: SupportPriority;
  priorityRank: number;
  status: SupportStatus;
  accountStatus: AccountSupportState;
  requesterName: string;
  requesterEmail: string;
  emailVerified: boolean;
  businessName: string | null;
  projectId: string | null;
  projectName: string | null;
  productId: string | null;
  productName: string | null;
  orderReference: string | null;
  deadline: string | null;
  subject: string;
  message: string;
  ownerKey: string;
  ownerName: string;
  ownerEmail: string;
  curatedAlternatives: CuratedAlternative[];
  staffNote: string | null;
  lastResponseAt: number | null;
  createdAt: number;
  updatedAt: number;
  deliveries: EmailDeliverySummary[];
};

export type AdminEmailQueueResult = {
  counts: {
    needsAttention: number;
    queued: number;
    sending: number;
    accepted: number;
    delivered: number;
    bounced: number;
    failed: number;
  };
  items: EmailDeliverySummary[];
};

export type AdminRepresentativeItem = {
  id: string | null;
  repKey: string;
  name: string;
  email: string;
  active: boolean;
  isDefault: boolean;
  updatedAt: number;
  updatedBy: string | null;
};

export const holmSupportApi = {
  myContact: makeFunctionReference<'query', Record<string, never>, MyContactResult>(
    'holmSupport:myContact'
  ),
  submit: makeFunctionReference<'mutation', SupportSubmitArgs, SupportSubmitResult>(
    'holmSupport:submit'
  ),
  mine: makeFunctionReference<'query', Record<string, never>, MySupportRequestItem[]>(
    'holmSupport:mine'
  ),
  adminQueue: makeFunctionReference<
    'query',
    { status?: SupportStatus | 'all' },
    AdminSupportQueueItem[]
  >('holmSupport:adminQueue'),
  adminRespond: makeFunctionReference<
    'mutation',
    {
      id: string;
      status: SupportStatus;
      staffNote?: string;
      ownerKey?: string;
      curatedAlternatives?: CuratedAlternative[];
      sendFollowUp?: boolean;
      followUpMessage?: string;
    },
    { ok: true; followUpQueued: boolean }
  >('holmSupport:adminRespond'),
  adminListRepresentatives: makeFunctionReference<
    'query',
    Record<string, never>,
    AdminRepresentativeItem[]
  >('holmSupport:adminListRepresentatives'),
  adminUpsertRepresentative: makeFunctionReference<
    'mutation',
    { repKey: string; name: string; email: string; active: boolean; isDefault: boolean },
    { repKey: string }
  >('holmSupport:adminUpsertRepresentative'),
  adminAssignRepresentative: makeFunctionReference<
    'mutation',
    { userId: string; repKey: string; note?: string },
    { ok: true }
  >('holmSupport:adminAssignRepresentative'),
  adminEmailQueue: makeFunctionReference<
    'query',
    { filter?: 'needs_attention' | 'all' | EmailDeliveryStatus },
    AdminEmailQueueResult
  >('holmEmailTracking:adminEmailQueue'),
  adminRetryDelivery: makeFunctionReference<
    'mutation',
    { id: string; overrideTo?: string },
    { ok: true; generation: number }
  >('holmEmailTracking:adminRetryDelivery'),
  adminRecordDeliveryOutcome: makeFunctionReference<
    'mutation',
    { id: string; status: 'delivered' | 'bounced' | 'failed'; reason?: string },
    { ok: true }
  >('holmEmailTracking:adminRecordDeliveryOutcome'),
};

export const holmEmailTrackingInternal = {
  resolveRepresentative: makeFunctionReference<
    'query',
    { userId?: string; ownerKey?: string },
    HouseRepresentative
  >('holmEmailTracking:resolveRepresentative'),
  claimAttempt: makeFunctionReference<
    'mutation',
    {
      key: string;
      route: EmailRoute;
      audience: 'owner' | 'customer';
      entityKind?: 'support' | 'sourcing' | 'project' | 'application' | 'client_quote' | 'other';
      entityId?: string;
      reference?: string;
      ownerKey?: string;
      from: string;
      to: string;
      replyTo?: string;
      subject: string;
      text: string;
      generation?: number;
      configured: boolean;
      missingReason?: string;
    },
    {
      skip: boolean;
      deliveryId?: string;
      generation: number;
      attempts: number;
      envelope?: { from: string; to: string; replyTo?: string; subject: string; text: string };
      idempotencyKey?: string;
    }
  >('holmEmailTracking:claimAttempt'),
  markAccepted: makeFunctionReference<
    'mutation',
    { deliveryId: string; providerId: string; generation: number; attempts: number },
    boolean
  >('holmEmailTracking:markAccepted'),
  markFailed: makeFunctionReference<
    'mutation',
    {
      deliveryId: string;
      generation: number;
      attempts: number;
      error: string;
      willRetry: boolean;
      nextRetryAt?: number;
    },
    boolean
  >('holmEmailTracking:markFailed'),
  recordProviderEvent: makeFunctionReference<
    'mutation',
    {
      providerId: string;
      status: 'delivered' | 'bounced' | 'failed';
      reason?: string;
      occurredAt?: number;
    },
    { matched: boolean; deliveryId?: string }
  >('holmEmailTracking:recordProviderEvent'),
};
