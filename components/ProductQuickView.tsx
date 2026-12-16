import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, X } from 'lucide-react';
import type { ProductVariant } from '../types';
import { useStorefrontProductDetail } from './useStorefrontProductDetail';
import { VariantSelector, NO_IMAGE_KEY } from './VariantSelector';
import { isPlanningOnlyZuo } from '../lib/planningOnlyZuo';
import { AddToCartButton } from './cart/AddToCartButton';
import { ProductGallery } from './ProductGallery';
import ProductDeliveryEstimate from './delivery/ProductDeliveryEstimate';
import { navigatePlainLink } from '../lib/navigation';
import { navigateStorefront, productUrl } from '../lib/storefrontNavigation';
import { formatPrice } from '../lib/formatPrice';

/**
 * The one Quick View for every product card. Details and ordering tools load only after a
 * visitor opens it; the full page stays one link away.
 */
export default function ProductQuickView({
  productId,
  initialVariantId,
  collectionTitle,
  onClose,
}: {
  productId: string;
  initialVariantId?: string;
  collectionTitle?: string;
  onClose: () => void;
}) {
  const { product, loading, unavailable, failed, retry } = useStorefrontProductDetail(productId);
  const [selectedVariantId, setSelectedVariantId] = useState<string | undefined>(initialVariantId);
  const [activeImageGroupKey, setActiveImageGroupKey] = useState<string | null>(null);
  // Price/stock changes and deleted options must not leave a stale cart selection.
  const planningOnlyZuo = isPlanningOnlyZuo(product);
  const selectedVariant =
    product?.variants?.length === 1
      ? product.variants[0]
      : product?.variants?.find(
          (variant) =>
            variant.id === selectedVariantId && (planningOnlyZuo || variant.inStock !== false)
        );
  const price = (product?.price ?? 0) + (selectedVariant?.priceAdjustment ?? 0);
  const confirmedByTeam = product?.variants?.some((option) => option.id.startsWith('trendsi-'));
  const comingSoon = !confirmedByTeam && !(product?.fulfillmentProvider && product.inStock);
  const details = productUrl(productId, selectedVariant?.id);
  const closeButton = useRef<HTMLButtonElement>(null);
  const hasProduct = Boolean(product);
  useLayoutEffect(() => {
    const button = closeButton.current;
    const dialog = button?.closest('dialog[open]');
    if (dialog && !dialog.contains(document.activeElement)) button?.focus({ preventScroll: true });
  }, [hasProduct]);
  if (!product)
    return (
      <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-6">
        <div className="rounded-2xl bg-cream p-8 text-center text-earth">
          <p role="status">
            {loading
              ? 'Loading product details…'
              : failed
                ? 'Product details could not be loaded. Please try again.'
                : unavailable
                  ? 'This product is no longer available.'
                  : 'Loading product details…'}
          </p>
          {failed && (
            <button onClick={retry} className="min-h-11 px-4 underline">
              Try again
            </button>
          )}
          <button type="button" onClick={onClose} className="mt-4 min-h-11 px-4 underline">
            Close
          </button>
        </div>
      </div>
    );
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center md:items-center md:p-8">
      <div
        className="absolute inset-0 bg-[#1a130a]/55 backdrop-blur-sm motion-reduce:backdrop-blur-none"
        onClick={onClose}
      />
      <div className="relative flex h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-t-3xl bg-cream text-earth shadow-[0_30px_80px_rgba(26,19,10,0.35)] supports-[height:100svh]:h-[92svh] md:!h-[min(40rem,86dvh)] md:flex-row md:rounded-2xl">
        <button
          onClick={onClose}
          aria-label="Close product details"
          ref={closeButton}
          className="absolute right-3 top-3 z-20 grid h-11 w-11 place-items-center rounded-full bg-white/85 shadow-sm backdrop-blur hover:bg-white md:right-4 md:top-4"
        >
          <X className="h-5 w-5 text-earth" />
        </button>
        <div className="h-[44%] shrink-0 bg-white md:h-full md:w-1/2">
          <ProductGallery
            images={product.images}
            lead={
              selectedVariant?.image ||
              (activeImageGroupKey && activeImageGroupKey !== NO_IMAGE_KEY
                ? activeImageGroupKey
                : null)
            }
            alt={product.name}
            media={product.imageMedia}
            sizes="(min-width: 768px) 512px, 100vw"
            thumbs={false}
            frameClassName="h-full"
          />
        </div>
        <div className="flex min-h-0 flex-1 flex-col md:w-1/2">
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-6 md:p-10 md:pb-5">
            <p className="mb-4 flex flex-wrap items-center gap-2 text-[10px] uppercase tracking-[0.25em] text-muted-earth">
              {collectionTitle && (
                <>
                  <span>{collectionTitle}</span>
                  <span aria-hidden="true" className="h-1 w-1 rounded-full bg-bronze" />
                </>
              )}
              <span>{product.category}</span>
            </p>
            <h2 className="mb-3 font-serif text-3xl leading-tight md:text-4xl">{product.name}</h2>
            <p className="mb-6 font-serif text-2xl text-earth"><span className="mr-2 font-sans text-xs text-muted-earth">Retail price</span>{formatPrice(price)}</p>
            <div className="mb-6 h-px w-full bg-earth/10" />
            {(product.variants?.length ?? 0) > 1 && (
              <div className="mb-6">
                <VariantSelector
                  variants={product.variants!}
                  selectedVariant={selectedVariant}
                  activeImageGroupKey={activeImageGroupKey}
                  allowPlanningSelection={planningOnlyZuo}
                  onSelectVariant={(variant: ProductVariant | undefined) =>
                    setSelectedVariantId(variant?.id)
                  }
                  onSetGroupKey={setActiveImageGroupKey}
                />
              </div>
            )}
            <p className="mb-6 line-clamp-4 text-sm leading-relaxed text-muted-earth">
              {product.description}
            </p>
            {comingSoon ? (
              <p className="mb-6 max-w-max rounded-full border border-[#D9C9B0] bg-[#F1E9DC] px-4 py-2 text-xs text-earth">
                Coming Soon
              </p>
            ) : (
              <p className="mb-6 flex items-center gap-2 text-xs text-earth">
                <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[#4f7a52]" />
                {confirmedByTeam ? 'Availability confirmed by our team' : 'Available to order'}
              </p>
            )}
            <div className="mt-auto">
              {product.fulfillmentProvider === 'ashcroft' &&
                product.inStock &&
                product.deliveryFee !== undefined && (
                  <p className="mb-3 text-sm text-muted-earth">
                    {formatPrice(product.deliveryFee)} Economy delivery per item
                  </p>
                )}
              {product.fulfillmentProvider === 'zuo' && (
                <ProductDeliveryEstimate
                  productId={product.id}
                  variantId={selectedVariant?.id}
                  disabledMessage={
                    !selectedVariant
                      ? planningOnlyZuo
                        ? 'Select an option to estimate delivery.'
                        : 'Select an available option to estimate delivery.'
                      : undefined
                  }
                />
              )}
              <AddToCartButton
                key={product.id}
                product={product}
                selectedVariant={selectedVariant}
                variantRequired={!!product.variants?.length}
                className="mt-2"
              />
            </div>
          </div>
          <div className="border-t border-earth/10 px-6 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:px-10 md:pb-6">
            <a
              href={details}
              onClick={(event) =>
                navigatePlainLink(event, details, (href) => {
                  onClose();
                  navigateStorefront(href);
                })
              }
              className="group flex min-h-12 items-center justify-center gap-2 border border-earth/25 text-[10px] uppercase tracking-[0.25em] text-earth hover:border-earth"
            >
              View Full Details
              <ArrowRight
                aria-hidden="true"
                className="h-4 w-4 transition-transform group-hover:translate-x-1 motion-reduce:transition-none"
              />
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
