import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getFunctionName, type FunctionReference } from 'convex/server';
import { Modal } from '../Modal';
import { SearchModal } from '../SearchModal';
const state = vi.hoisted(() => ({
  readiness: undefined as unknown,
  result: undefined as unknown,
}));
vi.mock('convex/react', () => ({
  useQueries: (queries: Record<string, { query: FunctionReference<'query'> }>) => {
    const query = queries.result?.query;
    if (!query) return {};
    return {
      result: getFunctionName(query) === 'publicSearch:status' ? state.readiness : state.result,
    };
  },
}));
beforeEach(() => {
  state.readiness = undefined;
  state.result = undefined;
  vi.useFakeTimers();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('keeps the shell and search text through failure and recovers without showing false empty results', () => {
  const close = vi.fn();
  const tree = () => <><header>Shopping navigation</header><Modal open label="Search" onClose={close}><SearchModal isOpen onClose={close} onProductClick={vi.fn()} /></Modal></>;
  const view = render(tree());
  const input = screen.getByRole('textbox', { name: 'Search products' });
  fireEvent.change(input, { target: { value: 'chair' } });
  state.result = new Error('private backend error');
  act(() => vi.advanceTimersByTime(250));
  expect(screen.getByRole('status')).toHaveTextContent('Search is temporarily unavailable');
  expect(screen.getByText('Shopping navigation')).toBeTruthy();
  expect(input).toHaveValue('chair');
  expect(screen.queryByText(/No products found/)).toBeNull();
  expect(screen.queryByText('private backend error')).toBeNull();
  state.result = []; view.rerender(tree());
  expect(screen.getByText(/No products found/)).toBeTruthy();
  fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
  expect(close).toHaveBeenCalledOnce();
});

it('gives each changed search its own timeout and allows a manual retry', () => {
  render(<SearchModal isOpen onClose={vi.fn()} onProductClick={vi.fn()} />);
  const input = screen.getByRole('textbox', { name: 'Search products' });
  fireEvent.change(input, { target: { value: 'chair' } });
  act(() => vi.advanceTimersByTime(250));
  act(() => vi.advanceTimersByTime(9_000));
  fireEvent.change(input, { target: { value: 'sofa' } });
  act(() => vi.advanceTimersByTime(250));
  act(() => vi.advanceTimersByTime(1_000));
  expect(screen.getByText('Searching...')).toBeTruthy();
  act(() => vi.advanceTimersByTime(9_000));
  expect(screen.getByRole('status')).toHaveTextContent('Search is temporarily unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(input).toHaveValue('sofa');
  expect(screen.getByText('Searching...')).toBeTruthy();
});

it('disables In Stock Only in fallback mode with a short note, renders real toStorefrontProduct results, formats cents, and restores quick browse when cleared', () => {
  state.result = [
    {
      _id: 'available',
      _creationTime: 1,
      name: 'Linen Chair',
      price: 149.5,
      description: 'Linen chair',
      images: [],
      category: 'Chairs',
      collection: 'furniture',
      isNew: false,
      inStock: true,
    },
    {
      _id: 'unavailable',
      _creationTime: 2,
      name: 'Oak Chair',
      price: 200,
      description: 'Oak chair',
      images: [],
      category: 'Chairs',
      collection: 'furniture',
      isNew: false,
      inStock: false,
    },
  ];
  const view = render(<SearchModal isOpen onClose={vi.fn()} onProductClick={vi.fn()} />);
  expect(screen.getByRole('link', { name: 'New Arrivals' })).toHaveAttribute('href', '/#new-arrivals');
  // While readiness is loading, keep checkbox disabled without showing the fallback note.
  const loadingStockFilter = screen.getByRole('checkbox', { name: 'In Stock Only' });
  expect(loadingStockFilter).toBeDisabled();
  expect(loadingStockFilter).not.toHaveAttribute('aria-describedby');
  expect(screen.queryByText(/Stock filter available shortly/)).toBeNull();

  // Once readiness loads as not ready, show the note outside the label so it is announced once.
  state.readiness = { ready: false };
  view.rerender(<SearchModal isOpen onClose={vi.fn()} onProductClick={vi.fn()} />);
  const stockFilter = screen.getByRole('checkbox', { name: 'In Stock Only' });
  expect(stockFilter).toBeDisabled();
  expect(stockFilter).toHaveAccessibleDescription(/Stock filter available shortly/);

  const input = screen.getByRole('textbox', { name: 'Search products' });
  fireEvent.change(input, { target: { value: 'chair' } });
  act(() => vi.advanceTimersByTime(250));
  expect(screen.getByRole('link', { name: /Linen Chair.*149\.50/ })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: /Oak Chair/ })).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('2 results found');
  fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
  expect(input).toHaveFocus();
  expect(input).toHaveValue('');
  expect(screen.getByRole('link', { name: 'Furniture' })).toBeInTheDocument();

  // When unified search is ready, In Stock Only becomes enabled.
  state.readiness = { ready: true };
  view.rerender(<SearchModal isOpen onClose={vi.fn()} onProductClick={vi.fn()} />);
  expect(screen.getByRole('checkbox', { name: /In Stock Only/ })).toBeEnabled();
});
