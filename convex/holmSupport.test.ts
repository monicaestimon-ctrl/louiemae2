// @vitest-environment node
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import { holmEmailTrackingInternal, holmSupportApi } from '../lib/holmSupportRefs';
import { parseResendDeliveryEvent } from '../lib/holmSupport';

const { sendMock, verifyMock } = vi.hoisted(() => ({ sendMock: vi.fn(), verifyMock: vi.fn() }));
vi.mock('resend', () => ({
  Resend: class {
    webhooks = { verify: verifyMock };
    emails = { send: sendMock };
  },
}));

const modules = import.meta.glob(['./**/*.ts', './_generated/*.js']);

const ENV_KEYS = [
  'RESEND_API_KEY',
  'HOLM_RESEND_WEBHOOK_SECRET',
  'FURNITURE_QUOTE_EMAIL',
  'FURNITURE_EMAIL_FROM',
  'HOLM_SUPPORT_EMAIL',
  'HOLM_SUPPORT_NAME',
  'HOLM_SUPPORT_REP_KEY',
  'CJ_ADMIN_EMAILS',
] as const;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'setInterval'] });
  sendMock.mockReset().mockResolvedValue({ data: { id: 're_provider_123' }, error: null });
  process.env.RESEND_API_KEY = 'fixture-test-key';
  process.env.FURNITURE_QUOTE_EMAIL = 'shared-owner@example.test';
  process.env.FURNITURE_EMAIL_FROM = 'Louie Mae <withlove@louiemae.com>';
  process.env.CJ_ADMIN_EMAILS = 'admin@example.test';
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  for (const key of ENV_KEYS) delete process.env[key];
});

async function seedUsers(t: ReturnType<typeof convexTest>) {
  return t.run(async (ctx) => {
    const now = Date.now();
    const adminId = await ctx.db.insert('users', { email: 'admin@example.test' });
    const approvedId = await ctx.db.insert('users', { email: 'designer@studio.test', emailVerificationTime: Date.now() });
    await ctx.db.insert('holmProfiles', {
      userId: approvedId,
      displayName: 'Maya',
      businessName: 'Maya Interiors',
      tradeStatus: 'approved',
      createdAt: now,
      updatedAt: now,
    });
    const pendingId = await ctx.db.insert('users', { email: 'applicant@cafe.test' });
    await ctx.db.insert('holmProfiles', {
      userId: pendingId,
      displayName: 'Sam',
      businessName: 'Sam Cafe',
      tradeStatus: 'pending',
      createdAt: now,
      updatedAt: now,
    });
    const partnerId = await ctx.db.insert('users', { email: 'partner@creator.test' });
    await ctx.db.insert('holmProfiles', {
      userId: partnerId,
      displayName: 'Alex',
      businessName: 'Alex Curates',
      tradeStatus: 'none',
      partnerStatus: 'active',
      partnerTier: 'base',
      createdAt: now,
      updatedAt: now,
    });
    return { adminId, approvedId, pendingId, partnerId };
  });
}

