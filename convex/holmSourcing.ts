import { v } from 'convex/values';
import { query, mutation } from './_generated/server';
import { requireCjAdminIdentity } from './cjAdminAccess';
import { isAdmin, isPartner, isVerified, requireUser, viewer } from './holmAccess';
import { sourcingStatus } from './holmTables';
import { curatedAlternativeValidator } from './holmSupportTables';
import {
  queueTrackedHouseEmail,
  resolveHouseRepForUser,
  serializeDelivery,
} from './holmEmailTracking';
import {
  classifySupportPriority,
  formatCuratedAlternativesForEmail,
  HOUSE_SOURCING_URL,
  HOUSE_STAFF_URL,
  sanitizeHouseProjectLink,
  type AccountSupportState,
  type CuratedAlternative,
} from '../lib/holmSupport';

const LABEL: Record<string, string> = {
  received: 'Received',
  sourcing: "We're sourcing it",
  options_ready: 'Options are ready',
  ordered: 'Ordered',
  closed: 'Closed',
};

function sanitizeCurated(items: CuratedAlternative[]): CuratedAlternative[] {
  if (items.length > 6) throw new Error('Add up to 6 curated alternatives.');
  return items.map((item) => {
    const title = item.title.trim();
    if (!title || title.length > 200) throw new Error('Each alternative needs a title.');
    const rawLink = item.projectLink?.trim();
    const projectLink = rawLink ? sanitizeHouseProjectLink(rawLink) : undefined;
    if (rawLink && !projectLink) {
      throw new Error('Project links must point to House of Louie Mae (louiemae.com).');
    }
    return {
      title,
      ...(item.sku?.trim() ? { sku: item.sku.trim().slice(0, 80) } : {}),
      specifications: item.specifications.trim().slice(0, 600),
      packQuantity: item.packQuantity.trim().slice(0, 120),
      availability: item.availability.trim().slice(0, 200),
      leadTime: item.leadTime.trim().slice(0, 160),
      ...(projectLink ? { projectLink } : {}),
      ...(item.note?.trim() ? { note: item.note.trim().slice(0, 600) } : {}),
    };
  });
}

export const uploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    await requireUser(ctx);
    return ctx.storage.generateUploadUrl();
  },
});

