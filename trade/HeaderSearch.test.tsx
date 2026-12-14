import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HeaderSearch } from './HeaderSearch';

afterEach(cleanup);

describe('HeaderSearch', () => {
  it('syncs the input with external query changes and clears both input and query on clear', () => {
    const onSubmit = vi.fn();
    const onClear = vi.fn();
    const view = render(
      <HeaderSearch query="" onSubmit={onSubmit} onClear={onClear} onImageSearch={() => {}} />
    );

    const input = screen.getByRole('textbox', { name: 'Search pieces, materials, spaces' });
    expect(input).toHaveValue('');
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();

    // External update (e.g. Discover or Trend)
    view.rerender(
      <HeaderSearch query="cognac leather" onSubmit={onSubmit} onClear={onClear} onImageSearch={() => {}} />
    );
    expect(input).toHaveValue('cognac leather');

    // Clear button resets input and calls onClear
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(input).toHaveValue('');
    expect(onClear).toHaveBeenCalledOnce();
  });

  it('shows a loading state and disables the photo button while photo search is running', () => {
    render(
      <HeaderSearch
        query=""
        imageSearching
        onSubmit={() => {}}
        onClear={() => {}}
        onImageSearch={() => {}}
      />
    );

    const button = screen.getByRole('button', { name: 'Matching photo tones…' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('Matching photo tones…');
  });
});