describe('Section 7: Monica inbox routing, tracked support, sourcing, and delivery state', () => {
  it('routes House notifications to Monica@louiemae.com while keeping partner/billing routing on FURNITURE_QUOTE_EMAIL', async () => {
    const t = convexTest(schema, modules);

    // Existing holm.ts call site: trade application -> House route (Monica)
    await t.action(internal.holmEmail.send, {
      key: 'trade-application:app1',
      to: 'owner',
      subject: 'House of Louie Mae — trade application from Studio A',
      text: 'Studio A applied.',
      replyTo: 'buyer@studio.test',
    });

    // Existing holm.ts call site: trade decision -> customer with replyTo Monica
    await t.action(internal.holmEmail.send, {
      key: 'trade-decision:app1:approved:1',
      to: 'buyer@studio.test',
      subject: 'Your House of Louie Mae trade account is approved',
      text: 'Approved.',
    });

    // Existing holmPartners.ts call site: W-9 -> shared owner inbox (NOT Monica)
    await t.action(internal.holmEmail.send, {
      key: 'w9:user1:file1',
      to: 'owner',
      subject: 'House of Louie Mae — W-9 from Partner',
      text: 'Partner uploaded a W-9.',
    });

    // Existing holmPayouts.ts call site: payout -> partner with shared owner replyTo (NOT Monica)
    await t.action(internal.holmEmail.send, {
      key: 'payout:pay1',
      to: 'partner@creator.test',
      subject: 'Your Louie Mae commission is on its way',
      text: 'Commission sent.',
    });

    expect(sendMock).toHaveBeenCalledTimes(4);

    // 1. House trade application -> Monica@louiemae.com, approved sender, verified applicant replyTo
    expect(sendMock.mock.calls[0][0]).toMatchObject({
      from: 'Louie Mae <withlove@louiemae.com>',
      to: 'Monica@louiemae.com',
      replyTo: 'buyer@studio.test',
    });

    // 2. House trade decision -> customer, replyTo Monica@louiemae.com
    expect(sendMock.mock.calls[1][0]).toMatchObject({
      from: 'Louie Mae <withlove@louiemae.com>',
      to: 'buyer@studio.test',
      replyTo: 'Monica@louiemae.com',
    });

    // 3. Partner W-9 -> preserved on FURNITURE_QUOTE_EMAIL
    expect(sendMock.mock.calls[2][0]).toMatchObject({
      from: 'Louie Mae <withlove@louiemae.com>',
      to: 'shared-owner@example.test',
    });

    // 4. Partner payout -> preserved replyTo on FURNITURE_QUOTE_EMAIL
    expect(sendMock.mock.calls[3][0]).toMatchObject({
      from: 'Louie Mae <withlove@louiemae.com>',
      to: 'partner@creator.test',
      replyTo: 'shared-owner@example.test',
    });

    // Every send records provider acceptance as 'accepted', NEVER 'delivered'
    const deliveries = await t.run((ctx) => ctx.db.query('holmEmailDeliveries').collect());
    expect(deliveries).toHaveLength(4);
    expect(deliveries.every((d) => d.status === 'accepted' && d.providerId === 're_provider_123')).toBe(
      true
    );
  });

  it('routes House commerceProjects to Monica without trade prices while keeping retail projects unchanged', async () => {
    const t = convexTest(schema, modules);
    const { approvedId } = await seedUsers(t);
    const { houseProjectId, retailProjectId } = await t.run(async (ctx) => {
      const productId = await ctx.db.insert('commerceProducts', {
        provider: 'ashcroft',
        sourceKey: 'ashcroft:sofa-1',
        draft: {
          name: 'Bramwell Sofa',
          description: 'Sofa',
          category: 'Seating',
          images: [],
          referenceImages: [],
          sourceUrl: '',
          supplierName: 'Ashcroft',
          supplierContact: '',
          facts: '',
          packaging: '',
          currency: 'USD',
          usdRate: 1,
          variants: [],
          conflicts: [],
          factsApproved: true,
          imagesApproved: true,
          referencePermission: true,
        },
        revision: 1,
        updatedAt: Date.now(),
      });
      const base = {
        name: 'Maya',
        email: 'designer@studio.test',
        phone: '555-0100',
        business: 'Maya Interiors',
        address: { line1: '1 Main', city: 'Chicago', state: 'IL', postalCode: '60601', country: 'US' },
        notes: 'Project: Hotel Lobby',
        requested: [
          {
            productId,
            variantId: 'v1',
            name: 'Bramwell Sofa',
            variantName: 'Cognac',
            quantity: 4,
            unitPrice: 191175,
            provider: 'ashcroft' as const,
            sku: 'ASH-1',
          },
        ],
        lines: [],
        delivery: 0,
        tax: 0,
        revision: 1,
        status: 'requested',
        customerEmailStatus: 'queued',
        ownerEmailStatus: 'queued',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      const houseProjectId = await ctx.db.insert('commerceProjects', {
        ...base,
        token: 'house-project-token-12345',
        channel: 'house',
        tradeBuyerId: approvedId,
      });
      const retailProjectId = await ctx.db.insert('commerceProjects', {
        ...base,
        token: 'retail-project-token-12345',
        channel: 'retail',
      });
      return { houseProjectId, retailProjectId };
    });

    await t.action(internal.commerceEmail.deliver, {
      id: houseProjectId,
      audience: 'owner',
      attempt: 0,
    });
    await t.action(internal.commerceEmail.deliver, {
      id: houseProjectId,
      audience: 'customer',
      attempt: 0,
    });
    await t.action(internal.commerceEmail.deliver, {
      id: retailProjectId,
      audience: 'owner',
      attempt: 0,
    });
    await t.action(internal.commerceEmail.deliver, {
      id: retailProjectId,
      audience: 'customer',
      attempt: 0,
    });

    expect(sendMock).toHaveBeenCalledTimes(4);

    // House owner -> Monica@louiemae.com, replyTo buyer, NO trade price ($1911.75) in email!
    expect(sendMock.mock.calls[0][0]).toMatchObject({
      from: 'Louie Mae <withlove@louiemae.com>',
      to: 'Monica@louiemae.com',
      replyTo: 'designer@studio.test',
    });
    expect(sendMock.mock.calls[0][0].text).not.toContain('1911.75');

    // House customer -> buyer, replyTo Monica@louiemae.com, NO trade price in email!
    expect(sendMock.mock.calls[1][0]).toMatchObject({
      from: 'Louie Mae <withlove@louiemae.com>',
      to: 'designer@studio.test',
      replyTo: 'Monica@louiemae.com',
    });
    expect(sendMock.mock.calls[1][0].text).not.toContain('1911.75');
    expect(sendMock.mock.calls[1][0].text).toContain('Monica');

    // Retail owner & customer -> preserved on FURNITURE_QUOTE_EMAIL
    expect(sendMock.mock.calls[2][0]).toMatchObject({
      to: 'shared-owner@example.test',
      replyTo: 'designer@studio.test',
    });
    expect(sendMock.mock.calls[3][0]).toMatchObject({
      to: 'designer@studio.test',
      replyTo: 'shared-owner@example.test',
    });
  });

  it('assigns existing and new accounts to Monica by default and supports configurable reassignment', async () => {
    const t = convexTest(schema, modules);
    const { adminId, approvedId, pendingId } = await seedUsers(t);
    const admin = t.withIdentity({ subject: `${adminId}|s`, email: 'admin@example.test' });
    const approved = t.withIdentity({ subject: `${approvedId}|s`, email: 'designer@studio.test' });
    const pending = t.withIdentity({ subject: `${pendingId}|s`, email: 'applicant@cafe.test' });

    expect(await approved.query(holmSupportApi.myContact, {})).toMatchObject({
      repKey: 'monica',
      name: 'Monica',
      email: 'Monica@louiemae.com',
      label: 'Your trade contact · Monica',
      isDefault: true,
    });

    // Controlled test address override via environment variable
    process.env.HOLM_SUPPORT_EMAIL = 'monica-controlled-test@example.test';
    expect(await approved.query(holmSupportApi.myContact, {})).toMatchObject({
      name: 'Monica',
      email: 'monica-controlled-test@example.test',
    });
    delete process.env.HOLM_SUPPORT_EMAIL;

    // Configure a second representative and assign only the approved account
    await admin.mutation(holmSupportApi.adminUpsertRepresentative, {
      repKey: 'monica',
      name: 'Monica',
      email: 'Monica@louiemae.com',
      active: true,
      isDefault: true,
    });
    await admin.mutation(holmSupportApi.adminUpsertRepresentative, {
      repKey: 'claire',
      name: 'Claire',
      email: 'Claire@louiemae.com',
      active: true,
      isDefault: false,
    });
    await admin.mutation(holmSupportApi.adminAssignRepresentative, {
      userId: String(approvedId),
      repKey: 'claire',
      note: 'Hospitality coverage',
    });

    expect(await approved.query(holmSupportApi.myContact, {})).toMatchObject({
      repKey: 'claire',
      name: 'Claire',
      email: 'Claire@louiemae.com',
      label: 'Your trade contact · Claire',
      isDefault: false,
    });
    expect(await pending.query(holmSupportApi.myContact, {})).toMatchObject({
      repKey: 'monica',
      name: 'Monica',
      email: 'Monica@louiemae.com',
      isDefault: true,
    });
  });

  it('saves tracked support requests before notification, prioritizes queue, keeps applicant inquiries visible, and sends price-free curated alternatives', async () => {
    const t = convexTest(schema, modules);
    const { adminId, approvedId, pendingId } = await seedUsers(t);
    const admin = t.withIdentity({ subject: `${adminId}|s`, email: 'admin@example.test' });
    const approved = t.withIdentity({ subject: `${approvedId}|s`, email: 'designer@studio.test' });
    const pending = t.withIdentity({ subject: `${pendingId}|s`, email: 'applicant@cafe.test' });

    // Even if email sending is unconfigured, the request is saved first and failure surfaces in staff queue
    delete process.env.RESEND_API_KEY;

    // 1. Applicant inquiry (priority 4 - must stay visible)
    const applicantReq = await pending.mutation(holmSupportApi.submit, {
      kind: 'application_help',
      subject: 'Application document question',
      message: 'What business profile link works best for our café?',
      idempotencyKey: 'req-applicant-1',
    });
    expect(applicantReq.reference).toMatch(/^HS-\d+$/);
    expect(applicantReq.priority).toBe('applicant');
    expect(applicantReq.ownerEmail).toBe('Monica@louiemae.com');

    // Duplicate retry with same idempotencyKey returns original without duplicating rows
    const dup = await pending.mutation(holmSupportApi.submit, {
      kind: 'application_help',
      subject: 'Application document question',
      message: 'What business profile link works best for our café?',
      idempotencyKey: 'req-applicant-1',
    });
    expect(dup.reference).toBe(applicantReq.reference);

    // 2. Approved project with later deadline (priority 2)
    const laterProject = await approved.mutation(holmSupportApi.submit, {
      kind: 'project_followup',
      subject: 'Autumn lobby seating',
      message: 'Checking lead time for 8 armchairs.',
      projectName: 'Autumn Lobby',
      deadline: '2027-03-15',
    });

    // 3. Approved project with earlier deadline (priority 2, should sort ahead of later deadline)
    const urgentProject = await approved.mutation(holmSupportApi.submit, {
      kind: 'project_followup',
      subject: 'Opening week banquettes',
      message: 'Need confirmation before installation.',
      projectName: 'Bistro Main Room',
      deadline: '2027-01-20',
    });

    // 4. Active order/delivery issue (priority 1 - highest)
    const orderIssue = await approved.mutation(holmSupportApi.submit, {
      kind: 'order_delivery',
      subject: 'Freight liftgate coordination',
      message: 'Receiving dock hours changed for order ORD-9921.',
      orderReference: 'ORD-9921',
    });

    // 5. Guest inquiry (emailVerified === false -> owner alert must NOT set unverified replyTo)
    const guestReq = await t.mutation(holmSupportApi.submit, {
      kind: 'specification',
      subject: 'Commercial fire rating question',
      message: 'Does the Bramwell sofa have CAL 133 documentation?',
      name: 'Guest Specifier',
      email: 'guest@venue.test',
    });

    // Verify queue priority order: order issue -> earlier project deadline -> later project deadline -> applicant & guest
    const queue = await admin.query(holmSupportApi.adminQueue, { status: 'all' });
    expect(queue.map((q) => q.reference).slice(0, 3)).toEqual([
      orderIssue.reference,
      urgentProject.reference,
      laterProject.reference,
    ]);
    expect(queue.some((q) => q.reference === applicantReq.reference && q.accountStatus === 'pending')).toBe(
      true
    );
    expect(queue.some((q) => q.reference === guestReq.reference && q.emailVerified === false)).toBe(
      true
    );

    // Verify guest owner email has NO unverified replyTo, while verified signed-in request DOES
    const deliveries = await t.run((ctx) => ctx.db.query('holmEmailDeliveries').collect());
    const guestOwnerDelivery = deliveries.find((d) => d.key === `support:${guestReq.id}:owner`);
    const approvedOwnerDelivery = deliveries.find((d) => d.key === `support:${orderIssue.id}:owner`);
    expect(guestOwnerDelivery?.replyTo).toBeUndefined();
    const guestAck = deliveries.find((d) => d.key === `support:${guestReq.id}:customer`);
    expect(guestAck?.text).toContain(guestReq.reference);
    expect(guestAck?.text).not.toContain('Commercial fire rating question');
    expect(approvedOwnerDelivery?.replyTo).toBe('designer@studio.test');
    expect(approvedOwnerDelivery?.to).toBe('Monica@louiemae.com');

    // Reject unsafe external project links in curated alternatives
    await expect(
      admin.mutation(holmSupportApi.adminRespond, {
        id: urgentProject.id,
        status: 'options_sent',
        curatedAlternatives: [
          {
            title: 'Bad link',
            specifications: 'Solid oak',
            packQuantity: 'Pack of 2',
            availability: 'In stock',
            leadTime: '2 weeks',
            projectLink: 'https://evil.example/phish',
          },
        ],
      })
    ).rejects.toThrow('louiemae.com');

    // Re-enable email provider and send curated alternatives follow-up
    process.env.RESEND_API_KEY = 'fixture-test-key';
    await admin.mutation(holmSupportApi.adminRespond, {
      id: urgentProject.id,
      status: 'options_sent',
      staffNote: 'Internal margin check passed',
      curatedAlternatives: [
        {
          title: 'Bramwell Banquette — Olive Velvet',
          sku: 'ASH-BANQ-01',
          specifications: '72 x 30 x 32 in · Commercial use unconfirmed',
          packQuantity: 'Sold individually (min 2)',
          availability: '12 available in warehouse',
          leadTime: '2–3 weeks freight',
          projectLink: '/trade#p/4',
          note: 'Fabric swatch available on request',
        },
      ],
      sendFollowUp: true,
      followUpMessage: 'Here is a curated alternative that meets your January timeline.',
    });

    // Verify customer sees curated alternatives (and NOT staffNote!)
    const myRequests = await approved.query(holmSupportApi.mine, {});
    const updated = myRequests.find((r) => r.id === urgentProject.id);
    expect(updated?.status).toBe('options_sent');
    expect(updated?.curatedAlternatives).toHaveLength(1);
    expect(updated?.curatedAlternatives[0].projectLink).toBe('https://louiemae.com/trade#p/4');

    // Verify follow-up email record has replyTo Monica, curated fields, sign-in prompt, and NO staffNote/trade price
    const followUp = (await t.run((ctx) => ctx.db.query('holmEmailDeliveries').collect())).find((d) =>
      d.key.startsWith(`support-followup:${urgentProject.id}:`)
    );
    expect(followUp).toBeTruthy();
    expect(followUp?.to).toBe('designer@studio.test');
    expect(followUp?.replyTo).toBe('Monica@louiemae.com');
    expect(followUp?.text).toContain('Bramwell Banquette — Olive Velvet');
    expect(followUp?.text).toContain('Pack / selling quantity: Sold individually (min 2)');
    expect(followUp?.text).toContain('Lead time: 2–3 weeks freight');
    expect(followUp?.text).toContain('https://louiemae.com/trade#p/4');
    expect(followUp?.text).toContain('Sign in to your House of Louie Mae account to view approved trade pricing');
    expect(followUp?.text).not.toContain('Internal margin check passed');
  });

  it('tracks queued, accepted-unconfirmed, delivered, bounced, and failed notifications with safe retries', async () => {
    const t = convexTest(schema, modules);
    const { adminId } = await seedUsers(t);
    const admin = t.withIdentity({ subject: `${adminId}|s`, email: 'admin@example.test' });

    // 1. Permanent 4xx failure surfaces in needs_attention queue
    sendMock.mockResolvedValueOnce({
      data: null,
      error: { statusCode: 400, name: 'validation_error', message: 'Invalid recipient' },
    });
    await t.action(internal.holmEmail.send, {
      key: 'support:fail-1:customer',
      to: 'bad@recipient.test',
      subject: 'House request saved',
      text: 'Saved.',
      route: 'house',
      audience: 'customer',
    });

    const failedQueue = await admin.query(holmSupportApi.adminEmailQueue, {
      filter: 'needs_attention',
    });
    expect(failedQueue.counts.failed).toBe(1);
    expect(failedQueue.counts.needsAttention).toBe(1);
    const failedId = failedQueue.items[0].id;

    // 2. Staff retries safely with corrected address -> generation increments, provider accepts as 'accepted' (NOT 'delivered')
    sendMock.mockResolvedValueOnce({ data: { id: 're_retry_ok_1' }, error: null });
    const retried = await admin.mutation(holmSupportApi.adminRetryDelivery, {
      id: failedId,
      overrideTo: 'corrected@recipient.test',
    });
    expect(retried.generation).toBe(1);

    await t.action(internal.holmEmail.send, {
      key: 'support:fail-1:customer',
      to: 'corrected@recipient.test',
      subject: 'House request saved',
      text: 'Saved.',
      route: 'house',
      audience: 'customer',
      generation: 1,
    });

    const acceptedQueue = await admin.query(holmSupportApi.adminEmailQueue, { filter: 'accepted' });
    expect(acceptedQueue.counts.accepted).toBe(1);
    expect(acceptedQueue.counts.delivered).toBe(0);
    expect(acceptedQueue.items[0].providerId).toBe('re_retry_ok_1');

    // Retrying an accepted message is blocked so we never double-send
    await expect(
      admin.mutation(holmSupportApi.adminRetryDelivery, { id: failedId })
    ).rejects.toThrow('Only failed or bounced notifications can be retried');

    // 3. Confirmed delivery webhook transitions accepted -> delivered
    const deliveredEvt = parseResendDeliveryEvent({
      type: 'email.delivered',
      created_at: '2026-12-26T16:00:00.000Z',
      data: { email_id: 're_retry_ok_1' },
    });
    expect(deliveredEvt).toMatchObject({ providerId: 're_retry_ok_1', status: 'delivered' });
    const args = { payload: '{"event":"fixture"}', id: 'event', timestamp: '1', signature: 'test' };
    expect(await t.action(internal.holmEmail.deliveryEvent, args)).toBe(503);
    process.env.HOLM_RESEND_WEBHOOK_SECRET = 'fixture';
    verifyMock.mockImplementationOnce(() => { throw new Error('Bad signature'); });
    expect(await t.action(internal.holmEmail.deliveryEvent, args)).toBe(401);
    expect((await admin.query(holmSupportApi.adminEmailQueue, { filter: 'accepted' })).counts.accepted).toBe(1);
    verifyMock.mockReturnValueOnce({ type: 'email.delivered', data: { email_id: deliveredEvt!.providerId } });
    expect(await t.action(internal.holmEmail.deliveryEvent, args)).toBe(204);

    const deliveredQueue = await admin.query(holmSupportApi.adminEmailQueue, {
      filter: 'delivered',
    });
    expect(deliveredQueue.counts.delivered).toBe(1);
    expect(deliveredQueue.counts.needsAttention).toBe(0);

    // 4. Bounce webhook transitions to bounced & surfaces in needs_attention
    const bouncedEvt = parseResendDeliveryEvent({
      type: 'email.bounced',
      created_at: '2026-12-26T16:05:00.000Z',
      data: { email_id: 're_retry_ok_1', bounce: { message: 'Mailbox full' } },
    });
    await t.mutation(holmEmailTrackingInternal.recordProviderEvent, bouncedEvt!);

    const bouncedQueue = await admin.query(holmSupportApi.adminEmailQueue, {
      filter: 'needs_attention',
    });
    expect(bouncedQueue.counts.bounced).toBe(1);
    expect(bouncedQueue.counts.needsAttention).toBe(1);
    expect(bouncedQueue.items[0].bounceReason).toBe('Mailbox full');
  });

  it('routes sourcing requests, choices, and price-free updates through Monica and hides trade prices from unapproved viewers', async () => {
    const t = convexTest(schema, modules);
    const { adminId, approvedId, partnerId } = await seedUsers(t);
    const admin = t.withIdentity({ subject: `${adminId}|s`, email: 'admin@example.test' });
    const approved = t.withIdentity({ subject: `${approvedId}|s`, email: 'designer@studio.test' });
    const partner = t.withIdentity({ subject: `${partnerId}|s`, email: 'partner@creator.test' });

    const number = await approved.mutation(api.holmSourcing.submit, {
      type: 'specific',
      title: 'Cane-back walnut barstools',
      link: 'https://example.test/stool',
      category: 'Seating',
      material: 'Walnut and cane',
      dims: 'W 48 cm',
      quantity: 12,
      targetCents: 45000,
      neededBy: '2027-02-10',
      project: 'Oak Room',
      notes: 'Need commercial durability details.',
      imageIds: [],
    });
    expect(number).toMatch(/^SR-\d+$/);

    const sourcingRow = (await t.run((ctx) => ctx.db.query('holmSourcing').collect()))[0];
    const deliveriesAfterSubmit = await t.run((ctx) => ctx.db.query('holmEmailDeliveries').collect());
    const ownerNotif = deliveriesAfterSubmit.find((d) => d.key === `sourcing:${sourcingRow._id}`);
    const custAck = deliveriesAfterSubmit.find((d) => d.key === `sourcing-ack:${sourcingRow._id}`);
    expect(ownerNotif).toMatchObject({
      to: 'Monica@louiemae.com',
      replyTo: 'designer@studio.test',
      route: 'house',
      status: 'queued',
    });
    expect(ownerNotif?.text).toContain('https://louiemae.com/trade#admin');
    expect(custAck).toMatchObject({
      to: 'designer@studio.test',
      replyTo: 'Monica@louiemae.com',
      route: 'house',
    });
    expect(custAck?.text).not.toMatch(/business days|24 hours/i);

    // Admin adds options + curated alternatives -> email must NOT include unitCents trade price!
    await admin.mutation(api.holmSourcing.adminUpdate, {
      id: sourcingRow._id,
      status: 'options_ready',
      options: [{ title: 'Walnut Cane Stool A', unitCents: 38900, leadTime: '4 weeks', note: 'Solid ash' }],
      adminNote: 'Samples ready if needed.',
      curatedAlternatives: [
        {
          title: 'Walnut Cane Stool A',
          specifications: 'Solid walnut frame, woven cane backrest',
          packQuantity: 'Pack of 2',
          availability: '24 in stock',
          leadTime: '4 weeks',
          projectLink: '/trade#sourcing',
        },
      ],
    });

    const statusEmail = (await t.run((ctx) => ctx.db.query('holmEmailDeliveries').collect())).find(
      (d) => d.key.startsWith(`sourcing-status:${sourcingRow._id}:options_ready:`)
    );
    expect(statusEmail?.to).toBe('designer@studio.test');
    expect(statusEmail?.replyTo).toBe('Monica@louiemae.com');
    expect(statusEmail?.text).toContain('Pack / selling quantity: Pack of 2');
    expect(statusEmail?.text).not.toContain('389');

    // Approved viewer sees trade price inside signed-in account
    const approvedList = await approved.query(api.holmSourcing.mine, {});
    expect(approvedList[0].ownerName).toBe('Monica');
    expect(approvedList[0].options[0].unitCents).toBe(38900);

    // Partner-only (unapproved for trade) sourcing request never exposes trade unitCents
    await partner.mutation(api.holmSourcing.submit, {
      type: 'similar',
      title: 'Brass pendant',
      link: '',
      category: 'Lighting',
      material: 'Brass',
      dims: '',
      quantity: 2,
      neededBy: '',
      project: 'Home Bar',
      notes: '',
      imageIds: [],
    });
    const partnerRow = (await t.run((ctx) => ctx.db.query('holmSourcing').collect())).find(
      (r) => r.userId === partnerId
    )!;
    await admin.mutation(api.holmSourcing.adminUpdate, {
      id: partnerRow._id,
      status: 'options_ready',
      options: [{ title: 'Brass Pendant Option', unitCents: 21500, leadTime: '2 weeks', note: '' }],
    });
    const partnerList = await partner.query(api.holmSourcing.mine, {});
    expect(partnerList[0].options[0].unitCents).toBeNull();

    // Buyer chooses an option -> notifies Monica + acknowledges buyer
    await approved.mutation(api.holmSourcing.choose, { id: sourcingRow._id, option: 0 });
    const choiceEmail = (await t.run((ctx) => ctx.db.query('holmEmailDeliveries').collect())).find(
      (d) => d.key === `sourcing-choice:${sourcingRow._id}:0`
    );
    expect(choiceEmail).toMatchObject({
      to: 'Monica@louiemae.com',
      replyTo: 'designer@studio.test',
    });
    expect(choiceEmail?.text).not.toContain('389');
  });
});
