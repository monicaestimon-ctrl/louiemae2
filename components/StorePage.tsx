import { LazyProductPreview } from './LazyProductPreview';
import { CollectionRootHero } from './CollectionRootHero';

import React, { useState, useMemo, useLayoutEffect, useRef } from 'react';
import { api } from '../convex/_generated/api';
import { FadeIn } from './FadeIn';
import { useSite } from '../contexts/BlogContext';
import { Product, CollectionType, Category, CollectionConfig } from '../types';
import { ArrowLeft, ArrowUpRight } from 'lucide-react';
import { CollectionSignup } from './CollectionSignup';
import { ShoppableCard } from './ShoppableCard';
import { responsiveImage } from '../lib/responsiveImage';
import { getCategoryParentId, getCategoryLabel } from '../lib/productCategories';
import { useStoreCatalog, type StoreCardProduct } from './useStoreCatalog';
import { useStoreCategoryOptions } from './useStoreCategoryOptions';
import { useKidsRootPreview } from './useKidsRootPreview';

import { useRecoverableQuery } from '../contexts/useRecoverableQuery';
import { isComingSoonCollection } from '../lib/purchasePolicy';
import { ComingSoonCard } from './ComingSoonCard';
let pendingStoreFocus: { hash: string; at: number } | null = null;
const navigateToStoreHash = (hash: string) => {
  if (window.location.hash === hash) return;
  pendingStoreFocus = hash.startsWith('#collection/') ? { hash, at: Date.now() } : null;
  window.location.hash = hash;
};

interface StorePageProps {
  collection: CollectionType;
  initialCategory?: string;
  forceProductView?: boolean;
}

// View levels for hierarchical navigation
type ViewLevel = 'ROOT' | 'CATEGORY' | 'PRODUCT';

