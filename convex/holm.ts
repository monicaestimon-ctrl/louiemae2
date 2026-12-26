import { catalogItem, pricedListing, pricingParts, costCents, variantFreight } from './holmCatalogRead';
import { resolveLines } from './dlvEngine';
import { assertLineMap, assertLineMechanism } from './catPolicies';
import { ashcroftAvailable } from './ashcroftInventory';
import { v } from 'convex/values';
import { paginationOptsValidator } from 'convex/server';
import { syncTrade } from './prgCore';
import { maybeConfig } from './sysConfig';
import { applyProjectTier } from '../lib/projectDiscount';
import type { ProjectDiscountPolicy, TradeDiscountSchedule } from '../lib/config';
import { CommerceError } from '../lib/errors';
import { query } from './_generated/server';
import { mutation } from './functions';
import type { MutationCtx, QueryCtx } from './_generated/server';
import type { Id } from './_generated/dataModel';
import { internal } from './_generated/api';
import { requireCjAdminIdentity } from './cjAdminAccess';
import { address } from './commerceTables';
import { clientShow, holmBusinessType, holmBuyingFor, taxDecision, tradeDecision } from './holmTables';
import { checkTradeUpload, currentExemptions, latestApplication, recordExemption, taxSummary } from './holmApplications';
import { resolveHouseRepForUser } from './holmEmailTracking';
import { audit } from './sysCore';
import { BUYING_FOR, TRADE_BUSINESS_TYPES, tradeApplicationErrors, tradeReturnRoute } from '../lib/tradeApplication';
import { assetIndex, publicAssets } from './holmAssets';
import { catalogPageOptions } from '../lib/catalogPagination';
import { holmIdentityState } from './holmIdentityMaintenance';
import { holmLegacyId } from '../lib/holmProductIdentity';
import { checkQuantity, totalLines } from '../lib/commerce';
import { reserveCredit } from './holmCredit';
import { deliveryCents } from '../lib/holmDelivery';
import {
  HOLM_RULES,
  clientSellCents,
} from '../lib/holmPricing';

type Ctx = QueryCtx | MutationCtx;

// ---------- who is viewing ----------
import { viewer, isVerified, isAdmin, isPartner, requireUser } from './holmAccess';
import { HOLM_RATES, MARGIN_GUARD_BPS, productTypeFor, type ProductType } from '../lib/holmPartners';
import { markReferralVerified, recordReferral } from './holmPartners';

export const me = query({
  args: {},
  handler: async (ctx) => {
    const me = await viewer(ctx);
    if (!me) return { signedIn: false as const };
    const admin = await isAdmin(ctx);
    return {
      signedIn: true as const,
      email: me.email,
      displayName: me.profile?.displayName || me.email.split('@')[0],
      businessName: me.profile?.businessName || null,
      // Withdrawn approval is stored as rejected plus a date, so every approval check already denies it.
      tradeStatus:
        me.profile?.tradeStatus === 'rejected' && me.profile.tradeRevokedAt
          ? ('revoked' as const)
          : me.profile?.tradeStatus || ('none' as const),
      verified: isVerified(me.profile),
      // A reviewed certificate is in force. It covers named states only, so checkout decides per destination.
      taxExemptApproved: isVerified(me.profile) && (await currentExemptions(ctx, me.userId)).length > 0,
      partner: isPartner(me.profile),
      partnerTier: isPartner(me.profile) ? me.profile?.partnerTier ?? ('base' as const) : null,
      // the partner's own code, so share buttons can add it to the links they copy
      refCode: isPartner(me.profile) ? me.profile?.refCode ?? null : null,
      admin,
    };
  },
});

/** Which sign-in methods the trade site can offer. */
export const signInOptions = query({
  args: {},
  handler: async () => ({ google: !!(process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET) }),
});

/** Create the House profile on first sign-in. */
export const ensureProfile = mutation({
  args: { ref: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const me = await requireUser(ctx);
    if (me.profile) return me.profile._id;
    const now = Date.now();
    await recordReferral(ctx, me.userId, a.ref);
    return ctx.db.insert('holmProfiles', {
      userId: me.userId,
      displayName: me.email.split('@')[0] || 'Member',
      tradeStatus: 'none',
      createdAt: now,
      updatedAt: now,
    });
  },
});

// ---------- pricing ----------
/**
 * Landed cost of one unit for each House project line, keyed productId:variantId, worked out
 * the way the catalog prices it. It reads the product's supplier data directly, so a piece that
 * has since been unpublished or gone out of stock still has its cost. Null when unknown.
 */
export async function houseUnitCosts(
  ctx: Ctx,
  lines: { productId: Id<'commerceProducts'>; variantId: string }[],
  channel: 'house' | 'retail' = 'house',
  /** The moment of payment: exclusions apply to orders paid while they were in place. */
  at = Date.now()
) {
  const costs = new Map<string, number | null>();
  const types = new Map<string, ProductType>();
  const excluded = new Set<string>();
  const inForce = (e: { at: number; removedAt?: number }) => e.at <= at && (e.removedAt === undefined || e.removedAt > at);
  // Category exclusions are a short list; product exclusions are looked up by product below.
  const categories = (await ctx.db.query('holmCommissionExclusions').withIndex('by_kind_value', (q) => q.eq('kind', 'category')).collect()).filter(inForce);
  for (const productId of new Set(lines.map((l) => l.productId))) {
    const product = await ctx.db.get(productId);
    const listing = await ctx.db
      .query('commerceListings')
      .withIndex('by_product_channel', (q) => q.eq('productId', productId).eq('channel', channel))
      .unique();
    if (!product || !listing) continue;
    types.set(productId, productTypeFor(product.provider, listing.snapshot.category));
    const category = (listing.snapshot.category || '').toLowerCase();
    const byProduct = await ctx.db
      .query('holmCommissionExclusions')
      .withIndex('by_kind_value', (q) => q.eq('kind', 'product').eq('value', productId))
      .collect();
    if (byProduct.some(inForce) || categories.some((e) => !!e.value && category.includes(e.value.toLowerCase()))) excluded.add(productId);
    const { linked, rate } = await pricingParts(ctx, product, listing);
    for (const route of listing.fulfillment ?? []) {
      const cost = costCents(product, route, linked, variantFreight(route, rate).cents);
      costs.set(`${productId}:${route.id}`, cost > 0 ? cost : null);
    }
  }
  return Object.assign(costs, { types, excluded });
}

