import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, Link2, Minus, Plus, Share2 } from 'lucide-react';
import { useStorefrontProductDetail } from './useStorefrontProductDetail';
import { VariantSelector, NO_IMAGE_KEY } from './VariantSelector';
import { isPlanningOnlyZuo } from '../lib/planningOnlyZuo';
import { AddToCartButton } from './cart/AddToCartButton';
import { isPurchasableProduct } from '../lib/purchasePolicy';
import { ProductGallery } from './ProductGallery';
import { ErrorBoundary } from './ErrorBoundary';
import { Modal } from './Modal';
import { loadModule } from '../lib/moduleRecovery';
import { navigatePlainLink } from '../lib/navigation';
import { navigateStorefront, productUrl } from '../lib/storefrontNavigation';
import { formatPrice } from '../lib/formatPrice';
import { MAX_ORDER_QUANTITY, publicQuantityRules, validOrderQuantity } from '../lib/orderQuantity';
import {
  DAMAGE_GUARANTEE,
  DELIVERY_CHARGES,
  DELIVERY_TIMING,
  DELIVERY_TIMING_CAVEAT,
  PRODUCT_AVAILABLE_TO_ORDER,
  PRODUCT_UNAVAILABLE_TO_ORDER,
  RETURNS_SHIPPING,
  RETURNS_WINDOW,
} from '../lib/customerCopy';
import {
  PRODUCT_IMAGE_SIZES,
  STOREFRONT_ORIGIN,
  breadcrumbStructuredData,
  canonicalProductUrl,
  productBreadcrumbs,
  publicProductImage,
  productStructuredData,
} from '../lib/productMetadata';

// Enlarging and related pieces load only when a visitor reaches them.
const RetailSpecSheets = lazy(() =>
  loadModule(() => import('./SpecSheetLink').then(m => ({ default: m.RetailSpecSheets })))
);
const ProductLightbox = lazy(() => loadModule(() => import('./ProductLightbox')));
const ProductDeliveryEstimate = lazy(() =>
  loadModule(() => import('./delivery/ProductDeliveryEstimate'))
);
const RelatedPieces = lazy(() => loadModule(() => import('./RelatedPieces')));

const accordion = 'group border-t border-earth/15 py-1 [&_summary::-webkit-details-marker]:hidden';
const summary =
  'flex min-h-14 cursor-pointer list-none items-center justify-between gap-4 text-[11px] font-medium uppercase tracking-[0.25em] text-earth';
const plusMark = (
  <span aria-hidden="true" className="relative h-3 w-3 shrink-0">
    <span className="absolute inset-x-0 top-1/2 h-px bg-earth" />
    <span className="absolute inset-y-0 left-1/2 w-px bg-earth transition-transform duration-300 group-open:scale-y-0 motion-reduce:transition-none" />
  </span>
);

function DetailsAndStory({
  details,
  category,
  option,
}: {
  details: string[];
  category: string;
  option?: string;
}) {
  return (
    <details open className={accordion}>
      <summary className={summary}>Details &amp; Dimensions{plusMark}</summary>
      <div className="pb-6 text-sm leading-relaxed text-earth/85">
        {details.map((block, index) => (
          <p key={index} className="mb-4 whitespace-pre-line">
            {block}
          </p>
        ))}
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
          <dt className="text-muted-earth">Category</dt>
          <dd>{category}</dd>
          {option && (
            <>
              <dt className="text-muted-earth">Option</dt>
              <dd>{option}</dd>
            </>
          )}
        </dl>
      </div>
    </details>
  );
}

/** Observe an element once; stays true after entering the margin so lazy sections never unmount. */
function useInViewOnce(margin: string, active: boolean) {
  const ref = useRef<globalThis.HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!active || seen || !node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setSeen(true);
          observer.disconnect();
        }
      },
      { rootMargin: margin }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [margin, active, seen]);
  return [ref, seen] as const;
}

function LightboxFallback({ onClose }: { onClose: () => void }) {
  return (
    <Modal
      open
      label="Image viewer"
      onClose={onClose}
      className="bg-cream text-earth p-6 rounded-2xl max-w-sm text-center"
    >
      <p role="alert" className="text-sm">
        The image viewer could not be opened.
      </p>
      <button
        type="button"
        onClick={onClose}
        data-modal-initial-focus
        className="mt-4 min-h-11 px-4 text-xs uppercase tracking-[0.2em] underline underline-offset-4"
      >
        Close image viewer
      </button>
    </Modal>
  );
}

