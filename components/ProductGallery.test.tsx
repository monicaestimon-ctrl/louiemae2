import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProductGallery } from './ProductGallery';
import type { ProductImageMedia } from '../types';

const RAW_IMAGES = [
  'https://storage.example.test/raw-1.jpg',
  'https://storage.example.test/raw-2.jpg',
  'https://storage.example.test/raw-3.jpg',
];

function thumbImages(container: HTMLElement) {
  return [...container.querySelectorAll('ul[aria-label="Product images"] img')];
}

describe('ProductGallery thumbnail deferral and reveal', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('defers non-active raw thumbnails until idle while rendering active and rendition-backed thumbnails immediately', () => {
    const media: ProductImageMedia[] = [
      {
        url: RAW_IMAGES[1],
        altText: '',
        variantIds: [],
        renditions: [{ width: 320, url: 'https://storage.example.test/raw-2-320.webp' }],
      },
    ];
    const { container } = render(
      <ProductGallery images={RAW_IMAGES} alt="Ashcroft Sofa" media={media} sizes="100vw" />
    );

    // Active thumbnail (index 0) and rendition-backed thumbnail (index 1) render immediately;
    // raw thumbnail (index 2) is deferred as a numbered placeholder.
    expect(thumbImages(container)).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Show image 3 of 3' }).textContent).toBe('3');

    // Idle fallback reveals the remaining raw thumbnail.
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(thumbImages(container)).toHaveLength(3);
  });

  it('reveals deferred raw thumbnails on Next and Previous arrow navigation', () => {
    const { container } = render(
      <ProductGallery images={RAW_IMAGES} alt="Ashcroft Sofa" sizes="100vw" />
    );
    expect(thumbImages(container)).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Next image' }));
    expect(thumbImages(container)).toHaveLength(3);

    cleanup();
    const prevView = render(
      <ProductGallery images={RAW_IMAGES} alt="Ashcroft Sofa" sizes="100vw" />
    );
    expect(thumbImages(prevView.container)).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Previous image' }));
    expect(thumbImages(prevView.container)).toHaveLength(3);
  });

  it('reveals deferred raw thumbnails on horizontal swipe', () => {
    const { container } = render(
      <ProductGallery images={RAW_IMAGES} alt="Ashcroft Sofa" sizes="100vw" />
    );
    expect(thumbImages(container)).toHaveLength(1);

    const frame = screen.getByRole('button', { name: 'Next image' }).parentElement!;
    fireEvent.pointerDown(frame, { clientX: 240, clientY: 100 });
    fireEvent.pointerUp(frame, { clientX: 120, clientY: 105 });

    expect(thumbImages(container)).toHaveLength(3);
  });

  it('reveals deferred raw thumbnails on thumbnail rail interaction', () => {
    const { container } = render(
      <ProductGallery images={RAW_IMAGES} alt="Ashcroft Sofa" sizes="100vw" />
    );
    expect(thumbImages(container)).toHaveLength(1);

    fireEvent.focus(screen.getByRole('button', { name: 'Show image 2 of 3' }));
    expect(thumbImages(container)).toHaveLength(3);
  });
});