// ---------- catalog ----------
/** Bounded source pages retain their cursor even when current eligibility removes all candidates. */
export const catalogPage = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, a) => {
    if (!Number.isInteger(a.paginationOpts.numItems) || a.paginationOpts.numItems < 1 || a.paginationOpts.numItems > 50)
      throw new CommerceError('INVALID_INPUT');
    const me = await viewer(ctx);
    const trade = !!me && isVerified(me.profile);
    const page = await ctx.db.query('commerceListings')
      .withIndex('by_channel_published', q => q.eq('channel', 'house').eq('published', true))
      .paginate(catalogPageOptions(a.paginationOpts, 24, 1_000_000));
    const now = Date.now();
    const items = [];
    for (const listing of page.page) {
      const item = await catalogItem(ctx, listing, trade, now);
      if (item) items.push(item);
    }
    return { ...page, page: items };
  },
});

/** Resolve explicit saved identities independently of the loaded page, without exposing private prices. */
export const catalogLegacyItems = query({
  args: { legacyIds: v.array(v.number()) },
  handler: async (ctx, args) => {
    if (args.legacyIds.length > 24 || args.legacyIds.some(id => !Number.isSafeInteger(id) || id < 1)) throw new CommerceError('INVALID_INPUT');
    const state = await holmIdentityState(ctx);
    if (!state?.enabled || state.phase !== 'verified') return { ready: false, items: [] };
    const me = await viewer(ctx);
    const trade = !!me && isVerified(me.profile);
    const items = [];
    const now = Date.now();
    for (const legacyId of new Set(args.legacyIds)) {
      const matches = await ctx.db.query('holmCatalogIdentities').withIndex('by_legacy', query => query.eq('legacyId', legacyId)).take(2);
      if (matches.length > 1) { items.push({ legacyId, status: 'conflict' as const, item: null }); continue; }
      const match = matches[0];
      const listing = match ? await ctx.db.get(match.listingId) : null;
      const valid = match && listing?.productId === match.productId && holmLegacyId(match.productId) === legacyId;
      const item = valid ? await catalogItem(ctx, listing, trade, now) : null;
      items.push({ legacyId, status: item ? 'resolved' as const : 'unavailable' as const, item });
    }
    return { ready: true, items };
  },
});

/** Resolve explicit saved source identities using the same current eligibility boundary. */
export const catalogItems = query({
  args: { productIds: v.array(v.string()) },
  handler: async (ctx, args) => {
    if (args.productIds.length > 24) throw new CommerceError('INVALID_INPUT');
    const me = await viewer(ctx);
    const trade = !!me && isVerified(me.profile);
    const now = Date.now();
    const results = [];
    for (const productId of new Set(args.productIds)) {
      const normalized = productId.length <= 128 ? ctx.db.normalizeId('commerceProducts', productId) : null;
      const listing = normalized ? await ctx.db.query('commerceListings')
        .withIndex('by_product_channel', q => q.eq('productId', normalized).eq('channel', 'house'))
        .unique() : null;
      const item = listing ? await catalogItem(ctx, listing, trade, now) : null;
      results.push({ productId, item });
    }
    return results;
  },
});

export const catalog = query({
  args: {},
  handler: async (ctx) => {
    const me = await viewer(ctx);
    const trade = !!me && isVerified(me.profile);
    const listings = await ctx.db
      .query('commerceListings')
      .withIndex('by_channel_published', (q) => q.eq('channel', 'house').eq('published', true))
      .take(300);
    const assets = await assetIndex(ctx);
    const out = [];
    for (const listing of listings) {
      const priced = await pricedListing(ctx, listing);
      if (!priced) continue;
      const s = listing.snapshot;
      out.push({
        id: listing.productId,
        name: s.name,
        description: s.description,
        category: s.category,
        images: s.images,
        imageMedia: s.imageMedia,
        facts: s.facts,
        assets: await publicAssets(ctx, assets.get(listing.productId), s.facts),
        inStock: priced.inStock,
        variants: priced.variants.map((x) => ({
          id: x.id,
          name: x.name,
          image: x.image,
          minimum: x.minimum,
          increment: x.increment,
          retail: x.retail,
          // Trade prices only reach verified trade accounts.
          trade: trade ? x.trade : null,
        })),
      });
    }
    return { trade, items: out };
  },
});

/** Margin after landed cost and card processing, in basis points of the price. */
function marginBps(priceCents: number, costCents: number) {
  if (priceCents <= 0) return 0;
  const processing = (priceCents * HOLM_RULES.processingBps) / 10000 + HOLM_RULES.processingCents;
  return Math.round(((priceCents - costCents - processing) / priceCents) * 10000);
}

/** Every House piece with its cost, prices and margins, flagged where pricing needs a look. */
export const adminPricing = query({
  args: {},
  handler: async (ctx) => {
    await requireCjAdminIdentity(ctx);
    const listings = await ctx.db
      .query('commerceListings')
      .withIndex('by_channel_published', (q) => q.eq('channel', 'house').eq('published', true))
      .take(300);
    const deepest = Math.max(...HOLM_RULES.projectTiers.map((t) => t.bps));
    const rows = [];
    for (const listing of listings) {
      const priced = await pricedListing(ctx, listing, true);
      if (!priced) continue;
      for (const x of priced.variants) {
        const listedTrade = Math.round((x.retail * (10000 - HOLM_RULES.tradeDiscountBps)) / 10000);
        const project = Math.min(x.trade, Math.max(x.floor, Math.round((x.trade * (10000 - deepest)) / 10000)));
        const flags: string[] = [];
        if (!x.offerAvailable) flags.push('Availability review required: not a current offer');
        if (x.trade <= 0) flags.push('Cost review required: new offers unavailable');
        if (x.cost > 0 && x.trade > listedTrade) flags.push(`Floor holds trade at ${Math.round((1 - x.trade / x.retail) * 100)}% off`);
        if (priced.product.provider === 'ashcroft' && !x.freightKnown) flags.push('Freight allowance estimated');
        if (x.cost > 0 && marginBps(project, x.cost) < HOLM_RULES.minMarginBps - 5) flags.push('Below margin floor');
        // Retail margin left after the top (Elite) commission rate, held to 40% of profit.
        const type = productTypeFor(priced.product.provider, listing.snapshot.category);
        const profit = x.cost > 0 ? (x.retail * marginBps(x.retail, x.cost)) / 10000 : 0;
        // never below zero: a line with no profit earns no commission (as in lineCommissions)
        const elite = x.cost > 0 ? Math.max(0, Math.min((x.retail * HOLM_RATES.elite[type]) / 10000, (profit * MARGIN_GUARD_BPS) / 10000)) : 0;
        const afterEliteBps = x.cost > 0 ? Math.round(((profit - elite) / x.retail) * 10000) : null;
        if (afterEliteBps !== null && afterEliteBps < 2000) flags.push('Under 20% after Elite commission');
        rows.push({
          productId: priced.product._id,
          name: listing.snapshot.name,
          variant: x.name,
          sku: x.sku,
          retailCents: x.retail,
          tradeCents: x.trade,
          projectCents: project,
          costCents: x.cost,
          retailMarginBps: x.cost > 0 ? marginBps(x.retail, x.cost) : null,
          tradeMarginBps: x.cost > 0 && x.trade > 0 ? marginBps(x.trade, x.cost) : null,
          projectMarginBps: x.cost > 0 && project > 0 ? marginBps(project, x.cost) : null,
          afterEliteBps,
          type,
          flags,
        });
      }
    }
    return rows.sort((a, b) => b.flags.length - a.flags.length || (a.tradeMarginBps ?? -1e9) - (b.tradeMarginBps ?? -1e9));
  },
});

