import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import CheckoutCancel from './CheckoutCancel';
const openCart = vi.fn();
vi.mock('../../contexts/CartContext', () => ({ useCart: () => ({ openCart }) }));
it('opens the saved cart from the cancelled checkout', () => {
  render(<CheckoutCancel />);
  fireEvent.click(screen.getByRole('button', { name: 'View Cart' }));
  expect(openCart).toHaveBeenCalledOnce();
});
