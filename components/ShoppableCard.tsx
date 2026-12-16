import { SafeImage } from './SafeImage';
import { navigatePlainLink } from '../lib/navigation';
import { navigateStorefront, productUrl } from '../lib/storefrontNavigation';
import { formatPrice } from '../lib/formatPrice';
import type { ProductImageMedia } from '../types';

type Props = {
  product: {
    id: string;
    name: string;
    images: string[];
    imageMedia?: ProductImageMedia[];
    price: number;
    isNew?: boolean;
    inStock?: boolean;
    variantCount?: number;
  };
  category?: string;
  portrait?: boolean;
  sizes: string;
  headingLevel?: 'h2' | 'h3' | 'h4';
  onOpen: () => void;
};

export function ShoppableCard({
  product,
  category,
  portrait,
  sizes,
  headingLevel = 'h3',
  onOpen,
}: Props) {
  const href = productUrl(product.id);
  const Heading = headingLevel;
  return (
    <article className="group min-w-0">
      <a
        href={href}
        onClick={(event) => navigatePlainLink(event, href, navigateStorefront)}
        className="block rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4"
      >
        <div
          className={`relative mb-3 overflow-hidden rounded-sm bg-[#f3efe8] ${portrait ? 'aspect-[3/4]' : 'aspect-square'}`}
        >
          <SafeImage
            src={product.images[0]}
            media={product.imageMedia}
            sizes={sizes}
            alt=""
            className="h-full w-full object-contain transition-transform duration-500 group-hover:scale-[1.025] motion-reduce:transition-none motion-reduce:group-hover:scale-100"
          />
          {product.isNew && (
            <span className="absolute left-2 top-2 bg-cream px-2 py-1 text-[10px] uppercase tracking-wider text-earth">
              New
            </span>
          )}
        </div>
        <Heading className="font-serif text-lg leading-tight text-earth group-hover:underline underline-offset-4">
          {product.name}
        </Heading>
      </a>
      {category && <p className="mt-1 text-xs text-muted-earth">{category}</p>}
      <div className="mt-1 flex flex-wrap items-baseline gap-x-2 text-sm text-earth">
        <span><span className="text-xs text-muted-earth">Retail </span>{formatPrice(product.price)}</span>
        {product.inStock === false && <span className="text-xs text-muted-earth">Coming Soon</span>}
        {(product.variantCount ?? 0) > 1 && (
          <span className="text-xs text-muted-earth">Multiple Options</span>
        )}
      </div>
      <button
        type="button"
        aria-label={`Quick View ${product.name}`}
        onClick={onOpen}
        className="mt-1 min-h-11 text-[11px] uppercase tracking-widest text-muted-earth underline decoration-earth/30 underline-offset-4 hover:text-earth hover:decoration-earth focus-visible:text-earth"
      >
        Quick View
      </button>
    </article>
  );
}
