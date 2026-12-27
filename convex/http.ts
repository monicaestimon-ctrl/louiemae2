import { qualityConfig, qualityOptions, qualityRecord } from './qualityHttp';
import { STUDIO_PHOTO_PATH, studioPhotoOptions, studioPhotoUpload } from './holmStudioUploads';
import { readDeliveryJson } from '../lib/delivery/requestBounds';
import { publicDeliveryError } from '../lib/delivery/publicErrors';
import { httpRouter } from "convex/server";
import { v } from "convex/values";
import { httpAction, internalAction, type ActionCtx } from "./_generated/server";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { auth } from "./auth";
import Stripe from "stripe";
import { getCjAutomationConfig, readBooleanEnv } from "../lib/cjAutomation";
import {
    mergeCjInventoryStatuses,
    summarizeCjInventoryRows,
    type CjInventorySnapshot,
} from "../lib/cjInventory";
import { verifyCjWebhookSignature } from "../lib/cjWebhookSignature";
import { cjJsonResponse } from "../lib/cjWebhookHttp";
import { parseCjWebhookPayload, type ParsedCjWebhookPayload } from "../lib/cjWebhookRequest";
import { parseCjSourcingWebhookEvidence } from "../lib/cjSourcingWebhook";
import { getStripeWebhookVerificationError, shouldAllowUnsignedStripeWebhook } from "../lib/stripeWebhook";
import { customerMessage, isCommerceError } from "../lib/errors";
import { acceptsPlatformPayment } from '../lib/paymentMode';
import { checkoutRedirects } from '../lib/checkoutRedirects';

const http = httpRouter();
http.route({
    path: "/house/email-events",
    method: "POST",
    handler: httpAction(async (ctx, request) => {
        const id = request.headers.get("svix-id");
        const timestamp = request.headers.get("svix-timestamp");
        const signature = request.headers.get("svix-signature");
        if (!id || !timestamp || !signature) return new Response(null, { status: 401 });
        if (Number(request.headers.get("content-length")) > 262144) return new Response(null, { status: 413 });
        const payload = await request.text();
        if (payload.length > 262144) return new Response(null, { status: 413 });
        const status = await ctx.runAction(internal.holmEmail.deliveryEvent, { payload, id, timestamp, signature });
        return new Response(null, { status });
    }),
});
http.route({ path: '/quality/config', method: 'GET', handler: qualityConfig });
http.route({ path: '/quality/config', method: 'OPTIONS', handler: qualityOptions });
http.route({ path: '/quality', method: 'POST', handler: qualityRecord });
http.route({ path: '/quality', method: 'OPTIONS', handler: qualityOptions });
// Studio room photos: the raw image is the request body, so no large value passes through function args.
http.route({ path: STUDIO_PHOTO_PATH, method: 'POST', handler: studioPhotoUpload });
http.route({ path: STUDIO_PHOTO_PATH, method: 'OPTIONS', handler: studioPhotoOptions });

// Add Convex Auth routes
auth.addHttpRoutes(http);

// Helper for CORS headers - allow both production and development origins
const ALLOWED_ORIGINS = [
    "https://louiemae.com",
    "https://www.louiemae.com",
    "http://localhost:3000",
    "http://localhost:5173",
];

const getAllowedOrigin = (requestOrigin?: string | null) => {
    // If request origin is in allowed list, return it (for proper CORS)
    if (requestOrigin && ALLOWED_ORIGINS.includes(requestOrigin)) {
        return requestOrigin;
    }
    // Fallback to production or development default
    return process.env.SITE_URL || "http://localhost:3000";
};

// Default CORS headers (will be overridden with request-specific origin)
const corsHeaders = {
    "Access-Control-Allow-Origin": "*", // Will be set dynamically in handlers
    "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

const getConfiguredCjOpenId = async (ctx: any): Promise<string | null> => {
    const envOpenId = process.env.CJ_OPEN_ID?.trim();
    if (envOpenId) {
        return envOpenId;
    }
    const webhookOpenId = process.env.CJ_WEBHOOK_OPEN_ID?.trim();
    if (webhookOpenId) {
        return webhookOpenId;
    }

    const tokens = await ctx.runQuery(internal.cjHelpers.getCjTokens, {});
    return typeof tokens?.openId === "string" && tokens.openId.trim() ? tokens.openId.trim() : null;
};

const verifyIncomingCjWebhook = async (ctx: any, request: Request, rawBody: string) => {
    const signatureVerificationRequired = readBooleanEnv(process.env.CJ_WEBHOOK_VERIFY_SIGNATURE, true);
    if (!signatureVerificationRequired) {
        return { ok: true as const };
    }

    const signature = request.headers.get("sign");
    if (!signature) {
        return { ok: false as const, status: 401, error: "Missing CJ webhook signature" };
    }

    const openId = await getConfiguredCjOpenId(ctx);
    if (!openId) {
        return { ok: false as const, status: 503, error: "CJ webhook signature secret is not configured" };
    }

    const isValidSignature = await verifyCjWebhookSignature(openId, rawBody, signature);
    if (!isValidSignature) {
        return { ok: false as const, status: 401, error: "Invalid CJ webhook signature" };
    }

    return { ok: true as const };
};

const recordStripeAlert = async (
    ctx: ActionCtx,
    kind: 'checkout_error' | 'payment_webhook_error',
    key: string,
    title: string,
    detail: string
) => {
    try {
        await ctx.runMutation(internal.sysAlerts.recordOperationalError, { kind, key, title, detail });
    } catch {
        // Alerting must never mask or fail the primary HTTP response.
    }
};

// Create Stripe checkout session
http.route({
    path: "/stripe/checkout",
    method: "POST",
    handler: httpAction(async (ctx, request) => {
        const stripeSecretKey = process.env.STRIPE_SECRET_KEY;

        if (!stripeSecretKey) {
            return new Response(
                JSON.stringify({ error: "Stripe not configured. Please set STRIPE_SECRET_KEY in Convex dashboard." }),
                {
                    status: 500,
                    headers: {
                        "Content-Type": "application/json",
                        ...corsHeaders,
                    }
                }
            );
        }

        let redirects;
        try { redirects = checkoutRedirects(process.env.CHECKOUT_SITE_URL); }
        catch { return new Response(JSON.stringify({ error: 'Payments are not configured.' }), { status: 503, headers: { 'Content-Type': 'application/json', ...corsHeaders } }); }
        const stripe = new Stripe(stripeSecretKey);

        try {
            const body = await request.json();
            const { items } = body;
            // Only the approved Ashcroft catalog can create new retail payments.
            {
                if (!Array.isArray(items) || !items.length || items.length > 30 || items.some((i: any) => !i || !Number.isSafeInteger(i.quantity) || i.quantity < 1)) {
                    return new Response(JSON.stringify({ error: 'Check your cart quantities.' }), { status: 400, headers: { 'Content-Type': 'application/json', ...corsHeaders } });
                }
                if (body.reviewVersion !== undefined && (body.reviewVersion !== 1 || items.some((i: any) => !Number.isSafeInteger(i.reviewed?.merchandiseMinor) || i.reviewed.merchandiseMinor < 0 || !Number.isSafeInteger(i.reviewed?.deliveryMinor) || i.reviewed.deliveryMinor < 0))) {
                    return new Response(JSON.stringify({ code: 'PRICE_CHANGED', error: 'Refresh your cart and review the current prices before checkout.' }), { status: 409, headers: { 'Content-Type': 'application/json', ...corsHeaders } });
                }
                let snapshot;
                try {
                    snapshot = await ctx.runMutation(internal.retailLaunch.createSnapshot, {
                        items: items.map((i: any) => ({ productId: String(i.productId || ''), variantId: String(i.variantId || ''), quantity: i.quantity, ...(body.reviewVersion === 1 ? { reviewed: { merchandiseMinor: i.reviewed.merchandiseMinor, deliveryMinor: i.reviewed.deliveryMinor } } : {}) })),
                        ...(typeof body.refCode === 'string' && typeof body.visitorId === 'string' ? { refCode: body.refCode.slice(0, 32), visitorId: body.visitorId.slice(0, 64) } : {}),
                        ...(body.useCredit === true ? { useCredit: true } : {}),
                    });
                } catch (error) {
                    if (isCommerceError(error, 'PRICE_CHANGED')) return new Response(JSON.stringify({ code: 'PRICE_CHANGED', error: customerMessage(error) }), { status: 409, headers: { 'Content-Type': 'application/json', ...corsHeaders } });
                    return new Response(JSON.stringify({ code: 'OUT_OF_STOCK', error: 'This item is Coming Soon or no longer available. Please remove it from your cart.' }), { status: 409, headers: { 'Content-Type': 'application/json', ...corsHeaders } });
                }
                // Store credit: a one-time discount on the items (Stripe never applies it to delivery).
                let session;
                let sessionCreateStarted = false;
                try {
                const discounts = snapshot.creditCents > 0
                    ? [{ coupon: (await stripe.coupons.create({ amount_off: snapshot.creditCents, currency: 'usd', duration: 'once', max_redemptions: 1, name: 'Store credit' }, { idempotencyKey: `credit:${snapshot.id}` })).id }]
                    : undefined;
                sessionCreateStarted = true;
                session = await stripe.checkout.sessions.create({
                    mode: 'payment', payment_method_types: ['card'],
                    ...(discounts ? { discounts } : {}),
                    line_items: snapshot.items.map(i => ({ price_data: { currency: 'usd', product_data: { name: i.name, images: i.image ? [i.image] : [] }, unit_amount: Math.round(i.price * 100) }, quantity: i.quantity })),
                    ...redirects,
                    billing_address_collection: 'required', phone_number_collection: { enabled: true },
                    shipping_address_collection: { allowed_countries: ['US'] },
                    automatic_tax: { enabled: true },
                    shipping_options: [{ shipping_rate_data: { type: 'fixed_amount', fixed_amount: { amount: snapshot.shipping, currency: 'usd' }, display_name: 'Economy delivery (per item)' } }],
                    metadata: { retailCheckoutId: snapshot.id },
                }, { idempotencyKey: `legacy-retail-session:${snapshot.id}` });
                } catch (error) {
                    // A lost Stripe response can still leave a payable session. Retain both
                    // inventory and credit unless no request was attempted or Stripe conclusively rejected it.
                    const rejected = error as { type?: string; statusCode?: number };
                    const noSession = rejected.type === 'StripeInvalidRequestError' && rejected.statusCode === 400;
                    if (!sessionCreateStarted || noSession) await ctx.runMutation(internal.retailLaunch.updateInventory, { id: snapshot.id, event: { kind: 'creation_failed' } });
                    throw error;
                }
                await ctx.runMutation(internal.retailLaunch.updateInventory, { id: snapshot.id, event: { kind: 'session_created', sessionId: session.id } });
                return new Response(JSON.stringify({ sessionId: session.id, url: session.url }), { status: 200, headers: { 'Content-Type': 'application/json', ...corsHeaders } });
            }
        } catch (error: any) {
            console.error("Stripe checkout error:", error);
            await recordStripeAlert(ctx, 'checkout_error', 'stripe_checkout', 'Legacy Stripe checkout session failed', String(error?.message || 'Checkout failed'));
            return new Response(
                JSON.stringify({ error: error.message || "Checkout failed" }),
                {
                    status: 500,
                    headers: {
                        "Content-Type": "application/json",
                        ...corsHeaders,
                    }
                }
            );
        }
    }),
});

// v2 checkout (docs/production-v2 S19): an idempotent intent from a full-address estimate,
// then a Stripe Checkout session for exactly the accepted total. Off unless
// RETAIL_ZUO_CHECKOUT_ENABLED is "true".
http.route({
    path: "/v2/checkout",
    method: "POST",
    handler: httpAction(async (ctx, request) => {
        const json = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...corsHeaders } });
        if (process.env.RETAIL_ZUO_CHECKOUT_ENABLED !== 'true' && process.env.TRADE_CHECKOUT_V2_ENABLED !== 'true') return json({ code: 'FEATURE_DISABLED', error: "This isn't available yet." }, 403);
        const stripeSecretKey = process.env.STRIPE_SECRET_KEY;
        if (!stripeSecretKey) return json({ error: 'Payments are not configured.' }, 500);
        let redirects;
        try { redirects = checkoutRedirects(process.env.CHECKOUT_SITE_URL); }
        catch { return json({ error: 'Payments are not configured.' }, 503); }
        let body: any;
        try {
            body = await readDeliveryJson(request);
        } catch {
            return json({ code: 'INVALID_INPUT', error: 'Invalid request.' }, 400);
        }
        let result: any;
        try {
            result = await ctx.runMutation(internal.ordCheckout.createIntent, {
                idempotencyKey: String(body.idempotencyKey || ''),
                estimateId: body.estimateId,
                lines: Array.isArray(body.lines) ? body.lines.map((l: any) => ({ productId: String(l.productId || ''), variantId: String(l.variantId || ''), packs: Number(l.packs) })) : [],
                address: body.address,
                service: String(body.service || 'curbside'),
                acceptTotalMinor: Number(body.acceptTotalMinor),
                ...(typeof body.guestCapability === 'string' ? { guestCapability: body.guestCapability } : {}),
                ...(typeof body.email === 'string' ? { email: body.email.slice(0, 254) } : {}),
                ...(typeof body.visitorKey === 'string' ? { visitorKey: body.visitorKey.slice(0, 64) } : {}),
                ...(body.useCredit === true ? { useCredit: true } : {}),
            });
        } catch (err: any) {
            const safe = publicDeliveryError(err);
            return json({ code: safe.data.code, error: customerMessage(safe), ...(safe.data.requestId ? { requestId: safe.data.requestId } : {}) }, safe.data.code === 'TEMPORARILY_UNAVAILABLE' ? 503 : 409);
        }
        if (result.status === 'price_changed') return json({ code: 'PRICE_CHANGED', error: 'Your total changed. Please review before paying.', ...result }, 409);
        const stripe = new Stripe(stripeSecretKey);
        try {
            const session = await stripe.checkout.sessions.create({
                mode: 'payment',
                payment_method_types: ['card'],
                line_items: [
                    ...(result.lines.length>=100?[{price_data:{currency:'usd',product_data:{name:`Accepted project quote (${result.lines.length} items)`},unit_amount:result.lines.reduce((n:number,l:any)=>n+l.unitMinor*l.packs,0)},quantity:1}]:result.lines.map((l: any) => ({ price_data: { currency: 'usd', product_data: { name: l.name }, unit_amount: l.unitMinor }, quantity: l.packs }))),
                    ...(result.taxMinor > 0 ? [{ price_data: { currency: 'usd', product_data: { name: 'Sales tax' }, unit_amount: result.taxMinor }, quantity: 1 }] : []),
                ],
                shipping_options: [{ shipping_rate_data: { type: 'fixed_amount', fixed_amount: { amount: result.deliveryMinor, currency: 'usd' }, display_name: result.serviceLabel.slice(0, 100) } }],
                ...(result.creditMinor > 0 ? { discounts: [{ coupon: (await stripe.coupons.create({ amount_off: result.creditMinor, currency: 'usd', duration: 'once', max_redemptions: 1, name: 'Store credit' }, { idempotencyKey: `v2-credit:${result.intentId}` })).id }] } : {}),
                ...(result.email ? { customer_email: result.email } : {}),
                metadata: { intentId: result.intentId },
                expires_at: Math.floor(result.expiresAt / 1000),
                ...redirects,
            }, { idempotencyKey: `v2-checkout-session:${result.intentId}` });
            if (session.amount_total !== result.totalMinor) {
                await stripe.checkout.sessions.expire(session.id);
                await ctx.runMutation(internal.ordCheckout.fail, { intentId: result.intentId });
                await recordStripeAlert(ctx, 'checkout_error', 'v2_total_mismatch', 'v2 checkout session total mismatch', `Stripe session ${session.id} total differed from frozen intent ${result.intentId}`);
                return json({ code: 'PAYMENT_RECONCILIATION_REQUIRED', error: 'Checkout could not start.' }, 500);
            }
            const attachment = await ctx.runMutation(internal.ordCheckout.attachSession, { intentId: result.intentId, sessionId: session.id });
            if (attachment?.denied) {
                await stripe.checkout.sessions.expire(session.id);
                return json({ code: 'TRADE_APPROVAL_REQUIRED', error: 'An approved trade account is required.' }, 403);
            }
            return json({ url: session.url, sessionId: session.id, intentId: result.intentId }, 200);
        } catch {
            console.error('v2 checkout session failed', result.intentId);
            await recordStripeAlert(ctx, 'checkout_error', 'v2_session_failed', 'v2 Stripe checkout session creation failed', `Stripe checkout session creation failed for intent ${result.intentId}`);
            // A timeout can follow successful session creation. Retain the intent and its
            // reservations so the same idempotency key can reconcile the uncertain outcome.
            return json({ error: 'Payment setup is still being confirmed. Retry this same checkout.' }, 502);
        }
    }),
});
http.route({
    path: "/v2/checkout",
    method: "OPTIONS",
    handler: httpAction(async () => new Response(null, { status: 204, headers: corsHeaders })),
});