export const submit = mutation({
  args: {
    type: v.union(v.literal('specific'), v.literal('similar'), v.literal('custom')),
    title: v.string(),
    link: v.string(),
    category: v.string(),
    material: v.string(),
    dims: v.string(),
    quantity: v.number(),
    targetCents: v.optional(v.number()),
    neededBy: v.string(),
    project: v.string(),
    notes: v.string(),
    imageIds: v.array(v.id('_storage')),
  },
  handler: async (ctx, a) => {
    const me = await requireUser(ctx);
    const verified = isVerified(me.profile);
    const trusted = verified || (await isAdmin(ctx));
    // Partners join without review, so they get a tighter daily limit than verified trade accounts.
    if (!trusted && !isPartner(me.profile))
      throw new Error('Sourcing is open to verified trade accounts and partners.');
    const title = a.title.trim();
    if (title.length < 3 || title.length > 200) throw new Error('Describe the piece you need.');
    if (!Number.isInteger(a.quantity) || a.quantity < 1 || a.quantity > 9999)
      throw new Error('Check the quantity.');
    if (
      a.targetCents !== undefined &&
      (!Number.isSafeInteger(a.targetCents) || a.targetCents < 0 || a.targetCents > 100_000_000)
    )
      throw new Error('Check the target price.');
    if (a.imageIds.length > 8) throw new Error('Add up to 8 images.');
    if (
      [a.link, a.category, a.material, a.dims, a.neededBy, a.project].some((x) => x.length > 500) ||
      a.notes.length > 3000
    )
      throw new Error('Please shorten the request details.');
    const dailyLimit = trusted ? 10 : 3;
    const recent = await ctx.db
      .query('holmSourcing')
      .withIndex('by_user', (q) => q.eq('userId', me.userId))
      .order('desc')
      .take(dailyLimit);
    if (recent.length === dailyLimit && recent[dailyLimit - 1].createdAt > Date.now() - 86_400_000)
      throw new Error(
        'You have sent several requests today. Your trade contact will follow up before you send more.'
      );

    const total = await ctx.db.query('holmSourcing').order('desc').first();
    const number = `SR-${total ? Number(total.number.slice(3)) + 1 : 1051}`;
    const now = Date.now();
    const rep = await resolveHouseRepForUser(ctx, me.userId);
    const accountStatus: AccountSupportState = verified ? 'approved' : 'partner';
    const { priority, priorityRank } = classifySupportPriority({
      kind: 'sourcing_followup',
      accountStatus,
      deadline: a.neededBy.trim() || undefined,
      projectName: a.project.trim() || undefined,
    });

    // Save the request and its owner assignment before confirming receipt or sending notifications.
    const id = await ctx.db.insert('holmSourcing', {
      number,
      userId: me.userId,
      email: me.email,
      type: a.type,
      title,
      link: a.link.trim(),
      category: a.category,
      material: a.material.trim(),
      dims: a.dims.trim(),
      quantity: a.quantity,
      targetCents: a.targetCents,
      neededBy: a.neededBy,
      project: a.project.trim(),
      notes: a.notes.trim(),
      imageIds: a.imageIds,
      status: 'received',
      options: [],
      createdAt: now,
      updatedAt: now,
    });

    await ctx.db.insert('holmSourcingDetails', {
      sourcingId: id,
      ownerKey: rep.repKey,
      ownerName: rep.name,
      ownerEmail: rep.email,
      accountStatus,
      priority,
      priorityRank,
      curatedAlternatives: [],
      updatedAt: now,
    });

    const ownerLines = [
      `House of Louie Mae — sourcing request ${number}`,
      `Assigned representative: ${rep.name}`,
      `Account: ${me.profile?.businessName || me.email} (${accountStatus})`,
      `${me.emailVerified ? 'Verified reply email' : 'Unverified account email'}: ${me.email}`,
      `Piece: ${title}`,
      `Type: ${a.type} · Category: ${a.category}`,
      `Quantity: ${a.quantity}`,
      ...(a.project.trim() ? [`Project: ${a.project.trim()}`] : []),
      ...(a.neededBy.trim() ? [`Needed by: ${a.neededBy.trim()}`] : []),
      ...(a.material.trim() ? [`Material / finish: ${a.material.trim()}`] : []),
      ...(a.dims.trim() ? [`Dimensions: ${a.dims.trim()}`] : []),
      ...(a.targetCents ? [`Buyer target budget: $${(a.targetCents / 100).toFixed(2)} per unit`] : []),
      ...(a.link.trim() ? [`Reference link: ${a.link.trim()}`] : []),
      ...(a.imageIds.length ? [`Reference images attached securely in staff portal: ${a.imageIds.length}`] : []),
      ...(a.notes.trim() ? ['', a.notes.trim()] : []),
      '',
      `Review and respond in House staff portal: ${HOUSE_STAFF_URL}`,
    ];

    await queueTrackedHouseEmail(ctx, {
      key: `sourcing:${id}`,
      audience: 'owner',
      entityKind: 'sourcing',
      entityId: String(id),
      reference: number,
      ownerKey: rep.repKey,
      to: rep.email,
      replyTo: me.emailVerified ? me.email : undefined,
      subject: `House of Louie Mae — sourcing request ${number}`,
      text: ownerLines.join('\n'),
    });

    const ackLines = [
      `Your House of Louie Mae sourcing request has been saved under reference ${number}.`,
      '',
      `Piece: ${title}`,
      `Quantity: ${a.quantity}`,
      ...(a.project.trim() ? [`Project: ${a.project.trim()}`] : []),
      `Assigned trade contact: ${rep.name} (${rep.email})`,
      '',
      `Reply directly to this email to send ${rep.name} any updates.`,
      `Track this request and view approved options after signing in: ${HOUSE_SOURCING_URL}`,
    ];

    await queueTrackedHouseEmail(ctx, {
      key: `sourcing-ack:${id}`,
      audience: 'customer',
      entityKind: 'sourcing',
      entityId: String(id),
      reference: number,
      ownerKey: rep.repKey,
      to: me.email,
      replyTo: rep.email,
      subject: `House of Louie Mae — sourcing request ${number} received`,
      text: ackLines.join('\n'),
    });

    return number;
  },
});

