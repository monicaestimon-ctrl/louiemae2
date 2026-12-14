import baseConfig from './tailwind.config.js';

/** @type {import('tailwindcss').Config} */
// Tailwind utilities used exclusively by lazy-loaded AdminPage modules.
// Kept out of index.html's inlined storefront CSS so public SSR routes ship ~40% less CSS.
export default {
  ...baseConfig,
  corePlugins: { preflight: false },
  content: [
    './components/AdminPage.tsx',
    './components/AdminOrders.tsx',
    './components/AdminProductPicker.tsx',
    './components/CJControlRoom.tsx',
    './components/CJListingReview.tsx',
    './components/CJPricingReview.tsx',
    './components/CJProductSplit.tsx',
    './components/CJRiskCheck.tsx',
    './components/CJSettings.tsx',
    './components/CJVariantManager.tsx',
    './components/CJVariantQueue.tsx',
    './components/CommerceProjects.tsx',
    './components/CommerceStudio.tsx',
    './components/NewsletterStudio.tsx',
    './components/ProductHealthPanel.tsx',
    './components/ProductImageGallery.tsx',
    './components/ProductImport.tsx',
    './components/ProductNameAvailability.tsx',
    './components/ProductSubcategorySelector.tsx',
    './components/RichTextEditor.tsx',
    './components/SourcingPageControls.tsx',
    './components/TrendsiManualAdmin.tsx',
    './components/VariantImagePicker.tsx',
    './components/import/**/*.{ts,tsx}',
  ],
};