// CORS preflight handler
http.route({
    path: "/stripe/checkout",
    method: "OPTIONS",
    handler: httpAction(async () => {
        return new Response(null, {
            status: 204,
            headers: corsHeaders,
        });
    }),
});

// Stripe webhook handler
http.route({
    path: "/stripe/webhook",
    method: "POST",
    handler: httpAction(async (ctx, request) => {
        const stripeSecretKey = process.env.STRIPE_SECRET_KEY;
        const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

        if (!stripeSecretKey) {
            return new Response("Stripe not configured", { status: 500 });
        }

        const stripe = new Stripe(stripeSecretKey);

        const signature = request.headers.get("stripe-signature");
        const body = await request.text();

        let event: Stripe.Event;

        try {
            const verificationError = getStripeWebhookVerificationError(webhookSecret, signature, process.env);
            if (verificationError) {
                console.error(`Stripe webhook rejected: ${verificationError}`);
                await recordStripeAlert(ctx, 'payment_webhook_error', 'signature_config', 'Stripe webhook verification rejected', verificationError);
                return new Response(verificationError, { status: 400 });
            }

            if (webhookSecret && signature) {
                // Partners' connected-account events (account.updated) come from a separate Connect
                // endpoint in Stripe, which has its own signing secret.
                const connectSecret = process.env.STRIPE_CONNECT_WEBHOOK_SECRET;
                try {
                    event = await stripe.webhooks.constructEventAsync(body, signature, webhookSecret);
                } catch (err) {
                    if (!connectSecret) throw err;
                    event = await stripe.webhooks.constructEventAsync(body, signature, connectSecret);
                }
            } else if (shouldAllowUnsignedStripeWebhook(process.env)) {
                event = JSON.parse(body) as Stripe.Event;
            } else {
                return new Response("Stripe webhook signature verification required", { status: 400 });
            }
        } catch (err: any) {
            console.error("Webhook signature verification failed:", err.message);
            await recordStripeAlert(ctx, 'payment_webhook_error', 'signature_invalid', 'Stripe webhook signature verification failed', String(err?.message || 'Invalid signature'));
            return new Response(`Webhook Error: ${err.message}`, { status: 400 });
        }

        if (['charge.refunded', 'charge.dispute.created', 'charge.dispute.closed'].includes(event.type) &&
            !acceptsPlatformPayment(event.livemode, event.account)) {
            return new Response(JSON.stringify({ received: true, ignored: 'payment_scope' }), { status: 200 });
        }

        if (['charge.refunded', 'charge.dispute.created', 'charge.dispute.closed'].includes(event.type)) {
            if (!webhookSecret || !signature) return new Response('Signed payment webhook required', { status: 400 });
            const object = event.data.object as Stripe.Charge | Stripe.Dispute;
            const paymentIntentId = typeof object.payment_intent === 'string' ? object.payment_intent : object.payment_intent?.id;
            // Persist projected reversal evidence before any other handling or acknowledgment, so an
            // order whose checkout completion is still being processed can never be created after it.
            // Duplicate deliveries store nothing new; downstream handlers below stay idempotent.
            if (paymentIntentId && (event.type !== 'charge.dispute.closed' || (object as Stripe.Dispute).status === 'lost')) {
                const isRefund = event.type === 'charge.refunded';
                const charge = object as Stripe.Charge, dispute = object as Stripe.Dispute;
                const chargeId = isRefund ? charge.id : (typeof dispute.charge === 'string' ? dispute.charge : dispute.charge?.id) ?? null;
                const digest = Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new globalThis.TextEncoder().encode(body))), (b) => b.toString(16).padStart(2, '0')).join('');
                await ctx.runMutation(internal.ordPayments.receive, {
                    eventId: event.id, type: event.type, livemode: event.livemode,
                    ...(event.account ? { account: event.account } : {}), payloadHash: digest,
                    payload: {
                        kind: isRefund ? 'refund' : 'dispute', paymentIntentId, chargeId,
                        disputeId: isRefund ? null : dispute.id,
                        ...(!isRefund ? { status: dispute.status } : {}),
                        amountMinor: object.amount ?? 0,
                        refundedMinor: isRefund ? charge.amount_refunded ?? 0 : 0,
                        created: event.created,
                    },
                });
            }
            if (paymentIntentId && await ctx.runAction(internal.trendsiPayments.receiveByPayment, { paymentIntentId }))
                return new Response(JSON.stringify({ received: true }), { status: 200 });
        }

        // Manual Trendsi payments are verified from Stripe, never from a staff status change.
        if (event.type.startsWith('checkout.session.') && (event.data.object as Stripe.Checkout.Session).metadata?.trendsiOrderId) {
            if (!webhookSecret || !signature) return new Response('Signed payment webhook required', { status: 400 });
            if (!acceptsPlatformPayment(event.livemode, event.account)) return new Response('Ignored payment scope', { status: 200 });
            const session = event.data.object as Stripe.Checkout.Session;
            await ctx.runAction(internal.trendsiPayments.receive, { id: session.metadata!.trendsiOrderId as Id<'trendsiOrders'> });
            return new Response(JSON.stringify({ received: true }), { status: 200 });
        }

        // v2 checkout (docs/production-v2 S19): store the verified event first, then process it
        // durably. Duplicate or out-of-order deliveries are no-ops.
        if (event.type.startsWith('checkout.session.') && (event.data.object as Stripe.Checkout.Session).metadata?.intentId) {
            if (!webhookSecret || !signature) return new Response('Signed payment webhook required', { status: 400 });
            const session = event.data.object as Stripe.Checkout.Session;
            const shipping = (session as any).collected_information?.shipping_details || (session as any).shipping_details;
            const digest = Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new globalThis.TextEncoder().encode(body))), (b) => b.toString(16).padStart(2, '0')).join('');
            await ctx.runMutation(internal.ordPayments.receive, {
                eventId: event.id,
                type: event.type,
                livemode: event.livemode,
                ...(event.account ? { account: event.account } : {}),
                payloadHash: digest,
                payload: {
                    id: session.id,
                    intentId: session.metadata!.intentId,
                    payment_status: session.payment_status,
                    amount_total: session.amount_total,
                    currency: session.currency,
                    payment_intent: typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id ?? null,
                    email: (session.customer_details?.email || '').toLowerCase(),
                    ...(shipping?.address ? { shipping: { line1: shipping.address.line1 || '', ...(shipping.address.line2 ? { line2: shipping.address.line2 } : {}), city: shipping.address.city || '', state: shipping.address.state || '', postalCode: shipping.address.postal_code || '', country: shipping.address.country || '' } } : {}),
                },
            });
            return new Response(JSON.stringify({ received: true }), { status: 200 });
        }

        if (['refund.created', 'refund.updated', 'refund.failed', 'charge.refund.updated'].includes(event.type)) {
            if (!webhookSecret || !signature) return new Response('Signed payment webhook required', { status: 400 });
            const refund = event.data.object as Stripe.Refund;
            const paymentIntentId = typeof refund.payment_intent === 'string' ? refund.payment_intent : refund.payment_intent?.id;
            const chargeId = typeof refund.charge === 'string' ? refund.charge : refund.charge?.id;
            if (paymentIntentId && chargeId) {
                const digest = Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new globalThis.TextEncoder().encode(body))), b => b.toString(16).padStart(2, '0')).join('');
                await ctx.runMutation(internal.ordPayments.receive, {
                    eventId: event.id, type: event.type, livemode: event.livemode,
                    ...(event.account ? { account: event.account } : {}), payloadHash: digest,
                    payload: { id: refund.id, paymentIntentId, chargeId, status: refund.status, amountMinor: refund.amount, created: event.created },
                });
            }
            return new Response(JSON.stringify({ received: true }), { status: 200 });
        }

        // Commercial invoice payments must use a verified invoice snapshot, never Checkout metadata.
        if (event.type === 'charge.refunded' || event.type === 'charge.dispute.created') {
            if (!webhookSecret || !signature) return new Response('Signed payment webhook required', { status: 400 });
            const payment = (event.data.object as Stripe.Charge | Stripe.Dispute).payment_intent;
            const paymentIntentId = typeof payment === 'string' ? payment : payment?.id;
            if (paymentIntentId) await ctx.runAction(internal.commerceStripe.reconcileReversal, { paymentIntentId });
            // v2 orders: commission reversal/hold and credit reinstatement (no-op for other payments).
            if (paymentIntentId) {
                const isRefund = event.type === 'charge.refunded';
                const ch = event.data.object as Stripe.Charge;
                if(isRefund) await ctx.runMutation(internal.dlvTax.receiveRefund,{paymentIntentId,eventId:event.id,refundedMinor:ch.amount_refunded,chargeMinor:ch.amount});
                await ctx.runMutation(internal.ldgCommissions.onPaymentEvent, isRefund ? { paymentIntentId, kind: 'refund', refundedCents: ch.amount_refunded, chargeCents: ch.amount } : { paymentIntentId, kind: 'dispute', disputeId: (event.data.object as Stripe.Dispute).id });
            }
            // A partner's commission on a storefront order shrinks with a refund and is taken back for a dispute.
            if (paymentIntentId) {
                const charge = event.data.object as Stripe.Charge;
                await ctx.runMutation(internal.holmPartners.storefrontReversal, event.type === 'charge.dispute.created'
                    ? { paymentIntentId, kind: 'dispute' }
                    : { paymentIntentId, kind: 'refund', refundedCents: charge.amount_refunded || 0, chargeCents: charge.amount || 0 });
                if (event.type === 'charge.refunded')
                    await ctx.runMutation(internal.holmCredit.restoreOnRefund, { paymentIntentId, refundedCents: charge.amount_refunded || 0, chargeCents: charge.amount || 0 });
            }
        }
        // A partner's Stripe Connect account changed (for example, finished setup): keep their status current.
        if (event.type === 'account.updated') {
            if (!webhookSecret || !signature) return new Response('Signed payment webhook required', { status: 400 });
            // A live Connect endpoint also receives test-mode events for connected accounts: only
            // events in the same mode as this deployment's key may change a partner's status.
            const liveKey = /^(sk|rk)_live_/.test(stripeSecretKey);
            if (event.livemode !== liveKey) return new Response(JSON.stringify({ received: true, ignored: 'mode' }), { status: 200 });
            const account = event.data.object as Stripe.Account;
            await ctx.runMutation(internal.holmPayouts.setConnectStatus, {
                accountId: account.id,
                ready: !!account.payouts_enabled && account.capabilities?.transfers === 'active',
                due: [...(account.requirements?.currently_due ?? []), ...(account.requirements?.past_due ?? [])],
            });
            return new Response(JSON.stringify({ received: true }), { status: 200 });
        }
        // An abandoned storefront checkout gives its store-credit hold back.
        if (event.type === 'checkout.session.expired' || event.type === 'checkout.session.async_payment_failed') {
            if (!webhookSecret || !signature) return new Response('Signed payment webhook required', { status: 400 });
            if (!acceptsPlatformPayment(event.livemode, event.account)) return new Response(JSON.stringify({ received: true, ignored: 'payment_scope' }), { status: 200 });
            const id = (event.data.object as Stripe.Checkout.Session).metadata?.retailCheckoutId;
            if (id) await ctx.runMutation(internal.retailLaunch.updateInventory, { id: id as Id<'retailCheckouts'>, event: {
                kind: event.type === 'checkout.session.expired' ? 'expired' : 'payment_failed', sessionId: event.data.object.id,
            } });
            return new Response(JSON.stringify({ received: true }), { status: 200 });
        }
        // v2: dispute closed (won or lost) for a v2 order.
        if (event.type === 'charge.dispute.closed') {
            if (!webhookSecret || !signature) return new Response('Signed payment webhook required', { status: 400 });
            const d = event.data.object as Stripe.Dispute;
            const pi = typeof d.payment_intent === 'string' ? d.payment_intent : d.payment_intent?.id;
            if (pi && (d.status === 'won' || d.status === 'lost')) await ctx.runMutation(internal.ldgCommissions.onPaymentEvent, { paymentIntentId: pi, kind: d.status === 'won' ? 'dispute_won' : 'dispute_lost', disputeId: d.id });
        }
        // v2 payouts: observe connected-account bank arrival and platform Stripe payout failures.
        if (event.type.startsWith('payout.')) {
            if (!webhookSecret || !signature) return new Response('Signed payment webhook required', { status: 400 });
            const p = event.data.object as Stripe.Payout;
            const status = (['pending', 'in_transit', 'paid', 'failed', 'canceled'] as const).find((x) => x === p.status);
            if (event.account && status) {
                await ctx.runMutation(internal.ldgPayouts.observeBankPayout, { accountId: event.account, stripePayoutId: p.id, amountMinor: p.amount, status, ...(p.arrival_date ? { arrivalDate: p.arrival_date * 1000 } : {}), ...(p.failure_code ? { failureCode: p.failure_code } : {}) });
                return new Response(JSON.stringify({ received: true }), { status: 200 });
            }
            if (!event.account && (status === 'failed' || status === 'canceled') && acceptsPlatformPayment(event.livemode, undefined)) {
                await ctx.runMutation(internal.ldgPayouts.observeBankPayout, { accountId: 'platform', stripePayoutId: p.id, amountMinor: p.amount, status, ...(p.arrival_date ? { arrivalDate: p.arrival_date * 1000 } : {}), ...(p.failure_code ? { failureCode: p.failure_code } : {}) });
                return new Response(JSON.stringify({ received: true }), { status: 200 });
            }
        }
        if (event.type === 'transfer.reversed') {
            if (!webhookSecret || !signature) return new Response('Signed payment webhook required', { status: 400 });
            await ctx.runMutation(internal.ldgPayouts.onTransferReversed, { transferId: (event.data.object as Stripe.Transfer).id });
        }
        // A won dispute gives the partner's storefront commission back.
        if (event.type === 'charge.dispute.closed' && (event.data.object as Stripe.Dispute).status === 'won') {
            if (!webhookSecret || !signature) return new Response('Signed payment webhook required', { status: 400 });
            const payment = (event.data.object as Stripe.Dispute).payment_intent;
            const paymentIntentId = typeof payment === 'string' ? payment : payment?.id;
            if (paymentIntentId) await ctx.runMutation(internal.holmPartners.storefrontReversal, { paymentIntentId, kind: 'dispute_won' });
            return new Response(JSON.stringify({ received: true }), { status: 200 });
        }
        if (event.type === 'invoice.paid' && (event.data.object as Stripe.Invoice).metadata?.commerceProjectId) {
            if (!webhookSecret || !signature) return new Response('Signed invoice webhook required', { status: 400 });
            await ctx.runAction(internal.commerceStripe.reconcilePayment, { invoiceId: event.data.object.id });
        }
        // Handle the event
        if (event.type === "checkout.session.completed") {
            const session = event.data.object as Stripe.Checkout.Session;
            if (session.payment_status !== "paid") return new Response("Payment pending", { status: 200 });

            // Parse items from metadata
            let itemsData: any[] = [];
            try {
                itemsData = session.metadata?.items ? JSON.parse(session.metadata.items) : [];
            } catch (parseError) {
                console.error("Failed to parse Stripe items metadata:", parseError);
            }

            if (session.metadata?.retailCheckoutId) {
                if (!webhookSecret || !signature) return new Response('Signed payment webhook required', { status: 400 });
                if (!acceptsPlatformPayment(event.livemode, event.account)) return new Response(JSON.stringify({ received: true, ignored: 'payment_scope' }), { status: 200 });
                const saved = await ctx.runQuery(internal.retailLaunch.snapshot, { id: session.metadata.retailCheckoutId as Id<'retailCheckouts'> });
                const credit = saved?.creditCents ?? 0;
                if (!saved || session.currency !== 'usd' || session.amount_subtotal !== saved.subtotal || session.shipping_cost?.amount_subtotal !== saved.shipping ||
                    (session.total_details?.amount_discount ?? 0) !== credit ||
                    session.amount_total !== saved.subtotal - credit + saved.shipping + (session.total_details?.amount_tax || 0)) {
                    await recordStripeAlert(ctx, 'payment_webhook_error', 'legacy_total_mismatch', 'Stripe checkout webhook totals mismatch', `Session ${session.id} totals did not reconcile with retail checkout snapshot ${session.metadata.retailCheckoutId}`);
                    return new Response('Payment totals require reconciliation', { status: 400 });
                }
                itemsData = saved.items;
                const inventoryReady = await ctx.runMutation(internal.retailLaunch.updateInventory, { id: saved._id, event: { kind: 'paid', sessionId: session.id, paymentIntentId: typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id } });
                if (!inventoryReady) return new Response(JSON.stringify({ received: true, reviewRequired: true }), { status: 200 });
            }
            // Stripe versions expose delivery details in either location.
            const shippingDetails = (session as any).collected_information?.shipping_details || (session as any).shipping_details;

            const shippingAddress = shippingDetails?.address ? {
                line1: shippingDetails.address.line1 || "",
                line2: shippingDetails.address.line2 || undefined,
                city: shippingDetails.address.city || "",
                state: shippingDetails.address.state || undefined,
                postalCode: shippingDetails.address.postal_code || "",
                country: shippingDetails.address.country || "",
            } : undefined;

            // Get customer phone if available
            const customerPhone = session.customer_details?.phone || shippingDetails?.phone || undefined;

            // Create order in database
            const orderId = await ctx.runMutation(internal.orders.createOrder, {
                stripeSessionId: session.id,
                stripePaymentIntentId: typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id,
                customerEmail: session.customer_details?.email || "",
                customerName: session.customer_details?.name || undefined,
                customerPhone,
                items: itemsData,
                subtotal: (session.amount_subtotal || 0) / 100,
                shipping: (session.shipping_cost?.amount_total || 0) / 100,
                tax: (session.total_details?.amount_tax || 0) / 100,
                total: (session.amount_total || 0) / 100,
                currency: session.currency || "usd",
                shippingAddress,
            });

            if (!orderId) return new Response(JSON.stringify({ received: true, reviewRequired: true }), { status: 200 });

            // Send confirmation email via internal action
            if (session.customer_details?.email) {
                try {
                    await ctx.runAction(internal.emails.sendOrderConfirmation, {
                        customerEmail: session.customer_details.email,
                        customerName: session.customer_details.name || undefined,
                        orderId: session.id.slice(-12).toUpperCase(),
                        items: itemsData.map((item: any) => ({
                            name: item.name,
                            price: item.price,
                            quantity: item.quantity,
                        })),
                        subtotal: (session.amount_subtotal || 0) / 100,
                        shipping: (session.shipping_cost?.amount_total || 0) / 100,
                        total: (session.amount_total || 0) / 100,
                        shippingAddress,
                    });
                } catch (emailError: any) {
                    console.error("Failed to send email:", emailError.message);
                    // Don't fail the webhook if email fails
                }
            }

            // Partner commission on the order, if a partner's link brought this buyer.
            if (session.metadata?.retailCheckoutId) {
                // The order is already saved; a credit or commission problem must not fail the webhook.
                try {
                    await ctx.runMutation(internal.holmCredit.useCheckout, {
                        retailCheckoutId: session.metadata.retailCheckoutId as Id<'retailCheckouts'>,
                        paymentIntentId: typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id,
                    });
                } catch (err: any) {
                    console.error('Store credit settlement failed for session', session.id, err?.message);
                }
                try {
                    await ctx.runMutation(internal.holmPartners.storefrontCommission, {
                        retailCheckoutId: session.metadata.retailCheckoutId as Id<'retailCheckouts'>,
                        stripeSessionId: session.id,
                        paymentIntentId: typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id,
                        email: (session.customer_details?.email || '').toLowerCase(),
                        deliveryCents: session.shipping_cost?.amount_total || 0,
                        taxCents: session.total_details?.amount_tax || 0,
                    });
                } catch (err: any) {
                    console.error('Partner commission failed for session', session.id, err?.message);
                }
            }
            // Ashcroft payments are saved for manual dealer ordering, never sent to CJ.
            if (session.metadata?.retailCheckoutId) return new Response(JSON.stringify({ received: true }), { status: 200 });
            // Forward order to CJ Dropshipping if items have CJ mapping
            const productPricingRows = await ctx.runQuery(internal.cjHelpers.getProductPricingByStringIds, {
                productIds: itemsData
                    .map((item: any) => item.productId)
                    .filter((productId: unknown): productId is string => typeof productId === "string"),
            });
            const productPricingById = new Map(productPricingRows.map((row: any) => [row.id, row]));
            const cjProducts = itemsData
                .filter((item: any) => item.cjVariantId || item.cjSku)
                .map((item: any) => {
                    const pricing = productPricingById.get(item.productId);
                    return {
                        vid: item.cjVariantId || undefined,
                        sku: item.cjSku || undefined,
                        quantity: item.quantity,
                        productCost: pricing?.productCost,
                        estimatedShippingCost: pricing?.estimatedShippingCost,
                        retailPrice: item.price,
                    };
                });

            if (cjProducts.length > 0 && shippingAddress) {
                try {
                    await ctx.runAction(internal.cjDropshipping.createCjOrder, {
                        orderId,
                        orderNumber: session.id.slice(-12).toUpperCase(),
                        customerName: session.customer_details?.name || "Customer",
                        customerPhone: customerPhone || "",
                        customerEmail: session.customer_details?.email || "",
                        shippingAddress,
                        products: cjProducts,
                        customerShippingCollected: (session.shipping_cost?.amount_total || 0) / 100,
                        orderSubtotal: (session.amount_subtotal || 0) / 100,
                    });
                    console.log(`CJ order forwarding initiated for order ${orderId}`);
                } catch (cjError: any) {
                    console.error("Failed to forward order to CJ:", cjError.message);
                    // Don't fail the webhook if CJ order fails - it will be retried manually
                }
            }
        }

        return new Response(JSON.stringify({ received: true }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
        });
    }),
});