// ---------- trade application ----------
export const uploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    await requireUser(ctx);
    return ctx.storage.generateUploadUrl();
  },
});

// Close open trade authorizations when a profile loses approval. Stripe may
// have received payment concurrently, so keep reservations until confirmation.
async function closeTradeSessions(ctx: MutationCtx, userId: Id<'users'>) {
  for (const status of ['created', 'session_open'] as const) {
    const open = await ctx.db.query('ordCheckoutIntents')
      .withIndex('by_trade_buyer', q => q.eq('buyer.userId', userId).eq('channel', 'trade').eq('status', status))
      .collect();
    for (const intent of open) {
      await ctx.db.patch(intent._id, { expiresAt: Date.now() });
      if (intent.stripeSessionId) {
        await ctx.scheduler.runAfter(0, internal.commerceStripe.expireTradeSession, { sessionId: intent.stripeSessionId });
      }
    }
  }
}

async function houseContact(ctx: Ctx, userId: Id<'users'>) {
  const rep = await resolveHouseRepForUser(ctx, userId);
  return `${rep.name} at ${rep.email}`;
}

export const applyTrade = mutation({
  args: {
    businessType: holmBusinessType,
    buyingFor: v.optional(holmBuyingFor),
    businessName: v.string(),
    contactName: v.optional(v.string()),
    city: v.optional(v.string()),
    state: v.string(),
    ein: v.optional(v.string()),
    website: v.optional(v.string()),
    credential: v.string(),
    evidenceFileId: v.optional(v.id('_storage')),
    company: v.optional(v.string()),
    workEmail: v.optional(v.string()),
    expectedSpend: v.optional(v.string()),
    projectTiming: v.optional(v.string()),
    referralSource: v.optional(v.string()),
    returnTo: v.optional(v.string()),
    taxRequested: v.boolean(),
    certificateId: v.optional(v.id('_storage')),
  },
  handler: async (ctx, a) => {
    const me = await requireUser(ctx);
    const previous = await latestApplication(ctx, me.userId);
    if (previous?.status === 'pending') throw new CommerceError('INVALID_INPUT', undefined, 'Your application is already in review.');
    if (previous?.status === 'revoked' || me.profile?.tradeRevokedAt)
      throw new CommerceError('FORBIDDEN', undefined, `Contact ${await houseContact(ctx, me.userId)} about this trade account.`);
    // A document already on file still counts when the buyer resubmits without a new one.
    const evidenceFileId = a.evidenceFileId ?? previous?.evidenceFileId;
    const input = {
      businessType: a.businessType,
      buyingFor: a.buyingFor ?? '',
      businessName: a.businessName.trim(),
      contactName: a.contactName?.trim() ?? '',
      city: a.city?.trim() ?? '',
      state: a.state.trim(),
      ein: a.ein?.trim() ?? '',
      website: a.website?.trim() ?? '',
      credential: a.credential.trim(),
      company: a.company?.trim() ?? '',
      workEmail: a.workEmail?.trim().toLowerCase() ?? '',
      expectedSpend: a.expectedSpend ?? '',
      projectTiming: a.projectTiming ?? '',
      referralSource: a.referralSource?.trim() ?? '',
    };
    const problem = Object.values(tradeApplicationErrors(input, !!evidenceFileId))[0];
    if (problem) throw new CommerceError('INVALID_INPUT', undefined, problem);
    if (a.evidenceFileId) await checkTradeUpload(ctx, a.evidenceFileId);
    if (a.certificateId) await checkTradeUpload(ctx, a.certificateId);
    // Keep a certificate already on file, with its review, unless this submission replaces it.
    const kept = a.taxRequested && !a.certificateId ? previous : null;
    const now = Date.now();
    const name = input.businessName;
    // Every submission is a new row, so earlier answers and decisions stay as they were.
    const id = await ctx.db.insert('holmTradeApplications', {
      userId: me.userId,
      email: me.email,
      businessType: a.businessType,
      buyingFor: a.buyingFor,
      businessName: name,
      contactName: input.contactName,
      city: input.city,
      state: input.state,
      einLast4: input.ein ? input.ein.slice(-4) : undefined,
      website: input.website,
      credential: input.credential,
      evidenceFileId,
      company: input.company || undefined,
      workEmail: input.workEmail || undefined,
      expectedSpend: input.expectedSpend || undefined,
      projectTiming: input.projectTiming || undefined,
      referralSource: input.referralSource || undefined,
      returnTo: tradeReturnRoute(a.returnTo) ?? previous?.returnTo,
      taxRequested: a.taxRequested,
      certificateId: a.taxRequested ? a.certificateId ?? kept?.certificateId : undefined,
      taxReview: kept?.taxReview,
      status: 'pending',
      submittedAt: now,
    });
    const profile = { businessName: name, businessType: a.businessType, tradeStatus: 'pending' as const, updatedAt: now };
    if (me.profile) await ctx.db.patch(me.profile._id, profile);
    else
      await ctx.db.insert('holmProfiles', {
        userId: me.userId,
        displayName: name,
        createdAt: now,
        ...profile,
      });
    if (isVerified(me.profile)) await closeTradeSessions(ctx, me.userId);
    await syncTrade(ctx, me.userId, 'pending', name);
    // Evidence, certificates and tax identifiers stay on the staff page, never in email.
    await ctx.scheduler.runAfter(0, internal.holmEmail.send, {
      key: `trade-application:${id}`,
      to: 'owner',
      subject: `House of Louie Mae — trade application from ${name}`,
      text: `${name} ${previous ? 'resubmitted an application' : 'applied'} for a trade account.\n\nContact: ${input.contactName}\nBusiness type: ${TRADE_BUSINESS_TYPES[a.businessType].l}\nBuying for: ${a.buyingFor ? BUYING_FOR[a.buyingFor] : ''}\nLocation: ${input.city}, ${input.state}\nTax certificate review requested: ${a.taxRequested ? 'yes' : 'no'}\n\nReview the evidence at https://louiemae.com/trade#admin`,
      replyTo: me.emailVerified ? me.email : undefined,
    });
    return id;
  },
});

