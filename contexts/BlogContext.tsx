import { serializeSourceProperties } from '../lib/sourceProperties';

import React, { createContext, useContext, ReactNode, useEffect, useRef } from 'react';
import { useMutation, useConvexAuth } from 'convex/react';
import { useAuthActions } from '@convex-dev/auth/react';
import { api } from '../convex/_generated/api';
import { Id } from '../convex/_generated/dataModel';
import { BlogPost, SiteContent, CustomPage, Product, NavLink, CollectionConfig } from '../types';
import { BLOG_POSTS as INITIAL_POSTS, INITIAL_SITE_CONTENT, PRODUCTS as INITIAL_PRODUCTS } from '../constants';
import {
  AdminCatalogDemandContext,
  CustomPagesDemandContext,
  EditorialDemandContext,
  StorefrontCatalogDemandContext,
  useCatalogDemand,
  useCustomPagesDemand,
  useEditorialDemand,
} from './AdminCatalogDemand';
export { useCustomPagesDemand, useEditorialDemand };
import { usePublicEditorialPosts, type EditorialStatus } from './usePublicEditorialPosts';
import { usePublicSiteContent, type PublicContentStatus } from './usePublicSiteContent';
import { useSiteAccount, type AccountStatus } from './useSiteAccount';
import { useRecoverableQuery } from './useRecoverableQuery';

interface SiteContextType {
  posts: BlogPost[];
  editorialStatus: EditorialStatus;
  retryEditorial: () => void;
  catalogStatus: 'idle' | 'loading' | 'ready' | 'unavailable';
  siteContentStatus: PublicContentStatus;
  customPagesStatus: PublicContentStatus;
  products: Product[];
  siteContent: SiteContent;
  isLoading: boolean;  // True while Convex data is loading
  isCatalogLoading: boolean;
  isAuthenticated: boolean;
  isAuthLoading: boolean;  // True while auth state is loading
  accountStatus: AccountStatus;
  signIn: (email: string, password: string, flow: 'signIn' | 'signUp') => Promise<void>;
  logout: () => void;
  // Blog Actions
  addPost: (post: Omit<BlogPost, 'id' | 'date'>) => void;
  updatePost: (id: string, post: Partial<BlogPost>) => void;
  deletePost: (id: string) => void;
  getPost: (id: string) => BlogPost | undefined;
  // Product Actions
  addProduct: (product: Omit<Product, 'id'>) => Promise<string | null>;
  addProducts: (products: Omit<Product, 'id'>[]) => Promise<string[]>;
  updateProduct: (id: string, product: Partial<Product>) => Promise<void>;
  deleteProduct: (id: string) => Promise<void>;
  // Site Content Actions
  updateSiteContent: (section: keyof SiteContent, data: Partial<SiteContent[keyof SiteContent]>) => Promise<void>;
  // Custom Page Actions
  addCustomPage: (page: CustomPage) => Promise<void>;
  updateCustomPage: (id: string, page: Partial<CustomPage>) => Promise<void>;
  deleteCustomPage: (id: string) => Promise<void>;
  getCustomPage: (slug: string) => CustomPage | undefined;
  // Navigation & Collection Actions
  updateNavigation: (navLinks: NavLink[]) => Promise<void>;
  addCollection: (collection: CollectionConfig) => Promise<void>;
  updateCollection: (id: string, collection: Partial<CollectionConfig>) => Promise<void>;
  deleteCollection: (id: string) => Promise<void>;
}

const SiteContext = createContext<SiteContextType | undefined>(undefined);