// ═══════════════════════════════════════════════════════════════════════════
// CJ DROPSHIPPING WEBHOOK
// Receives real-time notifications from CJ for order updates, tracking, etc.
// ═══════════════════════════════════════════════════════════════════════════

async function dispatchCjWebhookPayload(ctx: any, payload: ParsedCjWebhookPayload): Promise<boolean> {
    const {
        messageId: normalizedMessageId,
        type: normalizedType,
        messageType: normalizedMessageType,
        params,
    } = payload;

    switch (normalizedType) {
        case "ORDER":
            // Order status update from CJ
            return await handleCjOrderWebhook(ctx, params, normalizedMessageType);

        case "LOGISTIC":
            // Tracking/logistics update
            await handleCjLogisticsWebhook(ctx, params);
            return true;

        case "ORDERSPLIT":
            // Order was split into multiple shipments by CJ
            console.log("CJ Order Split:", JSON.stringify(params));
            await handleCjOrderSplitWebhook(ctx, params);
            return true;

        case "SOURCINGCREATE":
            // Per CJ docs: Sourcing result - the definitive sourcing approval/rejection.
            // This is CJ's primary notification when a sourcing request completes.
            // Contains: cjProductId, cjVariantId, cjVariantSku, cjSourcingId, status, failReason
            console.log(`CJ SOURCINGCREATE:`, JSON.stringify(params));
            return await handleCjSourcingCreateWebhookV2(ctx, params);

        case "PRODUCT":
            // Per CJ docs: Product catalog update (description, price, image, status changes)
            // NOTE: This is NOT for sourcing results - use SOURCINGCREATE for that.
            console.log(`CJ PRODUCT update:`, params);
            await handleCjProductWebhook(ctx, params);
            return true;

        case "VARIANT":
            // Variant info from CJ - contains the vid we need for fulfillment
            console.log(`CJ VARIANT update:`, params);
            await handleCjVariantWebhook(ctx, params);
            return true;

        case "STOCK":
            console.log(`CJ STOCK update:`, params);
            await handleCjStockWebhook(ctx, params);
            return true;

        default:
            console.log(`Unknown CJ webhook type: ${normalizedType}`, {
                messageId: normalizedMessageId,
                paramKeys: Object.keys(params),
            });
            return true;
    }
}

