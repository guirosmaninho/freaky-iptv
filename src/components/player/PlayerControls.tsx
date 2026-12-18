import type { CSSProperties, ReactNode, Ref } from 'react';
import { useI18n } from '../../hooks/useI18n';
import { formatPercent } from '../../services/localeFormat';
import { LIVE_REWIND_SECONDS } from '../../services/liveTimeshift';
import { PlayerPopover } from '../PlayerPopover';

export type PlayerControlsVariant = 'compact' | 'immersive' | 'mini';

interface PlayerControlsProps {
  variant: PlayerControlsVariant;
  isSplitView: boolean;
  isFullscreen: boolean;
  isFullscreenTransitioning: boolean;
  showRewind: boolean;
  canRewind: boolean;
  showPlayAction: boolean;
  canControlPlayback: boolean;
  isRecording: boolean;
  volume: number;
  rewindButtonRef: Ref<HTMLButtonElement>;
  playPauseButtonRef: Ref<HTMLButtonElement>;
  moreButtonRef: Ref<HTMLButtonElement>;
  moreMenu: ReactNode;
  onPrevChannel: () => void;
  onNextChannel: () => void;
  onStop: () => void;
  onPlay: () => void;
  onPause: () => void;
  onRewind: () => void;
  onVolumeChange: (volume: number) => void;
  onMuteToggle: () => void;
  onPipToggle: () => void;
  onFullscreenToggle: () => void;
  onCollapse: () => void;
  onExpand: () => void;
  onExitMini: () => void;
}

const icon = (size: number, children: ReactNode, filled = false) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false"
    fill={filled ? 'currentColor' : 'none'} stroke={filled ? undefined : 'currentColor'} strokeWidth={filled ? undefined : 2.5}>
    {children}
  </svg>
);

