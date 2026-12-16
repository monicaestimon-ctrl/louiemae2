import { responsiveImage, responsiveAvifSource } from './responsiveImage.js';
import { isComingSoonProduct } from './purchasePolicy.js';
import {
  PRODUCT_IMAGE_SIZES,
  breadcrumbStructuredData,
  canonicalProductUrl,
  productBreadcrumbs,
  publicProductImage,
  productStructuredData,
} from './productMetadata.js';
import { formatPrice } from './formatPrice.js';
import { PRODUCT_AVAILABLE_TO_ORDER, PRODUCT_UNAVAILABLE_TO_ORDER } from './customerCopy.js';
export { PRODUCT_IMAGE_SIZES };
import { serializeProductBootstrap } from './publicProductBootstrap.js';

export type PublicProductDocument = {
  _id: string;
  name: string;
  description: string;
  category: string;
  collection?: string;
  price: number;
  images: string[];
  inStock?: boolean;
  variants?: {
    id: string;
    name: string;
    image?: string;
    priceAdjustment?: number;
    inStock?: boolean;
  }[];
};
const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!
  );

/** Only public query fields enter the document; no private cost or account state. */
export function productDocument(
  template: string,
  product: PublicProductDocument,
  variantId?: string
) {
  const selected = variantId
    ? product.variants?.find((v) => v.id === variantId)
    : product.variants?.length === 1
      ? product.variants[0]
      : undefined;
  if (variantId && !selected) return null;
  const title = `${product.name} | Louie Mae`;
  const canonical = canonicalProductUrl(product._id);
  const description = product.description.slice(0, 160);
  const source = publicProductImage(selected?.image || product.images[0] || '');
  const image = responsiveImage(source, PRODUCT_IMAGE_SIZES);
  const avif = responsiveAvifSource(source, PRODUCT_IMAGE_SIZES);
  const price = product.price + (selected?.priceAdjustment ?? 0);
  if (!Number.isFinite(price) || price < 0) throw new Error('Invalid public product price');
  const money = formatPrice(price);
  const crumbs = productBreadcrumbs(product._id, product);
  const trail = crumbs
    .map((crumb, index) =>
      index < crumbs.length - 1
        ? `<li class="flex items-center gap-2"><a href="${escapeHtml(crumb.path)}" class="inline-flex min-h-11 items-center">${escapeHtml(crumb.name)}</a><span aria-hidden="true" class="text-earth/40">/</span></li>`
        : `<li class="min-w-0 max-w-full"><span aria-current="page" class="block truncate text-earth">${escapeHtml(crumb.name)}</span></li>`
    )
    .join('');
  const trailData = JSON.stringify(breadcrumbStructuredData(crumbs)).replace(/</g, '\\u003c');
  const comingSoon = isComingSoonProduct(product);
  const stock = product.inStock === true && selected?.inStock !== false && !comingSoon;
  const fallbackImage = source
    ? `<img src="${escapeHtml(image.src)}" ${image.srcSet ? `srcset="${escapeHtml(image.srcSet)}" sizes="${PRODUCT_IMAGE_SIZES}"` : ''} alt="${escapeHtml(product.name)}" fetchpriority="high" loading="eager" decoding="async" class="w-full aspect-square object-contain bg-white"/>`
    : '<img src="/images/product-unavailable.svg" alt="Product image unavailable" class="w-full aspect-square object-contain bg-white"/>';
  const img = avif
    ? `<picture style="display:contents"><source type="image/avif" media="(scripting: enabled)" srcset="${escapeHtml(avif.srcSet)}" sizes="${PRODUCT_IMAGE_SIZES}"/>${fallbackImage}</picture>`
    : fallbackImage;
  const content = `<main id="lm-product-document" data-product-id="${escapeHtml(product._id)}" data-variant-id="${escapeHtml(variantId ?? '')}" tabindex="-1" class="font-sans min-h-screen bg-cream text-earth px-5 pt-28 pb-28 md:px-10 md:pt-36 md:pb-20"><div class="max-w-7xl mx-auto"><nav aria-label="Breadcrumb"><ol class="flex flex-wrap items-center gap-x-2 text-[11px] uppercase tracking-[0.2em] text-muted-earth">${trail}</ol></nav><script type="application/ld+json">${trailData}</script><div class="mt-4 grid gap-10 md:grid-cols-12 md:gap-10 lg:gap-16"><div class="md:col-span-7">${img}</div><section class="min-w-0 md:col-span-5"><p class="text-[11px] uppercase tracking-[0.3em] text-bronze mb-4">${escapeHtml(product.category)}</p><h1 class="font-serif text-4xl leading-[1.05] tracking-tight md:text-5xl">${escapeHtml(product.name)}</h1><p class="mt-5 font-serif text-3xl">${money}</p>${selected ? `<p class="mt-4">${escapeHtml(selected.name)}</p>` : ''}<p class="whitespace-pre-line my-6 text-earth/85">${escapeHtml(product.description)}</p><p>${comingSoon ? 'Coming Soon' : stock ? PRODUCT_AVAILABLE_TO_ORDER : PRODUCT_UNAVAILABLE_TO_ORDER}</p>${comingSoon ? '' : '<p role="status" class="mt-4">Loading current options and delivery details…</p><noscript><p>Enable JavaScript to select options and purchase. You can also <a href="/#support/contact">contact us for assistance</a>.</p></noscript>'}</section></div></div></main>`;
  if (!template.includes('<!--product-document-->'))
    throw new Error('Product document template marker missing');
  let html = template
    // Product hero headings are upright; dropping the italic preload prevents it from
    // competing with the LCP product image on slow mobile connections.
    .replace(/<link\b[^>]*>/gi, (tag) =>
      /rel="preload"/.test(tag) &&
      /as="font"/.test(tag) &&
      /href="\/fonts\/cormorant-garamond-latin-400-italic\.woff2"/.test(tag)
        ? ''
        : tag
    )
    .replace(/<title>[\s\S]*?<\/title>/, () => `<title>${escapeHtml(title)}</title>`);
  html = html.replace(/<!--home-document-start-->[\s\S]*?<!--home-document-end-->/, '');
  if (source) {
    // This parser-time recovery works even when the storefront entry cannot load.
    // It is scoped to this initial document; client images keep their own retry policy.
    html = html.replace(
      '</head>',
      () =>
        `<script id="lm-product-image-recovery">document.addEventListener('error',function(event){var image=event.target;if(!(image instanceof HTMLImageElement)||!image.closest('#lm-product-document'))return;var source=image.parentElement&&image.parentElement.querySelector('source');if(source){source.remove();return;}if(image.getAttribute('src')==='/images/product-unavailable.svg')return;image.removeAttribute('srcset');image.removeAttribute('sizes');image.alt='Product image unavailable';image.src='/images/product-unavailable.svg';},true);</script></head>`
    );
    // Evaluate responsive candidates after the viewport metadata, including on mobile.
    // The adaptive picture selects the format in the parser. A separate AVIF preload
    // can fetch an unused resource when image decoding support is disabled.
    const preload = avif
      ? ''
      : `<link rel="preload" as="image" href="${escapeHtml(image.src)}" ${image.srcSet ? `imagesrcset="${escapeHtml(image.srcSet)}" imagesizes="${PRODUCT_IMAGE_SIZES}"` : ''} fetchpriority="high"/>`;
    html = html.replace('</head>', () => `${preload}</head>`);
  }
  const tags: Record<string, string> = {
    description,
    'og:title': title,
    'twitter:title': title,
    'og:description': description,
    'twitter:description': description,
    'og:url': canonical,
    'og:image': source,
    'twitter:image': source,
    'og:type': 'product',
  };
  for (const [name, value] of Object.entries(tags)) {
    const re = new RegExp(`<meta (?:name|property)="${name}"[^>]*>`, 'g');
    html = html.replace(
      re,
      () =>
        `<meta ${name.startsWith('og:') ? 'property' : 'name'}="${name}" content="${escapeHtml(value)}"/>`
    );
  }
  html = html.replace(/<meta property="og:image:(?:width|height)"[^>]*>/g, '');
  html = html.replace(/<link rel="canonical"[^>]*>/, `<link rel="canonical" href="${canonical}"/>`);
  const structured = JSON.stringify(productStructuredData(product._id, product, variantId)).replace(
    /</g,
    '\\u003c'
  );
  const bootstrap = serializeProductBootstrap(product);
  if (bootstrap)
    html = html.replace(
      '</head>',
      () =>
        `<script id="lm-product-bootstrap" data-product-id="${escapeHtml(product._id)}" type="application/json">${bootstrap}</script></head>`
    );
  html = html.replace(
    '</head>',
    () =>
      `<style>#lm-product-document{position:absolute;inset:0 0 auto;z-index:1}#lm-product-document~#root{visibility:hidden}</style><script id="lm-product-structured-data" type="application/ld+json">${structured}</script></head>`
  );
  return html.replace('<!--product-document-->', () => content);
}
