import baseConfig, { ADMIN_TAILWIND_CONTENT } from './tailwind.config.js';

/** @type {import('tailwindcss').Config} */
// Tailwind utilities used exclusively by lazy-loaded AdminPage modules.
// Scoped under .lm-admin-root so lazy-loaded base utilities never override responsive
// storefront variants (e.g. .hidden vs .lg:flex) after navigating back from /#admin.
export default {
  ...baseConfig,
  important: '.lm-admin-root',
  corePlugins: { preflight: false },
  content: ADMIN_TAILWIND_CONTENT,
};