const getInventoryLowStockThreshold = (): number => {
    const raw = process.env.CJ_LOW_STOCK_THRESHOLD?.trim();
    if (!raw) return 3;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 3;
};

const firstString = (...values: unknown[]): string | undefined => {
    for (const value of values) {
        if (typeof value === "string" && value.trim()) return value.trim();
        if (typeof value === "number" && Number.isFinite(value)) return String(value);
    }
    return undefined;
};

const normalizeWebhookInventoryRows = (value: unknown): Array<Record<string, unknown>> =>
    Array.isArray(value) ? value.filter((row): row is Record<string, unknown> => typeof row === "object" && row !== null) : [];

const getRowsFromWebhookStockValue = (value: unknown): Array<Record<string, unknown>> => {
    if (Array.isArray(value)) return normalizeWebhookInventoryRows(value);
    if (!value || typeof value !== "object") return [];
    const record = value as Record<string, unknown>;
    return normalizeWebhookInventoryRows(
        record.inventory ??
        record.inventories ??
        record.stock ??
        record.rows ??
        [record]
    );
};

const getCjStockWebhookEntries = (params: unknown): Array<{
    vid?: string;
    sku?: string;
    rows: Array<Record<string, unknown>>;
}> => {
    if (!params || typeof params !== "object") return [];

    if (Array.isArray(params)) {
        return params.map((entry) => {
            const record = entry && typeof entry === "object" ? entry as Record<string, unknown> : {};
            return {
                vid: firstString(record.vid, record.variantId, record.cjVariantId),
                sku: firstString(record.sku, record.variantSku, record.cjVariantSku),
                rows: getRowsFromWebhookStockValue(record),
            };
        }).filter((entry) => (entry.vid || entry.sku) && entry.rows.length > 0);
    }

    const record = params as Record<string, unknown>;
    const directRows = getRowsFromWebhookStockValue(record);
    const directEntry = (record.vid || record.sku || record.variantId || record.cjVariantId) && directRows.length > 0
        ? [{
            vid: firstString(record.vid, record.variantId, record.cjVariantId),
            sku: firstString(record.sku, record.variantSku, record.cjVariantSku),
            rows: directRows,
        }]
        : [];

    const nestedEntries = Object.entries(record)
        .filter(([key]) => !["vid", "variantId", "cjVariantId", "sku", "variantSku", "cjVariantSku", "inventory", "inventories", "stock", "rows"].includes(key))
        .map(([key, value]) => {
            const nested = value && typeof value === "object" ? value as Record<string, unknown> : {};
            const rows = getRowsFromWebhookStockValue(value);
            return {
                vid: firstString(nested.vid, nested.variantId, nested.cjVariantId, key),
                sku: firstString(nested.sku, nested.variantSku, nested.cjVariantSku),
                rows,
            };
        })
        .filter((entry) => (entry.vid || entry.sku) && entry.rows.length > 0);

    return [...directEntry, ...nestedEntries];
};

const sumSnapshotInventory = (snapshots: CjInventorySnapshot[]): number | undefined => {
    const totals = snapshots
        .map((snapshot) => snapshot.totalInventoryNum)
        .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
    return totals.length > 0 ? totals.reduce((total, value) => total + value, 0) : undefined;
};

async function handleCjStockWebhook(ctx: any, params: unknown) {
    const checkedAt = new Date().toISOString();
    const lowStockThreshold = getInventoryLowStockThreshold();
    const entries = getCjStockWebhookEntries(params);

    for (const entry of entries) {
        const snapshot = summarizeCjInventoryRows(entry.rows as any, {
            vid: entry.vid,
            sku: entry.sku,
            lastCheckedAt: checkedAt,
            lowStockThreshold,
        });
        const products = await ctx.runQuery(internal.cjHelpers.getProductsLinkedToCjInventoryTarget, {
            vid: snapshot.vid,
            sku: snapshot.sku,
        });

        for (const product of products) {
            const existingSnapshots = Array.isArray(product.cjInventoryByVariant)
                ? product.cjInventoryByVariant as CjInventorySnapshot[]
                : [];
            const snapshotKey = snapshot.vid ? `vid:${snapshot.vid}` : snapshot.sku ? `sku:${snapshot.sku}` : "product";
            const mergedSnapshots = [
                ...existingSnapshots.filter((existing) => {
                    const existingKey = existing.vid ? `vid:${existing.vid}` : existing.sku ? `sku:${existing.sku}` : "product";
                    return existingKey !== snapshotKey;
                }),
                snapshot,
            ];
            const status = mergeCjInventoryStatuses(mergedSnapshots);
            const totalInventoryNum = sumSnapshotInventory(mergedSnapshots);
            const firstError = mergedSnapshots.find((item) => item.status === "error")?.error;

            await ctx.runMutation(internal.cjHelpers.updateProductInventorySnapshot, {
                productId: product._id,
                status,
                totalInventoryNum,
                checkedAt,
                error: firstError,
                snapshots: mergedSnapshots,
                source: "webhook",
            });
        }
    }
}

export const processClaimedCjWebhook = internalAction({
    args: { messageId: v.string(), type: v.string(), claimToken: v.string() },
    handler: async (ctx, args) => {
        const record = await ctx.runQuery(internal.cjHelpers.getWebhookProcessingRecord, {
            messageId: args.messageId,
        });
        if (!record || record.status !== "processing" || record.claimToken !== args.claimToken || !record.payload) return;
        let failureMessage = `${args.type} handler could not correlate the webhook`;
        try {
            const handled = await dispatchCjWebhookPayload(ctx, record.payload as ParsedCjWebhookPayload);
            if (handled) {
                await ctx.runMutation(internal.cjHelpers.markWebhookProcessed, args);
                return;
            }
        } catch (error: unknown) {
            failureMessage = error instanceof Error ? error.message : "Webhook processing failed";
        }
        if ((record.attempts ?? 1) < 8) {
            await ctx.runMutation(internal.cjHelpers.markWebhookRetryable, {
                ...args,
                error: failureMessage.slice(0, 500),
            });
            const delayMs = Math.min(30 * 60 * 1000, 30_000 * 2 ** Math.max(0, (record.attempts ?? 1) - 1));
            await ctx.scheduler.runAfter(delayMs, internal.http.retryCjWebhook, {
                messageId: args.messageId,
                type: args.type,
            });
        } else {
            await ctx.runMutation(internal.cjHelpers.markWebhookFailed, args);
        }
    },
});