/** Add or replace a tax certificate without reopening the trade decision. */
export const submitTaxCertificate = mutation({
  args: { certificateId: v.id('_storage') },
  handler: async (ctx, a) => {
    const me = await requireUser(ctx);
    const app = await latestApplication(ctx, me.userId);
    if (!app || app.status === 'rejected' || app.status === 'revoked')
      throw new CommerceError('FORBIDDEN', undefined, `Contact ${await houseContact(ctx, me.userId)} about this certificate.`);
    await checkTradeUpload(ctx, a.certificateId);
    await ctx.db.patch(app._id, { certificateId: a.certificateId, taxRequested: true, taxReview: undefined });
    // The replaced file and its review stay in the audit trail.
    await audit(ctx, {
      actor: me.email,
      action: 'trade.tax_certificate.submit',
      entityTable: 'holmTradeApplications',
      entityId: app._id,
      before: { certificateId: app.certificateId ?? null, taxReview: app.taxReview ?? null },
      after: { certificateId: a.certificateId },
    });
    await ctx.scheduler.runAfter(0, internal.holmEmail.send, {
      key: `trade-application:certificate:${app._id}:${a.certificateId}`,
      to: 'owner',
      subject: `House of Louie Mae — tax certificate from ${app.businessName}`,
      text: `${app.businessName} added a tax certificate for review.\n\nReview it at https://louiemae.com/trade#admin`,
      replyTo: me.emailVerified ? me.email : undefined,
    });
  },
});

export const myApplication = query({
  args: {},
  handler: async (ctx) => {
    const me = await viewer(ctx);
    if (!me) return null;
    const a = await latestApplication(ctx, me.userId);
    if (!a) return null;
    return {
      status: a.status,
      businessName: a.businessName,
      // An approval reason is an internal record of what was checked.
      reviewNote: a.status === 'approved' ? null : a.reviewNote ?? null,
      submittedAt: a.submittedAt,
      returnTo: a.returnTo ?? null,
      tax: await taxSummary(ctx, a),
      // The buyer's own answers, to update and resubmit. Tax identifiers and files are not returned.
      details: {
        businessType: a.businessType,
        buyingFor: a.buyingFor ?? null,
        contactName: a.contactName ?? '',
        city: a.city ?? '',
        state: a.state,
        website: a.website,
        credential: a.credential,
        company: a.company ?? '',
        workEmail: a.workEmail ?? '',
        expectedSpend: a.expectedSpend ?? '',
        projectTiming: a.projectTiming ?? '',
        referralSource: a.referralSource ?? '',
        taxRequested: a.taxRequested,
        hasEvidenceFile: !!a.evidenceFileId,
        hasCertificate: !!a.certificateId,
      },
    };
  },
});

export const adminApplications = query({
  args: { status: v.optional(v.union(v.literal('pending'), tradeDecision, v.literal('tax_review'))) },
  handler: async (ctx, a) => {
    await requireCjAdminIdentity(ctx);
    const view = a.status ?? 'pending';
    const read = (status: Exclude<typeof view, 'tax_review'>, limit: number) =>
      ctx.db.query('holmTradeApplications').withIndex('by_status', (q) => q.eq('status', status)).order('desc').take(limit);
    // Certificates accepted by the old approval shortcut have no recorded review, so they appear here too.
    const rows =
      view === 'tax_review'
        ? (await read('approved', 500)).filter((r) => r.certificateId && !r.taxReview).slice(0, 100)
        : await read(view, 100);
    return Promise.all(
      rows.map(async (r) => ({
        ...r,
        // An older application is history: only the newest one can be decided.
        superseded: (await latestApplication(ctx, r.userId))?._id !== r._id,
        emailVerified: typeof (await ctx.db.get(r.userId))?.emailVerificationTime === 'number',
        evidenceUrl: r.evidenceFileId ? await ctx.storage.getUrl(r.evidenceFileId) : null,
        certificateUrl: r.certificateId ? await ctx.storage.getUrl(r.certificateId) : null,
        tax: await taxSummary(ctx, r),
      }))
    );
  },
});

/** Applicants by industry and purpose, counting each account's newest application once. */
export const adminApplicationSummary = query({
  args: {},
  handler: async (ctx) => {
    await requireCjAdminIdentity(ctx);
    const rows = await ctx.db.query('holmTradeApplications').order('desc').take(1000);
    const seen = new Set<string>();
    const byType: Record<string, { total: number; approved: number }> = {};
    const byPurpose: Record<string, number> = {};
    for (const r of rows) {
      if (seen.has(r.userId)) continue;
      seen.add(r.userId);
      const type = (byType[r.businessType] ??= { total: 0, approved: 0 });
      type.total++;
      if (r.status === 'approved') type.approved++;
      const purpose = r.buyingFor ?? 'unrecorded';
      byPurpose[purpose] = (byPurpose[purpose] ?? 0) + 1;
    }
    return { accounts: seen.size, byType, byPurpose, partial: rows.length === 1000 };
  },
});

const DECIDE_FROM: Record<'approved' | 'needs_info' | 'rejected' | 'revoked', string[]> = {
  approved: ['pending', 'needs_info', 'rejected', 'revoked'],
  needs_info: ['pending', 'needs_info'],
  rejected: ['pending', 'needs_info'],
  revoked: ['approved'],
};

