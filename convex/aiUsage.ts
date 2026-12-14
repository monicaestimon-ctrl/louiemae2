import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { isAdmin, isVerified, viewer } from "./holmAccess";

const WINDOW_MS = 10 * 60 * 1000;
const MAX_REQUESTS_PER_WINDOW = 12;
const MAX_GLOBAL_REQUESTS_PER_WINDOW = 120;
const CLAIM_TTL_MS = 60 * 60 * 1000;
const CLAIM_LEASE_MS = 60 * 1000;

const AUTH_USER_WINDOW_MS = 24 * 60 * 60 * 1000;
const AUTH_MAX_USER_REQUESTS = 5;
const AUTH_GLOBAL_WINDOW_MS = 60 * 60 * 1000;
const AUTH_MAX_GLOBAL_REQUESTS = 60;
const AUTH_TTL_BUFFER_MS = 60 * 60 * 1000;

export const claimPublicRequest = internalMutation({
  args: {
    clientToken: v.string(),
    requestHash: v.string(),
    operation: v.string(),
    now: v.number(),
  },
  handler: async (ctx, args): Promise<
    { allowed: true; usageId: Id<"aiRequestUsage"> } |
    { allowed: false; reason: "duplicate" | "rate_limited"; response?: string }
  > => {
    const duplicate = await ctx.db.query("aiRequestUsage")
      .withIndex("by_request_hash", q => q.eq("requestHash", args.requestHash))
      .order("desc")
      .first();
    if (duplicate?.status === "completed") {
      return {
        allowed: false,
        reason: "duplicate",
        response: duplicate.response,
      };
    }
    if (duplicate?.status === "claimed" && duplicate.createdAt > args.now - CLAIM_LEASE_MS) {
      return { allowed: false, reason: "rate_limited" };
    }

    const recent = await ctx.db.query("aiRequestUsage")
      .withIndex("by_client_created", q =>
        q.eq("clientToken", args.clientToken).gte("createdAt", args.now - WINDOW_MS),
      )
      .take(MAX_REQUESTS_PER_WINDOW);
    if (recent.length >= MAX_REQUESTS_PER_WINDOW) {
      return { allowed: false, reason: "rate_limited" };
    }

    const recentGlobal = await ctx.db.query("aiRequestUsage")
      .withIndex("by_operation_created", q =>
        q.eq("operation", args.operation).gte("createdAt", args.now - WINDOW_MS),
      )
      .take(MAX_GLOBAL_REQUESTS_PER_WINDOW);
    if (recentGlobal.length >= MAX_GLOBAL_REQUESTS_PER_WINDOW) {
      return { allowed: false, reason: "rate_limited" };
    }

    if (duplicate) {
      await ctx.db.patch(duplicate._id, {
        clientToken: args.clientToken,
        operation: args.operation,
        status: "claimed",
        response: undefined,
        createdAt: args.now,
        expiresAt: args.now + CLAIM_TTL_MS,
      });
      return { allowed: true, usageId: duplicate._id };
    }

    const usageId = await ctx.db.insert("aiRequestUsage", {
      clientToken: args.clientToken,
      requestHash: args.requestHash,
      operation: args.operation,
      status: "claimed",
      createdAt: args.now,
      expiresAt: args.now + CLAIM_TTL_MS,
    });
    return { allowed: true, usageId };
  },
});

export const completePublicRequest = internalMutation({
  args: {
    usageId: v.id("aiRequestUsage"),
    response: v.optional(v.string()),
    success: v.boolean(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.usageId, {
      status: args.success ? "completed" : "failed",
      response: args.response?.slice(0, 3_000),
      expiresAt: args.now + CLAIM_TTL_MS,
    });
  },
});

export const claimAuthenticatedRequest = internalMutation({
  args: {
    operation: v.string(),
    requestHash: v.string(),
    now: v.number(),
    maxUserRequests: v.optional(v.number()),
    userWindowMs: v.optional(v.number()),
    maxGlobalRequests: v.optional(v.number()),
    globalWindowMs: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<
    | { allowed: true; usageId: Id<"aiRequestUsage">; userId: string }
    | { allowed: false; reason: "unauthenticated" | "unverified" | "user_rate_limited" | "global_rate_limited" }
  > => {
    const me = await viewer(ctx);
    const admin = await isAdmin(ctx);
    if (!me && !admin) {
      return { allowed: false, reason: "unauthenticated" };
    }
    if (!admin && !isVerified(me?.profile ?? null)) {
      return { allowed: false, reason: "unverified" };
    }

    const userId = String(me?.userId ?? "admin");
    const clientToken = `auth:${args.operation}:${userId}`;
    const maxUserRequests = Math.max(1, args.maxUserRequests ?? AUTH_MAX_USER_REQUESTS);
    const userWindowMs = Math.max(1_000, args.userWindowMs ?? AUTH_USER_WINDOW_MS);
    const maxGlobalRequests = Math.max(1, args.maxGlobalRequests ?? AUTH_MAX_GLOBAL_REQUESTS);
    const globalWindowMs = Math.max(1_000, args.globalWindowMs ?? AUTH_GLOBAL_WINDOW_MS);

    const recentUser = await ctx.db.query("aiRequestUsage")
      .withIndex("by_client_created", (q) =>
        q.eq("clientToken", clientToken).gte("createdAt", args.now - userWindowMs),
      )
      .take(maxUserRequests);
    if (recentUser.length >= maxUserRequests) {
      return { allowed: false, reason: "user_rate_limited" };
    }

    const recentGlobal = await ctx.db.query("aiRequestUsage")
      .withIndex("by_operation_created", (q) =>
        q.eq("operation", args.operation).gte("createdAt", args.now - globalWindowMs),
      )
      .take(maxGlobalRequests);
    if (recentGlobal.length >= maxGlobalRequests) {
      return { allowed: false, reason: "global_rate_limited" };
    }

    const ttlMs = Math.max(userWindowMs, globalWindowMs) + AUTH_TTL_BUFFER_MS;
    const usageId = await ctx.db.insert("aiRequestUsage", {
      clientToken,
      requestHash: args.requestHash,
      operation: args.operation,
      status: "claimed",
      createdAt: args.now,
      expiresAt: args.now + ttlMs,
    });
    return { allowed: true, usageId, userId };
  },
});

export const completeAuthenticatedRequest = internalMutation({
  args: {
    usageId: v.id("aiRequestUsage"),
    success: v.boolean(),
  },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.usageId, {
      status: args.success ? "completed" : "failed",
    });
  },
});
