import { formatPrice } from '../lib/formatPrice';

/** Display catalog-provided amounts without inferring a purchasing discount. */
export function formatHolmPrice(value: number, decimals = false): string {
  return Number.isFinite(value) ? formatPrice(value, 'USD', decimals) : 'Review unavailable items';
}
