import { CollectionSignup } from './CollectionSignup';
import { responsiveImage } from '../lib/responsiveImage';

type Props = {
  /** Category or collection name shown in the copy and used to tag the early-access signup. */
  category: string;
  heading?: 'h2' | 'h3' | 'h4';
  /** Optional link back out of the section, shown under the signup. */
  onReturn?: () => void;
  returnLabel?: string;
};

/** Coming Soon card with an early-access signup, for sections that cannot be bought yet. */
export function ComingSoonCard({ category, heading = 'h2', onReturn, returnLabel = 'Return to Collections' }: Props) {
  const Heading = heading;
  return (
    <div data-testid="coming-soon-card" className="relative w-full max-w-3xl mx-auto rounded-[2rem] my-12 shadow-[0_30px_80px_-20px_rgba(0,0,0,0.3)]">
      <img
        {...responsiveImage('/images/brand/hero-living.png', '(min-width: 768px) 768px, 100vw')}
        alt=""
        loading="lazy"
        className="absolute inset-0 h-full w-full rounded-[2rem] object-cover opacity-90"
      />
      <div className="absolute inset-0 bg-earth/40 rounded-[2rem]" />
      <div className="relative z-10 w-full p-12 md:p-20 flex flex-col items-center justify-center text-center backdrop-blur-3xl bg-black/60 border border-white/20 shadow-2xl rounded-[2rem] overflow-hidden">
        <div className="absolute top-0 left-0 w-full h-[1px] bg-gradient-to-r from-transparent via-white/50 to-transparent" />
        <Heading className="font-serif text-4xl md:text-5xl text-cream mb-4 tracking-tight drop-shadow-md">Coming Soon</Heading>
        <p className="text-sm md:text-xs text-muted-cream uppercase tracking-[0.2em] mb-12 max-w-md mx-auto leading-relaxed font-light">
          {category} is on its way. Join the inner circle for 24-hour early access before it opens to the public.
        </p>
        <CollectionSignup key={category} category={category} />
        {onReturn && (
          <button
            type="button"
            onClick={onReturn}
            className="mt-12 min-h-11 text-[10px] uppercase tracking-[0.2em] text-white/70 underline underline-offset-4 hover:text-white"
          >
            {returnLabel}
          </button>
        )}
      </div>
    </div>
  );
}
