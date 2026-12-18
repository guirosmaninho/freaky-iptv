import { useEffect, useId, useState, type ReactNode } from 'react';
import { useI18n } from '../../hooks/useI18n';
import { SLEEP_TIMER_MINUTES, sleepTimerMinutesLeft, type SleepTimerChoice } from '../../services/playbackSleepTimer';
import type { PlaybackTracks } from '../../services/playbackTracks';
import type { RecordingState } from '../../types';
import { PLAYER_VIDEO_FITS, type PlayerVideoFit } from './playerTypes';
import { RecordingStatus } from './RecordingStatus';

const FIT_LABELS: Record<PlayerVideoFit, string> = { contain: 'Fit', cover: 'Fill', fill: 'Stretch' };

interface PlayerMoreMenuProps {
  archive: boolean;
  recordingState: RecordingState;
  isRecording: boolean;
  finalizingRecording: boolean;
  showStats: boolean;
  canSplitView: boolean;
  isMini: boolean;
  tracks: PlaybackTracks;
  videoFit: PlayerVideoFit;
  sleepTimer: { choice: SleepTimerChoice; deadline: number } | null;
  hasProgrammeEnd: boolean;
  onCaptureFrame: () => void;
  onToggleRecording: () => void;
  onToggleStats: () => void;
  onOpenSplitView: () => void;
  onToggleMini: () => void;
  onSelectAudioTrack: (id: number) => void;
  onSelectSubtitleTrack: (id: number) => void;
  onVideoFitChange: (fit: PlayerVideoFit) => void;
  onSleepTimerChange: (choice: SleepTimerChoice | null) => void;
}

function SleepTimerLeft({ deadline }: { deadline: number }) {
  const { t } = useI18n();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  return <>{t('{minutes} min left', { minutes: sleepTimerMinutesLeft(deadline, now) })}</>;
}

// A choice list that opens below its own button inside the More options panel.
function MenuSection({ label, value, children }: { label: string; value: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <>
      <button type="button" className="player-menu-action player-menu-disclosure" aria-expanded={open}
        aria-controls={panelId} data-keep-open="" onClick={() => setOpen(current => !current)}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" focusable="false">
          <path d={open ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'} />
        </svg>
        <span>{label}</span>
        <span className="player-menu-value">{value}</span>
      </button>
      <div id={panelId} role="menu" aria-label={label} className="player-menu-choices" hidden={!open}>
        {children}
      </div>
    </>
  );
}

function Choice({ checked, onSelect, children }: { checked: boolean; onSelect: () => void; children: ReactNode }) {
  return (
    <button type="button" className="player-menu-action" role="menuitemradio" aria-checked={checked} onClick={onSelect}>
      {children}
      {checked && <span aria-hidden="true">✓</span>}
    </button>
  );
}

export function PlayerMoreMenu(props: PlayerMoreMenuProps) {
  const { t } = useI18n();
  const { archive, recordingState, isRecording, finalizingRecording, showStats, canSplitView, isMini, tracks, videoFit, sleepTimer } = props;
  const recordingAction = finalizingRecording ? 'Finalising' : recordingState.status === 'recording' ? 'Stop recording' : 'Start recording';
  const audioTrack = tracks.audio.find(track => track.id === tracks.audioId);
  const subtitleTrack = tracks.subtitles.find(track => track.id === tracks.subtitleId);
  const sleepChoices: { choice: SleepTimerChoice; label: string }[] = [
    ...SLEEP_TIMER_MINUTES.map(minutes => ({ choice: minutes, label: t('{minutes} minutes', { minutes }) })),
    ...(props.hasProgrammeEnd || sleepTimer?.choice === 'programme-end' ? [{ choice: 'programme-end' as const, label: t('End of programme') }] : [])
  ];

  return (
    <>
      <button type="button" onClick={props.onCaptureFrame} className="player-menu-action" title={t('Take screenshot')}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true" focusable="false">
          <path d="M5 7h3l2-2h4l2 2h3a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z" />
          <circle cx="12" cy="13" r="3.5" />
        </svg>
        {t('Take screenshot')}
      </button>
      {!archive && (
        <button
          type="button"
          onClick={props.onToggleRecording}
          className="player-menu-action"
          disabled={finalizingRecording}
          aria-busy={finalizingRecording}
          title={t(recordingAction === 'Start recording' ? 'Record source as MKV' : recordingAction)}
        >
          <span className="player-record-dot" aria-hidden="true" />
          {t(recordingAction)}
        </button>
      )}
      {isRecording && <RecordingStatus state={recordingState} />}
      <button type="button" className="player-menu-action" aria-pressed={showStats} onClick={props.onToggleStats}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true" focusable="false">
          <path d="M6 20v-6m6 6V4m6 16V10" />
        </svg>
        {t('Playback statistics')}
      </button>
      {canSplitView && (
        <button type="button" className="player-menu-action" onClick={props.onOpenSplitView}>
          <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" fill="none" aria-hidden="true" focusable="false">
            <rect x="3" y="5" width="18" height="14" rx="2" /><path d="M12 5v14" />
          </svg>
          {t('Watch two channels')}
        </button>
      )}
      <button type="button" className="player-menu-action" aria-pressed={isMini} onClick={props.onToggleMini}>
        <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.9" fill="none" aria-hidden="true" focusable="false">
          <rect x="3" y="5" width="18" height="14" rx="2" /><rect x="12" y="12" width="7" height="5" rx="1" />
        </svg>
        {t('Mini player')}
      </button>

      {tracks.audio.length > 1 && (
        <MenuSection label={t('Audio track')} value={audioTrack?.label ?? ''}>
          {tracks.audio.map(track => (
            <Choice key={track.id} checked={track.id === tracks.audioId} onSelect={() => props.onSelectAudioTrack(track.id)}>
              {track.label}
            </Choice>
          ))}
        </MenuSection>
      )}
      {tracks.subtitles.length > 0 && (
        <MenuSection label={t('Subtitles')} value={subtitleTrack?.label ?? t('Off')}>
          <Choice checked={tracks.subtitleId < 0} onSelect={() => props.onSelectSubtitleTrack(-1)}>{t('Off')}</Choice>
          {tracks.subtitles.map(track => (
            <Choice key={track.id} checked={track.id === tracks.subtitleId} onSelect={() => props.onSelectSubtitleTrack(track.id)}>
              {track.label}
            </Choice>
          ))}
        </MenuSection>
      )}
      <MenuSection label={t('Picture size')} value={t(FIT_LABELS[videoFit])}>
        {PLAYER_VIDEO_FITS.map(fit => (
          <Choice key={fit} checked={fit === videoFit} onSelect={() => props.onVideoFitChange(fit)}>{t(FIT_LABELS[fit])}</Choice>
        ))}
      </MenuSection>
      <MenuSection label={t('Sleep timer')} value={sleepTimer ? <SleepTimerLeft deadline={sleepTimer.deadline} /> : t('Off')}>
        <Choice checked={!sleepTimer} onSelect={() => props.onSleepTimerChange(null)}>{t('Off')}</Choice>
        {sleepChoices.map(({ choice, label }) => (
          <Choice key={choice} checked={sleepTimer?.choice === choice} onSelect={() => props.onSleepTimerChange(choice)}>{label}</Choice>
        ))}
      </MenuSection>
    </>
  );
}
