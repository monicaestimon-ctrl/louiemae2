import { createContext, useCallback, useContext, useEffect, useState } from 'react';

// Register demand rather than keeping the full private catalog or secondary
// editorial/custom-page feeds subscribed on every storefront screen.
export type DemandChannel = 'adminCatalog' | 'storefrontCatalog' | 'editorial' | 'customPages';
export const DemandContext = createContext<((channel: DemandChannel) => () => void) | null>(null);

/**
 * Count mounted consumers per channel. A `seed` channel (known from the first route)
 * counts as one consumer from the very first render, before effects register; the
 * first real consumer takes over that count, so it is released with its consumer.
 */
export function useDemandRegistry(seed?: () => DemandChannel | undefined) {
  const [counts, setCounts] = useState<Partial<Record<DemandChannel, number>>>(() => {
    const channel = seed?.();
    // A negative count requests the landing feed until its first consumer takes over.
    return channel ? { [channel]: -1 } : {};
  });
  useEffect(() => {
    if (!seed) return;
    const clear = () => {
      const active = seed();
      setCounts(c => {
        const k = (Object.keys(c) as DemandChannel[]).find(ch => (c[ch] ?? 0) < 0 && ch !== active);
        return k ? { ...c, [k]: 0 } : c;
      });
    };
    window.addEventListener('popstate', clear);
    window.addEventListener('hashchange', clear);
    return () => {
      window.removeEventListener('popstate', clear);
      window.removeEventListener('hashchange', clear);
    };
  }, [seed]);
  const register = useCallback((channel: DemandChannel) => {
    setCounts(current => ({ ...current, [channel]: Math.max(current[channel] ?? 0, 0) + 1 }));
    let released = false;
    return () => {
      if (released) return;
      released = true;
      setCounts(current => ({ ...current, [channel]: (current[channel] ?? 0) - 1 }));
    };
  }, []);
  return { counts, register };
}

export function useDemand(channel: DemandChannel, enabled = true) {
  const register = useContext(DemandContext);
  if (!register) throw new Error('Demand hooks must be used within a SiteProvider');
  useEffect(() => enabled ? register(channel) : undefined, [enabled, register, channel]);
}
export const useAdminCatalog = (enabled: boolean) => useDemand('adminCatalog', enabled);
export const useStorefrontCatalog = (enabled = true) => useDemand('storefrontCatalog', enabled);
export const useEditorialDemand = (enabled = true) => useDemand('editorial', enabled);
export const useCustomPagesDemand = (enabled = true) => useDemand('customPages', enabled);