export const reviewApplication = mutation({
  args: { id: v.id('holmTradeApplications'), decision: tradeDecision, note: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const admin = await requireCjAdminIdentity(ctx);
    const app = await ctx.db.get(a.id);
    if (!app) throw new Error('Application not found.');
    const now = Date.now();
    const reason = a.note?.trim().slice(0, 1000);
    if (!reason) throw new CommerceError('INVALID_INPUT', undefined, 'Add a reason for this decision.');
    // The newest application controls access, so an older one can't grant or undo it.
    if ((await latestApplication(ctx, app.userId))?._id !== app._id)
      throw new CommerceError('INVALID_INPUT', undefined, 'This business has a newer application. Review that one.');
    if (!DECIDE_FROM[a.decision].includes(app.status))
      throw new CommerceError('INVALID_INPUT', undefined, 'This application was already decided. Refresh to see its current status.');
    // Carry over a decision recorded before this history existed.
    const earlier =
      app.decisions ??
      (app.decidedAt && app.status !== 'pending'
        ? [{ decision: app.status, reviewerEmail: app.reviewerEmail ?? '', reason: app.reviewNote ?? '', at: app.decidedAt }]
        : []);
    await ctx.db.patch(a.id, {
      status: a.decision,
      reviewerEmail: admin.email,
      reviewNote: reason,
      decidedAt: now,
      decisions: [...earlier, { decision: a.decision, reviewerEmail: admin.email, reason, at: now }],
    });
    await audit(ctx, {
      actor: admin.email,
      action: `trade.application.${a.decision}`,
      entityTable: 'holmTradeApplications',
      entityId: app._id,
      before: { status: app.status },
      after: { status: a.decision },
      reason,
    });
    const profile = await ctx.db
      .query('holmProfiles')
      .withIndex('by_user', (q) => q.eq('userId', app.userId))
      .unique();
    const tradeStatus = a.decision === 'revoked' ? ('rejected' as const) : a.decision;
    // Tax status is never set here: certificates have their own review below.
    if (profile) await ctx.db.patch(profile._id, { tradeStatus, tradeRevokedAt: a.decision === 'revoked' ? now : undefined, updatedAt: now });
    if (isVerified(profile) && a.decision !== 'approved') await closeTradeSessions(ctx, app.userId);
    if (a.decision === 'approved') await markReferralVerified(ctx, app.userId);
    await syncTrade(ctx, app.userId, tradeStatus, app.businessName);
    const site = 'https://louiemae.com/trade';
    const tax = (await taxSummary(ctx, app)).status;
    const taxLine =
      tax === 'verified'
        ? ''
        : tax === 'not_requested'
          ? `\n\nApplicable sales tax is charged at checkout. If you have a resale or exemption certificate, add it for review: ${site}#trade`
          : `\n\nYour tax certificate review is still open. Until it is complete, applicable sales tax is charged normally. This does not affect your trade approval. Check its status: ${site}#trade`;
    const rep = await resolveHouseRepForUser(ctx, app.userId);
    const contact = `${rep.name}, your trade contact: ${rep.email}`;
    const copy = {
      approved: `Welcome to House of Louie Mae. Your trade account for ${app.businessName} is approved, and trade pricing is available on eligible pieces.\n\nSign in: ${site}#welcome${app.returnTo ? `\nReturn to where you left off: ${site}#${app.returnTo}` : ''}\nYour digital trade pass and saved projects: ${site}#hub\nPieces and specifications: ${site}#discover\nSourcing requests: ${site}#sourcing${taxLine}\n\n${contact}`,
      rejected: `We weren't able to approve the trade account for ${app.businessName}.\n\n${reason}\n\nReply to this email if anything has changed.\n\n${contact}`,
      needs_info: `We need a little more to approve the trade account for ${app.businessName}.\n\n${reason}\n\nUpdate your application: ${site}#trade\n\n${contact}`,
      revoked: `Trade access for ${app.businessName} has been withdrawn.\n\n${reason}\n\nYour past receipts stay in your account.\n\n${contact}`,
    }[a.decision];
    await ctx.scheduler.runAfter(0, internal.holmEmail.send, {
      key: `trade-decision:${a.id}:${a.decision}:${now}`,
      to: app.email,
      subject:
        a.decision === 'approved'
          ? 'Welcome to House of Louie Mae: your trade account is approved'
          : a.decision === 'revoked'
            ? 'Your House of Louie Mae trade access'
            : 'Your House of Louie Mae trade application',
      text: copy,
      replyTo: rep.email,
    });
  },
});

/** Certificate review, separate from trade approval. Verifying records the scope checkout enforces. */
export const reviewTaxCertificate = mutation({
  args: {
    id: v.id('holmTradeApplications'),
    certificateId: v.id('_storage'), // the file the reviewer opened
    decision: taxDecision,
    reason: v.string(),
    states: v.optional(v.array(v.string())),
    validUntil: v.optional(v.number()),
  },
  handler: async (ctx, a) => {
    const admin = await requireCjAdminIdentity(ctx);
    const app = await ctx.db.get(a.id);
    const reason = a.reason.trim().slice(0, 1000);
    if (!reason) throw new CommerceError('INVALID_INPUT', undefined, 'Add a reason for this decision.');
    if (!app || app.certificateId !== a.certificateId || (await latestApplication(ctx, app.userId))?._id !== app._id)
      throw new CommerceError('INVALID_INPUT', undefined, 'This certificate was replaced. Refresh and review the current one.');
    if (app.taxReview) throw new CommerceError('INVALID_INPUT', undefined, 'This certificate was already reviewed.');
    const now = Date.now();
    const states = [...new Set((a.states ?? []).map((s) => s.trim().toUpperCase()).filter(Boolean))];
    let exemptionId: Id<'dlvTaxExemptions'> | undefined;
    if (a.decision === 'verified') {
      exemptionId = await recordExemption(ctx, app, {
        states,
        evidence: `Certificate ${a.certificateId} on application ${app._id}: ${reason}`,
        validFrom: now,
        validUntil: a.validUntil ?? 0,
      });
    }
    await ctx.db.patch(app._id, { taxReview: { decision: a.decision, reviewerEmail: admin.email, reason, at: now, exemptionId } });
    await audit(ctx, {
      actor: admin.email,
      action: `trade.tax_certificate.${a.decision}`,
      entityTable: 'holmTradeApplications',
      entityId: app._id,
      after: { certificateId: a.certificateId, exemptionId: exemptionId ?? null },
      reason,
    });
    const rep = await resolveHouseRepForUser(ctx, app.userId);
    const outcome = {
      verified: `Your tax certificate for ${app.businessName} was reviewed and recorded for ${states.join(', ')}. Checkout applies it to eligible trade orders delivered there while it is valid.`,
      declined: `We couldn't accept the tax certificate for ${app.businessName}. Applicable sales tax is charged normally. Your trade account is not affected.\n\n${reason}`,
      needs_info: `We need a little more to review the tax certificate for ${app.businessName}. Until then, applicable sales tax is charged normally.\n\n${reason}\n\nAdd an updated certificate: https://louiemae.com/trade#trade`,
    }[a.decision];
    await ctx.scheduler.runAfter(0, internal.holmEmail.send, {
      key: `trade-decision:tax:${a.id}:${a.certificateId}`,
      to: app.email,
      subject: 'Your House of Louie Mae tax certificate',
      text: `${outcome}\n\n${rep.name}, your trade contact: ${rep.email}`,
      replyTo: rep.email,
    });
  },
});