export const retryCjWebhook = internalAction({
    args: { messageId: v.string(), type: v.string() },
    handler: async (ctx, args) => {
        const record = await ctx.runQuery(internal.cjHelpers.getWebhookProcessingRecord, {
            messageId: args.messageId,
        });
        if (!record?.payload || (record.attempts ?? 1) >= 8 || record.status === "processed") return;
        const claim = await ctx.runMutation(internal.cjHelpers.claimWebhookProcessing, {
            ...args,
            payload: record.payload,
        });
        if (!claim.claimed || !claim.claimToken) return;
        await ctx.scheduler.runAfter(0, internal.http.processClaimedCjWebhook, {
            ...args,
            claimToken: claim.claimToken,
        });
    },
});

http.route({
    path: "/cj/webhook",
    method: "POST",
    handler: httpAction(async (ctx, request) => {
        const rawBody = await request.text();
        if (rawBody.length > 256_000) {
            return cjJsonResponse({ success: false, error: "Webhook payload is too large" }, 413);
        }
        const signature = await verifyIncomingCjWebhook(ctx, request, rawBody);
        if (!signature.ok) return cjJsonResponse({ success: false, error: signature.error }, signature.status);
        const parsed = parseCjWebhookPayload(rawBody);
        if (parsed.ok === false) return cjJsonResponse({ success: false, error: parsed.error }, parsed.status);
        const payload = parsed.payload;
        const claim = await ctx.runMutation(internal.cjHelpers.claimWebhookProcessing, {
            messageId: payload.messageId,
            type: payload.type,
            payload,
        });
        if (!claim.claimed || !claim.claimToken) {
            return cjJsonResponse({ success: true, skipped: true, status: claim.status });
        }
        await ctx.scheduler.runAfter(0, internal.http.processClaimedCjWebhook, {
            messageId: payload.messageId,
            type: payload.type,
            claimToken: claim.claimToken,
        });
        return cjJsonResponse({ success: true, accepted: true }, 200);
    }),
});

// Handle CJ Order status webhook
/** Handles CJ Dropshipping order status webhook events. */
async function handleCjOrderWebhook(ctx: any, params: any, _messageType: string): Promise<boolean> {
    const { cjOrderId, orderNumber, orderStatus, trackNumber, logisticName, trackingUrl } = params;

    if (!orderNumber) {
        console.error("CJ Order webhook missing orderNumber");
        return false;
    }

    console.log(`CJ Order ${orderNumber} status: ${orderStatus}, tracking: ${trackNumber}`);

    // Find order by order number (stripeSessionId last 12 chars uppercase)
    try {
        await ctx.runMutation(internal.cjHelpers.handleCjWebhookUpdate, {
            orderNumber,
            cjOrderId: cjOrderId?.toString(),
            cjStatus: mapCjOrderStatus(orderStatus),
            trackingNumber: trackNumber || undefined,
            trackingUrl: trackingUrl || undefined,
            carrier: logisticName || undefined,
        });
        return true;
    } catch (error: any) {
        console.error("Failed to process CJ order webhook:", error.message);
        return false;
    }
}

// Handle CJ ORDERSPLIT webhook — order was split into multiple shipments
async function handleCjOrderSplitWebhook(ctx: any, params: any) {
    const { originalOrderId, splitOrderList, orderSplitTime } = params;

    if (!originalOrderId) {
        console.error("CJ ORDERSPLIT webhook missing originalOrderId");
        return;
    }

    if (!Array.isArray(splitOrderList) || splitOrderList.length === 0) {
        console.warn(`CJ ORDERSPLIT: No split orders provided for original order ${originalOrderId}`);
        return;
    }

    console.log(`CJ ORDERSPLIT: Order ${originalOrderId} split into ${splitOrderList.length} shipments`);

    // Persist split data — let errors bubble so the webhook isn't marked as processed on failure
    const validSplitOrders = splitOrderList
        .map((split: any) => ({
            cjOrderId: split.orderCode || split.orderId || '',
            orderStatus: split.orderStatus ?? undefined,
            splitAt: orderSplitTime || new Date().toISOString(),
        }))
        .filter((s: any) => s.cjOrderId !== '');

    if (validSplitOrders.length === 0) {
        throw new Error(`CJ ORDERSPLIT: All ${splitOrderList.length} split children have missing order IDs — cannot persist`);
    }

    if (validSplitOrders.length < splitOrderList.length) {
        console.warn(`CJ ORDERSPLIT: Dropped ${splitOrderList.length - validSplitOrders.length} children with blank cjOrderId`);
    }

    await ctx.runMutation(internal.cjHelpers.handleCjOrderSplitUpdate, {
        originalCjOrderId: originalOrderId.toString(),
        splitOrders: validSplitOrders,
    });

    // Send customer notification — best-effort, fire-and-forget
    try {
        const order = await ctx.runQuery(internal.cjHelpers.getOrderByCjOrderId, {
            cjOrderId: originalOrderId.toString(),
        });
        if (order?.customerEmail) {
            // Don't await — let the email send asynchronously
            void ctx.runAction(internal.emails.sendOrderSplitNotification, {
                customerEmail: order.customerEmail,
                customerName: order.customerName || undefined,
                orderId: (order.stripeSessionId || order.stripeInvoiceId || String(order._id)).slice(-12).toUpperCase(),
                splitOrderIds: validSplitOrders.map(s => s.cjOrderId),
            }).catch((emailErr: any) => {
                console.warn(`CJ ORDERSPLIT: Email notification failed (non-fatal): ${emailErr.message}`);
            });
        }
    } catch (lookupErr: any) {
        // Non-fatal — order lookup for email shouldn't block the webhook
        console.warn(`CJ ORDERSPLIT: Order lookup for email failed (non-fatal): ${lookupErr.message}`);
    }
}

// Handle CJ Logistics/tracking webhook
/** Handles CJ Dropshipping logistics/tracking webhook events. */
async function handleCjLogisticsWebhook(ctx: any, params: any) {
    const { orderId, trackingNumber, logisticName, trackingStatus, trackingUrl } = params;
    const trackingStatusCode = Number(trackingStatus);
    const cjTrackingStatus = getCjTrackingStatusLabel(trackingStatus);

    console.log(`CJ Logistics update for order ${orderId}: ${trackingNumber}, status: ${trackingStatus}`);

    // Map CJ tracking status to our status
    let cjStatus: string = "shipped";
    if (trackingStatusCode === 12) {
        cjStatus = "delivered";
    } else if (trackingStatusCode === 14) {
        cjStatus = "failed";
    }

    // Try primary update (parent order)
    await ctx.runMutation(internal.cjHelpers.handleCjLogisticsUpdate, {
        cjOrderId: orderId?.toString(),
        trackingNumber: trackingNumber || undefined,
        trackingUrl: trackingUrl || undefined,
        carrier: logisticName || undefined,
        cjTrackingStatus,
        cjStatus,
    });

    // Also try updating split order tracking (if this orderId is a split child)
    try {
        await ctx.runMutation(internal.cjHelpers.handleSplitOrderTrackingUpdate, {
            splitCjOrderId: orderId?.toString(),
            trackingNumber: trackingNumber || undefined,
            trackingUrl: trackingUrl || undefined,
            carrier: logisticName || undefined,
        });
    } catch (splitErr: any) {
        // Non-fatal — split order tracking is best-effort
        console.warn(`CJ Logistics: Split order tracking update failed (non-fatal): ${splitErr.message}`);
    }
}

function getCjTrackingStatusLabel(trackingStatus: unknown): string | undefined {
    if (typeof trackingStatus === "string" && trackingStatus.trim() && Number.isNaN(Number(trackingStatus))) {
        return trackingStatus.trim();
    }

    const code = Number(trackingStatus);
    if (!Number.isFinite(code)) return undefined;

    if (code === 12) return "Delivered";
    if (code === 13) return "Delivery exception";
    if (code === 14) return "Delivery failed";
    return undefined;
}

// ═══════════════════════════════════════════════════════════════════════════
// CJ SOURCINGCREATE WEBHOOK — Primary sourcing result handler
// Per CJ docs: This is sent when a sourcing request is completed or failed.
// Payload: { cjProductId, cjVariantId, cjVariantSku, cjSourcingId, status, failReason, createDate }
// ═══════════════════════════════════════════════════════════════════════════
async function handleCjSourcingCreateWebhookV2(ctx: any, params: any): Promise<boolean> {
    const parsed = parseCjSourcingWebhookEvidence(params);
    if (parsed.ok === false) {
        console.error(parsed.error);
        return false;
    }
    const result = await ctx.runMutation(internal.cjSourcingJobs.applyWebhookEvidence, parsed.evidence);
    if (!result.handled) {
        console.error(`CJ SOURCINGCREATE webhook could not be correlated: sourcingId=${parsed.evidence.sourcingId} code=${result.code}`);
        return false;
    }
    if (result.code.includes("DUPLICATE") || result.code.includes("CONFLICTING")) {
        console.error(`CJ SOURCINGCREATE data integrity error: sourcingId=${parsed.evidence.sourcingId} code=${result.code}`);
    }
    return true;
}