/** Public detail reads current approved data; URL-selected options never substitute another variant. */
export function ProductPage({ id, variantId }: { id: string; variantId?: string }) {
  const { product, loading, failed, retry } = useStorefrontProductDetail(id);
  const initialDocument = document.getElementById('lm-product-document');
  const initialMatches =
    initialDocument?.dataset.productId === id &&
    initialDocument.dataset.variantId === (variantId ?? '');
  useLayoutEffect(() => {
    if (!loading || !initialMatches) {
      initialDocument?.remove();
      document.getElementById('lm-product-structured-data')?.remove();
    }
  }, [initialMatches, loading, initialDocument]);
  const [imageSelection, setImageSelection] = useState<{
    key: string;
    value: string | null;
  } | null>(null);
  const selectionKey = `${id}:${variantId ?? ''}`;
  const imageGroup = imageSelection?.key === selectionKey ? imageSelection.value : null;
  const heading = useRef<globalThis.HTMLHeadingElement>(null);
  const requested = product?.variants?.find((option) => option.id === variantId);
  const inStockVariants = product?.variants?.filter((option) => option.inStock) ?? [];
  const planningOnlyZuo = isPlanningOnlyZuo(product);
  const selectableVariants = planningOnlyZuo ? (product?.variants ?? []) : inStockVariants;
  const groupSelectable = imageGroup
    ? selectableVariants.filter((option) => (option.image || NO_IMAGE_KEY) === imageGroup)
    : [];
  const selected = variantId
    ? requested
    : product?.variants?.length === 1
      ? product.variants[0]
      : inStockVariants.length === 1
        ? inStockVariants[0]
        : groupSelectable.length === 1
          ? groupSelectable[0]
          : undefined;
  const invalidVariant = Boolean(variantId && product && !requested);
  // Clothing (and anything outside Ashcroft/Zuo furniture and decor) is Coming Soon at launch.
  const comingSoon = Boolean(product) && !isPurchasableProduct(product);
  const needsSelection = Boolean(
    product?.variants?.some((option) => option.inStock) && (!selected || selected.inStock === false)
  );
  const price = (product?.price ?? 0) + (selected?.priceAdjustment ?? 0);
  const purchasable = Boolean(
    product &&
    isPurchasableProduct(product) &&
    product.inStock &&
    !invalidVariant &&
    (!product.variants?.length || selected?.inStock === true)
  );
  const supplied = selected?.quantityRules;
  const rules = supplied
    ? publicQuantityRules(supplied.minimum, supplied.increment, supplied.piecesPerPack)
    : undefined;
  const maxQuantity = rules
    ? Math.min(
        product?.fulfillmentProvider === 'ashcroft' ? 20 : MAX_ORDER_QUANTITY,
        rules.minimum + rules.increment * 98
      )
    : 1;
  const [quantityChoice, setQuantityChoice] = useState<{ key: string; value: number } | null>(null);
  const quantity =
    rules &&
    quantityChoice?.key === selectionKey &&
    validOrderQuantity(quantityChoice.value, rules, maxQuantity)
      ? quantityChoice.value
      : (rules?.minimum ?? 1);
  const [lightbox, setLightbox] = useState<{ images: string[]; index: number } | null>(null);
  const [shareNote, setShareNote] = useState('');
  const shareTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(shareTimer.current), []);
  const buyRef = useRef<globalThis.HTMLDivElement>(null);
  const [buyAbove, setBuyAbove] = useState(false);
  const [footerInView, setFooterInView] = useState(false);
  useEffect(() => {
    const node = buyRef.current;
    if (!product || !node) return;
    const footer = document.querySelector('footer');
    const sync = () => {
      const rect = node.getBoundingClientRect();
      setBuyAbove(rect.height > 0 && rect.bottom < 0);
      if (footer) {
        const footerRect = footer.getBoundingClientRect();
        setFooterInView(
          footerRect.height > 0 && footerRect.top < window.innerHeight && footerRect.bottom > 0
        );
      }
    };
    sync();
    let buyObserver: IntersectionObserver | undefined;
    let footerObserver: IntersectionObserver | undefined;
    if (typeof IntersectionObserver !== 'undefined') {
      buyObserver = new IntersectionObserver(([entry]) => {
        setBuyAbove(!entry.isIntersecting && entry.boundingClientRect.bottom < 0);
      });
      buyObserver.observe(node);
      if (footer) {
        footerObserver = new IntersectionObserver(([entry]) =>
          setFooterInView(entry.isIntersecting)
        );
        footerObserver.observe(footer);
      }
    }
    window.addEventListener('scroll', sync, { passive: true });
    window.addEventListener('resize', sync, { passive: true });
    return () => {
      buyObserver?.disconnect();
      footerObserver?.disconnect();
      window.removeEventListener('scroll', sync);
      window.removeEventListener('resize', sync);
    };
  }, [product]);
  const [relatedRef, relatedNear] = useInViewOnce('600px', Boolean(product));
  const showBar = Boolean(
    product &&
    buyAbove &&
    !footerInView &&
    (purchasable || (!comingSoon && product.fulfillmentProvider && needsSelection))
  );
  const crumbs = product ? productBreadcrumbs(id, product) : [];
  const crumbKey = JSON.stringify(crumbs);
  useEffect(() => {
    if (!loading) heading.current?.focus({ preventScroll: true });
  }, [id, loading]);
  useEffect(() => {
    const title = product
      ? `${product.name} | Louie Mae`
      : loading
        ? 'Loading product | Louie Mae'
        : failed
          ? 'Product temporarily unavailable | Louie Mae'
          : 'Product unavailable | Louie Mae';
    const canonical = canonicalProductUrl(id);
    document.title = title;
    for (const selector of ['meta[property="og:title"]', 'meta[name="twitter:title"]'])
      document.querySelector(selector)?.setAttribute('content', title);
    for (const selector of [
      'meta[name="description"]',
      'meta[property="og:description"]',
      'meta[name="twitter:description"]',
    ])
      document
        .querySelector(selector)
        ?.setAttribute(
          'content',
          product?.description.slice(0, 160) ?? 'Explore the Louie Mae collection.'
        );
    document.querySelector('link[rel="canonical"]')?.setAttribute('href', canonical);
    document.querySelector('meta[property="og:url"]')?.setAttribute('content', canonical);
    for (const selector of ['meta[property="og:image"]', 'meta[name="twitter:image"]'])
      document
        .querySelector(selector)
        ?.setAttribute('content', publicProductImage(selected?.image || product?.images[0] || ''));
  }, [id, product, loading, failed, selected?.image]);
  useEffect(() => {
    if (!product || loading || failed) return;
    const data = productStructuredData(id, product, variantId);
    if (!data) return;
    const schema = document.createElement('script');
    schema.id = 'lm-live-product-structured-data';
    schema.type = 'application/ld+json';
    schema.textContent = JSON.stringify(data).replace(/</g, '\\u003c');
    document.head.append(schema);
    return () => schema.remove();
  }, [id, product, variantId, loading, failed]);
  useEffect(() => {
    if (!crumbs.length) return;
    const schema = document.createElement('script');
    schema.id = 'lm-live-breadcrumb-structured-data';
    schema.type = 'application/ld+json';
    schema.textContent = JSON.stringify(breadcrumbStructuredData(crumbs)).replace(/</g, '\\u003c');
    document.head.append(schema);
    return () => schema.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the serialized trail is the identity
  }, [crumbKey]);
  useEffect(() => {
    // Lift floating controls (the concierge button) above the bar while it shows.
    if (!showBar) return;
    document.documentElement.style.setProperty('--lm-bottom-bar', '5.5rem');
    return () => {
      document.documentElement.style.removeProperty('--lm-bottom-bar');
    };
  }, [showBar]);
  const browse = '#shop';
  if (loading && initialMatches) return null;
  const blocks =
    product?.description
      .split(/\n\s*\n/)
      .map((block) => block.trim())
      .filter(Boolean) ?? [];
  const lead = blocks[0] && blocks[0].length <= 360 ? blocks[0] : '';
  const details = lead ? blocks.slice(1) : blocks;
  // Touch devices get the native share sheet; desktop copies the address.
  const nativeShare =
    typeof navigator.share === 'function' &&
    Boolean(window.matchMedia?.('(pointer: coarse)').matches);
  const share = async () => {
    const url = STOREFRONT_ORIGIN + productUrl(id, selected?.id);
    try {
      if (nativeShare) {
        await navigator.share({ title: product?.name, url });
        return;
      }
      await navigator.clipboard.writeText(url);
      setShareNote('Link copied');
      clearTimeout(shareTimer.current);
      shareTimer.current = setTimeout(() => setShareNote(''), 3000);
    } catch (error) {
      if ((error as Error)?.name !== 'AbortError')
        setShareNote('Copying is unavailable here. Use the address bar to share this page.');
    }
  };
  const chooseOption = () => {
    const target = document.querySelector<HTMLElement>('#product-purchase button:not(:disabled)');
    target?.scrollIntoView({ block: 'center' });
    target?.focus({ preventScroll: true });
  };
  return (
    <main
      className="min-h-screen bg-cream text-earth px-5 pt-28 pb-28 md:px-10 md:pt-36 md:pb-20"
      aria-busy={loading}
    >
      <div className="max-w-7xl mx-auto">
        {!product ? (
          <>
            <a
              href={`/${browse}`}
              onClick={(event) => navigatePlainLink(event, browse, navigateStorefront)}
              className="inline-block min-h-11 underline"
            >
              Browse collections
            </a>
            <section className="py-12">
              <h1 ref={heading} tabIndex={-1} className="font-serif text-3xl">
                {loading
                  ? 'Loading product…'
                  : failed
                    ? 'Product temporarily unavailable'
                    : 'Product unavailable'}
              </h1>
              <p role="status" className="mt-4">
                {loading
                  ? 'Checking the latest product details.'
                  : failed
                    ? 'We could not load this product. Please try again.'
                    : 'This product is not currently available to view or purchase.'}
              </p>
              {failed && (
                <button className="mt-4 min-h-11 underline" onClick={retry}>
                  Try again
                </button>
              )}
            </section>
          </>
        ) : (
          <>
            <nav aria-label="Breadcrumb">
              <ol className="flex flex-wrap items-center gap-x-2 text-[11px] uppercase tracking-[0.2em] text-muted-earth">
                {crumbs.map((crumb, index) =>
                  index < crumbs.length - 1 ? (
                    <li key={crumb.path} className="flex items-center gap-2">
                      <a
                        href={crumb.path}
                        onClick={(event) =>
                          navigatePlainLink(event, crumb.path, navigateStorefront)
                        }
                        className="inline-flex min-h-11 items-center hover:text-earth hover:underline underline-offset-4"
                      >
                        {crumb.name}
                      </a>
                      <span aria-hidden="true" className="text-earth/40">
                        /
                      </span>
                    </li>
                  ) : (
                    <li key={crumb.path} className="min-w-0 max-w-full">
                      <span aria-current="page" className="block truncate text-earth">
                        {crumb.name}
                      </span>
                    </li>
                  )
                )}
              </ol>
            </nav>
            <div className="mt-4 grid gap-10 md:grid-cols-12 md:gap-10 lg:gap-16">
              <div className="md:col-span-7 md:sticky md:top-28 self-start">
                <ProductGallery
                  images={product.images}
                  lead={
                    selected?.image ||
                    (imageGroup && imageGroup !== NO_IMAGE_KEY ? imageGroup : null)
                  }
                  alt={product.name}
                  media={product.imageMedia}
                  sizes={PRODUCT_IMAGE_SIZES}
                  eager
                  onZoom={(images, index) => setLightbox({ images, index })}
                />
              </div>
              <section className="min-w-0 md:col-span-5">
                <p className="text-[11px] uppercase tracking-[0.3em] text-bronze mb-4">
                  {product.category}
                </p>
                <h1
                  ref={heading}
                  tabIndex={-1}
                  className="font-serif text-4xl leading-[1.05] tracking-tight max-md:pr-12 md:text-5xl"
                >
                  {product.name}
                </h1>
                <p className="mt-5 font-serif text-3xl"><span className="mr-2 font-sans text-xs text-muted-earth">Retail price</span>{formatPrice(price)}</p>
                {lead && (
                  <p className="mt-6 font-serif text-xl leading-relaxed text-earth/90 whitespace-pre-line">
                    {lead}
                  </p>
                )}
                <div className="my-8 h-px bg-earth/15" />
                {invalidVariant && (
                  <p role="status" className="mb-4">
                    The linked option is no longer available. Please select an available option.
                  </p>
                )}
                <div id="product-purchase">
                  {!!product.variants?.length && (
                    <VariantSelector
                      variants={product.variants}
                      selectedVariant={selected}
                      activeImageGroupKey={imageGroup}
                      allowPlanningSelection={planningOnlyZuo}
                      onSetGroupKey={(value) => setImageSelection({ key: selectionKey, value })}
                      onSelectVariant={(option) => {
                        setImageSelection((previous) => ({
                          key: `${id}:${option?.id ?? ''}`,
                          value: option ? null : (previous?.value ?? null),
                        }));
                        navigateStorefront(productUrl(id, option?.id), {
                          replace: true,
                          scroll: false,
                        });
                      }}
                    />
                  )}
                </div>
                <p className="mt-6 mb-4 flex items-center gap-2 text-sm">
                  {purchasable && (
                    <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[#4f7a52]" />
                  )}
                  {comingSoon
                    ? 'Coming Soon'
                    : needsSelection
                      ? 'Select an available option to check ordering and delivery.'
                      : purchasable
                        ? PRODUCT_AVAILABLE_TO_ORDER
                        : PRODUCT_UNAVAILABLE_TO_ORDER}
                </p>
                <div ref={buyRef} className="flex items-stretch gap-3">
                  {purchasable && rules && (
                    <div
                      role="group"
                      aria-label="Quantity"
                      className="flex shrink-0 items-center border border-earth/25"
                    >
                      <button
                        type="button"
                        aria-label="Decrease quantity"
                        disabled={quantity <= rules.minimum}
                        onClick={() =>
                          setQuantityChoice({
                            key: selectionKey,
                            value: quantity - rules.increment,
                          })
                        }
                        className="grid h-full min-h-12 w-11 place-items-center disabled:opacity-40"
                      >
                        <Minus aria-hidden="true" className="h-4 w-4" />
                      </button>
                      <output
                        aria-live="polite"
                        aria-label={`Quantity ${quantity}`}
                        className="w-8 text-center text-sm tabular-nums"
                      >
                        {quantity}
                      </output>
                      <button
                        type="button"
                        aria-label="Increase quantity"
                        disabled={quantity + rules.increment > maxQuantity}
                        onClick={() =>
                          setQuantityChoice({
                            key: selectionKey,
                            value: quantity + rules.increment,
                          })
                        }
                        className="grid h-full min-h-12 w-11 place-items-center disabled:opacity-40"
                      >
                        <Plus aria-hidden="true" className="h-4 w-4" />
                      </button>
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <AddToCartButton
                      product={product}
                      selectedVariant={invalidVariant ? undefined : selected}
                      variantRequired={invalidVariant || !!product.variants?.length}
                      quantity={quantity}
                      className="h-full min-h-12"
                    />
                  </div>
                </div>
                <div className="mt-4 text-sm text-muted-earth">
                  {product.fulfillmentProvider === 'ashcroft' &&
                    purchasable &&
                    product.deliveryFee !== undefined && (
                      <p className="mb-4">
                        {formatPrice(product.deliveryFee)} Economy delivery per item
                      </p>
                    )}
                  {product.fulfillmentProvider === 'zuo' &&
                    (selected ? (
                      <ErrorBoundary
                        fallback={<p>Delivery estimates are temporarily unavailable.</p>}
                      >
                        <Suspense fallback={<p role="status">Loading delivery estimate</p>}>
                          <ProductDeliveryEstimate
                            productId={id}
                            variantId={selected.id}
                            selectedPacks={purchasable && rules ? quantity : undefined}
                          />
                        </Suspense>
                      </ErrorBoundary>
                    ) : (
                      <p>
                        {planningOnlyZuo
                          ? 'Select an option to estimate delivery.'
                          : 'Select an available option to estimate delivery.'}
                      </p>
                    ))}
                </div>
                <div className="mt-2 flex items-center gap-4">
                  <button
                    type="button"
                    onClick={() => void share()}
                    className="inline-flex min-h-11 items-center gap-2 text-[11px] uppercase tracking-[0.2em] text-earth hover:text-bronze"
                  >
                    {shareNote === 'Link copied' ? (
                      <Check aria-hidden="true" className="h-4 w-4" />
                    ) : nativeShare ? (
                      <Share2 aria-hidden="true" className="h-4 w-4" />
                    ) : (
                      <Link2 aria-hidden="true" className="h-4 w-4" />
                    )}
                    {nativeShare ? 'Share' : 'Copy link'}
                  </button>
                  <p role="status" className="text-xs text-muted-earth">
                    {shareNote}
                  </p>
                </div>
                <div className="mt-10 border-b border-earth/15">
                  {!invalidVariant && (product.fulfillmentProvider === 'ashcroft' || product.fulfillmentProvider === 'zuo') && (
                    <Suspense fallback={null}>
                      <RetailSpecSheets productId={id} variants={product.variants ?? []} selected={selected?.id} />
                    </Suspense>
                  )}
                  <DetailsAndStory
                    details={details}
                    category={product.category}
                    option={selected?.name}
                  />
                  <details className={accordion}>
                    <summary className={summary}>Delivery &amp; Timing{plusMark}</summary>
                    <div className="space-y-3 pb-6 text-sm leading-relaxed text-earth/85">
                      {product.fulfillmentProvider === 'ashcroft' &&
                        product.deliveryFee !== undefined && (
                          <p>{formatPrice(product.deliveryFee)} Economy delivery per item.</p>
                        )}
                      <p>{DELIVERY_CHARGES}</p>
                      <p>{DELIVERY_TIMING}</p>
                      <p>{DELIVERY_TIMING_CAVEAT}</p>
                    </div>
                  </details>
                  <details className={accordion}>
                    <summary className={summary}>
                      Returns &amp; 48-Hour Damage Guarantee{plusMark}
                    </summary>
                    <div className="space-y-3 pb-6 text-sm leading-relaxed text-earth/85">
                      <p>{RETURNS_WINDOW}</p>
                      <p>{RETURNS_SHIPPING}</p>
                      <p>{DAMAGE_GUARANTEE}</p>
                      <a
                        href="/terms#returns"
                        className="inline-flex min-h-11 items-center underline underline-offset-4"
                      >
                        Read the full return policy
                      </a>
                    </div>
                  </details>
                </div>
              </section>
            </div>
            <div ref={relatedRef}>
              {relatedNear && product.collection && !comingSoon && (
                <ErrorBoundary fallback={<></>}>
                  <Suspense fallback={null}>
                    <RelatedPieces
                      id={id}
                      collection={product.collection}
                      category={product.category}
                    />
                  </Suspense>
                </ErrorBoundary>
              )}
            </div>
            {showBar && (
              <div className="fixed inset-x-0 bottom-0 z-30 border-t border-earth/10 bg-cream/95 px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] shadow-[0_-12px_30px_rgba(74,59,50,0.08)] backdrop-blur md:hidden">
                <div className="flex items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-serif text-base leading-tight">{product.name}</p>
                    <p className="text-sm text-muted-earth"><span className="mr-2 font-sans text-xs text-muted-earth">Retail price</span>{formatPrice(price)}</p>
                  </div>
                  <div className="min-w-[10.5rem] max-w-[56%] shrink-0">
                    {purchasable ? (
                      <AddToCartButton
                        product={product}
                        selectedVariant={selected}
                        variantRequired={!!product.variants?.length}
                        quantity={quantity}
                        compact
                        className="min-h-12 !py-3 px-4 whitespace-nowrap"
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={chooseOption}
                        className="min-h-12 w-full bg-earth px-4 text-[10px] uppercase tracking-[0.2em] text-cream whitespace-nowrap"
                      >
                        Choose an option
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
            {lightbox && (
              <ErrorBoundary fallback={<LightboxFallback onClose={() => setLightbox(null)} />}>
                <Suspense fallback={null}>
                  <ProductLightbox
                    images={lightbox.images}
                    index={lightbox.index}
                    alt={product.name}
                    media={product.imageMedia}
                    onIndex={(index) => setLightbox({ ...lightbox, index })}
                    onClose={() => setLightbox(null)}
                  />
                </Suspense>
              </ErrorBoundary>
            )}
          </>
        )}
      </div>
    </main>
  );
}
