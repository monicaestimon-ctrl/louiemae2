import { readPublicInitialData, type PublicSiteData } from '../lib/publicInitialData';
import { useInitialPublicValue } from './useInitialPublicValue';
import { useQueries } from 'convex/react';
import type { FunctionReturnType } from 'convex/server';
import { api } from '../convex/_generated/api';
import { usePendingTimeout } from './usePendingTimeout';

export type PublicContentStatus = 'loading' | 'ready' | 'unavailable';
const SETTINGS_ONLY_QUERIES = {
  settings: { query: api.siteContent.get, args: {} },
};
const CONTENT_QUERIES = {
  settings: { query: api.siteContent.get, args: {} },
  pages: { query: api.customPages.list, args: {} },
};

/** Preserve the static navigation shell when optional public configuration fails. */
export function usePublicSiteContent(includeCustomPages = true) {
  const results = useQueries(includeCustomPages ? CONTENT_QUERIES : SETTINGS_ONLY_QUERIES);
  const settings = results.settings as
    | FunctionReturnType<typeof api.siteContent.get>
    | Error
    | undefined;
  const pages = includeCustomPages
    ? (results.pages as
        | FunctionReturnType<typeof api.customPages.list>
        | Error
        | undefined)
    : undefined;
  const initialSettings = useInitialPublicValue<PublicSiteData | null>(
    settings,
    () => readPublicInitialData()?.site
  );
  const pagesTimeout = usePendingTimeout(includeCustomPages && pages === undefined);
  const siteContentStatus: PublicContentStatus = initialSettings.unavailable
    ? 'unavailable'
    : initialSettings.value === undefined
      ? 'loading'
      : 'ready';
  const customPagesStatus: PublicContentStatus = !includeCustomPages
    ? 'loading'
    : pages instanceof Error || pagesTimeout
      ? 'unavailable'
      : pages === undefined
        ? 'loading'
        : 'ready';
  return {
    // Unknown is not a confirmed null: owner seeding must never run on failure.
    siteContent: initialSettings.value,
    customPages: pages instanceof Error ? undefined : pages,
    siteContentStatus,
    customPagesStatus,
  };
}
