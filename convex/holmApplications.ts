// Reads shared by the trade application functions in holm.ts.
import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx, QueryCtx } from './_generated/server';
import { membership, syncTrade } from './prgCore';
import { approvedTradeBuyer } from './holmAccess';
import { requireDeliveryRole } from './dlvAccess';
import { audit } from './sysCore';
import { US_STATES } from '../lib/delivery/destination';
import { CommerceError } from '../lib/errors';
import { MAX_TRADE_UPLOAD_BYTES } from '../lib/tradeApplication';

type Ctx = QueryCtx | MutationCtx;

/** The buyer's newest application. It alone controls their access. */
export const latestApplication = (ctx: Ctx, userId: Id<'users'>) =>
  ctx.db
    .query('holmTradeApplications')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .order('desc')
    .first();

/**
 * Certificates in force for the buyer's verified business. These documented records are the only
 * source of exemption; checkout applies them per destination (see dlvTaxExemptions.exemptionFor).
 */
export async function currentExemptions(ctx: Ctx, userId: Id<'users'>, at = Date.now()) {
  const member = await membership(ctx, userId, 'trade');
  if (member?.state !== 'approved' || !member.organizationId) return [];
  const organizationId = member.organizationId;
  const org = await ctx.db.get(organizationId);
  if (org?.verification !== 'verified') return [];
  const seats = await ctx.db
    .query('prgOrganizationMembers')
    .withIndex('by_user', (q) => q.eq('userId', userId).eq('status', 'active'))
    .collect();
  if (!seats.some((s) => s.organizationId === organizationId)) return [];
  const records = await ctx.db
    .query('dlvTaxExemptions')
    .withIndex('by_org', (q) => q.eq('organizationId', organizationId))
    .order('desc')
    .take(100);
  return records.filter((r) => r.status === 'verified' && r.validFrom <= at && r.validUntil > at);
}

/** Where the certificate review stands, separately from the trade decision. */
export async function taxSummary(ctx: Ctx, app: Doc<'holmTradeApplications'>) {
  const records = await currentExemptions(ctx, app.userId);
  const review = app.taxReview;
  let status:
    | 'not_requested'
    | 'certificate_needed'
    | 'in_review'
    | 'needs_info'
    | 'declined'
    | 'verified'
    | 'expired';
  if (app.certificateId && !review) status = 'in_review';
  else if (review && review.decision !== 'verified') status = review.decision;
  else if (records.length) status = 'verified';
  else if (review) status = 'expired'; // the reviewed certificate lapsed or was withdrawn
  else status = app.taxRequested ? 'certificate_needed' : 'not_requested';
  return {
    status,
    states: [...new Set(records.flatMap((r) => r.states))].sort(),
    note: review && review.decision !== 'verified' ? review.reason : null,
  };
}

/** Retire only the exemption issued for this particular certificate. */
export async function retireExemption(ctx: MutationCtx, app: Doc<'holmTradeApplications'>, actor: string) {
  const id = app.taxReview?.exemptionId;
  if (!id || (await ctx.db.get(id))?.status !== 'verified') return;
  await ctx.db.patch(id, { status: 'revoked' });
  await audit(ctx, { actor, entityTable: 'dlvTaxExemptions', entityId: id,
    action: 'delivery.tax_exemption.revoke', reason: 'Certificate superseded on application ' + app._id });
}

/** Records a reviewed certificate for the buyer's business, in the table checkout reads. */
export async function recordExemption(
  ctx: MutationCtx,
  app: Doc<'holmTradeApplications'>,
  a: { states: string[]; evidence: string; validFrom: number; validUntil: number }
) {
  const actor = await requireDeliveryRole(ctx, 'finance');
  let member = await membership(ctx, app.userId, 'trade');
  if ((!member || (member.state === 'approved' && !member.organizationId)) &&
      app.status === 'approved' && await approvedTradeBuyer(ctx, app.userId)) {
    // Restore a missing legacy identity only. Never override a suspended program membership.
    await syncTrade(ctx, app.userId, 'approved', app.businessName);
    member = await membership(ctx, app.userId, 'trade');
  }
  const org = member?.organizationId ? await ctx.db.get(member.organizationId) : null;
  if (app.status !== 'approved' || member?.state !== 'approved' || org?.verification !== 'verified')
    throw new CommerceError(
      'INVALID_INPUT',
      undefined,
      'Approve the trade account before recording its certificate.'
    );
  if (
    !a.states.length ||
    a.states.some((s) => !US_STATES.has(s)) ||
    !Number.isSafeInteger(a.validUntil) ||
    a.validUntil <= a.validFrom
  )
    throw new CommerceError(
      'INVALID_INPUT',
      undefined,
      'Add the two-letter states the certificate covers and a future expiry date.'
    );
  const id = await ctx.db.insert('dlvTaxExemptions', {
    ...a,
    organizationId: org._id,
    status: 'verified',
    verifiedBy: actor.email,
    createdAt: a.validFrom,
  });
  await audit(ctx, {
    actor: actor.email,
    action: 'delivery.tax_exemption.verify',
    entityTable: 'dlvTaxExemptions',
    entityId: id,
    reason: a.evidence,
  });
  return id;
}

/** Accept only a stored PDF or photo within the size the form allows. */
export async function checkTradeUpload(ctx: MutationCtx, id: Id<'_storage'>) {
  const file = await ctx.db.system.get(id);
  const typeOk = !file?.contentType || /^(application\/pdf|image\/)/.test(file.contentType);
  if (!file || file.size > MAX_TRADE_UPLOAD_BYTES || !typeOk)
    throw new CommerceError(
      'INVALID_INPUT',
      undefined,
      'Upload a PDF or photo no larger than 10 MB.'
    );
}
