import { useCallback, useEffect, useRef } from 'react';
import { useI18n } from '../hooks/useI18n';
import { isAtLiveEdge } from '../services/liveTimeshift';
import type { LiveTimeline } from '../services/liveTimeshift';

interface LiveTimeshiftControlsProps {
  open: boolean;
  enabled: boolean;
  timeline: LiveTimeline | null;
  available: boolean;
  onSeek: (position: number) => void;
  onGoLive: () => void;
  onScrubStart?: () => void;
  onCollapseFocus?: () => void;
}

function formatLag(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const remaining = String(seconds % 60).padStart(2, '0');
  return `${minutes}:${remaining}`;
}

export function LiveTimeshiftControls({
  open,
  enabled,
  timeline,
  available,
  onSeek,
  onGoLive,
  onScrubStart,
  onCollapseFocus
}: LiveTimeshiftControlsProps) {
  const { t } = useI18n();
  const trayRef = useRef<HTMLDivElement>(null);
  const isPointerScrubbingRef = useRef(false);
  const scrubReportedRef = useRef(false);
  const scrubTargetRef = useRef<{ timeline: LiveTimeline; position: number } | null>(null);
  const pointerCleanupRef = useRef<(() => void) | null>(null);
  const triggerGoLiveRef = useRef<() => void>(() => {});

  const clearPointerScrub = useCallback(() => {
    pointerCleanupRef.current?.();
    pointerCleanupRef.current = null;
    isPointerScrubbingRef.current = false;
    scrubTargetRef.current = null;
  }, []);

  const triggerGoLive = useCallback(() => {
    clearPointerScrub();
    const active = document.activeElement;
    if (active instanceof HTMLElement && trayRef.current?.contains(active)) {
      if (active.matches(':focus-visible')) {
        onCollapseFocus?.();
      } else {
        active.blur();
      }
    }
    onGoLive();
  }, [clearPointerScrub, onCollapseFocus, onGoLive]);

  useEffect(() => {
    triggerGoLiveRef.current = triggerGoLive;
  }, [triggerGoLive]);

  useEffect(() => {
    if (open) return;
    clearPointerScrub();
    const active = document.activeElement;
    if (active instanceof HTMLElement && trayRef.current?.contains(active)) {
      if (active.matches(':focus-visible')) {
        onCollapseFocus?.();
      } else {
        active.blur();
      }
    }
  }, [clearPointerScrub, onCollapseFocus, open]);

  useEffect(() => clearPointerScrub, [clearPointerScrub]);

  const isOpen = open && timeline !== null;
  const canSeek = enabled && available && isOpen;

  const handlePointerDown = () => {
    clearPointerScrub();
    isPointerScrubbingRef.current = true;
    scrubReportedRef.current = false;
    const finishPointerScrub = () => {
      const target = scrubTargetRef.current;
      clearPointerScrub();
      if (target && isAtLiveEdge(target.timeline, target.position)) {
        triggerGoLiveRef.current();
      }
    };
    window.addEventListener('pointerup', finishPointerScrub);
    window.addEventListener('pointercancel', finishPointerScrub);
    pointerCleanupRef.current = () => {
      window.removeEventListener('pointerup', finishPointerScrub);
      window.removeEventListener('pointercancel', finishPointerScrub);
    };
  };

  const handleRangeChange = (nextPosition: number) => {
    if (!timeline || !Number.isFinite(nextPosition)) return;
    if (isPointerScrubbingRef.current) {
      if (!scrubReportedRef.current) {
        scrubReportedRef.current = true;
        onScrubStart?.();
      }
      scrubTargetRef.current = { timeline, position: nextPosition };
      onSeek(nextPosition);
      return;
    }
    if (isAtLiveEdge(timeline, nextPosition)) {
      triggerGoLive();
      return;
    }
    onScrubStart?.();
    onSeek(nextPosition);
  };

  if (!timeline) {
    return (
      <div ref={trayRef} className="live-timeshift-tray" aria-hidden="true" inert>
        <div className="live-timeshift-tray-clip" />
      </div>
    );
  }

  const lag = Math.max(0, Math.round(timeline.end - timeline.position));
  const offsetText = lag === 0 ? t('Live playback') : t('{time} behind live', { time: formatLag(lag) });
  const span = Math.max(0.001, timeline.end - timeline.start);
  const rangeFill = Math.max(0, Math.min(100, (100 * (timeline.position - timeline.start)) / span));

  return (
    <div
      ref={trayRef}
      className={`live-timeshift-tray ${isOpen ? 'live-timeshift-tray--open' : ''}`}
      aria-hidden={!isOpen}
      inert={!isOpen}
    >
      <div className="live-timeshift-tray-clip">
        <div className="live-timeshift-controls" role="group" aria-label={t('Live playback controls')}>
          <input
            type="range"
            className="player-range live-timeshift-range"
            min={timeline.start}
            max={timeline.end}
            step="any"
            value={timeline.position}
            aria-label={t('Live playback position')}
            aria-valuetext={offsetText}
            disabled={!canSeek}
            onPointerDown={handlePointerDown}
            onChange={event => handleRangeChange(event.currentTarget.valueAsNumber)}
            style={{ '--range-fill': `${rangeFill}%` } as React.CSSProperties}
          />
          <span className="live-timeshift-lag" aria-hidden="true">{lag > 0 ? `−${formatLag(lag)}` : ''}</span>
          <button
            type="button"
            className="live-timeshift-button live-timeshift-go-live"
            disabled={!canSeek}
            onClick={triggerGoLive}
          >
            <span className="live-timeshift-live-dot" aria-hidden="true" />
            {t('Go live')}
          </button>
        </div>
      </div>
    </div>
  );
}