async function handleCjSourcingCreateWebhook(ctx: any, params: any): Promise<boolean> {
    const {
        cjProductId,
        cjVariantId,
        cjVariantSku,
        cjSourcingId,
        status: rawStatus, // "completed" or "failed" (may arrive in different cases)
        failReason,
        createDate,
    } = params;

    // Normalize status to lowercase for case-insensitive matching.
    // CJ has been observed sending "completed", "Completed", and "COMPLETED".
    const status = typeof rawStatus === "string" ? rawStatus.toLowerCase() : rawStatus;

    console.log(`CJ SOURCINGCREATE: sourcingId=${cjSourcingId}, rawStatus=${rawStatus}, normalizedStatus=${status}, cjProductId=${cjProductId}, cjVariantId=${cjVariantId}, sku=${cjVariantSku}`);

    if (!cjSourcingId) {
        console.error("CJ SOURCINGCREATE webhook missing cjSourcingId");
        return false;
    }

    // ─── Strategy 1: Find product by cjSourcingId (most reliable link) ───
    let products = await ctx.runQuery(internal.cjHelpers.getProductByCjSourcingId, {
        cjSourcingId: String(cjSourcingId),
    });

    // Fail closed: if multiple products share the same cjSourcingId, that's a
    // data-integrity issue — bail out instead of silently mutating all matches.
    if (products && products.length > 1) {
        console.error(
            `CJ SOURCINGCREATE: DATA INTEGRITY ERROR — ${products.length} products share cjSourcingId=${cjSourcingId}. ` +
            `Refusing to update. Product IDs: ${products.map((p: any) => p._id).join(', ')}`
        );
        // Return true to mark as processed — retrying won't fix a data integrity issue
        return true;
    }

    // ─── Strategy 2: Fallback by cjProductId ───
    if ((!products || products.length === 0) && cjProductId) {
        console.log(`CJ SOURCINGCREATE: No match by sourcingId=${cjSourcingId}, trying cjProductId=${cjProductId}`);
        products = await ctx.runQuery(internal.cjHelpers.getProductByCjProductId, {
            cjProductId: String(cjProductId),
        });

        // Fail closed on non-unique cjProductId matches too
        if (products && products.length > 1) {
            console.error(
                `CJ SOURCINGCREATE: DATA INTEGRITY ERROR — ${products.length} products share cjProductId=${cjProductId}. ` +
                `Refusing to update. Product IDs: ${products.map((p: any) => p._id).join(', ')}`
            );
            return true;
        }
    }

    // ─── Strategy 3: Match by thirdProductId against pending/rejected products ───
    if (!products || products.length === 0) {
        console.log(`CJ SOURCINGCREATE: No match by sourcingId or productId, checking all pending products`);
        const pendingProducts = await ctx.runQuery(internal.cjHelpers.getProductsPendingSourcing, {});
        const rejectedProducts = await ctx.runQuery(internal.cjHelpers.getRejectedProductsForRecheck, {});
        const allCandidates = [...pendingProducts, ...rejectedProducts];

        // Try matching by thirdProductId (we set this to our internal product._id during sourcing create)
        if (params.thirdProductId) {
            const match = allCandidates.filter((p: any) => p._id === params.thirdProductId);
            if (match.length > 0) {
                products = match;
                console.log(`CJ SOURCINGCREATE: Matched by thirdProductId=${params.thirdProductId}`);
            }
        }
    }

    // ─── Strategy 4: Match by sourceUrl (last resort) ───
    // CJ's webhook payload sometimes includes productUrl. If all ID-based
    // strategies failed (e.g., cjSourcingId not stored yet because the
    // cron hadn't run), try matching by the original product URL.
    if ((!products || products.length === 0) && params.productUrl) {
        console.log(`CJ SOURCINGCREATE: Trying sourceUrl match: ${params.productUrl}`);
        const urlMatches = await ctx.runQuery(internal.cjHelpers.getProductBySourceUrl, {
            sourceUrl: params.productUrl,
        });
        // Only use URL match if it's unambiguous (exactly one product)
        if (urlMatches && urlMatches.length === 1) {
            products = urlMatches;
            console.log(`CJ SOURCINGCREATE: Matched by sourceUrl for ${urlMatches[0].name}`);
        } else if (urlMatches && urlMatches.length > 1) {
            console.warn(
                `CJ SOURCINGCREATE: ${urlMatches.length} products share sourceUrl=${params.productUrl}. ` +
                `Skipping ambiguous match. Product IDs: ${urlMatches.map((p: any) => p._id).join(', ')}`
            );
        }
    }

    if (!products || products.length === 0) {
        // CRITICAL: Return false so the webhook is NOT marked as processed.
        // This allows CJ's automatic retry to re-attempt delivery, and the
        // cron job will also pick this up as a safety net.
        console.error(
            `CJ SOURCINGCREATE: No product found for sourcingId=${cjSourcingId}. ` +
            `Webhook will NOT be marked as processed — CJ retry + cron will catch this.`
        );
        return false;
    }

    for (const product of products) {
        if (status === "completed") {
            // Sourcing succeeded! Update with all CJ IDs provided.
            console.log(`CJ SOURCINGCREATE APPROVED: ${product.name} → cjProductId=${cjProductId}, cjVariantId=${cjVariantId}, cjSku=${cjVariantSku}`);

            await ctx.runMutation(internal.cjHelpers.updateProductSourcingStatus, {
                productId: product._id,
                status: "approved",
                cjProductId: cjProductId || undefined,
                cjVariantId: cjVariantId || undefined,
                cjSku: cjVariantSku || undefined,
                sourcingId: String(cjSourcingId),
            });
            if (cjProductId) {
                try {
                    await ctx.scheduler.runAfter(0, internal.cjDropshipping.refreshConfirmedProductPricingWithRetry, {
                        productId: product._id,
                        cjProductId: String(cjProductId),
                        cjVariantId: cjVariantId ? String(cjVariantId) : undefined,
                        cjSku: cjVariantSku ? String(cjVariantSku) : undefined,
                        sourcingId: String(cjSourcingId),
                        attempt: 1,
                    });
                    console.log(`CJ SOURCINGCREATE: scheduled pricing refresh for ${product.name}`);
                } catch (scheduleError: any) {
                    console.error(`CJ SOURCINGCREATE: failed to schedule pricing refresh for ${product.name}:`, scheduleError?.message || scheduleError);
                    return false;
                }
            }
        } else if (status === "failed") {
            // Sourcing actually failed — mark as rejected with reason
            console.log(`CJ SOURCINGCREATE REJECTED: ${product.name} → reason: ${failReason}`);

            await ctx.runMutation(internal.cjHelpers.updateProductSourcingStatus, {
                productId: product._id,
                status: "rejected",
                error: failReason || "Sourcing failed - CJ could not find a supplier",
                sourcingId: String(cjSourcingId),
            });
        } else {
            console.log(`CJ SOURCINGCREATE: Unknown status "${status}" for ${product.name}, logging only`);
        }
    }

    return true;
}

// ═══════════════════════════════════════════════════════════════════════════
// CJ PRODUCT WEBHOOK — Catalog update handler (NOT sourcing results)
// Per CJ docs: Sent when a product in your CJ catalog is created or updated.
// Contains changed fields in params.fields[]. Used for keeping local catalog in sync.
// ═══════════════════════════════════════════════════════════════════════════
async function handleCjProductWebhook(ctx: any, params: any) {
    const { pid, productName, productNameEn, productStatus, productDescription, productImage, productSellPrice, fields } = params;

    if (!pid) {
        console.error("CJ Product webhook missing pid");
        return;
    }

    // Find product by CJ product ID in our database
    const products = await ctx.runQuery(internal.cjHelpers.getProductByCjProductId, { cjProductId: pid });

    if (!products || products.length === 0) {
        // This is normal — CJ sends PRODUCT updates for ALL catalog products,
        // not just ones we've sourced. Only process ones we have locally.
        console.log(`CJ PRODUCT webhook: No local product for pid=${pid}, ignoring catalog update`);
        return;
    }

    // Log which fields changed (CJ sends this in the `fields` array)
    const changedFields = fields || [];
    console.log(`CJ PRODUCT update for pid=${pid}: changed fields = [${changedFields.join(', ')}]`);

    for (const product of products) {
        // If productStatus is set and indicates the product was removed/disabled
        // from CJ's catalog, we should flag it.
        if (productStatus !== null && productStatus !== undefined) {
            // Per CJ docs: productStatus values aren't fully documented in the webhook guide,
            // but in the product detail API, active products have non-null status.
            // If the product is removed from CJ's catalog, we need to know.
            console.log(`CJ PRODUCT status change for ${product.name}: productStatus=${productStatus}`);
        }

        // Log the update for admin visibility — price and description changes
        // can be synced here in the future if needed.
        console.log(`CJ PRODUCT catalog update for ${product.name}: fields=[${changedFields.join(', ')}], ` +
            `name=${productNameEn || productName || '(unchanged)'}, price=${productSellPrice || '(unchanged)'}`);
    }
}

// Handle CJ Variant webhook (variant IDs for fulfillment)
/** Handles CJ Dropshipping variant/SKU webhook events. */
async function handleCjVariantWebhook(ctx: any, params: any) {
    const {
        pid,
        vid,
        variantSku,
        variantName,
        variantStatus,
        variantImage,
        variantSellPrice,
        variantValue1,
        variantValue2,
    } = params;

    if (!pid || !vid) {
        console.error("CJ Variant webhook missing pid or vid");
        return;
    }

    console.log(`Processing CJ Variant: pid=${pid}, vid=${vid}, sku=${variantSku}`);

    // Find product by CJ product ID
    const products = await ctx.runQuery(internal.cjHelpers.getProductByCjProductId, { cjProductId: pid });

    // If not found by CJ product ID, try to find pending products and link them
    if (!products || products.length === 0) {
        console.log(`CJ Variant webhook: No product found for pid=${pid}, trying to find pending products`);

        // Try to find pending products that might match this CJ product
        const pendingProducts = await ctx.runQuery(internal.cjHelpers.getProductsPendingSourcing, {});

        if (pendingProducts && pendingProducts.length > 0) {
            // Log available pending products for manual linking if needed
            console.log(`Found ${pendingProducts.length} pending products that could be linked to CJ pid=${pid}`);
        }
        return;
    }

    // Only process if variant is active (status 22)
    if (variantStatus !== 22) {
        console.log(`CJ Variant ${vid} has status ${variantStatus}, skipping (not active)`);
        return;
    }

    // Build a friendly variant name from available data
    const friendlyName = variantName ||
        (variantValue1 && variantValue2 ? `${variantValue1} - ${variantValue2}` :
            variantValue1 || variantValue2 || `Variant ${vid}`);

    // Build the CJ variant object
    const cjVariant = {
        vid: vid,
        sku: variantSku || "",
        name: friendlyName,
        price: variantSellPrice && Number.isFinite(parseFloat(variantSellPrice)) ? parseFloat(variantSellPrice) : undefined,
        image: variantImage,
    };

    // Append variant to each matching product
    for (const product of products) {
        console.log(`Appending CJ variant to ${product.name}: vid=${vid}, name=${friendlyName}`);

        await ctx.runMutation(internal.cjHelpers.appendCjVariant, {
            productId: product._id,
            cjVariant,
        });
    }
}


// Map CJ order status strings to our status
/** Maps CJ Dropshipping order status codes to internal status strings. */
function mapCjOrderStatus(cjStatus: string): string {
    const statusMap: Record<string, string> = {
        "CREATED": "confirmed",
        "IN_CART": "confirmed",
        "UNPAID": "confirmed",
        "UNSHIPPED": "processing",
        "SHIPPED": "shipped",
        "DELIVERED": "delivered",
        "CANCELLED": "cancelled",
    };
    return statusMap[cjStatus] || "processing";
}


// ═══════════════════════════════════════════════════════════════════════════
// OTAPI 1688 API PROXY ROUTES
// Proxies API calls to OTAPI 1688 on RapidAPI to avoid CORS and keep API key secure
// ═══════════════════════════════════════════════════════════════════════════

const RAPIDAPI_HOST = "otapi-1688.p.rapidapi.com";

// Map our sort options to OTAPI OrderBy values
/** Maps client-side sortBy value to OTAPI OrderBy parameter. */
function mapSortOrder(sortBy?: string): string {
    switch (sortBy) {
        case 'price_asc': return 'Price:Asc';
        case 'price_desc': return 'Price:Desc';
        case 'orders': return 'Popularity:Desc';
        case 'rating': return 'Popularity:Desc'; // OTAPI doesn't have rating sort, use popularity
        default: return 'Popularity:Desc';
    }
}