// Presentational: every action and state comes from VideoPlayer. Icon-only
// buttons carry an aria-label; the title is the visible tooltip.
export function PlayerControls(props: PlayerControlsProps) {
  const { t, locale } = useI18n();
  const {
    variant, isSplitView, isFullscreen, isFullscreenTransitioning, showRewind, canRewind, showPlayAction,
    canControlPlayback, isRecording, volume, rewindButtonRef, playPauseButtonRef, moreButtonRef, moreMenu
  } = props;
  const muted = volume === 0;
  const playPauseLabel = t(showPlayAction ? 'Play' : 'Pause');
  const rewindLabel = t('Rewind {seconds} seconds', { seconds: LIVE_REWIND_SECONDS });
  const muteLabel = t(muted ? 'Unmute' : 'Mute');
  const fullscreenLabel = t(isFullscreen ? 'Exit fullscreen' : 'Fullscreen');
  const isImmersive = variant !== 'compact';

  const playPause = (
    <button
      ref={playPauseButtonRef}
      type="button"
      className={variant === 'mini' ? 'player-circle-button player-primary-action' : 'player-circle-button'}
      aria-label={playPauseLabel}
      title={playPauseLabel}
      disabled={!canControlPlayback}
      onClick={showPlayAction ? props.onPlay : props.onPause}
    >
      {icon(variant === 'mini' ? 20 : 16, showPlayAction ? <path d="M8 5v14l11-7z" /> : <path d="M7 5h4v14H7zm6 0h4v14h-4z" />, true)}
    </button>
  );

  const muteButton = (
    <button type="button" onClick={props.onMuteToggle} className="player-ghost-button" aria-label={muteLabel} title={muteLabel}>
      {muted
        ? icon(15, <><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" /><line x1="23" y1="9" x2="17" y2="15" /><line x1="17" y1="9" x2="23" y2="15" /></>)
        : icon(15, <><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" /><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07" /></>)}
    </button>
  );

  if (variant === 'mini') {
    const exitLabel = t('Exit mini player');
    return (
      <>
        <div className="hud-transport">{playPause}</div>
        <div className="hud-utilities">
          <div className="player-volume">{muteButton}</div>
          <button type="button" className="player-ghost-button player-mini-exit" aria-label={exitLabel} title={exitLabel}
            onClick={props.onExitMini}>
            {icon(15, <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M14 10l-4 4m0-4v4h4" /></>)}
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="hud-transport">
        <button type="button" onClick={props.onPrevChannel} className="player-circle-button"
          aria-label={t('Previous channel')} title={t('Previous channel')}>
          {icon(15, <><polygon points="19 20 9 12 19 4 19 20" /><line x1="5" y1="19" x2="5" y2="5" /></>)}
        </button>

        {showRewind && (
          <button
            ref={rewindButtonRef}
            type="button"
            className="player-circle-button live-timeshift-rewind"
            aria-label={rewindLabel}
            title={rewindLabel}
            disabled={!canRewind}
            onClick={props.onRewind}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
              <path d="M4 9.5a8.5 8.5 0 1 1 1.2 8" />
              <path d="M4 4.5v5h5" />
              <path d="M8.5 11.4 9.8 10.5V16" strokeWidth="1.8" />
              <rect x="12.3" y="10.5" width="3.5" height="5.5" rx="1.75" strokeWidth="1.8" />
            </svg>
          </button>
        )}

        <button type="button" onClick={props.onStop} className="player-circle-button player-stop-button"
          aria-label={t('Stop playback')} title={t('Stop playback')}>
          {icon(16, <rect x="4" y="4" width="16" height="16" rx="2" />, true)}
        </button>

        {playPause}

        <button type="button" onClick={props.onNextChannel} className="player-circle-button"
          aria-label={t('Next channel')} title={t('Next channel')}>
          {icon(15, <><polygon points="5 4 15 12 5 20 5 4" /><line x1="19" y1="5" x2="19" y2="19" /></>)}
        </button>
      </div>

      <div className="hud-utilities">
        <div className="player-volume">
          {muteButton}
          <div className="hud-volume-slider">
            <input
              type="range"
              min="0"
              max="100"
              value={volume}
              aria-label={t('Playback volume')}
              aria-valuetext={formatPercent(volume, locale)}
              onChange={event => props.onVolumeChange(parseInt(event.target.value, 10))}
              className="player-range player-range--wide"
              style={{ '--range-fill': `${volume}%` } as CSSProperties}
            />
          </div>
        </div>

        <PlayerPopover label={t('More options')} buttonRef={moreButtonRef} align="right"
          buttonClass="player-ghost-button hud-more" button={
            <>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
                <circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" />
              </svg>
              {isRecording && <span className="player-record-dot" aria-hidden="true" />}
            </>
          }>
          {moreMenu}
        </PlayerPopover>

        <button type="button" onClick={props.onPipToggle} className="player-ghost-button" disabled={isSplitView}
          aria-label={t('Picture-in-picture')} title={t('Picture-in-picture')}>
          {icon(15, <><rect x="2" y="4" width="20" height="16" rx="2" ry="2" /><rect x="13" y="11" width="7" height="7" rx="1" /></>)}
        </button>

        <button type="button" onClick={props.onFullscreenToggle} className="player-ghost-button"
          aria-label={fullscreenLabel} title={fullscreenLabel}
          disabled={isFullscreenTransitioning} aria-busy={isFullscreenTransitioning}>
          {isFullscreen
            ? icon(15, <path d="M4 14h6v6M20 10h-6V4M14 10l7-7M10 14l-7 7" />)
            : icon(15, <path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3" />)}
        </button>

        {!isSplitView && (
          <button
            type="button"
            onClick={isImmersive ? props.onCollapse : props.onExpand}
            className="player-ghost-button"
            aria-label={t(isImmersive ? 'Collapse player' : 'Expand player')}
            title={t(isImmersive ? 'Collapse player' : 'Expand player')}
            disabled={isFullscreenTransitioning}
          >
            {icon(15, <polyline points={isImmersive ? '6 9 12 15 18 9' : '18 15 12 9 6 15'} />)}
          </button>
        )}
      </div>
    </>
  );
}
