import { api } from '../convex/_generated/api';
import { useRecoverableQuery } from '../contexts/useRecoverableQuery';
import { SafeImage } from './SafeImage';
import { navigatePlainLink } from '../lib/navigation';
import { navigateStorefront, productUrl } from '../lib/storefrontNavigation';
import { formatPrice } from '../lib/formatPrice';
import type { ProductImageMedia } from '../types';

type Card = {
  _id: string;
  name: string;
  images: string[];
  imageMedia?: ProductImageMedia[];
  price: number;
  category: string;
  collection?: string;
};
const page = (numItems: number) => ({ paginationOpts: { numItems, cursor: null } });

/** Up to four pieces from one bounded first page: same category first, then the same collection. */
export default function RelatedPieces({
  id,
  collection,
  category,
}: {
  id: string;
  collection: string;
  category: string;
}) {
  const retail = collection === 'furniture' || collection === 'decor';
  const related = useRecoverableQuery(
    api.retailLaunch.relatedPieces,
    retail ? { id, collection, category } : 'skip'
  );
  const listings = useRecoverableQuery(
    api.retailLaunch.storefrontPage,
    retail && related.status === 'unavailable' ? page(8) : 'skip'
  );
  const catalog = useRecoverableQuery(
    api.catalog.storefrontPage,
    retail ? 'skip' : { collection, sort: 'featured', ...page(5) }
  );
  const rows = ((retail ? listings.data?.page : catalog.data?.page) ?? []) as Card[];
  const pieces =
    related.data ??
    rows
      .filter((row) => row._id !== id && (!retail || row.collection === collection))
      .sort((a, b) => Number(b.category === category) - Number(a.category === category))
      .slice(0, 4);
  if (!pieces.length) return null;
  return (
    <section
      aria-labelledby="related-pieces"
      className="mt-20 border-t border-earth/10 pt-14 md:mt-28"
    >
      <h2 id="related-pieces" className="mb-8 font-serif text-3xl text-earth md:text-4xl">
        Related Pieces
      </h2>
      <ul className="grid grid-cols-2 gap-x-4 gap-y-10 md:grid-cols-4 md:gap-x-6">
        {pieces.map((piece) => {
          const href = productUrl(piece._id);
          return (
            <li key={piece._id} className="group min-w-0">
              <a
                href={href}
                onClick={(event) => navigatePlainLink(event, href, navigateStorefront)}
                className="block"
              >
                <span className="mb-4 block aspect-square overflow-hidden bg-white">
                  <SafeImage
                    src={piece.images[0]}
                    media={piece.imageMedia}
                    alt=""
                    sizes="(min-width: 768px) 25vw, 50vw"
                    className="h-full w-full object-contain transition-transform duration-700 group-hover:scale-[1.03] motion-reduce:transition-none"
                  />
                </span>
                <span className="block font-serif text-lg leading-tight text-earth group-hover:text-bronze">
                  {piece.name}
                </span>
                <span className="mt-1 block text-sm text-muted-earth">
                  <span className="text-xs">Retail </span>{formatPrice(piece.price)}
                </span>
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
