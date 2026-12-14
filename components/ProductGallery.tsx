import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Maximize2 } from 'lucide-react';
import { SafeImage } from './SafeImage';
import { imageEntry } from '../lib/responsiveImage';
import { normalizeImageUrl } from '../lib/imageUrls';
import type { ProductImageMedia } from '../types';

type Props = {
  images: string[];
  /** The selected option's image; the gallery returns to it whenever it changes. */
  lead?: string | null;
  alt: string;
  media?: ProductImageMedia[];
  sizes: string;
  eager?: boolean;
  thumbs?: boolean;
  frameClassName?: string;
  onZoom?: (images: string[], index: number) => void;
};

/** Product photos plus a selected option photo that is not already among them. */
export function galleryImages(images: string[], lead?: string | null) {
  const list = [...new Set(images.filter(Boolean))].slice(0, 24);
  return lead && !list.includes(lead) ? [lead, ...list] : list;
}

const arrow =
  'absolute top-1/2 -translate-y-1/2 z-10 grid h-11 w-11 place-items-center rounded-full bg-white/85 text-earth shadow-sm backdrop-blur hover:bg-white focus-visible:bg-white';

/** Lightweight gallery: thumbnails, arrows, swipe and an optional zoom handoff. */
export function ProductGallery({
  images,
  lead,
  alt,
  media,
  sizes,
  eager,
  thumbs = true,
  frameClassName = 'aspect-square',
  onZoom,
}: Props) {
  const list = galleryImages(images, lead);
  const count = list.length;
  const [picked, setPicked] = useState<{ lead?: string | null; index: number } | null>(null);
  const [deferredThumbsReady, setDeferredThumbsReady] = useState(false);
  const index =
    picked && picked.lead === lead && picked.index < count
      ? picked.index
      : Math.max(0, lead ? list.indexOf(lead) : 0);
  const hasUnoptimizedThumb =
    thumbs &&
    count > 1 &&
    list.some((src, i) => {
      if (i === index) return false;
      const normalized = normalizeImageUrl(src);
      const hasMediaRenditions = Boolean(
        media?.find((m) => normalizeImageUrl(m.url) === normalized)?.renditions?.length
      );
      return !hasMediaRenditions && !imageEntry(normalized);
    });
  // Unoptimized full-resolution gallery uploads can exceed 2-3 MB each; defer non-active
  // raw thumbnails until idle or gallery interaction so initial mobile paint and decode stay fast.
  useEffect(() => {
    if (!hasUnoptimizedThumb || deferredThumbsReady) return;
    const win = window as typeof window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === 'function') {
      const id = win.requestIdleCallback(() => setDeferredThumbsReady(true), { timeout: 3000 });
      return () => win.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(() => setDeferredThumbsReady(true), 1500);
    return () => window.clearTimeout(timer);
  }, [hasUnoptimizedThumb, deferredThumbsReady]);
  const revealThumbs = () => {
    if (!deferredThumbsReady) setDeferredThumbsReady(true);
  };
  const go = (next: number) => setPicked({ lead, index: (next + count) % count });
  const start = useRef<{ x: number; y: number } | null>(null);
  const swiped = useRef(false);
  const label = count > 1 ? `${alt}, image ${index + 1} of ${count}` : alt;
  const image = (
    <SafeImage
      src={list[index]}
      alt={onZoom && count ? '' : label}
      media={media}
      sizes={sizes}
      loading={eager ? 'eager' : 'lazy'}
      fetchPriority={eager ? 'high' : undefined}
      draggable={false}
      className="h-full w-full object-contain"
    />
  );
  return (
    <div className="h-full min-w-0">
      {count > 1 && (
        <p aria-live="polite" aria-atomic="true" className="sr-only">
          {picked && picked.lead === lead ? `Image ${index + 1} of ${count}` : ''}
        </p>
      )}
      <div
        className={`relative overflow-hidden bg-white ${frameClassName}`}
        style={{ touchAction: 'pan-y' }}
        onPointerDown={(event) => {
          start.current = { x: event.clientX, y: event.clientY };
          swiped.current = false;
        }}
        onPointerUp={(event) => {
          const from = start.current;
          start.current = null;
          if (!from || count < 2) return;
          const dx = event.clientX - from.x;
          if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(event.clientY - from.y)) {
            swiped.current = true;
            go(index + (dx < 0 ? 1 : -1));
          }
        }}
      >
        {onZoom && count ? (
          <button
            type="button"
            aria-label={`Enlarge ${label}`}
            className="block h-full w-full cursor-zoom-in"
            onClick={(event) => {
              if (event.detail && swiped.current) swiped.current = false;
              else onZoom(list, index);
            }}
          >
            {image}
            <span className="pointer-events-none absolute right-3 top-3 grid h-10 w-10 place-items-center rounded-full bg-white/90 text-earth shadow-sm">
              <Maximize2 aria-hidden="true" className="h-4 w-4" />
            </span>
          </button>
        ) : (
          image
        )}
        {count > 1 && (
          <>
            <button
              type="button"
              aria-label="Previous image"
              onClick={() => go(index - 1)}
              className={`${arrow} left-3`}
            >
              <ChevronLeft aria-hidden="true" className="h-5 w-5" />
            </button>
            <button
              type="button"
              aria-label="Next image"
              onClick={() => go(index + 1)}
              className={`${arrow} right-3`}
            >
              <ChevronRight aria-hidden="true" className="h-5 w-5" />
            </button>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center gap-1.5"
            >
              {list.map((src, i) => (
                <span
                  key={src}
                  className={`h-1.5 rounded-full transition-all motion-reduce:transition-none ${i === index ? 'w-5 bg-earth' : 'w-1.5 bg-earth/30'}`}
                />
              ))}
            </div>
          </>
        )}
      </div>
      {thumbs && count > 1 && (
        <ul
          className="mt-3 flex gap-2 overflow-x-auto pb-1 no-scrollbar"
          aria-label="Product images"
          onPointerEnter={revealThumbs}
          onTouchStart={revealThumbs}
          onFocus={revealThumbs}
        >
          {list.map((src, i) => {
            const normalized = normalizeImageUrl(src);
            const hasOptimized =
              i === index ||
              Boolean(imageEntry(normalized)) ||
              Boolean(
                media?.find((m) => normalizeImageUrl(m.url) === normalized)?.renditions?.length
              );
            const showImage = hasOptimized || deferredThumbsReady;
            return (
              <li key={src} className="shrink-0">
                <button
                  type="button"
                  aria-label={`Show image ${i + 1} of ${count}`}
                  aria-current={i === index ? 'true' : undefined}
                  onClick={() => {
                    revealThumbs();
                    go(i);
                  }}
                  className={`block h-16 w-16 overflow-hidden bg-[#f3efe8] border transition motion-reduce:transition-none md:h-20 md:w-20 ${i === index ? 'border-earth' : 'border-earth/15 hover:border-earth/40'}`}
                >
                  {showImage ? (
                    <SafeImage
                      src={src}
                      alt=""
                      media={media}
                      sizes="80px"
                      fetchPriority="low"
                      className="h-full w-full bg-white object-contain"
                    />
                  ) : (
                    <span
                      aria-hidden="true"
                      className="grid h-full w-full place-items-center text-[11px] font-medium tracking-wider text-muted-earth"
                    >
                      {i + 1}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