/** Supply public fallback presentation without treating unavailable configuration as writable data. */
export const SiteProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  // --- Auth State (using Convex Auth) ---
  const { isAuthenticated, isLoading: isAuthLoading } = useConvexAuth();
  const { signIn: authSignIn, signOut: authSignOut } = useAuthActions();
  const { requested: adminCatalogRequested, register: registerAdminCatalog } = useCatalogDemand();
  const { requested: storefrontCatalogRequested, register: registerStorefrontCatalog } = useCatalogDemand();
  const { requested: editorialRequested, register: registerEditorial } = useCatalogDemand();
  const { requested: customPagesRequested, register: registerCustomPages } = useCatalogDemand();
  const account = useSiteAccount(isAuthenticated, isAuthLoading);
  const adminSession = account.session;
  const siteOwner = isAuthenticated && adminSession?.owner === true;
  const needsAdminCatalog = siteOwner && adminCatalogRequested;
  const needsAdminEditorial = siteOwner && editorialRequested;

  // --- Convex Queries ---
  const adminEditorial = useRecoverableQuery(api.blogPosts.listAdmin, needsAdminEditorial ? {} : 'skip');
  const adminPosts = adminEditorial.data;
  const publicEditorial = usePublicEditorialPosts(!siteOwner && editorialRequested);
  const convexPosts = siteOwner ? adminPosts : publicEditorial.posts;
  const editorialStatus: EditorialStatus = siteOwner
    ? !editorialRequested
      ? 'empty'
      : adminEditorial.status === 'unavailable'
        ? 'unavailable'
        : adminPosts === undefined
          ? 'loading'
          : adminPosts.length
            ? 'ready'
            : 'empty'
    : publicEditorial.status;
  const adminCatalog = useRecoverableQuery(api.products.list, needsAdminCatalog ? {} : 'skip');
  const storefrontCatalog = useRecoverableQuery(api.products.listForStorefront, !needsAdminCatalog && storefrontCatalogRequested ? {} : 'skip');
  const adminProducts = adminCatalog.data;
  const storefrontProducts = storefrontCatalog.data;
  const convexProducts = needsAdminCatalog ? adminProducts : storefrontProducts;
  const publicContent = usePublicSiteContent(customPagesRequested);
  const convexSiteContent = publicContent.siteContent;
  const convexCustomPages = publicContent.customPages;

  // --- Convex Mutations ---
  const createPost = useMutation(api.blogPosts.create);
  const updatePostMutation = useMutation(api.blogPosts.update);
  const removePost = useMutation(api.blogPosts.remove);

  const createProduct = useMutation(api.products.create);
  const createProductBatch = useMutation(api.products.createBatch);
  const updateProductMutation = useMutation(api.products.update);
  const removeProduct = useMutation(api.products.remove);

  const updateSiteContentMutation = useMutation(api.siteContent.update);
  const seedSiteContent = useMutation(api.siteContent.seed);

  const createCustomPage = useMutation(api.customPages.create);
  const updateCustomPageMutation = useMutation(api.customPages.update);
  const removeCustomPage = useMutation(api.customPages.remove);
  const siteContentSeedStarted = useRef(false);
  const productSeedStarted = useRef(false);
  const postSeedStarted = useRef(false);

  // --- Seed initial data if Convex is empty ---
  useEffect(() => {
    if (siteOwner && convexSiteContent === null && !siteContentSeedStarted.current) {
      siteContentSeedStarted.current = true;
      void seedSiteContent({
        navLinks: INITIAL_SITE_CONTENT.navLinks,
        collections: INITIAL_SITE_CONTENT.collections,
        home: INITIAL_SITE_CONTENT.home,
        story: INITIAL_SITE_CONTENT.story,
      }).catch(error => console.error('Site content seeding failed:', error));
    }
  }, [siteOwner, convexSiteContent, seedSiteContent]);

  useEffect(() => {
    if (siteOwner && adminProducts?.length === 0 && !productSeedStarted.current) {
      productSeedStarted.current = true;
      void Promise.all(INITIAL_PRODUCTS.map(product => {
        const { id, ...productData } = product;
        return createProduct(productData);
      })).catch(error => console.error('Product seeding failed:', error));
    }
  }, [siteOwner, adminProducts, createProduct]);

  useEffect(() => {
    if (siteOwner && adminPosts?.length === 0 && !postSeedStarted.current) {
      postSeedStarted.current = true;
      void Promise.all(INITIAL_POSTS.map(post => {
        const { id, date, ...postData } = post;
        return createPost(postData);
      })).catch(error => console.error('Blog post seeding failed:', error));
    }
  }, [siteOwner, adminPosts, createPost]);

  // --- Transform Convex data to match existing types ---
  const posts: BlogPost[] = (convexPosts ?? []).map(p => ({
    ...p,
    id: p._id,
  }));

  const products: Product[] = (convexProducts ?? []).map((p): Product => ({
    ...p,
    id: p._id,
  }));

  const customPages: CustomPage[] = (convexCustomPages ?? []).map(p => ({
    ...p,
    id: p._id,
  }));

  // Deep merge utility for siteContent construction
  const deepMergeContent = (target: any, source: any): any => {
    if (!source) return target;
    const output = { ...target };
    for (const key of Object.keys(source)) {
      if (source[key] === undefined || source[key] === null) continue;
      if (
        typeof source[key] === 'object' &&
        !Array.isArray(source[key]) &&
        target[key] &&
        typeof target[key] === 'object' &&
        !Array.isArray(target[key])
      ) {
        output[key] = deepMergeContent(target[key], source[key]);
      } else {
        output[key] = source[key];
      }
    }
    return output;
  };

  const siteContent: SiteContent = convexSiteContent
    ? {
      navLinks: convexSiteContent.navLinks ?? INITIAL_SITE_CONTENT.navLinks,
      collections: convexSiteContent.collections ?? INITIAL_SITE_CONTENT.collections,
      // Deep merge home and story to preserve nested defaults while applying Convex updates
      // But prioritize Convex hero image directly to avoid showing stale fallback
      home: {
        ...deepMergeContent(INITIAL_SITE_CONTENT.home, convexSiteContent.home),
        hero: {
          ...deepMergeContent(INITIAL_SITE_CONTENT.home.hero, convexSiteContent.home?.hero),
          // Use Convex image directly if available, otherwise use default
          image: convexSiteContent.home?.hero?.image || INITIAL_SITE_CONTENT.home.hero.image,
        }
      },
      story: deepMergeContent(INITIAL_SITE_CONTENT.story, convexSiteContent.story),
      customPages,
    }
    : { ...INITIAL_SITE_CONTENT, customPages };

  // Track loading state - undefined means still loading from Convex
  const isLoading = publicContent.siteContentStatus === 'loading';

  // --- Auth ---
  const signIn = async (email: string, password: string, flow: 'signIn' | 'signUp') => {
    const formData = new FormData();
    formData.append('email', email);
    formData.append('password', password);
    formData.append('flow', flow);
    await authSignIn('password', formData);
  };

  const logout = () => {
    void authSignOut();
  };

  // --- Blog Actions ---
  const addPost = (newPostData: Omit<BlogPost, 'id' | 'date'>) => {
    createPost(newPostData);
  };

  const updatePost = (id: string, updatedData: Partial<BlogPost>) => {
    const { id: _, date, _id, _creationTime, ...updates } = updatedData as any;
    updatePostMutation({ id: id as Id<"blogPosts">, ...updates });
  };

  const deletePost = (id: string) => {
    removePost({ id: id as Id<"blogPosts"> });
  };

  const getPost = (id: string) => {
    return posts.find(post => post.id === id);
  };

  // --- Product Actions ---
  const addProduct = async (newProductData: Omit<Product, 'id'>): Promise<string | null> => {
    const productId = await createProduct({ ...newProductData, sourceProperties: serializeSourceProperties(newProductData.sourceProperties) } as any);
    return productId as string;
  };

  const addProducts = async (newProducts: Omit<Product, 'id'>[]): Promise<string[]> => {
    const productIds = await createProductBatch({ products: newProducts.map(product => ({ ...product, sourceProperties: serializeSourceProperties(product.sourceProperties) })) } as any);
    return productIds as string[];
  };

  const updateProduct = async (id: string, updatedData: Partial<Product>): Promise<void> => {
    const allowedFields = [
      'name',
      'audience',
      'canonicalProductType',
      'price',
      'description',
      'images',
      'category',
      'collection',
      'isNew',
      'inStock',
      'publishedAt',
      'storefrontStatus',
      'launchBatchId',
      'launchAddedAt',
      'launchedAt',
      'variants',
      'sourceUrl',
      'cjSourcingStatus',
      'cjVariantId',
      'cjSku',
      'cjProductId',
      'cjInventoryStatus',
      'cjInventoryTotal',
      'cjInventoryLastCheckedAt',
      'cjInventoryError',
      'cjInventoryByVariant',
      'sourcePriceCny',
      'estimatedCjCost',
      'estimatedShipping',
      'confirmedCjCost',
      'estimatedCjProductCost',
      'estimatedCjShippingCost',
      'estimatedCjServiceFee',
      'estimatedLandedCost',
      'confirmedCjProductCost',
      'confirmedCjShippingCost',
      'confirmedCjServiceFee',
      'confirmedCjTaxesFee',
      'confirmedCjClearanceFee',
      'confirmedCjRemoteFee',
      'confirmedCjLogisticsName',
      'confirmedLandedCost',
      'suggestedRetailPrice',
      'adminPriceLocked',
      'pricingSource',
      'pricingUpdatedAt',
      'pricingWarnings',
      'pricingStage',
      'sourceSnapshotId', 'sourceScopeStatus', 'sourceEvidenceOverrides', 'sourceProperties',
      'rawSourceDescription',
      'rawHtmlDescription',
      'descriptionImages',
      'subcategory',
      'subcategoryIds',
      'primarySubcategoryId',
      'pendingNameClaimId',
      'nameOwnerKey',
      'smartDescription',
      'descriptionSource',
      'descriptionFingerprint',
    ];
    const updates = Object.fromEntries(
      allowedFields
        .filter((field) => Object.prototype.hasOwnProperty.call(updatedData, field))
        .map((field) => [field, (updatedData as any)[field]])
        .filter(([, value]) => value !== undefined)
    );
    if (updates.sourceProperties !== undefined) updates.sourceProperties = serializeSourceProperties(updatedData.sourceProperties);
    await updateProductMutation({
      id: id as Id<"products">,
      expectedRevision: updatedData.productRevision,
      ...updates,
    } as any);
  };

  const deleteProduct = async (id: string): Promise<void> => {
    await removeProduct({ id: id as Id<"products"> });
  };

  // --- Deep merge utility for nested objects ---
  const deepMerge = (target: any, source: any): any => {
    const output = { ...target };
    for (const key of Object.keys(source)) {
      if (
        source[key] &&
        typeof source[key] === 'object' &&
        !Array.isArray(source[key]) &&
        target[key] &&
        typeof target[key] === 'object' &&
        !Array.isArray(target[key])
      ) {
        output[key] = deepMerge(target[key], source[key]);
      } else {
        output[key] = source[key];
      }
    }
    return output;
  };

  // --- Site Content Actions ---
  /** Reject writes derived from fallback or unresolved settings. */
  const requireCurrentSettings = () => {
    if (publicContent.siteContentStatus !== 'ready' || !convexSiteContent) {
      throw new Error('Site settings are unavailable. Reload verified settings before saving changes.');
    }
  };
  /** Require a completed custom-page read before editing the page collection. */
  const requireCurrentPages = () => {
    if (publicContent.customPagesStatus !== 'ready') {
      throw new Error('Custom pages are unavailable. Reload verified pages before saving changes.');
    }
  };
  /** Merge a section only against verified settings and return the mutation outcome. */
  const updateSiteContentAction = async (section: keyof SiteContent, data: Partial<SiteContent[keyof SiteContent]>) => {
    if (section === 'customPages') return; // Handled separately
    requireCurrentSettings();

    const currentValue = siteContent[section];
    // Use deep merge to properly handle nested objects like home.hero, home.categoryImages, etc.
    const updatedValue = deepMerge(currentValue, data);

    await updateSiteContentMutation({ [section]: updatedValue } as any);
  };

  // --- Custom Page Actions ---
  const addCustomPage = async (page: CustomPage) => {
    requireCurrentPages();
    const { id, ...pageData } = page;
    await createCustomPage(pageData);
  };

  const updateCustomPageAction = async (id: string, pageData: Partial<CustomPage>) => {
    requireCurrentPages();
    const { id: _, ...updates } = pageData as any;
    await updateCustomPageMutation({ id: id as Id<"customPages">, ...updates });
  };

  const deleteCustomPageAction = async (id: string) => {
    requireCurrentPages();
    await removeCustomPage({ id: id as Id<"customPages"> });
  };

  const getCustomPage = (slug: string) => {
    return customPages.find(p => p.slug === slug);
  };

  // --- Navigation & Collection Actions ---
  const updateNavigation = async (navLinks: NavLink[]) => {
    requireCurrentSettings();
    await updateSiteContentMutation({ navLinks });
  };

  const addCollection = async (collection: CollectionConfig): Promise<void> => {
    requireCurrentSettings();
    const newCollections = [...siteContent.collections, collection];
    await updateSiteContentMutation({ collections: newCollections });
  };

  const updateCollection = async (id: string, collectionData: Partial<CollectionConfig>): Promise<void> => {
    requireCurrentSettings();
    const updatedCollections = siteContent.collections.map(c =>
      c.id === id ? { ...c, ...collectionData } : c
    );
    await updateSiteContentMutation({ collections: updatedCollections });
  };

  const deleteCollection = async (id: string): Promise<void> => {
    requireCurrentSettings();
    const filteredCollections = siteContent.collections.filter(c => c.id !== id);
    await updateSiteContentMutation({ collections: filteredCollections });
  };

  return (
    <SiteContext.Provider value={{
      posts,
      editorialStatus,
      siteContentStatus: publicContent.siteContentStatus,
      customPagesStatus: publicContent.customPagesStatus,
      products,
      catalogStatus: needsAdminCatalog ? adminCatalog.status : storefrontCatalog.status,
      retryEditorial: siteOwner ? adminEditorial.retry : () => window.location.reload(),
      siteContent,
      isLoading,
      isCatalogLoading: convexProducts === undefined,
      isAuthenticated,
      accountStatus: account.status,
      isAuthLoading,
      signIn,
      logout,
      addPost,
      updatePost,
      deletePost,
      getPost,
      addProduct,
      addProducts,
      updateProduct,
      deleteProduct,
      updateSiteContent: updateSiteContentAction,
      addCustomPage,
      updateCustomPage: updateCustomPageAction,
      deleteCustomPage: deleteCustomPageAction,
      getCustomPage,
      updateNavigation,
      addCollection,
      updateCollection,
      deleteCollection
    }}>
      <AdminCatalogDemandContext.Provider value={registerAdminCatalog}>
        <StorefrontCatalogDemandContext.Provider value={registerStorefrontCatalog}>
          <EditorialDemandContext.Provider value={registerEditorial}>
            <CustomPagesDemandContext.Provider value={registerCustomPages}>
              {children}
            </CustomPagesDemandContext.Provider>
          </EditorialDemandContext.Provider>
        </StorefrontCatalogDemandContext.Provider>
      </AdminCatalogDemandContext.Provider>
    </SiteContext.Provider>
  );
};

export const useSite = () => {
  const context = useContext(SiteContext);
  if (context === undefined) {
    throw new Error('useSite must be used within a SiteProvider');
  }
  return context;
};

export const useBlog = useSite;