export const mine = query({
  args: {},
  handler: async (ctx) => {
    const me = await viewer(ctx);
    if (!me) return [];
    const canViewTradePrice = isVerified(me.profile);
    const defaultRep = await resolveHouseRepForUser(ctx, me.userId);
    const rows = await ctx.db
      .query('holmSourcing')
      .withIndex('by_user', (q) => q.eq('userId', me.userId))
      .order('desc')
      .take(50);
    return Promise.all(
      rows.map(async (r) => {
        const detail = await ctx.db
          .query('holmSourcingDetails')
          .withIndex('by_sourcing', (q) => q.eq('sourcingId', r._id))
          .first();
        return {
          id: r._id,
          number: r.number,
          title: r.title,
          quantity: r.quantity,
          targetCents: r.targetCents ?? null,
          project: r.project,
          status: r.status,
          ownerName: detail?.ownerName ?? defaultRep.name,
          ownerEmail: detail?.ownerEmail ?? defaultRep.email,
          options: r.options.map((o) => ({
            title: o.title,
            unitCents: canViewTradePrice ? o.unitCents : null,
            leadTime: o.leadTime,
            note: o.note,
          })),
          curatedAlternatives: detail?.curatedAlternatives ?? [],
          chosenOption: r.chosenOption ?? null,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          image: r.imageIds[0] ? await ctx.storage.getUrl(r.imageIds[0]) : null,
        };
      })
    );
  },
});

export const choose = mutation({
  args: { id: v.id('holmSourcing'), option: v.number() },
  handler: async (ctx, a) => {
    const me = await requireUser(ctx);
    const r = await ctx.db.get(a.id);
    if (!r || r.userId !== me.userId) throw new Error('Request not found.');
    if (r.status !== 'options_ready' || !r.options[a.option])
      throw new Error('That option is no longer available.');
    const now = Date.now();
    await ctx.db.patch(a.id, { chosenOption: a.option, updatedAt: now });

    const detail = await ctx.db
      .query('holmSourcingDetails')
      .withIndex('by_sourcing', (q) => q.eq('sourcingId', r._id))
      .first();
    const rep = await resolveHouseRepForUser(ctx, me.userId, detail?.ownerKey);
    const chosen = r.options[a.option];

    await queueTrackedHouseEmail(ctx, {
      key: `sourcing-choice:${a.id}:${a.option}`,
      audience: 'owner',
      entityKind: 'sourcing',
      entityId: String(r._id),
      reference: r.number,
      ownerKey: rep.repKey,
      to: rep.email,
      replyTo: me.emailVerified ? me.email : undefined,
      subject: `House of Louie Mae — ${r.number}: option chosen`,
      text: [
        `${me.profile?.businessName || me.email} (${me.email}) chose "${chosen.title}" for sourcing request ${r.number} (${r.title}).`,
        ...(r.project ? [`Project: ${r.project}`] : []),
        `Assigned representative: ${rep.name}`,
        '',
        `Review in House staff portal: ${HOUSE_STAFF_URL}`,
      ].join('\n'),
    });

    await queueTrackedHouseEmail(ctx, {
      key: `sourcing-choice-ack:${a.id}:${a.option}`,
      audience: 'customer',
      entityKind: 'sourcing',
      entityId: String(r._id),
      reference: r.number,
      ownerKey: rep.repKey,
      to: me.email,
      replyTo: rep.email,
      subject: `House of Louie Mae — ${r.number}: your choice is saved`,
      text: [
        `Your selection "${chosen.title}" for sourcing request ${r.number} (${r.title}) has been saved.`,
        `Assigned trade contact: ${rep.name} (${rep.email})`,
        '',
        `Reply directly to this email if you need to adjust quantities, finishes or delivery details with ${rep.name}.`,
        `Sign in to view your sourcing request and approved pricing: ${HOUSE_SOURCING_URL}`,
      ].join('\n'),
    });
  },
});

export const adminList = query({
  args: { status: sourcingStatus },
  handler: async (ctx, a) => {
    await requireCjAdminIdentity(ctx);
    const rows = await ctx.db
      .query('holmSourcing')
      .withIndex('by_status', (q) => q.eq('status', a.status))
      .order('desc')
      .take(100);
    return Promise.all(
      rows.map(async (r) => {
        const detail = await ctx.db
          .query('holmSourcingDetails')
          .withIndex('by_sourcing', (q) => q.eq('sourcingId', r._id))
          .first();
        const rep = detail
          ? { repKey: detail.ownerKey, name: detail.ownerName, email: detail.ownerEmail }
          : await resolveHouseRepForUser(ctx, r.userId);
        const deliveries = await ctx.db
          .query('holmEmailDeliveries')
          .withIndex('by_entity', (q) => q.eq('entityKind', 'sourcing').eq('entityId', String(r._id)))
          .collect();
        return {
          ...r,
          ownerKey: rep.repKey,
          ownerName: rep.name,
          ownerEmail: rep.email,
          curatedAlternatives: detail?.curatedAlternatives ?? [],
          deliveries: deliveries.sort((x, y) => y.updatedAt - x.updatedAt).map(serializeDelivery),
          imageUrls: await Promise.all(r.imageIds.map((i) => ctx.storage.getUrl(i))),
        };
      })
    );
  },
});

