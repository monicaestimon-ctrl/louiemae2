const formatters = new Map<string, Intl.NumberFormat>();
const formatter = (currency: string, whole: boolean) => {
  const key = `${currency}:${whole}`;
  let found = formatters.get(key);
  if (!found) {
    found = new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      ...(whole ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {}),
    });
    formatters.set(key, found);
  }
  return found;
};

/**
 * One storefront money format: whole dollars drop `.00` ($1,250), cents always show two
 * decimals ($49.50). Amounts are rounded to cents first so float noise never shows.
 */
export function formatPrice(amount: number, currency = 'USD', fixedCents = false) {
  const cents = Math.round(amount * 100) || 0;
  return formatter(currency, !fixedCents && cents % 100 === 0).format(cents / 100);
}