// ---------- quote requests (into the shared commerce pipeline) ----------
const quoteItem = v.object({
  productId: v.id('commerceProducts'),
  variantId: v.string(),
  quantity: v.number(),
  zone: v.string(),
});

async function priceSelection(
  ctx: MutationCtx,
  items: { productId: Id<'commerceProducts'>; variantId: string; quantity: number; zone: string }[],
) {
  if (!items.length || items.length > 50) throw new Error('Add 1–50 pieces to the project.');
  const seen = new Set<string>();
  const rows = [];
  for (const s of items) {
    const key = `${s.productId}:${s.variantId}`;
    if (seen.has(key)) throw new Error('Combine duplicate pieces into one line.');
    seen.add(key);
    const listing = await ctx.db
      .query('commerceListings')
      .withIndex('by_product_channel', (q) => q.eq('productId', s.productId).eq('channel', 'house'))
      .unique();
    if (listing?.pricingMode === 'approved_v2') throw new Error('Use the current project delivery and checkout flow for this approved offer.');
    const priced = listing ? await pricedListing(ctx, listing) : null;
    const variant = priced?.variants.find((x) => x.id === s.variantId);
    const route = listing?.fulfillment?.find((x) => x.id === s.variantId);
    if (!priced || !variant || !route) throw new Error('A piece is no longer available. Refresh the tray.');
    checkQuantity(s.quantity, variant);
    if (priced.product.provider === 'ashcroft' && !(await ashcroftAvailable(ctx, route.sku, listing!.snapshot.description, s.quantity)))
      throw new Error('Supplier inventory cannot cover this quantity. Refresh the tray.');
    rows.push({ s, priced, variant, route });
  }
  // A volume reduction requires explicit supplier permission and an active policy.
  const policy = await maybeConfig<ProjectDiscountPolicy>(ctx, 'projectDiscountPolicy', 'project-discount');
  const schedule = await maybeConfig<TradeDiscountSchedule>(ctx, 'tradeDiscountSchedule', 'trade-discount');
  const pp = policy?.value.basis === 'eligible_trade_merchandise' && schedule
    ? applyProjectTier(rows.map((x, i) => ({
        key: String(i), tradeUnitMinor: x.variant.trade, quantity: x.s.quantity,
        floorUnitMinor: x.variant.floor, mapUnitMinor: null,
        stackable: x.priced.product.provider !== 'zuo' && schedule.value.suppliers[x.priced.product.provider]?.projectStacking === true,
      })), policy.value)
    : null;
  const lines = rows.map((r, i) => ({
    productId: r.priced.product._id,
    variantId: r.variant.id,
    name: r.priced.listing.snapshot.name,
    variantName: r.variant.name,
    quantity: r.s.quantity,
    unitPrice: pp?.lines[i].unitMinor ?? r.variant.trade,
    provider: r.priced.product.provider,
    sku: r.route.sku,
    ...(r.priced.product.cjProductId ? { cjProductId: r.priced.product.cjProductId } : {}),
    ...(r.route.cjVariantId ? { cjVariantId: r.route.cjVariantId } : {}),
    ...(r.route.cjSku ? { cjSku: r.route.cjSku } : {}),
  }));
  const retailSubtotal = rows.reduce((t, r) => t + r.variant.retail * r.s.quantity, 0);
  return {
    lines,
    zones: rows.map((r) => r.s.zone),
    retailSubtotal,
    subtotal: lines.reduce((t, l) => t + l.unitPrice * l.quantity, 0),
    projectDiscount: pp?.discountMinor ?? 0,
    tierBps: pp?.tierBps ?? 0,
  };
}

export const requestQuote = mutation({
  args: {
    token: v.string(),
    projectName: v.string(),
    name: v.string(),
    email: v.string(),
    phone: v.string(),
    business: v.string(),
    address,
    timing: v.union(v.literal('asap'), v.literal('date'), v.literal('split')),
    date: v.string(),
    receiving: v.union(v.literal('white'), v.literal('threshold'), v.literal('dock')),
    notes: v.string(),
    website: v.string(),
    items: v.array(quoteItem),
    refCode: v.optional(v.string()),
    visitorId: v.optional(v.string()),
    useCredit: v.optional(v.boolean()),
  },
  handler: async (ctx, a) => {
    const me = await viewer(ctx);
    const email = (me?.email || a.email).trim().toLowerCase();
    if (
      a.website ||
      !/^[\w-]{20,80}$/.test(a.token) ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      email.length > 254 ||
      !a.name.trim() ||
      a.name.length > 150 ||
      a.notes.length > 3000 ||
      a.phone.length > 60 ||
      a.business.length > 200 ||
      a.projectName.length > 120 ||
      a.date.length > 40 ||
      JSON.stringify(a.address).length > 2000
    )
      throw new CommerceError('INVALID_INPUT', undefined, 'Check your contact and delivery details.');
    if (!a.address.line1.trim() || !a.address.city.trim() || !a.address.postalCode.trim())
      throw new CommerceError('INVALID_INPUT', undefined, 'Add the delivery address.');
    // A retry may return the original reference only to the same approved buyer.
    if (me && isVerified(me.profile)) {
      const old = await ctx.db
        .query('commerceProjects')
        .withIndex('by_token', (q) => q.eq('token', a.token))
        .unique();
      if (old) {
        if (old.email !== email || old.channel !== 'house' || old.tradeBuyerId !== me.userId) throw new Error('Refresh the page and try again.');
        return { id: old._id, reference: String(old._id).slice(-8).toUpperCase() };
      }
    }
    const recent = await ctx.db
      .query('commerceProjects')
      .withIndex('by_email', (q) => q.eq('email', email))
      .order('desc')
      .take(3);
    if (recent.length === 3 && recent[2].createdAt > Date.now() - 3600000)
      throw new CommerceError('RATE_LIMITED', undefined, 'You have sent several requests. Please wait an hour before sending another.');
    if (!me || !isVerified(me.profile)) throw new CommerceError('TRADE_APPROVAL_REQUIRED');
    const priced = await priceSelection(ctx, a.items);
    const delivery = deliveryCents(priced.subtotal);
    totalLines(priced.lines, delivery, 0);
    const timing = { asap: 'As soon as ready', date: `Scheduled${a.date ? ` for ${a.date}` : ''}`, split: 'Ship as available' }[a.timing];
    const receiving = { white: 'White glove', threshold: 'Threshold', dock: 'Commercial dock' }[a.receiving];
    const areas = [...new Set(priced.zones)].map((z) => `${z}: ${priced.lines.filter((_, i) => priced.zones[i] === z).map((l) => `${l.quantity} × ${l.name}`).join(', ')}`);
    const notes = [
      `Project: ${a.projectName || 'Untitled'}`,
      `Pricing: verified trade${priced.tierBps ? ` with ${priced.tierBps / 100}% project pricing` : ''}`,
      `Delivery: ${timing} · ${receiving} · flat $${(delivery / 100).toFixed(2)}`,
      ...areas,
      a.notes.trim() ? `Notes: ${a.notes.trim()}` : '',
    ]
      .filter(Boolean)
      .join('\n')
      .slice(0, 3000);
    const now = Date.now();
    const id = await ctx.db.insert('commerceProjects', {
      token: a.token,
      channel: 'house',
      tradeBuyerId: me.userId,
      name: a.name.trim(),
      email,
      phone: a.phone,
      business: a.business,
      address: a.address,
      notes,
      requested: priced.lines,
      lines: priced.lines,
      delivery,
      tax: 0,
      revision: 1,
      status: 'requested',
      customerEmailStatus: 'queued',
      ownerEmailStatus: 'queued',
      createdAt: now,
      updatedAt: now,
    });
    // Store credit comes off the merchandise and shows as its own line on the invoice.
    if (me && a.useCredit) {
      const creditCents = await reserveCredit(ctx, me.userId, priced.subtotal, `project:${id}`);
      if (creditCents > 0) await ctx.db.patch(id, { creditCents });
    }
    await ctx.db.insert('holmQuoteRequests', {
      userId: me.userId,
      commerceProjectId: id,
      projectName: a.projectName || 'Untitled',
      priceMode: 'trade',
      retailSubtotal: priced.retailSubtotal,
      subtotal: priced.subtotal,
      projectDiscount: priced.projectDiscount,
      tierBps: priced.tierBps,
      deliveryCents: delivery,
      createdAt: now,
    });
    for (const audience of ['owner', 'customer'] as const)
      await ctx.scheduler.runAfter(0, internal.commerceEmail.deliver, { id, audience, attempt: 0 });
    return { id, reference: String(id).slice(-8).toUpperCase() };
  },
});