interface PreviewProps {
  config: CollectionConfig;
  ready: boolean;
  checking: boolean;
  handleCategoryChange: (category: string) => void;
  onSelect: (product: StoreCardProduct) => void;
}
const CatalogUnavailable = () => <div role="status" className="py-8 text-center text-earth"><p>Products are temporarily unavailable. Please try again.</p><button className="min-h-11 underline" onClick={() => window.location.reload()}>Reload products</button></div>;

  const ProductLoadingGrid: React.FC<{ compact?: boolean }> = ({ compact }) => (
    <div className="grid grid-cols-2 md:grid-cols-4 gap-4 md:gap-6">
      {Array.from({ length: compact ? 4 : 8 }).map((_, index) => (
        <div key={index} className="animate-pulse">
          <div className={`${compact ? 'aspect-square' : 'aspect-[3/4]'} rounded-2xl bg-earth/5 border border-earth/10 mb-3`} />
          <div className="h-3 w-2/3 rounded-full bg-earth/10 mb-2" />
          <div className="h-3 w-16 rounded-full bg-earth/10" />
        </div>
      ))}
    </div>
  );

  // Subcategory box with product previews
  const SubcategoryWithPreviews: React.FC<PreviewProps & { category: Category; index: number; comingSoon?: boolean }> = ({ category, index, config, ready, checking, handleCategoryChange, onSelect, comingSoon = false }) => {
    const preview = useStoreCatalog(config, category.title, ready && !comingSoon, undefined, 4);
    const previewProducts = preview.products;
    return (
      <FadeIn delay={index * 100} className="mb-16">
        {/* Clean Section Header */}
        <div className="flex items-center justify-between mb-6 border-b border-earth/10 pb-2">
          <h3 className="font-serif text-2xl md:text-3xl text-earth">
            <button type="button" className="group min-h-11 flex items-center gap-3 text-left transition-colors hover:text-bronze"
              onClick={() => handleCategoryChange(category.title)}>
              {category.title}
              <ArrowUpRight aria-hidden="true" className="w-5 h-5 text-muted-earth transition-all group-hover:text-bronze group-hover:translate-x-1 group-hover:-translate-y-1" />
            </button>
          </h3>

          <button
            onClick={() => handleCategoryChange(category.title)}
            className="hidden md:flex items-center gap-2 text-xs uppercase tracking-widest text-muted-earth hover:text-earth transition-colors"
          >
            View All
          </button>
        </div>

        {/* Product Previews */}
        {comingSoon ? (
          <ComingSoonCard category={category.title} heading="h4" />
        ) : checking || preview.loading ? (
          <ProductLoadingGrid compact />
        ) : !ready || preview.unavailable ? <CatalogUnavailable /> : previewProducts.length > 0 ? (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 md:gap-6">
            {previewProducts.map((product, idx) => (
              <FadeIn key={product.id} delay={Math.min(idx, 5) * 50}>
                <ShoppableCard product={product} sizes="(min-width: 768px) 25vw, 50vw" onOpen={() => onSelect(product)} />
              </FadeIn>
            ))}
          </div>
        ) : (
          <div className="relative w-full max-w-3xl mx-auto rounded-[2rem] my-12 shadow-[0_30px_80px_-20px_rgba(0,0,0,0.3)] group translate-y-0 hover:-translate-y-2 transition-transform duration-700">
            {/* Atmospheric Background Image */}
            <img
              {...responsiveImage('/images/brand/hero-living.png', '(min-width: 768px) 768px, 100vw')}
              alt=""
              loading="lazy"
              className="absolute inset-0 h-full w-full rounded-[2rem] object-cover opacity-90"
            />
            <div className="absolute inset-0 bg-earth/40 rounded-[2rem]" />

            {/* Glassmorphic Floating Module */}
            <div className="relative z-10 w-full p-12 md:p-20 flex flex-col items-center justify-center text-center backdrop-blur-3xl bg-black/60 border border-white/20 shadow-2xl rounded-[2rem] overflow-hidden">
              {/* Subtle light effect inside the card */}
              <div className="absolute top-0 left-0 w-full h-[1px] bg-gradient-to-r from-transparent via-white/50 to-transparent" />
              <div className="absolute top-0 right-0 w-64 h-64 bg-bronze/20 rounded-full blur-3xl opacity-60 -z-10 translate-x-1/3 -translate-y-1/3" />
              <div className="absolute bottom-0 left-0 w-64 h-64 bg-white/10 rounded-full blur-3xl opacity-50 -z-10 -translate-x-1/4 translate-y-1/4" />

              <h4 className="font-serif text-4xl md:text-5xl text-cream mb-4 tracking-tight drop-shadow-md">Coming Soon</h4>
              <p className="text-sm md:text-xs text-muted-cream uppercase tracking-[0.2em] mb-12 max-w-md mx-auto leading-relaxed font-light">
                Join the inner circle. Receive 24-hour early access to {category.title} drops before they open to the public.
              </p>

              <CollectionSignup key={category.id} category={category.title} />
            </div>
          </div>
        )}
      </FadeIn>
    );
  };

  // Hero Slider for the top of the Category Page
  const HeroProductSlider: React.FC<PreviewProps & { categoryTitle: string; categoryId: string }> = ({ categoryTitle, categoryId, config, ready, checking, onSelect }) => {
    const preview = useStoreCatalog(config, categoryId, ready, 'featured', 8);
    const featuredProducts = preview.products;
    const collection = config.id;
    if (checking || preview.loading) return <ProductLoadingGrid />;
    if (!ready || preview.unavailable) return <CatalogUnavailable />;

    if (featuredProducts.length === 0) return null;

    return (
      <FadeIn className="mb-16">
        <div className="flex items-end justify-between mb-8">
          <div>
            <h2 className="font-serif text-3xl md:text-5xl text-earth mb-3">
              {categoryTitle}
            </h2>
            <p className="text-xs uppercase tracking-widest text-muted-earth">
              Latest Arrivals & Curated Picks
            </p>
          </div>
          <button
            onClick={() => {
              // Navigate to 'filtered' full view effectively, or scroll down (but filtering is better UX here)
              // Since we are ON the category page, "Shop All" usually implies just scrolling or seeing everything.
              // But for this specific "Shop All" button, let's make it go to the Product Grid View for the whole category.
              // The current viewLevel logic distinguishes CATEGORY (swimlanes) vs PRODUCT (grid).
              // We need a way to force PRODUCT view for "All Girls".

              // HACK: To force PRODUCT view for a main category, we can append a query param or change state.
              // However, our current route logic:
              // #collection/kids?cat=Girls -> Level 2 (Category View)
              // #collection/kids?cat=Girls%20All -> Level 3? No, that's messy.

              // Let's us just scroll to the first subcategory for now, or just let the user browse.
              // Actually, the user asked for "All Girls section... slide through products".
              // This slider IS that section. The "View All" button is less critical if the slider shows the best stuff.

              // BETTER: Add a specific "Shop All" swimming lane at the bottom?
              // OR: Just let them click subcategories.

              // Let's scroll to the first subcategory for now.
              const el = document.getElementById('sub-cats-start');
              if (el) el.scrollIntoView({ behavior: 'smooth' });
            }}
            className="hidden md:block text-xs uppercase tracking-widest text-bronze border-b border-bronze pb-1 hover:text-earth hover:border-earth transition-all"
          >
            Browse Collections ↓
          </button>
        </div>

        {/* Horizontal Slider Container */}
        <div className="flex overflow-x-auto gap-4 md:gap-6 pb-8 snap-x snap-mandatory scrollbar-hide -mx-4 px-4 md:mx-0 md:px-0">
          {featuredProducts.map((product, idx) => (
            <div key={product.id} className="min-w-[260px] md:min-w-[300px] snap-center">
              <FadeIn delay={Math.min(idx, 5) * 50}>
                <ShoppableCard product={product} sizes="(min-width: 768px) 300px, 260px" onOpen={() => onSelect(product)} />
              </FadeIn>
            </div>
          ))}

          {/* "View All" Card at the end of slider */}
          <div className="min-w-[200px] md:min-w-[240px] snap-center flex items-center justify-center">
            <button
              onClick={() => {
                navigateToStoreHash(`#collection/${collection}?cat=${encodeURIComponent(categoryId)}&view=products`);
              }}
              className="group flex flex-col items-center gap-4 text-muted-earth hover:text-earth transition-colors"
            >
              <div className="w-16 h-16 rounded-full border border-earth/20 flex items-center justify-center group-hover:border-earth transition-colors">
                <ArrowUpRight className="w-6 h-6" />
              </div>
              <span className="text-xs uppercase tracking-widest">View All {categoryTitle}</span>
            </button>
          </div>
        </div>
      </FadeIn>
    );
  };