// Search products on 1688 via OTAPI
// NOTE: Route path "/aliexpress/search" is kept for backward compatibility.
// This endpoint now proxies to OTAPI 1688, not AliExpress.
http.route({
    path: "/aliexpress/search",
    method: "POST",
    handler: httpAction(async (ctx, request) => {
        const rapidApiKey = process.env.RAPIDAPI_KEY;
        console.log(`[Search /aliexpress Debug] RAPIDAPI_KEY present: ${Boolean(rapidApiKey)}`);

        if (!rapidApiKey) {
            console.error('[Search /aliexpress Debug] RAPIDAPI_KEY is NOT set!');
            return new Response(
                JSON.stringify({ error: "RapidAPI key not configured. Please set RAPIDAPI_KEY in Convex dashboard." }),
                { status: 500, headers: { "Content-Type": "application/json", ...corsHeaders } }
            );
        }

        try {
            const body = await request.json();
            const rawQuery = typeof body.query === 'string' ? body.query.trim() : '';
            if (!rawQuery) {
                return new Response(
                    JSON.stringify({ error: "Query parameter is required and must be a non-empty string" }),
                    { status: 400, headers: { "Content-Type": "application/json", ...corsHeaders } }
                );
            }
            const page = Math.max(1, Math.floor(Number(body.page) || 1));
            const pageSize = Math.min(100, Math.max(1, Math.floor(Number(body.pageSize) || 40)));
            const { minPrice, maxPrice, sortBy } = body;

            // OTAPI uses framePosition (0-based offset) and frameSize
            const framePosition = (page - 1) * pageSize;
            const params = new URLSearchParams({
                language: 'en',
                framePosition: String(framePosition),
                frameSize: String(pageSize),
                ItemTitle: rawQuery,
                OrderBy: mapSortOrder(sortBy),
            });

            // OTAPI prices are in CNY — convert USD input (configurable rate, default 7.2)
            const usdToCny = parseFloat(process.env.USD_CNY_RATE || '7.2') || 7.2;
            if (minPrice) {
                const parsed = parseFloat(minPrice);
                if (Number.isFinite(parsed)) params.append("MinPrice", String(Math.round(parsed * usdToCny)));
            }
            if (maxPrice) {
                const parsed = parseFloat(maxPrice);
                if (Number.isFinite(parsed)) params.append("MaxPrice", String(Math.round(parsed * usdToCny)));
            }

            const SEARCH_DEBUG = process.env.SEARCH_DEBUG === "true";
            const searchUrl = `https://${RAPIDAPI_HOST}/BatchSearchItemsFrame?${params.toString()}`;
            if (SEARCH_DEBUG) {
                console.log(`[Search /aliexpress Debug] page=${page}, pageSize=${pageSize}`);
                console.log(`[Search /aliexpress Debug] Fetching upstream endpoint: BatchSearchItemsFrame`);
            }

            const searchController = new AbortController();
            const searchTimeout = setTimeout(() => searchController.abort(), 15000);
            const fetchStart = Date.now();
            let response: Response;
            try {
                response = await fetch(
                    searchUrl,
                    {
                        method: "GET",
                        headers: {
                            "X-RapidAPI-Key": rapidApiKey,
                            "x-rapidapi-host": RAPIDAPI_HOST,
                            "Content-Type": "application/json",
                        },
                        signal: searchController.signal,
                    }
                );
            } finally {
                clearTimeout(searchTimeout);
            }

            if (!response.ok) {
                const errorText = await response.text();
                console.error("OTAPI 1688 Search Error:", {
                    status: response.status,
                    bodyLength: errorText.length,
                });
                return new Response(
                    JSON.stringify({ error: `API Error: ${response.status}` }),
                    { status: response.status, headers: { "Content-Type": "application/json", ...corsHeaders } }
                );
            }

            const data = await response.json();

            // Normalize through the same pipeline as aggregated search
            // so callers (searchProducts, getHotProducts) get a consistent shape
            const { products: normalized, totalCount: upstreamTotal } = normalizeOtapi1688(data);

            return new Response(
                JSON.stringify({
                    products: normalized,
                    totalCount: upstreamTotal,
                    currentPage: page,
                    totalPages: Math.ceil(upstreamTotal / pageSize),
                }),
                { status: 200, headers: { "Content-Type": "application/json", ...corsHeaders } }
            );
        } catch (error: any) {
            console.error("OTAPI 1688 search error:", error);
            const isTimeout = error?.name === 'AbortError';
            return new Response(
                JSON.stringify({ error: isTimeout ? 'Upstream request timed out' : (error.message || 'Search failed') }),
                { status: isTimeout ? 504 : 500, headers: { "Content-Type": "application/json", ...corsHeaders } }
            );
        }
    }),
});

// CORS preflight for search
http.route({
    path: "/aliexpress/search",
    method: "OPTIONS",
    handler: httpAction(async () => {
        return new Response(null, { status: 204, headers: corsHeaders });
    }),
});

// Get product details by ID (OTAPI 1688)
// NOTE: Route path "/aliexpress/product" is kept for backward compatibility.
// This endpoint now proxies to OTAPI 1688, not AliExpress.
http.route({
    path: "/aliexpress/product",
    method: "POST",
    handler: httpAction(async (ctx, request) => {
        const rapidApiKey = process.env.RAPIDAPI_KEY;

        if (!rapidApiKey) {
            return new Response(
                JSON.stringify({ error: "RapidAPI key not configured. Please set RAPIDAPI_KEY in Convex dashboard." }),
                { status: 500, headers: { "Content-Type": "application/json", ...corsHeaders } }
            );
        }

        try {
            const body = await request.json();
            const productId = typeof body.productId === 'string' ? body.productId.trim() : '';

            if (!productId) {
                return new Response(
                    JSON.stringify({ error: "Product ID is required and must be a string" }),
                    { status: 400, headers: { "Content-Type": "application/json", ...corsHeaders } }
                );
            }

            // Ensure ID has the abb- prefix for OTAPI and validate format
            const otapiId = productId.startsWith('abb-') ? productId : `abb-${productId}`;
            if (!/^abb-\d+$/.test(otapiId)) {
                return new Response(
                    JSON.stringify({ error: "Product ID must be numeric (with optional abb- prefix)" }),
                    { status: 400, headers: { "Content-Type": "application/json", ...corsHeaders } }
                );
            }
            const detailParams = new URLSearchParams({ language: 'en', itemId: otapiId });

            const detailController = new AbortController();
            const detailTimeout = setTimeout(() => detailController.abort(), 15000);
            let response: Response;
            try {
                response = await fetch(
                    `https://${RAPIDAPI_HOST}/BatchGetItemFullInfo?${detailParams.toString()}`,
                    {
                        method: "GET",
                        headers: {
                            "X-RapidAPI-Key": rapidApiKey,
                            "x-rapidapi-host": RAPIDAPI_HOST,
                            "Content-Type": "application/json",
                        },
                        signal: detailController.signal,
                    }
                );
            } finally {
                clearTimeout(detailTimeout);
            }

            if (!response.ok) {
                console.error("OTAPI 1688 product detail error:", response.status);
                return new Response(
                    JSON.stringify({ error: `API Error: ${response.status}` }),
                    { status: response.status, headers: { "Content-Type": "application/json", ...corsHeaders } }
                );
            }

            const data = await response.json();

            if (data.ErrorCode !== 'Ok' || data.Result?.HasError) {
                console.error("OTAPI returned error:", data.ErrorCode, data.Result?.ErrorCode);
                return new Response(
                    JSON.stringify({ error: data.Result?.ErrorCode || data.ErrorCode || "Product not found" }),
                    { status: 404, headers: { "Content-Type": "application/json", ...corsHeaders } }
                );
            }

            return new Response(
                JSON.stringify(data),
                { status: 200, headers: { "Content-Type": "application/json", ...corsHeaders } }
            );
        } catch (error: any) {
            console.error("OTAPI 1688 product detail error:", error);
            const isTimeout = error?.name === 'AbortError';
            return new Response(
                JSON.stringify({ error: isTimeout ? 'Upstream request timed out' : (error.message || 'Failed to get product details') }),
                { status: isTimeout ? 504 : 500, headers: { "Content-Type": "application/json", ...corsHeaders } }
            );
        }
    }),
});

// CORS preflight for product details
http.route({
    path: "/aliexpress/product",
    method: "OPTIONS",
    handler: httpAction(async () => {
        return new Response(null, { status: 204, headers: corsHeaders });
    }),
});

// ═══════════════════════════════════════════════════════════════════════════
// OTAPI 1688 AGGREGATED PRODUCT SEARCH
// Single-source search using OTAPI 1688 with multi-page parallel fetching
// ═══════════════════════════════════════════════════════════════════════════

interface NormalizedProduct {
    id: string;
    title: string;
    description?: string;
    price: number;
    originalPrice?: number;
    image: string;
    images?: string[];
    url: string;
    source: '1688';
    rating?: number;
    sales?: number;
    shipping?: string;
    /** Structured product attributes extracted from OTAPI FeaturedValues / Properties. */
    sourceProperties?: Record<string, string>;
    rawSourceDescription?: string;
    rawHtmlDescription?: string;
    tierPricing?: Array<{ minQty: number; price: number }>;
    variants?: Array<{
        id: string;
        name: string;
        image?: string;
        priceAdjustment: number;
        inStock: boolean;
    }>;
}

// Shared OTAPI helpers — canonical extraction logic lives in lib/otapiHelpers.ts
import { getOtapiUsdPrice as getUsdPrice, getOtapiFeaturedValue as getFeaturedValue, extractOtapiSourceProperties, cleanOtapiDescription, extractOtapiDescriptionHtml } from '../lib/otapiHelpers';

// Normalize OTAPI 1688 search results to NormalizedProduct[]
/** Result shape returned by normalizeOtapi1688. */
interface OtapiNormalizedResult {
    products: NormalizedProduct[];
    totalCount: number;
}

/**
 * Normalizes raw OTAPI BatchSearchItemsFrame response into a flat NormalizedProduct array.
 * Filters out items with missing title or zero price.
 * @returns Object containing normalized products and the upstream TotalCount.
 */
function normalizeOtapi1688(data: any): OtapiNormalizedResult {
    // OTAPI response nesting varies by API version — try multiple paths.
    // Coerce to array so an unexpected payload shape returns [] instead of a 500.
    const rawItems =
        data?.Result?.Items?.Items?.Content ||
        data?.Result?.Items?.Content ||
        data?.Result?.Content;
    const items = Array.isArray(rawItems) ? rawItems : [];
    const totalCount =
        data?.Result?.Items?.Items?.TotalCount ||
        data?.Result?.Items?.TotalCount ||
        data?.Result?.TotalCount ||
        items.length;

    // Diagnostic logging — gated behind SEARCH_DEBUG to keep production log volume low
    const debugNorm = process.env.SEARCH_DEBUG === 'true';
    if (debugNorm) {
        console.log(`[normalizeOtapi1688] Raw items found: ${items.length}, totalCount: ${totalCount}, ErrorCode: ${data?.ErrorCode || 'N/A'}`);
    }
    if (items.length === 0) {
        // Always warn on zero results — this is low-frequency and useful for triage
        const resultKeys = data?.Result ? Object.keys(data.Result).join(', ') : '(no Result)';
        console.warn(`[normalizeOtapi1688] 0 items extracted. Result keys: ${resultKeys}`);
    }

    const products = items.map((item: any) => {
        // Price — prefer PromotionPrice (discounted) over Price (regular)
        const promoPrice = getUsdPrice(item.PromotionPrice);
        const regularPrice = getUsdPrice(item.Price);
        const price = promoPrice > 0 ? promoPrice : regularPrice;

        // Images from Pictures array + PropertyPictures + ItemImages
        const pics = Array.isArray(item.Pictures) ? item.Pictures : [];
        const images = pics
            .map((pic: any) => pic?.Large?.Url || pic?.Medium?.Url || pic?.Url)
            .filter((url: any): url is string => typeof url === 'string' && url.length > 0);
        // Add variant/property images (different colors, etc.)
        if (Array.isArray(item.PropertyPictures)) {
            item.PropertyPictures.forEach((pic: any) => {
                const url = pic?.Large?.Url || pic?.Medium?.Url || pic?.Url || pic?.Original?.Url;
                if (typeof url === 'string' && url.length > 0 && !images.includes(url)) images.push(url);
            });
        }
        // Add additional item images if present
        if (Array.isArray(item.ItemImages)) {
            item.ItemImages.forEach((img: any) => {
                const url = typeof img === 'string' ? img : img?.Url || img?.Large?.Url;
                if (typeof url === 'string' && url.length > 0 && !images.includes(url)) images.push(url);
            });
        }
        const mainImage = item.MainPictureUrl || images[0] || '';

        // Rating and sales from FeaturedValues
        const rating = parseFloat(getFeaturedValue(item, 'rating') || '0') || undefined;
        const salesStr = getFeaturedValue(item, 'SalesInLast30Days') || getFeaturedValue(item, 'TotalSales');
        const sales = salesStr ? parseInt(salesStr, 10) : undefined;

        // ── Extract structured product attributes for AI description generation ──
        const sourceProperties = extractOtapiSourceProperties(item);

        // Description: clean text from item.Description if available
        const description = cleanOtapiDescription(item) || undefined;
        const rawHtmlDescription = extractOtapiDescriptionHtml(item);

        // URL
        const url = item.TaobaoItemUrl || item.ExternalItemUrl || '';

        // Tier pricing from QuantityRanges (stored as metadata, not variants)
        // These are bulk-pricing thresholds, not selectable SKUs
        const tierPricing: Array<{ minQty: number; price: number }> = [];
        if (Array.isArray(item.QuantityRanges) && item.QuantityRanges.length > 1) {
            item.QuantityRanges.forEach((range: any) => {
                const tierPrice = getUsdPrice(range.Price);
                tierPricing.push({
                    minQty: range.MinQuantity || 1,
                    price: tierPrice,
                });
            });
        }

        // Variants from ConfiguredItems (color/size SKUs) — for detail responses
        const variants: NormalizedProduct['variants'] = [];
        if (Array.isArray(item.ConfiguredItems) && item.ConfiguredItems.length > 0) {
            item.ConfiguredItems.forEach((cfg: any, index: number) => {
                const cfgPrice = getUsdPrice(cfg.Price);
                const cfgImage = cfg.Pictures?.[0]?.Large?.Url || cfg.Pictures?.[0]?.Url;
                const configuratorLabel = Array.isArray(cfg.Configurators)
                    ? cfg.Configurators
                        .map((c: any) => `${c?.PropertyName ?? c?.Pid ?? '?'}: ${c?.Value ?? c?.Vid ?? '?'}`)
                        .join(' / ')
                    : '';

                variants.push({
                    id: cfg.Id || `cfg_${index}`,
                    name: cfg.Title || configuratorLabel || `Option ${index + 1}`,
                    image: cfgImage || undefined,
                    priceAdjustment: cfgPrice ? cfgPrice - price : 0,
                    inStock: (cfg.Quantity ?? cfg.MasterQuantity ?? 0) > 0,
                });
            });
        }

        return {
            id: item.Id || '',
            title: item.Title || 'Unknown Product',
            description,
            price: price,
            originalPrice: promoPrice > 0 && regularPrice > promoPrice ? regularPrice : undefined,
            image: mainImage,
            images: images.length > 0 ? images : (mainImage ? [mainImage] : []),
            url: url,
            source: '1688' as const,
            rating: rating,
            sales: sales,
            sourceProperties: Object.keys(sourceProperties).length > 0 ? sourceProperties : undefined,
            rawSourceDescription: description,
            rawHtmlDescription: rawHtmlDescription || undefined,
            tierPricing: tierPricing.length > 0 ? tierPricing : undefined,
            variants: variants.length > 0 ? variants : undefined,
        };
    }).filter((p: NormalizedProduct) => p.title && p.price > 0);

    if (debugNorm) {
        console.log(`[normalizeOtapi1688] After filtering: ${products.length} products (from ${items.length} raw items)`);
    }
    return { products, totalCount };
}