export const myQuoteRequests = query({
  args: {},
  handler: async (ctx) => {
    const me = await viewer(ctx);
    if (!me) return [];
    const rows = await ctx.db
      .query('holmQuoteRequests')
      .withIndex('by_user', (q) => q.eq('userId', me.userId))
      .order('desc')
      .take(50);
    return Promise.all(
      rows.map(async (r) => {
        const p = await ctx.db.get(r.commerceProjectId);
        return {
          reference: String(r.commerceProjectId).slice(-8).toUpperCase(),
          projectName: r.projectName,
          status: p?.status ?? 'requested',
          subtotal: r.subtotal,
          projectDiscount: r.projectDiscount,
          invoiceUrl: p?.invoiceUrl ?? null,
          createdAt: r.createdAt,
        };
      })
    );
  },
});

// ---------- client quotes ----------
function slug() {
  const abc = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(22));
  return Array.from(bytes, (b) => abc[b % abc.length]).join('');
}

export const createClientQuote = mutation({
  args: {
    show: clientShow,
    markupBps: v.number(),
    studioName: v.optional(v.string()),
    replyEmail: v.string(),
    clientName: v.string(),
    title: v.string(),
    note: v.string(),
    space: v.string(),
    deliveryCents: v.optional(v.number()),
    depositBps: v.optional(v.number()), // ignored: every order is paid in full before delivery
    leadTime: v.string(),
    validDays: v.number(),
    items: v.array(quoteItem),
  },
  handler: async (ctx, a) => {
    const me = await requireUser(ctx);
    if (!isVerified(me.profile))
      throw new Error('Client quotes are available to verified trade accounts.');
    if (!a.clientName.trim() || a.clientName.length > 150) throw new Error('Add who this quote is for.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.replyEmail)) throw new Error('Check the approval email address.');
    if (!Number.isInteger(a.markupBps) || a.markupBps < 0 || a.markupBps > 20000) throw new Error('Choose a markup between 0% and 200%.');
    if (![14, 30, 60].includes(a.validDays)) throw new Error('Choose how long the quote is valid.');
    if (a.deliveryCents !== undefined && (!Number.isSafeInteger(a.deliveryCents) || a.deliveryCents < 0 || a.deliveryCents > 100_000_000))
      throw new Error('Check the delivery amount.');
    if (a.title.length > 150 || a.note.length > 2000 || (a.studioName?.length ?? 0) > 120 || a.leadTime.length > 80)
      throw new Error('Please shorten the quote details.');
    // A client proposal uses the designer's displayed base prices. Volume and
    // delivery adjustments are calculated separately at the buyer's checkout.
    if (!a.items.length || a.items.length > 50) throw new CommerceError('INVALID_INPUT');
    const seen = new Set<string>();
    const lines = [];
    const checkout = [];
    for (const l of a.items) {
      const key = JSON.stringify([l.productId, l.variantId]);
      if (seen.has(key)) throw new CommerceError('INVALID_INPUT');
      seen.add(key);
      const listing = await ctx.db.query('commerceListings')
        .withIndex('by_product_channel', q => q.eq('productId', l.productId).eq('channel', 'house')).unique();
      const item = listing && await catalogItem(ctx, listing, true, Date.now());
      const option = item?.variants.find(v => v.id === l.variantId);
      if (!item?.inStock || !option?.trade || !listing) throw new CommerceError('STOCK_UNAVAILABLE');
      checkQuantity(l.quantity, option);
      if (item.checkoutMode === 'v2') {
        checkout.push({ productId: l.productId, variantId: l.variantId, packs: l.quantity });
      } else {
        const sku = listing.fulfillment?.find(f => f.id === l.variantId)?.sku;
        if ((await ctx.db.get(l.productId))?.provider === 'ashcroft' &&
          !(await ashcroftAvailable(ctx, sku, listing.snapshot.description, l.quantity)))
          throw new CommerceError('STOCK_UNAVAILABLE');
      }
      if (a.show === 'retail' && !option.retail) throw new CommerceError('PRICE_CHANGED',
        'Missing retail offer', 'A retail price is unavailable. Choose markup or pass through your cost.');
      const unitSellCents = clientSellCents(option.retail ?? 0, option.trade, a.show, a.markupBps);
      if (!Number.isSafeInteger(unitSellCents * l.quantity)) throw new CommerceError('INVALID_INPUT');
      lines.push({ productId: l.productId, variantId: l.variantId, name: item.name,
        image: option.image || item.images[0], zone: l.zone.slice(0, 80), quantity: l.quantity, unitSellCents });
    }
    if (checkout.length) {
      const checked = await resolveLines(ctx, checkout, 'trade', Date.now(), true, 50);
      for (const line of checked) {
        await assertLineMechanism(ctx, line.variant._id, 'trade');
        await assertLineMap(ctx, line.variant._id, line.unitPackMinor);
      }
    }
    const now = Date.now();
    const count = await ctx.db.query('holmClientQuotes').withIndex('by_owner', (q) => q.eq('ownerId', me.userId)).collect();
    const s = slug();
    await ctx.db.insert('holmClientQuotes', {
      slug: s,
      number: `Q-${1000 + count.length + 1}`,
      ownerId: me.userId,
      status: 'sent',
      show: a.show,
      markupBps: a.markupBps,
      studioName: a.studioName?.trim() || undefined,
      replyEmail: a.replyEmail.trim().toLowerCase(),
      clientName: a.clientName.trim(),
      title: a.title.trim() || 'Your project',
      note: a.note.trim(),
      space: a.space.slice(0, 40),
      lines,
      deliveryCents: a.deliveryCents,
      depositBps: 10000,
      leadTime: a.leadTime.trim() || '8 to 10 weeks',
      validUntil: now + a.validDays * 86400000,
      createdAt: now,
      updatedAt: now,
    });
    return s;
  },
});

/** What the client sees: sell prices only, never trade cost or the designer's account. */
export const clientQuote = query({
  args: { slug: v.string() },
  handler: async (ctx, { slug: s }) => {
    if (!/^[A-Za-z0-9]{22}$/.test(s)) return null;
    const q = await ctx.db.query('holmClientQuotes').withIndex('by_slug', (x) => x.eq('slug', s)).unique();
    if (!q) return null;
    return {
      number: q.number,
      status: q.status,
      studioName: q.studioName ?? null,
      clientName: q.clientName,
      title: q.title,
      note: q.note,
      space: q.space,
      lines: q.lines.map((l) => ({ productId: l.productId, variantId: l.variantId, name: l.name, image: l.image ?? null, zone: l.zone, quantity: l.quantity, unitSellCents: l.unitSellCents })),
      deliveryCents: q.deliveryCents ?? null,
      depositBps: q.depositBps,
      leadTime: q.leadTime,
      validUntil: q.validUntil,
      createdAt: q.createdAt,
      approval: q.approval ?? null,
      changeRequest: q.changeRequest ? { at: q.changeRequest.at } : null,
    };
  },
});

async function quoteBySlug(ctx: MutationCtx, s: string) {
  if (!/^[A-Za-z0-9]{22}$/.test(s)) throw new Error('This quote link is not complete.');
  const q = await ctx.db.query('holmClientQuotes').withIndex('by_slug', (x) => x.eq('slug', s)).unique();
  if (!q) throw new Error('This quote link is not complete.');
  if (Date.now() > q.validUntil) throw new Error('This quote has expired. Ask your designer for a new link.');
  return q;
}

export const markViewed = mutation({
  args: { slug: v.string() },
  handler: async (ctx, a) => {
    const q = await quoteBySlug(ctx, a.slug).catch(() => null);
    if (q && !q.viewedAt) await ctx.db.patch(q._id, { viewedAt: Date.now(), ...(q.status === 'sent' ? { status: 'viewed' as const } : {}) });
  },
});

export const approveClientQuote = mutation({
  args: { slug: v.string(), name: v.string() },
  handler: async (ctx, a) => {
    const q = await quoteBySlug(ctx, a.slug);
    const name = a.name.trim();
    if (!name || name.length > 150) throw new Error('Type your full name to approve.');
    if (q.approval) return;
    const now = Date.now();
    await ctx.db.patch(q._id, { status: 'approved', approval: { name, at: now }, updatedAt: now });
    const total = q.lines.reduce((t, l) => t + l.unitSellCents * l.quantity, 0) + (q.deliveryCents ?? 0);
    await ctx.scheduler.runAfter(0, internal.holmEmail.send, {
      key: `client-quote-approved:${q._id}`,
      to: q.replyEmail,
      subject: `Approved: ${q.title} (${q.number})`,
      text: `${name} approved quote ${q.number} for ${q.title}.\n\nTotal: $${(total / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}${
        // quotes sent before pay-in-full keep the deposit terms they were sent with
        q.depositBps > 0 && q.depositBps < 10000
          ? `\nDeposit (${q.depositBps / 100}%): $${((total * q.depositBps) / 1_000_000).toLocaleString('en-US', { minimumFractionDigits: 2 })}, balance due before delivery.`
          : '\nPayment in full is due before delivery.'
      }\n\nOpen your House of Louie Mae tray to request the order at trade pricing: https://louiemae.com/trade`,
    });
  },
});

export const requestClientChanges = mutation({
  args: { slug: v.string(), message: v.string() },
  handler: async (ctx, a) => {
    const q = await quoteBySlug(ctx, a.slug);
    if (q.approval) throw new Error('This quote is already approved. Contact your designer for changes.');
    const message = a.message.trim();
    if (!message || message.length > 2000) throw new Error('Tell your designer what to change.');
    const now = Date.now();
    await ctx.db.patch(q._id, { status: 'changes_requested', changeRequest: { message, at: now }, updatedAt: now });
    await ctx.scheduler.runAfter(0, internal.holmEmail.send, {
      key: `client-quote-changes:${q._id}:${now}`,
      to: q.replyEmail,
      subject: `Changes requested: ${q.title} (${q.number})`,
      text: `${q.clientName} asked for changes to quote ${q.number}:\n\n${message}`,
    });
  },
});

export const myClientQuotes = query({
  args: {},
  handler: async (ctx) => {
    const me = await viewer(ctx);
    if (!me) return [];
    const rows = await ctx.db.query('holmClientQuotes').withIndex('by_owner', (q) => q.eq('ownerId', me.userId)).order('desc').take(50);
    return rows.map((q) => ({ slug: q.slug, number: q.number, title: q.title, clientName: q.clientName, status: q.status, approval: q.approval ?? null, updatedAt: q.updatedAt }));
  },
});
