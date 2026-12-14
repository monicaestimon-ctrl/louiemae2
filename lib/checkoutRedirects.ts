// Deployment configuration only: never derive payment redirects from request input.
export function checkoutRedirects(configuredOrigin?: string) {
  const value = configuredOrigin ?? 'https://www.louiemae.com';
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) {
    throw new Error('CHECKOUT_SITE_URL must be an HTTPS origin');
  }
  return {
    success_url: `${url.origin}/#checkout/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${url.origin}/#checkout/cancel`,
  };
}
