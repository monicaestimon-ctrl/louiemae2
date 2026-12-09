// @vitest-environment node
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import { evaluateAlerts } from './sysAlerts';
import { OPERATOR_ALERT_EMAIL } from './sysNotify';
import { blankCommerceDraft } from '../lib/commerce';

const modules = import.meta.glob(['./**/*.ts', './_generated/*.js']);
const ADMIN = 'owner@louiemae.com';
const NOW = Date.UTC(2026, 11, 8, 12, 0, 0);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'setInterval'], now: NOW });
  process.env.CJ_ADMIN_EMAILS = ADMIN;
  process.env.RESEND_API_KEY = 'fixture-no-real-provider';
  delete process.env.FURNITURE_QUOTE_EMAIL;
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  for (const key of ['CJ_ADMIN_EMAILS', 'RESEND_API_KEY', 'FURNITURE_QUOTE_EMAIL']) {
    delete process.env[key];
  }
});

describe('operator launch-blocker alerts (withlove@louiemae.com)', () => {
  it('delivers owner alerts to withlove@louiemae.com by default when FURNITURE_QUOTE_EMAIL is unset', async () => {
    const t = convexTest(schema, modules);
    await t.mutation(internal.sysAlerts.recordOperationalError, {
      kind: 'checkout_error',
      key: 'v2_session_failed',
      title: 'v2 Stripe checkout session creation failed',
      detail: 'Stripe returned 502 for intent fixture',
    });
    const notifications = await t.run((ctx) => ctx.db.query('sysNotifications').collect());
    expect(notifications).toHaveLength(1);
    const claimed = await t.mutation(internal.sysNotify.claim, { id: notifications[0]._id });
    expect(claimed).not.toBeNull();
    expect(claimed!.envelope.to).toBe(OPERATOR_ALERT_EMAIL);
    expect(claimed!.envelope.to).toBe('withlove@louiemae.com');
    expect(claimed!.envelope.subject).toContain('v2 Stripe checkout session creation failed');
  });

  it('alerts when Zuo stock evidence expires past 24h and clears once refreshed', async () => {
    const t = convexTest(schema, modules);
    const { variantId, warehouseId } = await t.run(async (ctx) => {
      const supplierId = await ctx.db.insert('catSuppliers', {
        code: 'zuo',
        name: 'Zuo',
        publicAttributionAllowed: false,
        fulfillmentRoute: 'manual_dealer_zuo',
        freshnessKey: 'freshness-default',
        createdAt: NOW,
      });
      const productId = await ctx.db.insert('commerceProducts', {
        provider: 'zuo',
        sourceKey: 'zuo:alert-sku',
        draft: blankCommerceDraft(),
        revision: 1,
        updatedAt: NOW,
      });
      await ctx.db.insert('catProductMeta', {
        productId,
        supplierId,
        commissionCategory: 'furniture',
        navCategory: 'Dining chair',
        louieMaeName: 'Mara chair',
        slug: 'mara-alert',
        slugHistory: [],
        supplierName: 'Zuo',
        holds: [],
        stage: 'published',
        createdAt: NOW,
        updatedAt: NOW,
      });
      const warehouseId = await ctx.db.insert('catWarehouses', {
        supplierId,
        code: 'stockton',
        originZip: '95206',
        state: 'CA',
        active: true,
      });
      const variantId = await ctx.db.insert('catVariants', {
        productId,
        supplierId,
        warehouseId,
        supplierSku: '111182',
        packId: '1',
        optionKey: 'oak',
        supplierVariantName: 'Oak',
        louieMaeVariantName: 'Oak',
        piecesPerPack: 1,
        orderMinimumPacks: 1,
        orderIncrementPacks: 1,
        availability: 'in_stock',
        fulfillmentRoute: 'manual_dealer_zuo',
        holds: [],
        createdAt: NOW,
        updatedAt: NOW,
      });
      const stockRevisionId = await ctx.db.insert('catStockRevisions', {
        variantId,
        warehouseId,
        warehouseFingerprint: 'fp',
        quantity: '10',
        unitBasis: 'pack',
        kind: 'available_to_sell',
        availability: 'in_stock',
        confirmed: true,
        piecesPerPack: 1,
        source: 'Zuo daily feed',
        note: 'Fresh',
        observedAt: NOW - 23 * 3_600_000,
        createdAt: NOW - 23 * 3_600_000,
        createdBy: 'fixture',
      });
      await ctx.db.patch(variantId, { currentStockRevisionId: stockRevisionId });
      return { variantId, warehouseId };
    });

    // At 23h old, Zuo stock is still within 24h validity.
    expect((await t.run((ctx) => evaluateAlerts(ctx, NOW))).some((a) => a.key === 'stock_feed_expired_zuo')).toBe(false);

    // Advance 2 hours (25h old) -> alert fires and emails operator.
    vi.setSystemTime(NOW + 2 * 3_600_000);
    await t.mutation(internal.sysAlerts.check, {});
    const alerts = await t.run((ctx) => evaluateAlerts(ctx, NOW + 2 * 3_600_000));
    expect(alerts.some((a) => a.key === 'stock_feed_expired_zuo')).toBe(true);
    const mails = await t.run((ctx) => ctx.db.query('sysNotifications').collect());
    expect(mails.some((m) => m.subject.includes('Zuo stock feed expired'))).toBe(true);
    const claimed = await t.mutation(internal.sysNotify.claim, { id: mails[0]._id });
    expect(claimed!.envelope.to).toBe('withlove@louiemae.com');

    // Recording a fresh stock revision clears the alert condition.
    await t.run(async (ctx) => {
      const freshId = await ctx.db.insert('catStockRevisions', {
        variantId,
        warehouseId,
        warehouseFingerprint: 'fp',
        quantity: '10',
        unitBasis: 'pack',
        kind: 'available_to_sell',
        availability: 'in_stock',
        confirmed: true,
        piecesPerPack: 1,
        source: 'Zuo daily feed refresh',
        note: 'Refreshed',
        observedAt: NOW + 2 * 3_600_000,
        createdAt: NOW + 2 * 3_600_000,
        createdBy: 'fixture',
      });
      await ctx.db.patch(variantId, { currentStockRevisionId: freshId });
    });
    expect(
      (await t.run((ctx) => evaluateAlerts(ctx, NOW + 2 * 3_600_000))).some(
        (a) => a.key === 'stock_feed_expired_zuo'
      )
    ).toBe(false);
  });

  it('alerts when Ashcroft stock feed expires past 72h or is missing for published Ashcroft listings', async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      const productId = await ctx.db.insert('commerceProducts', {
        provider: 'ashcroft',
        sourceKey: 'ashcroft:bench-alert',
        draft: blankCommerceDraft(),
        revision: 1,
        updatedAt: NOW,
      });
      await ctx.db.insert('commerceListings', {
        productId,
        channel: 'retail',
        published: true,
        revision: 1,
        updatedAt: NOW,
        snapshot: {
          name: 'Beckett bench',
          description: '',
          category: 'bench',
          images: [],
          facts: '',
          variants: [{ id: 'b1', name: 'Default', minimum: 1, increment: 1, price: 60000 }],
        },
      });
    });

    // Published Ashcroft listing without any feed alerts immediately.
    expect(
      (await t.run((ctx) => evaluateAlerts(ctx, NOW))).some((a) => a.key === 'stock_feed_expired_ashcroft')
    ).toBe(true);

    // Reconcile a fresh feed -> valid for 72h -> no alert at 71h, alert at 72h.
    await t.run(async (ctx) => {
      await ctx.db.insert('ashcroftInventoryFeeds', {
        source: 'Ashcroft feed',
        sha256: 'a'.repeat(64),
        observedAt: NOW,
        validUntil: NOW + 72 * 3_600_000,
        importedAt: NOW,
        rows: [{ sku: 'BEN123', quantity: 5 }],
      });
    });
    expect(
      (await t.run((ctx) => evaluateAlerts(ctx, NOW + 71 * 3_600_000))).some(
        (a) => a.key === 'stock_feed_expired_ashcroft'
      )
    ).toBe(false);

    vi.setSystemTime(NOW + 72 * 3_600_000);
    await t.mutation(internal.sysAlerts.check, {});
    const expired = await t.run((ctx) => evaluateAlerts(ctx, NOW + 72 * 3_600_000));
    expect(expired.some((a) => a.key === 'stock_feed_expired_ashcroft')).toBe(true);
    const mails = await t.run((ctx) => ctx.db.query('sysNotifications').collect());
    expect(mails.some((m) => m.subject.includes('Ashcroft stock feed expired'))).toBe(true);
    const claimed = await t.mutation(internal.sysNotify.claim, { id: mails[0]._id });
    expect(claimed!.envelope.to).toBe('withlove@louiemae.com');
  });

  it('alerts on failed payment webhooks, checkout errors, and Stripe payout failures (platform, connect, legacy)', async () => {
    const t = convexTest(schema, modules);
    const adminId = await t.run((ctx) => ctx.db.insert('users', { email: ADMIN }));
    const admin = t.withIdentity({ subject: `${adminId}|s`, email: ADMIN });

    await t.run(async (ctx) => {
      await ctx.db.insert('sysPaymentEvents', {
        provider: 'stripe',
        eventId: 'evt_failed_1',
        type: 'checkout.session.completed',
        livemode: false,
        payloadHash: 'h',
        payload: {},
        receivedAt: NOW,
        status: 'failed',
        attempts: 3,
        error: 'Handler failure',
      });
    });
    await t.mutation(internal.sysAlerts.recordOperationalError, {
      kind: 'payment_webhook_error',
      key: 'signature_invalid',
      title: 'Stripe webhook signature verification failed',
      detail: 'Invalid webhook signature header',
    });
    await t.mutation(internal.sysAlerts.recordOperationalError, {
      kind: 'checkout_error',
      key: 'v2_total_mismatch',
      title: 'v2 checkout session total mismatch',
      detail: 'Session total mismatched frozen intent',
    });
    await t.mutation(internal.ldgPayouts.observeBankPayout, {
      accountId: 'platform',
      stripePayoutId: 'po_platform_fail_1',
      amountMinor: 120_000,
      status: 'failed',
      failureCode: 'account_closed',
    });
    // Legacy partner payout failure also raises payout_failed.
    const partnerId = await t.run(async (ctx) => {
      const uid = await ctx.db.insert('users', { email: 'partner@example.com' });
      await ctx.db.insert('holmProfiles', {
        userId: uid,
        displayName: 'Partner',
        tradeStatus: 'none',
        partnerStatus: 'active',
        partnerTier: 'base',
        refCode: 'PART123',
        stripeAccountId: 'acct_fail',
        createdAt: NOW,
        updatedAt: NOW,
      });
      await ctx.db.insert('holmCommissions', {
        partnerId: uid,
        source: 'storefront_order',
        baseCents: 100_000,
        rateBps: 1000,
        amountCents: 10_000,
        status: 'cleared',
        clearsAt: 0,
        createdAt: NOW,
      });
      return uid;
    });
    const claim = await t.mutation(internal.holmPayouts.claimPayout, {
      partnerId,
      period: '2026-12',
      accountId: 'acct_fail',
    });
    await t.mutation(internal.holmPayouts.failPayout, {
      payoutId: claim!.payoutId,
      token: claim!.token,
      error: 'Insufficient Stripe platform balance',
    });

    await t.mutation(internal.sysAlerts.check, {});
    const health = await admin.query(api.sysAlerts.health, {});
    const keys = health.alerts.map((a) => a.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        'payment_webhook_failed',
        'payment_webhook_error_open',
        'checkout_error_open',
        'bank_payout_failed_open',
        'payout_failed_open',
      ])
    );
    expect(health.metrics['checkout.error']).toBe(1);
    expect(health.metrics['payment.webhook_error']).toBe(1);
    expect(health.metrics['payout.bank_failed']).toBe(1);

    const mails = await t.run((ctx) => ctx.db.query('sysNotifications').collect());
    expect(mails.length).toBeGreaterThanOrEqual(5);
    for (const mail of mails) {
      const claimed = await t.mutation(internal.sysNotify.claim, { id: mail._id });
      expect(claimed!.envelope.to).toBe('withlove@louiemae.com');
    }
  });
});
