import { getAuthSessionId, getAuthUserId } from '@convex-dev/auth/server';
import { deliveryStaffRoles } from '../lib/delivery/staffRoles';
import { CommerceError } from '../lib/errors';
import { query, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";

type AdminCtx = Pick<MutationCtx | QueryCtx, "auth" | "db">;

const parseAdminEmails = (rawEmails: string | undefined): Set<string> =>
    new Set((rawEmails || "")
        .split(/[,\s]+/)
        .map(email => email.trim().toLowerCase())
        .filter(Boolean));

const getAdminEmailAllowlist = () =>
    parseAdminEmails(process.env.CJ_ADMIN_EMAILS || process.env.ADMIN_EMAILS);

export const requireCjAdminIdentity = async (ctx: AdminCtx, purpose?: 'delivery'): Promise<{ email: string }> => {
    const [userId, sessionId, identity] = await Promise.all([
        getAuthUserId(ctx), getAuthSessionId(ctx), ctx.auth.getUserIdentity(),
    ]);
    if (!userId || !sessionId || !identity) {
        throw new Error("You must be logged in to manage CJ fulfillment.");
    }

    // Only the canonical account proves ownership. A JWT may omit its email,
    // but it cannot select a different staff account.
    const user = await ctx.db.get(userId);
    const email = user?.email?.trim().toLowerCase();
    const verifiedAt = user?.emailVerificationTime;
    if (!email || verifiedAt === undefined || !Number.isFinite(verifiedAt) || verifiedAt <= 0 ||
        (identity.email !== undefined && identity.email.trim().toLowerCase() !== email)) {
        throw new Error("You do not have permission to manage CJ fulfillment.");
    }

    const adminEmails = getAdminEmailAllowlist();
    if (adminEmails.size === 0) {
        throw new Error("CJ admin access is not configured. Set CJ_ADMIN_EMAILS in Convex environment variables.");
    }
    if (!adminEmails.has(email)) {
        throw new Error("You do not have permission to manage CJ fulfillment.");
    }

    // Google linking can verify an existing user while deleting their password
    // sessions. An already-issued token for a deleted session must stay denied.
    const session = await ctx.db.get(sessionId);
    if (session?.userId !== userId || !(session.expirationTime > Date.now())) {
        throw new Error("You do not have permission to manage CJ fulfillment.");
    }

    // Limited delivery staff must not regain owner rights through older admin endpoints.
    const roles = deliveryStaffRoles(process.env.DELIVERY_ADMIN_ROLES, email);
    if (purpose !== 'delivery' && !roles.includes('owner')) throw new CommerceError('FORBIDDEN');
    return { email };
};

/** Lets Node actions reuse the same canonical DB-backed admin allowlist check. */
export const verifyCjAdminIdentity = internalQuery({
    args: {},
    handler: async (ctx): Promise<{ email: string }> => requireCjAdminIdentity(ctx),
});

/** Safe navigation capabilities for the current account, never a client authorization decision. */
export const session = query({ args: {}, handler: async ctx => {
    try {
        const actor = await requireCjAdminIdentity(ctx, 'delivery');
        const roles = deliveryStaffRoles(process.env.DELIVERY_ADMIN_ROLES, actor.email);
        return { owner: roles.includes('owner'), delivery: roles.length > 0 };
    } catch { return { owner: false, delivery: false }; }
} });
