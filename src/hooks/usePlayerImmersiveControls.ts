import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

export const IMMERSIVE_CONTROLS_AUTO_HIDE_MS = 3500;

interface ImmersiveControlsOptions {
  isImmersive: boolean;
  /** Restart the auto-hide when this changes (entering fullscreen from the expanded player). */
  restartKey: unknown;
  hudShellRef: RefObject<HTMLElement | null>;
}

// Expanded, fullscreen and split players hide their controls after a pause in
// pointer and keyboard activity. An open popover or a hovered volume slider
// keeps them visible.
export function useImmersiveControls({ isImmersive, restartKey, hudShellRef }: ImmersiveControlsOptions) {
  const [visible, setVisible] = useState(true);
  const visibleRef = useRef(true);
  const hideTimerRef = useRef<number | null>(null);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const show = useCallback(() => {
    if (visibleRef.current) return;
    visibleRef.current = true;
    setVisible(true);
  }, []);

  const reveal = useCallback(() => {
    show();
    clearHideTimer();
    if (!isImmersive) return;
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      if (hudShellRef.current?.querySelector(':popover-open, .player-volume:hover')) return;
      visibleRef.current = false;
      setVisible(false);
    }, IMMERSIVE_CONTROLS_AUTO_HIDE_MS);
  }, [clearHideTimer, hudShellRef, isImmersive, show]);

  useEffect(() => {
    clearHideTimer();
    if (!isImmersive) return;
    // Restart auto-hide even when entering fullscreen from the already expanded player.
    const revealTimer = window.setTimeout(reveal, 0);
    return () => {
      window.clearTimeout(revealTimer);
      clearHideTimer();
    };
  }, [clearHideTimer, isImmersive, restartKey, reveal]);

  useEffect(() => {
    if (!isImmersive) return;
    window.addEventListener('keydown', reveal);
    return () => window.removeEventListener('keydown', reveal);
  }, [isImmersive, reveal]);

  return { visible: visible || !isImmersive, visibleRef, reveal, show };
}
