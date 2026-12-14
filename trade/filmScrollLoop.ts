export interface FilmScrollLoopOptions {
  /** Hero section element observed for viewport intersection. */
  section: HTMLElement;
  /** Compute the current target timeline position (seconds) from layout/scroll. */
  getTarget: () => number;
  /** Apply the current smoothed position (seconds) to video and UI state. */
  onFrame: (current: number) => void;
  /**
   * Optional video element; re-syncs once when metadata arrives, a seek finishes, or playback
   * pauses (the iOS play()+pause() warm-up advances currentTime without a seek).
   */
  video?: {
    addEventListener: (type: string, listener: () => void) => void;
    removeEventListener: (type: string, listener: () => void) => void;
  } | null;
  /** Critically damped follow factor per frame (default 0.16). */
  damping?: number;
  /** Settling threshold in seconds (default 0.001). */
  epsilon?: number;
  /** Override reduced-motion detection (defaults to matchMedia). */
  prefersReducedMotion?: () => boolean;
}

/**
 * Demand-driven scroll scrubber for the desktop hero film.
 * Runs requestAnimationFrame ONLY while the hero intersects the viewport AND is still easing
 * toward the scroll target (|target - current| >= epsilon). Stops completely when settled or
 * off-screen, restarts on passive scroll/resize, and snaps directly under prefers-reduced-motion.
 */
export function startFilmScrollLoop(options: FilmScrollLoopOptions): () => void {
  const damping = options.damping ?? 0.16;
  const epsilon = options.epsilon ?? 0.001;
  const isReducedMotion = () =>
    options.prefersReducedMotion
      ? options.prefersReducedMotion()
      : Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

  let current = options.getTarget();
  let raf = 0;
  let disposed = false;
  let visible = true;

  const cancel = () => {
    if (raf) {
      window.cancelAnimationFrame(raf);
      raf = 0;
    }
  };

  const tick = () => {
    raf = 0;
    if (disposed || !visible) return;

    const target = options.getTarget();
    const diff = target - current;

    if (isReducedMotion() || Math.abs(diff) < epsilon) {
      current = target;
      options.onFrame(current);
      return;
    }

    current += diff * damping;
    if (Math.abs(target - current) < epsilon) {
      current = target;
      options.onFrame(current);
      return;
    }

    options.onFrame(current);
    raf = window.requestAnimationFrame(tick);
  };

  const kick = () => {
    if (disposed || !visible) return;
    if (!raf) raf = window.requestAnimationFrame(tick);
  };

  const syncVideo = () => {
    if (!disposed && visible) options.onFrame(current);
  };

  // Paint the initial resting state synchronously without starting an idle rAF loop.
  options.onFrame(current);

  const observer = new IntersectionObserver(
    (entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      visible = entry.isIntersecting;
      if (!visible) {
        cancel();
      } else {
        kick();
      }
    },
    { threshold: 0 }
  );
  observer.observe(options.section);

  window.addEventListener('scroll', kick, { passive: true });
  window.addEventListener('resize', kick, { passive: true });
  options.video?.addEventListener('loadedmetadata', syncVideo);
  options.video?.addEventListener('seeked', syncVideo);
  options.video?.addEventListener('pause', syncVideo);

  return () => {
    disposed = true;
    cancel();
    observer.disconnect();
    window.removeEventListener('scroll', kick);
    window.removeEventListener('resize', kick);
    options.video?.removeEventListener('loadedmetadata', syncVideo);
    options.video?.removeEventListener('seeked', syncVideo);
    options.video?.removeEventListener('pause', syncVideo);
  };
}
