import { internalMutation, query } from './_generated/server';
import type { Doc } from './_generated/dataModel';
import { latestFeed } from './ashcroftInventory';
import { requireDeliveryRole } from './dlvAccess';
import { openReview } from './sysCore';
import { notify } from './sysNotify';

const hour = 3_600_000;
type Feed = Pick<Doc<'ashcroftInventoryFeeds'>, '_id' | 'observedAt' | 'importedAt' | 'validUntil'>;

export function inventoryHealth(feed: Feed | null, now: number) {
  if (!feed) return { state: 'missing' as const, remainingMs: 0, dailyMissed: true };
  const { _id: feedId, observedAt, importedAt } = feed;
  const expiresAt = Math.min(feed.validUntil, observedAt + 72 * hour);
  const remainingMs = Math.max(0, expiresAt - now);
  return {
    feedId, observedAt, importedAt, expiresAt, remainingMs,
    // Supplier reports are effective around 01:00 Central but imported at 07:30.
    dailyMissed: now - Math.min(observedAt, importedAt) >= 32 * hour,
    state: observedAt > now || !remainingMs ? 'expired' as const
      : remainingMs <= 12 * hour ? 'approaching' as const : 'current' as const,
  };
}

export const health = query({
  args: {},
  handler: async ctx => {
    await requireDeliveryRole(ctx, 'operations');
    return inventoryHealth(await latestFeed(ctx), Date.now());
  },
});

// sysAlerts.check owns missing and expired incidents. Use a per-observation key
// here so an older unresolved incident cannot suppress a subsequent warning.
export const check = internalMutation({
  args: {},
  handler: async ctx => {
    const health = inventoryHealth(await latestFeed(ctx), Date.now());
    if (health.state === 'missing' || health.state === 'expired') return;
    const warnings = [];
    if (health.dailyMissed) warnings.push(['missed', 'Ashcroft daily inventory refresh overdue']);
    if (health.state === 'approaching') warnings.push(['approaching', 'Ashcroft inventory expires within 12 hours']);
    for (const [kind, title] of warnings) {
      const key = `ashcroft:${health.feedId}:${kind}`;
      const detail = `${title}. Observed ${new Date(health.observedAt).toISOString()}, imported ${new Date(health.importedAt).toISOString()}, expires ${new Date(health.expiresAt).toISOString()}. Reconcile a new dated supplier file.`;
      if (await ctx.db.query('sysNotifications').withIndex('by_dedupe', q => q.eq('dedupeKey', key)).first()) continue;
      await openReview(ctx, 'alert', 'alert', key, detail);
      await notify(ctx, { dedupeKey: key, audience: 'admin', template: 'alert', to: 'owner', subject: title, text: detail });
    }
  },
});
