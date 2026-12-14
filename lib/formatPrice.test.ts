import { expect, it } from 'vitest';
import { formatPrice } from './formatPrice';

it('formats whole dollars, cents, and normalizes negative zero', () => {
  expect(formatPrice(1250)).toBe('$1,250');
  expect(formatPrice(49.5)).toBe('$49.50');
  expect(formatPrice(10, 'USD', true)).toBe('$10.00');
  expect(formatPrice(-0)).toBe('$0');
  expect(formatPrice(-0.004)).toBe('$0');
  expect(formatPrice(-0, 'USD', true)).toBe('$0.00');
});