// Module-level constants for query optimization
const FILLER_WORDS = new Set(['the', 'a', 'an', 'and', 'or', 'for', 'with', 'in', 'on', 'to', 'of', 'that', 'this', 'is', 'i', 'my', 'me', 'need', 'want', 'looking', 'find', 'search', 'good', 'best', 'cheap', 'please', 'help']);
const SYNONYMS: Record<string, string> = { 'sofa': 'couch', 'couch': 'sofa', 'lamp': 'light', 'chair': 'seat', 'desk': 'table', 'rug': 'carpet' };

// Aggregated search endpoint (now OTAPI 1688 only)
http.route({
    path: "/products/search",
    method: "POST",
    handler: httpAction(async (ctx, request) => {
        const rapidApiKey = process.env.RAPIDAPI_KEY;
        console.log(`[Search Debug] RAPIDAPI_KEY present: ${Boolean(rapidApiKey)}`);

        if (!rapidApiKey) {
            console.error('[Search Debug] RAPIDAPI_KEY is NOT set in Convex environment variables!');
            return new Response(
                JSON.stringify({ error: "RapidAPI key not configured. Please set RAPIDAPI_KEY in Convex dashboard environment variables." }),
                { status: 500, headers: { "Content-Type": "application/json", ...corsHeaders } }
            );
        }

        try {
            const body = await request.json();
            const rawQuery = typeof body.query === 'string' ? body.query.trim() : '';
            if (!rawQuery) {
                return new Response(
                    JSON.stringify({ error: "Query parameter is required and must be a non-empty string" }),
                    { status: 400, headers: { "Content-Type": "application/json", ...corsHeaders } }
                );
            }
            const page = Math.max(1, Math.floor(Number(body.page) || 1));
            const pageSize = Math.min(100, Math.max(1, Math.floor(Number(body.pageSize) || 60)));
            const { minPrice, maxPrice, sortBy } = body;

            // ═══ QUERY OPTIMIZATION - Remove filler words, extract key terms ═══
            const words = rawQuery.toLowerCase().trim().split(/\s+/).filter((w: string) => w.length > 1 && !FILLER_WORDS.has(w)).slice(0, 4);
            const query = words.length > 0 ? words.join(' ') : rawQuery;

            // Log query diagnostics; all user-derived text is gated behind
            // SEARCH_DEBUG to avoid leaking PII into production logs.
            const SEARCH_DEBUG = process.env.SEARCH_DEBUG === "true";
            if (SEARCH_DEBUG) {
                console.log(`[Search] rawQuery="${rawQuery}" → optimized="${query}" (${words.length} words kept)`);
            } else {
                console.log(`[Search] queryWordsKept=${words.length}`);
            }

            // Optional synonym query for backfill only
            const synQuery = words.map((w: string) => SYNONYMS[w] || w).join(' ');
            const hasSynonym = synQuery !== query;

            // Each query fetches exactly 1 upstream page at the correct offset
            const frameOffset = Math.max(0, page - 1) * pageSize;
            console.log(`[Search] page=${page}, pageSize=${pageSize}, offset=${frameOffset}, hasSynonym=${hasSynonym}`);

            const errors: string[] = [];
            let upstreamTotalCount = 0;

            // Helper to fetch with timeout
            const fetchWithTimeout = async (url: string, timeoutMs = 20000) => {
                const controller = new AbortController();
                const timeout = setTimeout(() => controller.abort(), timeoutMs);
                if (SEARCH_DEBUG) {
                    console.log(`[Search Debug] Fetching upstream endpoint: BatchSearchItemsFrame`);
                }
                const fetchStart = Date.now();
                try {
                    const response = await fetch(url, {
                        method: "GET",
                        headers: {
                            "X-RapidAPI-Key": rapidApiKey,
                            "x-rapidapi-host": RAPIDAPI_HOST,
                        },
                        signal: controller.signal,
                    });
                    clearTimeout(timeout);
                    const elapsed = Date.now() - fetchStart;
                    if (SEARCH_DEBUG) {
                        console.log(`[Search Debug] Upstream response: status=${response.status}, time=${elapsed}ms`);
                    }
                    if (!response.ok) {
                        const errorBody = await response.text();
                        console.error(`[Search Debug] Upstream error: status=${response.status}, bodyLength=${errorBody.length}`);
                        throw new Error(`UPSTREAM_HTTP_${response.status}`);
                    }
                    const data = await response.json();
                    if (SEARCH_DEBUG) {
                        console.log(`[Search Debug] Upstream JSON keys: ${Object.keys(data).join(', ')}, ErrorCode: ${data.ErrorCode || 'N/A'}`);
                    }
                    if (data?.ErrorCode !== 'Ok' || data?.Result?.HasError) {
                        throw new Error(data?.Result?.ErrorCode || data?.ErrorCode || 'UPSTREAM_INVALID_PAYLOAD');
                    }
                    return data;
                } catch (e: any) {
                    clearTimeout(timeout);
                    const elapsed = Date.now() - fetchStart;
                    const isTimeout = e?.name === 'AbortError';
                    console.error(`[Search Debug] Fetch failed after ${elapsed}ms: ${isTimeout ? 'TIMEOUT' : (e?.message || 'UNKNOWN_ERROR')}`);
                    throw e;
                }
            };

            const usdToCny = parseFloat(process.env.USD_CNY_RATE || '7.2') || 7.2;

            // Build params helper
            const buildParams = (q: string) => {
                const params = new URLSearchParams({
                    language: 'en',
                    framePosition: String(frameOffset),
                    frameSize: String(pageSize),
                    ItemTitle: q,
                    OrderBy: mapSortOrder(sortBy),
                });
                if (minPrice) {
                    const parsed = parseFloat(minPrice);
                    if (Number.isFinite(parsed)) params.append("MinPrice", String(Math.round(parsed * usdToCny)));
                }
                if (maxPrice) {
                    const parsed = parseFloat(maxPrice);
                    if (Number.isFinite(parsed)) params.append("MaxPrice", String(Math.round(parsed * usdToCny)));
                }
                return params;
            };

            // 1. Fetch primary query
            let primaryResults: NormalizedProduct[] = [];
            try {
                const data = await fetchWithTimeout(
                    `https://${RAPIDAPI_HOST}/BatchSearchItemsFrame?${buildParams(query)}`
                );
                const { products, totalCount } = normalizeOtapi1688(data);
                primaryResults = products;
                upstreamTotalCount = totalCount;
                console.log(`[Search] Primary results: ${products.length} products, totalCount: ${totalCount}`);
            } catch (e: any) {
                console.error(`[Search] OTAPI primary fetch FAILED: ${e.message}`);
                errors.push(`1688: ${e.message}`);
            }

            // 2. Deduplicate primary results
            const seen = new Set<string>();
            const uniqueResults = primaryResults.filter(p => {
                if (seen.has(p.id)) return false;
                seen.add(p.id);
                return true;
            });

            // 3. If primary under-fills, backfill from synonym query
            if (hasSynonym && uniqueResults.length < pageSize) {
                try {
                    const synData = await fetchWithTimeout(
                        `https://${RAPIDAPI_HOST}/BatchSearchItemsFrame?${buildParams(synQuery)}`
                    );
                    const { products: synProducts } = normalizeOtapi1688(synData);
                    // Only add items we haven't seen, up to pageSize
                    for (const p of synProducts) {
                        if (uniqueResults.length >= pageSize) break;
                        if (!seen.has(p.id)) {
                            seen.add(p.id);
                            uniqueResults.push(p);
                        }
                    }
                } catch (e: any) {
                    console.error(`[Search] OTAPI synonym backfill failed: ${e.message}`);
                }
            }

            // Sort based on client preference
            if (sortBy === 'price_asc') uniqueResults.sort((a, b) => a.price - b.price);
            else if (sortBy === 'price_desc') uniqueResults.sort((a, b) => b.price - a.price);

            // Cap results to requested pageSize
            const pagedResults = uniqueResults.slice(0, pageSize);

            return new Response(
                JSON.stringify({
                    products: pagedResults,
                    totalCount: upstreamTotalCount || pagedResults.length,
                    currentPage: page,
                    totalPages: upstreamTotalCount > 0 ? Math.ceil(upstreamTotalCount / pageSize) : 1,
                    hasMore: upstreamTotalCount > page * pageSize,
                    sources: ['1688'],
                    queriesUsed: hasSynonym ? [query, synQuery] : [query],
                    errors: errors.length > 0 ? errors : undefined,
                }),
                { status: 200, headers: { "Content-Type": "application/json", ...corsHeaders } }
            );
        } catch (error: any) {
            console.error("Aggregated search error:", error);
            const isTimeout = error?.name === 'AbortError';
            return new Response(
                JSON.stringify({ error: isTimeout ? 'Upstream request timed out' : (error.message || 'Search failed') }),
                { status: isTimeout ? 504 : 500, headers: { "Content-Type": "application/json", ...corsHeaders } }
            );
        }
    }),
});

// CORS preflight for aggregated search
http.route({
    path: "/products/search",
    method: "OPTIONS",
    handler: httpAction(async () => {
        return new Response(null, { status: 204, headers: corsHeaders });
    }),
});

export default http;