export const StorePage: React.FC<StorePageProps> = ({ collection, initialCategory = 'All', forceProductView = false }) => {
  const { siteContent, isLoading, siteContentStatus } = useSite();
  const [sortOption, setSortOption] = useState<'newest' | 'price-asc' | 'price-desc'>('newest');

  // Find the configuration for this collection from the dynamic state
  const config = useMemo(() => {
    return siteContent.collections.find(c => c.id === collection) || {
      id: collection,
      title: collection.charAt(0).toUpperCase() + collection.slice(1),
      subtitle: 'Collection',
      heroImage: '/images/brand/hero-living.png',
      subcategories: []
    };
  }, [siteContent.collections, collection]);

  // The route parser already decoded URLSearchParams. Decoding again breaks
  // legitimate percent signs and can turn a filter into a page-level exception.
  const selectedCategory = initialCategory;
  const selectedCategoryTitle = getCategoryLabel(config, selectedCategory);
  const mainRef = useRef<HTMLElement>(null);
  // A retail referral link lands on ?product=<id> (and ?variant=<id>): open that piece directly.
  const [selectedProductId, setSelectedProductId] = useState<string | null>(() => {
    const q = window.location.hash.split('?')[1];
    return q ? new URLSearchParams(q).get('product') : null;
  });
  const [initialVariantId, setInitialVariantId] = useState<string | undefined>(() => {
    const q = window.location.hash.split('?')[1];
    return (q && new URLSearchParams(q).get('variant')) || undefined;
  });

  // Reset variant and group key when changing product
  const handleSelectProduct = (product: Pick<Product, 'id'> | null) => {
    setSelectedProductId(product?.id ?? null);
    setInitialVariantId(undefined);
  };

  // Get main categories for logic checks
  const mainCategoriesForRedirect = useMemo(() => {
    const flagged = config.subcategories.filter(sub => sub.isMainCategory);
    return flagged.length > 0 ? flagged : config.subcategories;
  }, [config.subcategories]);

  // Auto-redirect to main category if there's only one (to show swimlane view immediately)
  // Skip this for 'kids' collection which has premium grid layout at root level
  React.useEffect(() => {
    if (collection === 'kids') return; // Don't auto-redirect for premium layout

    if (!forceProductView && selectedCategory === 'All' && mainCategoriesForRedirect.length === 1) {
      const singleMain = mainCategoriesForRedirect[0];
      // Only redirect if this category has children (would show swimlanes)
      const hasChildren = config.subcategories.some(sub =>
        getCategoryParentId(sub, config) === singleMain.id || sub.parentCategory === singleMain.title,
      );
      if (hasChildren) {
        const newHash = `#collection/${collection}?cat=${encodeURIComponent(singleMain.title)}`;
        window.location.assign(newHash);
      }
    }
  }, [selectedCategory, mainCategoriesForRedirect, config, collection, forceProductView]);

  // Compute the view level based on selected category and available data
  const viewLevel = useMemo<ViewLevel>(() => {
    if (selectedCategory === 'All' && !forceProductView) {
      return 'ROOT';
    }

    // Force product grid view when explicitly requested (e.g. "View All Girls")
    if (forceProductView) {
      return 'PRODUCT';
    }

    // Any category with children should show the CATEGORY view (hero slider + swimlanes)
    const selected = config.subcategories.find(category => category.id === selectedCategory || category.title === selectedCategory);
    const hasChildren = config.subcategories.some(sub =>
      (selected && getCategoryParentId(sub, config) === selected.id) || sub.parentCategory === selectedCategory,
    );

    if (hasChildren) {
      return 'CATEGORY';
    }

    return 'PRODUCT';
  }, [selectedCategory, config, forceProductView]);

  // Get main categories (for ROOT view)
  // Fallback: if no categories have isMainCategory flag, show all subcategories
  const mainCategories = useMemo(() => {
    const flagged = config.subcategories.filter(sub => sub.isMainCategory);
    return flagged.length > 0 ? flagged : config.subcategories;
  }, [config.subcategories]);

  // Get child categories of the selected main category (for CATEGORY view)
  const childCategories = useMemo(() => {
    if (viewLevel !== 'CATEGORY') return [];
    const selected = config.subcategories.find(category => category.id === selectedCategory || category.title === selectedCategory);
    return config.subcategories.filter(sub =>
      (selected && getCategoryParentId(sub, config) === selected.id) || sub.parentCategory === selectedCategory,
    );
  }, [config, selectedCategory, viewLevel]);

  // Category-only roots need verified navigation settings, not inventory. Product
  // grids and category previews require readiness. Kids root receives readiness
  // and its bounded cards together, avoiding a serial readiness/page waterfall.
  // Clothing collections are Coming Soon at launch: show Coming Soon cards and never load products.
  const comingSoon = isComingSoonCollection(collection);
  const rootPreview = useKidsRootPreview(viewLevel === 'ROOT' && collection === 'kids' && !comingSoon);
  const needsCatalog = viewLevel !== 'ROOT' && !comingSoon;
  const readinessRequest = useRecoverableQuery(api.catalogReadiness.status, needsCatalog ? {} : 'skip');
  const readiness = readinessRequest.data;
  const catalogReady = needsCatalog && readiness?.ready === true;
  const readinessUnavailable = needsCatalog && (readinessRequest.status === 'unavailable' || (readiness !== undefined && !catalogReady));
  const grid = useStoreCatalog(config, selectedCategory, catalogReady && viewLevel === 'PRODUCT', sortOption);
  const categoryOptions = useStoreCategoryOptions(config, selectedCategory, catalogReady && viewLevel === 'PRODUCT');
  const filteredProducts = grid.products;
  const categories = categoryOptions.categories;
  const catalogUnavailable = siteContentStatus === 'unavailable' || readinessUnavailable || grid.unavailable || rootPreview.unavailable;
  const storefrontIsLoading = !catalogUnavailable && (isLoading || (needsCatalog && readiness === undefined) || (viewLevel === 'PRODUCT' ? grid.loading : rootPreview.loading));
  useLayoutEffect(() => {
    if (!storefrontIsLoading) document.getElementById('lm-collection-document')?.remove();
  }, [storefrontIsLoading, collection]);

  useLayoutEffect(() => {
    if (!pendingStoreFocus) return;
    const pending = pendingStoreFocus;
    pendingStoreFocus = null;
    if (pending.hash !== window.location.hash || Date.now() - pending.at > 10_000) return;
    const target = mainRef.current?.querySelector<HTMLElement>('button[aria-pressed="true"]')
      ?? mainRef.current?.querySelector<HTMLElement>('h1') ?? mainRef.current;
    if (!target) return;
    if (target.tagName !== 'BUTTON') target.tabIndex = -1;
    target.focus();
  }, [collection, selectedCategory, viewLevel]);

  const handleCategoryChange = (cat: string) => {
    if (getCategoryLabel(config, cat) === selectedCategoryTitle && !(cat === 'All' && forceProductView)) return;

    const subConfig = config.subcategories.find(c => c.title === cat);
    if (subConfig && subConfig.redirect) {
      navigateToStoreHash(subConfig.redirect);
      return;
    }

    const newHash = cat === 'All'
      ? `#collection/${collection}`
      : `#collection/${collection}?cat=${encodeURIComponent(cat)}`;
    navigateToStoreHash(newHash);
  };

  // Get back destination based on current view
  const getBackDestination = () => {
    if (viewLevel === 'CATEGORY') {
      // Navigate back to the parent category, or root if no parent
      const selected = config.subcategories.find(sub => sub.title === selectedCategory || sub.id === selectedCategory);
      const parentId = selected ? getCategoryParentId(selected, config) : undefined;
      return config.subcategories.find(sub => sub.id === parentId)?.title || selected?.parentCategory || 'All';
    }
    // For PRODUCT view, check if we came from a main category
    const selected = config.subcategories.find(sub => sub.title === selectedCategory || sub.id === selectedCategory);
    const parentId = selected ? getCategoryParentId(selected, config) : undefined;
    return config.subcategories.find(sub => sub.id === parentId)?.title || selected?.parentCategory || 'All';
  };

  return (
    <main ref={mainRef} className="bg-cream min-h-screen pt-20 lg:pt-32 2xl:pt-28" data-lm-collection-ready={!storefrontIsLoading && !catalogUnavailable && siteContentStatus === 'ready' ? collection : undefined}>
      {viewLevel !== 'ROOT' && <h1 className="sr-only">{selectedCategory === 'All' ? config.title : `${config.subcategories.find(category => category.id === selectedCategory)?.title || selectedCategory} — ${config.title}`}</h1>}

      {/* Unified Header Section - Clean cream background with centered title for all collections */}
      <section className={`relative transition-all duration-700 w-full ${viewLevel === 'ROOT' ? 'min-h-screen' : ''} flex flex-col`}>

        {/* Background */}
        <div className="absolute inset-0 bg-cream z-0"></div>

        {/* Header Title - Unified layout matching Kids for all collections */}
        {viewLevel === 'ROOT' && <CollectionRootHero collection={collection} title={config.title} subtitle={config.subtitle} categories={mainCategories} status={collection !== 'kids' && catalogUnavailable ? <CatalogUnavailable /> : undefined} />}
      </section>

      {viewLevel === 'ROOT' && !comingSoon && <div className="text-center py-6"><button type="button" onClick={() => window.location.assign(`#collection/${collection}?cat=All&view=products`)} className="border border-earth/20 rounded-full px-6 py-3 text-sm">Shop all {config.title}</button></div>}

      {/* --- LEVEL 1: ROOT VIEW - New Arrivals Feed (Kids) --- */}
      {viewLevel === 'ROOT' && comingSoon && (
        <section className="px-4 md:px-8 pb-12 md:pb-16 relative z-30">
          <div className="container mx-auto">
            <ComingSoonCard category={config.title} />
          </div>
        </section>
      )}

      {viewLevel === 'ROOT' && collection === 'kids' && !comingSoon && (
        <section className="px-4 md:px-8 pb-12 md:pb-16 relative z-30">
          <div className="container mx-auto">
            {storefrontIsLoading ? (
              <ProductLoadingGrid />
            ) : catalogUnavailable ? <CatalogUnavailable /> : (
              <>
                <FadeIn className="mb-8 text-center md:text-left">
                  <h2 className="font-serif text-3xl md:text-4xl text-earth mb-3 ml-2">New Arrivals</h2>
                  <p className="text-xs uppercase tracking-widest text-muted-earth ml-2">
                    Latest collections for the little ones
                  </p>
                </FadeIn>

                <div className="flex overflow-x-auto gap-4 md:gap-6 pb-8 snap-x snap-mandatory scrollbar-hide -mx-4 px-4 md:mx-0 md:px-0">
                  {rootPreview.products.map((product, idx) => (
                    <div key={product.id} className="min-w-[260px] md:min-w-[300px] snap-center">
                      <FadeIn delay={Math.min(idx, 5) * 50}>
                        <ShoppableCard product={product} sizes="(min-width: 768px) 300px, 260px" onOpen={() => handleSelectProduct(product)} />
                      </FadeIn>
                    </div>
                  ))}

                  <div className="min-w-[200px] md:min-w-[240px] snap-center flex items-center justify-center">
                    <button
                      onClick={() => { navigateToStoreHash(`#collection/${collection}?cat=All&view=products`); }}
                      className="group flex flex-col items-center gap-4 text-muted-earth hover:text-earth transition-colors"
                    >
                      <div className="w-16 h-16 rounded-full border border-earth/20 flex items-center justify-center group-hover:border-earth transition-colors">
                        <ArrowUpRight className="w-6 h-6" />
                      </div>
                      <span className="text-xs uppercase tracking-widest">Shop All {config.title}</span>
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </section>
      )}

      {/* --- LEVEL 2: CATEGORY VIEW - Subcategories with Product Previews --- */}
      {viewLevel === 'CATEGORY' && (
        <>
          {/* Back Button */}
          <div className="sticky top-[73px] lg:top-[96px] 2xl:top-[73px] z-30 bg-cream/95 backdrop-blur-md border-b border-earth/10 px-4 md:px-8 py-4">
            <div className="container mx-auto flex items-center justify-between">
              <button
                onClick={() => handleCategoryChange(getBackDestination())}
                className="text-[10px] uppercase tracking-widest text-muted-earth hover:text-earth flex items-center gap-1"
              >
                <ArrowLeft className="w-3 h-3" /> Back to {config.title}
              </button>
            </div>
          </div>

          <section className="px-4 md:px-8 py-12 md:py-16">
            <div className="container mx-auto">

              {/* NEW: Hero Slider at the Top */}
              {comingSoon && childCategories.length === 0 && <ComingSoonCard category={selectedCategoryTitle} onReturn={() => handleCategoryChange(getBackDestination())} />}
              {!comingSoon && <HeroProductSlider categoryId={selectedCategory} categoryTitle={selectedCategoryTitle} config={config} ready={catalogReady} checking={!readinessUnavailable && (isLoading || readiness === undefined)} handleCategoryChange={handleCategoryChange} onSelect={handleSelectProduct} />}

              <div id="sub-cats-start" className="h-px w-full bg-earth/10 mb-16"></div>

              {/* Subcategory Swimlanes */}
              {childCategories.map((cat, idx) => (
                <SubcategoryWithPreviews key={cat.id} category={cat} index={idx} comingSoon={comingSoon} config={config} ready={catalogReady} checking={!readinessUnavailable && (isLoading || readiness === undefined)} handleCategoryChange={handleCategoryChange} onSelect={handleSelectProduct} />
              ))}
            </div>
          </section>
        </>
      )}

      {/* --- LEVEL 3: PRODUCT VIEW - Full Product Grid --- */}
      {viewLevel === 'PRODUCT' && (
        <>
          {/* Filter & Toolbar */}
          <div className="sticky top-[73px] lg:top-[96px] 2xl:top-[73px] z-30 bg-gradient-to-r from-[#1a130a]/95 via-[#2d1f12]/95 to-[#1a130a]/95 backdrop-blur-3xl border-b border-white/10 px-4 md:px-8 py-4 transition-all duration-300 shadow-xl">
            <div className="absolute top-0 left-0 right-0 h-[1px] bg-gradient-to-r from-transparent via-white/20 to-transparent"></div>
            <div className="container mx-auto flex flex-col md:flex-row justify-between items-center gap-4 relative z-10">
              <div className="flex min-w-0 md:flex-1 items-center gap-3 overflow-x-auto no-scrollbar w-full md:w-auto pb-2 md:pb-0">
                <button
                  onClick={() => handleCategoryChange(getBackDestination())}
                  className="whitespace-nowrap text-[10px] uppercase tracking-widest text-muted-cream hover:text-cream flex items-center gap-1 group transition-colors"
                >
                  <div className="bg-white/5 border border-white/10 p-1.5 rounded-full group-hover:bg-white/10 transition-colors">
                    <ArrowLeft className="w-3 h-3 group-hover:-translate-x-0.5 transition-transform" />
                  </div>
                  Back
                </button>
                <div className="h-6 w-px bg-white/10 mx-2 hidden md:block"></div>
                {categories.map(cat => (
                  <button
                    key={cat}
                    aria-pressed={selectedCategoryTitle === cat}
                    onClick={() => cat === 'All' && collection === 'furniture'
                      ? navigateToStoreHash('#collection/furniture?view=products')
                      : handleCategoryChange(cat)}
                    className={`whitespace-nowrap text-[10px] uppercase tracking-widest transition-all duration-300 px-3 py-1.5 rounded-full ${selectedCategoryTitle === cat ? 'bg-white/10 text-cream border border-white/20 shadow-inner' : 'text-muted-cream hover:text-cream hover:bg-white/5 border border-transparent'}`}
                  >
                    {cat}
                  </button>
                ))}
              </div>

              {(categoryOptions.canLoadMore || categoryOptions.loading) && <button type="button" disabled={categoryOptions.loading} onClick={categoryOptions.loadMore} className="text-xs text-muted-cream whitespace-nowrap">{categoryOptions.loading ? 'Loading categories…' : 'Load more category options'}</button>}
              {!comingSoon && <div className="flex items-center gap-2 ml-auto md:ml-0 bg-white/5 border border-white/10 px-3 py-1.5 rounded-full backdrop-blur-md">
                <span className="text-[10px] uppercase tracking-widest text-muted-cream">Sort By:</span>
                <select
                  aria-label="Sort products" value={sortOption}
                  onChange={(e) => setSortOption(e.target.value as 'newest' | 'price-asc' | 'price-desc')}
                  className="bg-transparent text-[10px] uppercase tracking-widest text-cream cursor-pointer appearance-none ml-1 font-medium"
                >
                  <option value="newest" className="bg-stone-900 text-cream">Newest</option>
                  <option value="price-asc" className="bg-stone-900 text-cream">Price: Low to High</option>
                  <option value="price-desc" className="bg-stone-900 text-cream">Price: High to Low</option>
                </select>
              </div>}
            </div>
          </div>

          <section className="px-4 md:px-8 py-12 md:py-16 min-h-[60vh]">
            <div className="container mx-auto">
              {comingSoon ? (
                <ComingSoonCard category={selectedCategory === 'All' ? config.title : selectedCategoryTitle} onReturn={() => handleCategoryChange(getBackDestination())} />
              ) : storefrontIsLoading ? (
                <ProductLoadingGrid />
              ) : catalogUnavailable ? <CatalogUnavailable /> : filteredProducts.length === 0 && !grid.complete ? (
                <p role="status" className="py-8 text-center">No matching products in the loaded page. Load more to continue.</p>
              ) : filteredProducts.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-24 animate-fade-in-up md:min-h-[60vh]">
                  <div className="relative w-full max-w-3xl mx-auto rounded-[2rem] shadow-[0_30px_80px_-20px_rgba(0,0,0,0.3)] translate-y-0 hover:-translate-y-2 transition-transform duration-700">
                    {/* Atmospheric Background Image */}
                    <img
                      {...responsiveImage('/images/brand/hero-living.png', '(min-width: 768px) 768px, 100vw')}
                      alt=""
                      loading="lazy"
                      className="absolute inset-0 h-full w-full rounded-[2rem] object-cover opacity-90"
                    />
                    <div className="absolute inset-0 bg-earth/40 rounded-[2rem]" />

                    {/* Glassmorphic Floating Module */}
                    <div className="relative z-10 w-full p-12 md:p-24 flex flex-col items-center justify-center text-center backdrop-blur-2xl bg-earth/15 border border-white/10 rounded-[2rem]">
                      {/* Subtle light effect inside the card */}
                      <div className="absolute top-0 left-0 w-full h-[1px] bg-gradient-to-r from-transparent via-white/30 to-transparent" />
                      <div aria-hidden="true" className="absolute inset-0 overflow-hidden rounded-[2rem] pointer-events-none"><div className="absolute top-0 right-0 w-64 h-64 bg-white/5 rounded-full blur-3xl opacity-50 -z-10 translate-x-1/3 -translate-y-1/3" /></div>

                      <h2 className="font-serif text-4xl md:text-6xl text-white mb-6 tracking-tight">Coming Soon</h2>
                      <p className="text-sm md:text-xs text-white/60 uppercase tracking-[0.2em] mb-12 max-w-md mx-auto font-light leading-relaxed">
                        Join the inner circle. Receive 24-hour early access to {selectedCategoryTitle} drops before they open to the public.
                      </p>

                      <CollectionSignup key={selectedCategory} category={selectedCategory} />

                      <button onClick={() => handleCategoryChange(getBackDestination())} className="mt-16 text-[9px] uppercase tracking-[0.2em] text-white/50 border-b border-white/30 pb-1 hover:text-white hover:border-white transition-colors z-20 relative">
                        Return to Collections
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-x-6 gap-y-10">
                  {filteredProducts.map((product, idx) => (
                    <FadeIn key={product.id} delay={Math.min(idx, 5) * 50}>
                      <ShoppableCard
                        product={product}
                        category={product.category}
                        portrait={collection !== 'furniture' && collection !== 'decor'}
                        sizes="(min-width: 1024px) 25vw, (min-width: 768px) 50vw, 100vw"
                        headingLevel="h2"
                        onOpen={() => handleSelectProduct(product)}
                      />
                    </FadeIn>
                  ))}
                </div>
              )}
              {catalogReady && <div className="mt-8 text-center">
                <p role="status" className="text-sm text-muted-earth">{filteredProducts.length} products loaded{grid.complete ? ' · All matching products shown' : ''}</p>
                {grid.additionalLoadingFailed && <div role="status" className="mt-4 text-earth"><p>More products could not be loaded. You can keep browsing the products above.</p><button type="button" className="min-h-11 underline" onClick={() => window.location.reload()}>Reload products</button></div>}
                {(grid.canLoadMore || grid.loadingMore) && <button type="button" disabled={grid.loadingMore} onClick={grid.loadMore} className="mt-4 border border-earth/20 rounded-full px-6 py-3">{grid.loadingMore ? 'Loading products…' : 'Load more products'}</button>}
              </div>}
            </div>
          </section>
        </>
      )}

      {/* Product Modal */}
      <LazyProductPreview productId={selectedProductId} initialVariantId={initialVariantId} collectionTitle={config.title} onClose={() => handleSelectProduct(null)} />
    </main>
  );
};
