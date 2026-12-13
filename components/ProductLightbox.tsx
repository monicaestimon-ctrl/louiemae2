import { useState } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { Modal } from './Modal';
import { SafeImage } from './SafeImage';
import type { ProductImageMedia } from '../types';

type Props = {
  images: string[];
  index: number;
  alt: string;
  media?: ProductImageMedia[];
  onIndex: (index: number) => void;
  onClose: () => void;
};
const control =
  'grid h-11 w-11 place-items-center rounded-full border border-cream/25 text-cream hover:bg-cream/10';

/** Full-screen viewer, loaded on first enlarge: tap or click toggles a 2.25× zoom at that point. */
export default function ProductLightbox({ images, index, alt, media, onIndex, onClose }: Props) {
  const [zoom, setZoom] = useState<string | null>(null);
  const count = images.length;
  const go = (next: number) => {
    setZoom(null);
    onIndex((next + count) % count);
  };
  return (
    <Modal open label={`${alt} image viewer`} onClose={onClose}>
      <div
        className="fixed inset-0 flex flex-col bg-[#17110b]/95 text-cream"
        onKeyDown={(event) => {
          if (count < 2 || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
          event.preventDefault();
          go(index + (event.key === 'ArrowRight' ? 1 : -1));
        }}
      >
        <div className="flex items-center justify-between px-4 pb-2 pt-[calc(1rem+env(safe-area-inset-top))] md:px-8">
          <p aria-live="polite" className="text-xs uppercase tracking-[0.25em] text-muted-cream">
            {index + 1} / {count}
          </p>
          <button
            type="button"
            aria-label="Close image viewer"
            onClick={onClose}
            className={control}
            data-modal-initial-focus
          >
            <X aria-hidden="true" className="h-5 w-5" />
          </button>
        </div>
        <div className="relative min-h-0 flex-1 overflow-hidden">
          <button
            type="button"
            aria-label={zoom ? 'Zoom out' : 'Zoom in'}
            className={`block h-full w-full ${zoom ? 'cursor-zoom-out' : 'cursor-zoom-in'}`}
            onClick={(event) => {
              if (zoom) return setZoom(null);
              const box = event.currentTarget.getBoundingClientRect();
              // Keyboard activation has no pointer position: zoom into the centre.
              setZoom(
                event.detail
                  ? `${((event.clientX - box.left) / box.width) * 100}% ${((event.clientY - box.top) / box.height) * 100}%`
                  : '50% 50%'
              );
            }}
            onPointerMove={(event) => {
              if (!zoom || event.pointerType !== 'mouse') return;
              const box = event.currentTarget.getBoundingClientRect();
              setZoom(
                `${((event.clientX - box.left) / box.width) * 100}% ${((event.clientY - box.top) / box.height) * 100}%`
              );
            }}
          >
            <SafeImage
              src={images[index]}
              alt={`${alt}, image ${index + 1} of ${count}`}
              media={media}
              sizes="100vw"
              loading="eager"
              draggable={false}
              style={zoom ? { transform: 'scale(2.25)', transformOrigin: zoom } : undefined}
              className="h-full w-full object-contain transition-transform duration-300 motion-reduce:transition-none"
            />
          </button>
          {count > 1 && (
            <>
              <button
                type="button"
                aria-label="Previous image"
                onClick={() => go(index - 1)}
                className={`${control} absolute left-3 top-1/2 -translate-y-1/2 bg-black/30 md:left-8`}
              >
                <ChevronLeft aria-hidden="true" className="h-5 w-5" />
              </button>
              <button
                type="button"
                aria-label="Next image"
                onClick={() => go(index + 1)}
                className={`${control} absolute right-3 top-1/2 -translate-y-1/2 bg-black/30 md:right-8`}
              >
                <ChevronRight aria-hidden="true" className="h-5 w-5" />
              </button>
            </>
          )}
        </div>
        <p className="px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-3 text-center text-xs text-muted-cream">
          Tap the image to zoom{count > 1 ? ' · use the arrows for more views' : ''}
        </p>
      </div>
    </Modal>
  );
}
