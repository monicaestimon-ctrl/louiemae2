import type { convexTest } from 'convex-test';

/** Use the same user and session subject as Convex Auth. Roles still come from the test's environment. */
export async function verifiedStaff(t: ReturnType<typeof convexTest>, email: string) {
  const { userId, sessionId } = await t.run(async ctx => {
    const userId = await ctx.db.insert('users', { email, emailVerificationTime: Date.now() });
    // Some finance tests advance their clock through multiple monthly payout windows.
    const sessionId = await ctx.db.insert('authSessions', { userId, expirationTime: Date.now() + 365 * 86_400_000 });
    return { userId, sessionId };
  });
  return { ...t.withIdentity({ subject: `${userId}|${sessionId}`, email }), userId };
}
