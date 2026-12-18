import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

const FULLSCREEN_TRANSITION_TIMEOUT_MS = 4000;

interface NativeFullscreenOptions {
  hudShellRef: RefObject<HTMLElement | null>;
  /** Make the controls visible when the window enters fullscreen. */
  showControls: () => void;
  onEntered: () => void;
}

// The window, not the element, goes fullscreen. The renderer commits the change
// only when the host reports that the native transition has completed, so no
// competing layout pass runs mid-animation (macOS).
export function useNativeFullscreen({ hudShellRef, showControls, onEntered }: NativeFullscreenOptions) {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isTransitioning, setIsTransitioning] = useState(false);
  const isFullscreenRef = useRef(false);
  const transitioningRef = useRef(false);
  const transitionTimerRef = useRef<number | null>(null);
  const showControlsRef = useRef(showControls);
  const onEnteredRef = useRef(onEntered);

  useEffect(() => {
    showControlsRef.current = showControls;
    onEnteredRef.current = onEntered;
  }, [onEntered, showControls]);

  const clearTransitionTimer = () => {
    if (transitionTimerRef.current !== null) {
      window.clearTimeout(transitionTimerRef.current);
      transitionTimerRef.current = null;
    }
  };

  const requestFullscreen = useCallback(async (requested: boolean) => {
    if (transitioningRef.current) return;
    transitioningRef.current = true;
    setIsTransitioning(true);
    if (requested) showControlsRef.current();
    clearTransitionTimer();
    transitionTimerRef.current = window.setTimeout(() => {
      transitionTimerRef.current = null;
      transitioningRef.current = false;
      setIsTransitioning(false);
    }, FULLSCREEN_TRANSITION_TIMEOUT_MS);

    try {
      await window.electron.setWindowFullscreen(requested);
    } catch {
      clearTransitionTimer();
      transitioningRef.current = false;
      setIsTransitioning(false);
      console.error('Fullscreen toggle failed.');
    }
  }, []);

  const toggleFullscreen = useCallback(() => requestFullscreen(!isFullscreenRef.current), [requestFullscreen]);

  useEffect(() => {
    const settleFullscreenTransition = (active: boolean) => {
      clearTransitionTimer();
      const wasFullscreen = isFullscreenRef.current;
      transitioningRef.current = false;
      isFullscreenRef.current = active;
      if (active && !wasFullscreen) onEnteredRef.current();
      if (active) showControlsRef.current();
      setIsTransitioning(false);
      setIsFullscreen(active);
    };
    const removeListener = window.electron.onWindowFullscreenChange(settleFullscreenTransition);
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && isFullscreenRef.current && !hudShellRef.current?.querySelector(':popover-open')) {
        void window.electron.setWindowFullscreen(false);
      }
    };
    document.addEventListener('keydown', handleEscape);
    return () => {
      removeListener();
      document.removeEventListener('keydown', handleEscape);
      clearTransitionTimer();
    };
  }, [hudShellRef]);

  return { isFullscreen, isFullscreenRef, isTransitioning, requestFullscreen, toggleFullscreen };
}
