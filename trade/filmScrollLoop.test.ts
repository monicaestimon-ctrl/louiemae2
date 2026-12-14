import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startFilmScrollLoop } from './filmScrollLoop';

type IOCallback = (entries: Array<{ isIntersecting: boolean }>) => void;
type RafCallback = (time: number) => void;

describe('startFilmScrollLoop', () => {
  let frames: Map<number, RafCallback>;
  let nextFrameId: number;
  let ioCallback: IOCallback | null;
  let ioDisconnect: ReturnType<typeof vi.fn>;
  let rafSpy: ReturnType<typeof vi.fn>;
  let cafSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    frames = new Map();
    nextFrameId = 1;
    ioCallback = null;
    ioDisconnect = vi.fn();

    rafSpy = vi.fn((cb: RafCallback) => {
      const id = nextFrameId++;
      frames.set(id, cb);
      return id;
    });
    cafSpy = vi.fn((id: number) => {
      frames.delete(id);
    });

    vi.stubGlobal('requestAnimationFrame', rafSpy);
    vi.stubGlobal('cancelAnimationFrame', cafSpy);
    vi.stubGlobal(
      'IntersectionObserver',
      class MockIntersectionObserver {
        constructor(cb: IOCallback) {
          ioCallback = cb;
        }
        observe = vi.fn();
        disconnect = ioDisconnect;
      }
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function flushNextFrame() {
    const first = frames.entries().next();
    if (first.done) return false;
    const [id, cb] = first.value;
    frames.delete(id);
    cb(Date.now());
    return true;
  }

  it('does not start an idle rAF loop on mount when already at the target', () => {
    const section = document.createElement('section');
    const onFrame = vi.fn();
    const stop = startFilmScrollLoop({
      section,
      getTarget: () => 0,
      onFrame,
      prefersReducedMotion: () => false,
    });

    expect(onFrame).toHaveBeenCalledTimes(1);
    expect(onFrame).toHaveBeenCalledWith(0);
    expect(rafSpy).not.toHaveBeenCalled();
    expect(frames.size).toBe(0);
    stop();
  });

  it('eases toward a new scroll target and stops scheduling rAF once settled', () => {
    const section = document.createElement('section');
    let target = 0;
    const values: number[] = [];

    const stop = startFilmScrollLoop({
      section,
      getTarget: () => target,
      onFrame: (v) => values.push(v),
      prefersReducedMotion: () => false,
    });

    target = 5;
    window.dispatchEvent(new Event('scroll'));
    expect(frames.size).toBe(1);

    let ticks = 0;
    while (flushNextFrame() && ticks < 200) ticks++;

    expect(ticks).toBeGreaterThan(1);
    expect(ticks).toBeLessThan(100);
    expect(values[values.length - 1]).toBe(5);
    expect(frames.size).toBe(0);

    const callsAfterSettle = rafSpy.mock.calls.length;
    expect(flushNextFrame()).toBe(false);
    expect(rafSpy.mock.calls.length).toBe(callsAfterSettle);
    stop();
  });

  it('stops immediately when scrolled off-screen and ignores scroll events until visible again', () => {
    const section = document.createElement('section');
    let target = 0;
    const onFrame = vi.fn();

    const stop = startFilmScrollLoop({
      section,
      getTarget: () => target,
      onFrame,
      prefersReducedMotion: () => false,
    });

    target = 8;
    window.dispatchEvent(new Event('scroll'));
    expect(frames.size).toBe(1);

    // Hero leaves viewport
    ioCallback?.([{ isIntersecting: false }]);
    expect(cafSpy).toHaveBeenCalled();
    expect(frames.size).toBe(0);

    // Scrolling below the hero schedules 0 rAF callbacks
    const callsWhileHidden = rafSpy.mock.calls.length;
    target = 9;
    window.dispatchEvent(new Event('scroll'));
    window.dispatchEvent(new Event('scroll'));
    expect(rafSpy.mock.calls.length).toBe(callsWhileHidden);
    expect(frames.size).toBe(0);

    // Hero re-enters viewport -> resumes and settles
    ioCallback?.([{ isIntersecting: true }]);
    expect(frames.size).toBe(1);
    while (flushNextFrame()) {
      // settle
    }
    expect(onFrame).toHaveBeenLastCalledWith(9);
    expect(frames.size).toBe(0);

    stop();
    expect(ioDisconnect).toHaveBeenCalledOnce();
  });

  it('re-applies the resting frame when the video loads, seeks or pauses (iOS warm-up), without a rAF loop', () => {
    const section = document.createElement('section');
    const video = new window.EventTarget();
    const onFrame = vi.fn();
    const stop = startFilmScrollLoop({ section, getTarget: () => 3, onFrame, video, prefersReducedMotion: () => false });
    onFrame.mockClear();
    for (const type of ['loadedmetadata', 'seeked', 'pause']) video.dispatchEvent(new Event(type));
    expect(onFrame.mock.calls).toEqual([[3], [3], [3]]);
    expect(rafSpy).not.toHaveBeenCalled();
    stop();
    video.dispatchEvent(new Event('pause'));
    expect(onFrame).toHaveBeenCalledTimes(3);
  });

  it('honors prefers-reduced-motion by snapping directly to target without easing frames', () => {
    const section = document.createElement('section');
    let target = 0;
    const values: number[] = [];

    const stop = startFilmScrollLoop({
      section,
      getTarget: () => target,
      onFrame: (v) => values.push(v),
      prefersReducedMotion: () => true,
    });

    target = 7.5;
    window.dispatchEvent(new Event('scroll'));
    expect(frames.size).toBe(1);

    expect(flushNextFrame()).toBe(true);
    expect(values).toEqual([0, 7.5]);
    // Immediately stopped after the single coalesced frame
    expect(frames.size).toBe(0);
    expect(rafSpy).toHaveBeenCalledTimes(1);
    stop();
  });
});
