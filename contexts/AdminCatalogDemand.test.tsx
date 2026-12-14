import React, { StrictMode } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DemandContext, useAdminCatalog, useDemandRegistry, useEditorialDemand } from './AdminCatalogDemand';

afterEach(cleanup);

function Consumer({ enabled }: { enabled: boolean }) {
  useAdminCatalog(enabled);
  return null;
}

function Harness({ first = false, second = false, mounted = true }) {
  const { counts, register } = useDemandRegistry();
  return <DemandContext.Provider value={register}>
    <output>{counts.adminCatalog ? 'admin' : 'public'}</output>
    {mounted && <Consumer enabled={first} />}
    <Consumer enabled={second} />
  </DemandContext.Provider>;
}

describe('admin catalog subscription demand', () => {
  it('requests private catalog only while an active consumer needs it', () => {
    const view = render(<Harness />);
    expect(screen.getByRole('status')).toHaveTextContent('public');
    view.rerender(<Harness first />);
    expect(screen.getByRole('status')).toHaveTextContent('admin');
    view.rerender(<Harness first={false} />);
    expect(screen.getByRole('status')).toHaveTextContent('public');
  });

  it('keeps another consumer subscribed when one navigates away', () => {
    const view = render(<Harness first second />);
    view.rerender(<Harness mounted={false} second />);
    expect(screen.getByRole('status')).toHaveTextContent('admin');
    view.rerender(<Harness mounted={false} second={false} />);
    expect(screen.getByRole('status')).toHaveTextContent('public');
  });

  it('balances StrictMode setup and cleanup and restores demand on return', () => {
    const view = render(<StrictMode><Harness first /></StrictMode>);
    expect(screen.getByRole('status')).toHaveTextContent('admin');
    view.rerender(<StrictMode><Harness mounted={false} /></StrictMode>);
    expect(screen.getByRole('status')).toHaveTextContent('public');
    view.rerender(<StrictMode><Harness first /></StrictMode>);
    expect(screen.getByRole('status')).toHaveTextContent('admin');
  });
});

describe('landing-route demand seed', () => {
  const seen: string[] = [];
  function Seeded({ mounted }: { mounted: boolean }) {
    const { counts, register } = useDemandRegistry(() => 'editorial');
    seen.push(counts.editorial ? 'on' : 'off');
    return <DemandContext.Provider value={register}>{mounted && <Editorial />}</DemandContext.Provider>;
  }
  function Editorial() { useEditorialDemand(); return null; }

  it('requests the seeded channel on the first render and releases it with its last consumer', () => {
    const view = render(<StrictMode><Seeded mounted /></StrictMode>);
    expect(seen[0]).toBe('on');
    expect(seen).not.toContain('off');
    view.rerender(<StrictMode><Seeded mounted={false} /></StrictMode>);
    expect(seen.at(-1)).toBe('off');
  });

  it('clears an unclaimed negative seed when the route changes before the consumer mounts', () => {
    let activeSeed: 'editorial' | undefined = 'editorial';
    const seed = () => activeSeed;
    function UnmountedSeed() {
      const { counts } = useDemandRegistry(seed);
      return <output>{counts.editorial ? 'on' : 'off'}</output>;
    }
    render(<UnmountedSeed />);
    expect(screen.getByRole('status')).toHaveTextContent('on');

    // Navigating away before BlogPage mounts clears the negative seed on popstate.
    activeSeed = undefined;
    act(() => {
      window.dispatchEvent(new window.PopStateEvent('popstate'));
    });
    expect(screen.getByRole('status')).toHaveTextContent('off');
  });

  it('also clears an unclaimed negative seed on hashchange', () => {
    let activeSeed: 'customPages' | undefined = 'customPages';
    const seed = () => activeSeed;
    function UnmountedHashSeed() {
      const { counts } = useDemandRegistry(seed);
      return <output>{counts.customPages ? 'on' : 'off'}</output>;
    }
    render(<UnmountedHashSeed />);
    expect(screen.getByRole('status')).toHaveTextContent('on');

    activeSeed = undefined;
    act(() => {
      window.dispatchEvent(new window.HashChangeEvent('hashchange'));
    });
    expect(screen.getByRole('status')).toHaveTextContent('off');
  });
});
