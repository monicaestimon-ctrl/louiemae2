/**
 * Single source of truth for admin-only modules whose Tailwind utilities are bundled lazily
 * with AdminPage (components/admin/admin-tailwind.css via tailwind.admin.config.js).
 * Excluded from index.html's storefront CSS and scoped under .lm-admin-root in the lazy sheet.
 */
export const ADMIN_TAILWIND_CONTENT = [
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
  './components/ProductStudio.tsx',
  './components/ProductNameAvailability.tsx',
  './components/ProductSubcategorySelector.tsx',
  './components/RichTextEditor.tsx',
  './components/SourcingPageControls.tsx',
  './components/TrendsiManualAdmin.tsx',
  './components/VariantImagePicker.tsx',
  './components/import/**/*.{ts,tsx}',
  './components/admin/**/*.{ts,tsx}',
];

/** @type {import('tailwindcss').Config} */
// Build-time Tailwind for the storefront (index.html → index.tsx). Replaces the
// runtime Play CDN, which blocked first paint and compiled styles on the phone.
export default {
  content: [
    './index.html',
    './index.tsx',
    './App.tsx',
    './constants.ts',
    './components/**/*.{ts,tsx}',
    './contexts/**/*.{ts,tsx}',
    ...ADMIN_TAILWIND_CONTENT.map((pattern) => `!${pattern}`),
  ],
  theme: {
    extend: {
      colors: {
        cream: '#F9F7F2',
        'cream-dark': '#F0EBE5',
        earth: '#4A3B32',
        bronze: '#83634B',
        sand: '#D6CFC7',
      },
      fontFamily: {
        serif: ['"Cormorant Garamond"', 'serif'],
        sans: ['"Montserrat"', 'sans-serif'],
      },
      animation: {
        'fade-in-up': 'fadeInUp 0.8s ease-out forwards',
        'hero-in': 'fadeInUp 1s cubic-bezier(0.22, 1, 0.36, 1) both',
        // Headline rises without fading so it paints (and counts as LCP) on the first frame.
        'hero-rise': 'rise 1.2s cubic-bezier(0.22, 1, 0.36, 1) both',
        'slide-in-right': 'slideInRight 0.5s ease-out forwards',
        float: 'float 6s ease-in-out infinite',
        blob: 'blob 7s infinite',
        'pulse-slow': 'pulse 4s cubic-bezier(0.4, 0, 0.6, 1) infinite',
      },
      keyframes: {
        fadeInUp: {
          '0%': { opacity: '0', transform: 'translateY(20px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        rise: {
          '0%': { transform: 'translateY(14px)' },
          '100%': { transform: 'translateY(0)' },
        },
        slideInRight: {
          '0%': { transform: 'translateX(100%)' },
          '100%': { transform: 'translateX(0)' },
        },
        float: {
          '0%, 100%': { transform: 'translateY(0)' },
          '50%': { transform: 'translateY(-20px)' },
        },
        blob: {
          '0%': { transform: 'translate(0px, 0px) scale(1)' },
          '33%': { transform: 'translate(30px, -50px) scale(1.1)' },
          '66%': { transform: 'translate(-20px, 20px) scale(0.9)' },
          '100%': { transform: 'translate(0px, 0px) scale(1)' },
        },
      },
    },
  },
  plugins: [],
};