export const adminUpdate = mutation({
  args: {
    id: v.id('holmSourcing'),
    status: sourcingStatus,
    options: v.array(
      v.object({
        title: v.string(),
        unitCents: v.number(),
        leadTime: v.string(),
        note: v.string(),
      })
    ),
    adminNote: v.optional(v.string()),
    curatedAlternatives: v.optional(v.array(curatedAlternativeValidator)),
  },
  handler: async (ctx, a) => {
    await requireCjAdminIdentity(ctx);
    const r = await ctx.db.get(a.id);
    if (!r) throw new Error('Request not found.');
    if (
      a.options.length > 6 ||
      a.options.some(
        (o) =>
          !o.title.trim() ||
          o.title.length > 200 ||
          !Number.isSafeInteger(o.unitCents) ||
          o.unitCents < 0
      )
    )
      throw new Error('Check the options: each needs a title and a price.');

    const now = Date.now();
    const curatedAlternatives =
      a.curatedAlternatives !== undefined ? sanitizeCurated(a.curatedAlternatives) : undefined;
    await ctx.db.patch(a.id, {
      status: a.status,
      options: a.options,
      adminNote: a.adminNote?.slice(0, 2000),
      updatedAt: now,
    });

    const existingDetail = await ctx.db
      .query('holmSourcingDetails')
      .withIndex('by_sourcing', (q) => q.eq('sourcingId', r._id))
      .first();
    const rep = await resolveHouseRepForUser(ctx, r.userId, existingDetail?.ownerKey);
    const effectiveCurated =
      curatedAlternatives ??
      existingDetail?.curatedAlternatives ??
      [];

    if (existingDetail) {
      if (curatedAlternatives !== undefined) {
        await ctx.db.patch(existingDetail._id, {
          curatedAlternatives,
          updatedAt: now,
        });
      }
    } else {
      await ctx.db.insert('holmSourcingDetails', {
        sourcingId: r._id,
        ownerKey: rep.repKey,
        ownerName: rep.name,
        ownerEmail: rep.email,
        accountStatus: 'approved',
        priority: 'standard',
        priorityRank: 3,
        curatedAlternatives: effectiveCurated,
        updatedAt: now,
      });
    }

    if (a.status !== r.status) {
      // Keep trade prices behind sign-in even when the recipient is approved.
      const fallbackAlternatives: CuratedAlternative[] =
        effectiveCurated.length > 0
          ? effectiveCurated
          : a.status === 'options_ready'
            ? a.options.map((o) => ({
                title: o.title.trim(),
                specifications: o.note.trim() || 'See full specifications in your signed-in House account.',
                packQuantity: `${r.quantity} requested`,
                availability: 'Confirmed with supplier — review in account',
                leadTime: o.leadTime.trim() || 'Confirmed in account',
                projectLink: HOUSE_SOURCING_URL,
              }))
            : [];
      const curatedBlock = formatCuratedAlternativesForEmail(fallbackAlternatives);
      const emailLines = [
        `Your House of Louie Mae sourcing request ${r.number} ("${r.title}") is now: ${LABEL[a.status]}.`,
        `Trade contact: ${rep.name} (${rep.email})`,
        ...(a.adminNote?.trim() ? ['', a.adminNote.trim()] : []),
        ...(curatedBlock ? ['', curatedBlock] : []),
        '',
        a.status === 'options_ready'
          ? `Sign in to view approved trade pricing and choose an option: ${HOUSE_SOURCING_URL}`
          : `View your sourcing request after signing in: ${HOUSE_SOURCING_URL}`,
        `Reply directly to this email to follow up with ${rep.name}.`,
      ];

      await queueTrackedHouseEmail(ctx, {
        key: `sourcing-status:${a.id}:${a.status}:${now}`,
        audience: 'customer',
        entityKind: 'sourcing',
        entityId: String(r._id),
        reference: r.number,
        ownerKey: rep.repKey,
        to: r.email,
        replyTo: rep.email,
        subject: `House of Louie Mae — ${r.number}: ${LABEL[a.status]}`,
        text: emailLines.join('\n'),
      });
    }
  },
});
