import React, { useState } from 'react';
import { useQuery } from 'convex/react';
import { api } from '../convex/_generated/api';
import type { CollectionConfig } from '../types';
import { usePendingTimeout } from '../contexts/usePendingTimeout';
import { useStoreCatalog } from './useStoreCatalog';
import { SectionBoundary, SectionUnavailable } from './SectionBoundary';
import { FadeIn } from './FadeIn';
import { ShoppableCard } from './ShoppableCard';

type Props = { config: CollectionConfig; onOpen: (id: string) => void };

/** Keep recommendation requests and their failures below the persistent homepage content. */
export function HomeRecommendations(props: Props) {
  const [attempt, setAttempt] = useState(0);
  return <div className="min-h-[26rem]"><SectionBoundary key={attempt} label="Recommendations"><RecommendationResults {...props} retry={() => setAttempt(value => value + 1)} /></SectionBoundary></div>;
}

/** Only expose catalog readiness after verified nonempty products have loaded. */
function RecommendationResults({ config, onOpen, retry }: Props & { retry: () => void }) {
  const readiness = useQuery(api.catalogReadiness.status, {});
  const recommendations = useStoreCatalog(config, 'All', readiness?.ready === true, 'featured', 6);
  const pending = readiness === undefined || recommendations.loading;
  const timedOut = usePendingTimeout(pending);
  if (timedOut || recommendations.unavailable || (readiness !== undefined && !readiness.ready)) return <SectionUnavailable label="Products" retry={retry} />;
  return <>
          {pending && <p role="status" className="text-center text-earth/80 mb-6">Loading recommendations…</p>}
          {recommendations.complete && recommendations.products.length === 0 && <p className="text-center text-earth/80 mb-6">New pieces are coming soon.</p>}
          <div data-catalog-ready={readiness?.ready === true && !recommendations.loading && recommendations.products.length > 0 ? 'true' : 'false'} className="grid grid-cols-2 lg:grid-cols-3 gap-4 md:gap-8">
            {recommendations.products.map((product, idx) => (
              <FadeIn key={product.id} delay={idx * 100}>
                <ShoppableCard product={product} sizes="(min-width: 1024px) 33vw, 50vw" onOpen={() => onOpen(product.id)} />
              </FadeIn>
            ))}
          </div>
  </>;
}
