import { useI18n } from '../hooks/useI18n';
import { formatBytes, formatDateTime } from '../services/localeFormat';
import { useConfirm, usePrompt } from '../hooks/useConfirm';
import { plural } from '../services/plural';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { buildRecordingMediaMetadata, mediaSessionCoordinator } from '../services/mediaSession';
import { renderInitialsArtwork, resolveRecordingMediaArtwork } from '../services/mediaSessionArtwork';
import { recordingPosition, saveRecordingPosition, updateRecordingIdentity } from '../services/resume';
import type { RecordingEntry } from '../types';
import './recordings.css';

const withoutExtension = (name: string) => name.replace(/\.mkv$/i, '');

const RecordingThumbnail: React.FC<{ entry: RecordingEntry }> = ({ entry }) => {
  const { t } = useI18n();
  const previewRef = useRef<HTMLSpanElement>(null);
  const [dataUrl, setDataUrl] = useState('');
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle');

  useEffect(() => {
    let active = true;
    let observer: IntersectionObserver | null = null;
    const load = async () => {
      setStatus('loading');
      try {
        const result = await window.electron.getRecordingThumbnail(entry.id);
        if (!active) return;
        if (!result.ok || !result.dataUrl) {
          setStatus('failed');
          return;
        }
        setDataUrl(result.dataUrl);
        setStatus('ready');
      } catch {
        if (active) setStatus('failed');
      }
    };

    const target = previewRef.current;
    if (!target || typeof IntersectionObserver === 'undefined') {
      void load();
    } else {
      const root = target.closest('.recordings-library');
      observer = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return;
        observer?.disconnect();
        observer = null;
        void load();
      }, { root, rootMargin: '180px' });
      observer.observe(target);
    }

    return () => {
      active = false;
      observer?.disconnect();
    };
  }, [entry.id, entry.bytes, entry.modifiedAtUtc]);

  return (
    <span ref={previewRef} className={`recording-card-preview recording-card-preview--${status}`} aria-hidden="true">
      {dataUrl && status === 'ready' ? (
        <img src={dataUrl} alt="" loading="lazy" decoding="async" onError={() => setStatus('failed')} />
      ) : (
          <span className="recording-preview-fallback">{t(status === 'failed' ? 'No preview' : 'Preparing')}</span>
      )}
      <span className="recording-preview-shade" />
    </span>
  );
};

interface RecordingsTabProps {
  onBrowseChannels: () => void;
  resumeRecordingId?: string;
  onResumeHandled?: () => void;
}

export const RecordingsTab: React.FC<RecordingsTabProps> = ({ onBrowseChannels, resumeRecordingId, onResumeHandled }) => {
  const { t, locale } = useI18n();
  const confirm = useConfirm();
  const prompt = usePrompt();
  const [recordings, setRecordings] = useState<RecordingEntry[]>([]);
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(true);
  const [playing, setPlaying] = useState<RecordingEntry | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [playbackUrl, setPlaybackUrl] = useState('');
  const [usingCompatibilityPlayer, setUsingCompatibilityPlayer] = useState(false);
  const [compatibilityOffset, setCompatibilityOffset] = useState(0);
  const request = useRef(0);
  const [opening, setOpening] = useState(false);
  const recordingVideoRef = useRef<HTMLVideoElement>(null);
  const mediaSessionRequestRef = useRef(0);

  const clearRecordingMediaSession = useCallback(() => {
    mediaSessionRequestRef.current += 1;
    mediaSessionCoordinator.clear('recording');
  }, []);

  const closeRecording = useCallback(() => {
    request.current += 1;
    clearRecordingMediaSession();
    setExpandedId(null);
    setPlaying(null);
    setPlaybackUrl('');
    setUsingCompatibilityPlayer(false);
    setOpening(false);
    setMessage('');
  }, [clearRecordingMediaSession]);

  const publishRecordingMediaSession = useCallback((entry: RecordingEntry) => {
    const requestId = mediaSessionRequestRef.current + 1;
    mediaSessionRequestRef.current = requestId;
    const handlers = {
      play: () => {
        void recordingVideoRef.current?.play().catch(() => {});
      },
      pause: () => {
        recordingVideoRef.current?.pause();
      },
      stop: () => closeRecording()
    };

    const publish = (artwork: MediaImage) => {
      const video = recordingVideoRef.current;
      const playbackState: MediaSessionPlaybackState = video?.ended
        ? 'none'
        : video?.paused
          ? 'paused'
          : 'playing';
      mediaSessionCoordinator.publish('recording', {
        metadata: buildRecordingMediaMetadata({
          recordingName: entry.name,
          subtitle: t('Recordings'),
          artwork: artwork.src ? [artwork] : []
        }),
        playbackState,
        handlers
      });
    };

    const initialArtwork = renderInitialsArtwork(withoutExtension(entry.name));
    publish(initialArtwork);
    void resolveRecordingMediaArtwork(entry.id, withoutExtension(entry.name)).then(resolved => {
      if (mediaSessionRequestRef.current !== requestId) return;
      if (resolved.src && resolved.src !== initialArtwork.src) {
        publish(resolved);
      }
    });
  }, [closeRecording, t]);

  useEffect(() => () => {
    request.current += 1;
    clearRecordingMediaSession();
  }, [clearRecordingMediaSession]);

  const refresh = async () => {
    setLoading(true);
    try {
      setRecordings(await window.electron.listRecordings());
      setMessage('');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to scan recordings.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let active = true;
    void window.electron.listRecordings()
      .then(entries => { if (active) setRecordings(entries); })
      .catch(error => { if (active) setMessage(error instanceof Error ? error.message : 'Unable to scan recordings.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => window.electron.onRecordingStateChange(state => {
    if (state.status !== 'completed' && state.status !== 'failed') return;
    void window.electron.listRecordings().then(setRecordings).catch(() => {});
  }), []);

  const openRecording = useCallback(async (entry: RecordingEntry) => {
    if (expandedId === entry.id && playing?.id === entry.id) {
      closeRecording();
      return;
    }

    const token = ++request.current;
    clearRecordingMediaSession();
    setCompatibilityOffset(0);
    setExpandedId(entry.id);
    setPlaying(null);
    setPlaybackUrl('');
    setUsingCompatibilityPlayer(false);
    setOpening(true);
    setMessage('');
    const result = await window.electron.getRecordingPlaybackUrl(entry.id)
      .catch(() => ({ ok: false, error: 'Unable to open the recording.', url: undefined }));
    if (token !== request.current) return;
    setOpening(false);
    if (!result.ok || !result.url) {
      setExpandedId(null);
      setMessage(result.error || 'Unable to open the recording.');
      return;
    }
    setPlaying(entry);
    setPlaybackUrl(result.url);
    setUsingCompatibilityPlayer(false);
  }, [clearRecordingMediaSession, closeRecording, expandedId, playing]);

  useEffect(() => {
    if (!resumeRecordingId || loading) return;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      const entry = recordings.find(item => item.id === resumeRecordingId && item.status === 'ready');
      onResumeHandled?.();
      if (entry) void openRecording(entry);
      else setMessage('Unable to open the recording.');
    });
    return () => { active = false; };
  }, [loading, recordings, resumeRecordingId, onResumeHandled, openRecording]);

  useEffect(() => {
    if (playing) recordingVideoRef.current?.scrollIntoView({ block: 'nearest' });
  }, [playing]);

  const startCompatibilityPlayer = async () => {
    if (!playing || usingCompatibilityPlayer || opening) return;
    const token = ++request.current;
    const offset = recordingVideoRef.current?.currentTime || recordingPosition(playing);
    setOpening(true);
    setMessage('Preparing compatibility player…');
    const result = await window.electron.startRecordingPlayback(playing.id, offset)
      .catch(() => ({ ok: false, error: 'Unable to convert this recording for playback.', url: undefined }));
    if (token !== request.current) return;
    setOpening(false);
    if (!result.ok || !result.url) {
      setMessage(result.error || 'Unable to convert this recording for playback.');
      return;
    }
    setPlaybackUrl(result.url);
    setCompatibilityOffset(offset);
    setUsingCompatibilityPlayer(true);
    setMessage('');
  };

  const rename = async (entry: RecordingEntry) => {
    const current = withoutExtension(entry.name);
    const requested = await prompt({
      title: t('Rename recording'),
      label: t('Recording name'),
      initialValue: current,
      confirmLabel: t('Rename'),
      validate: value => value.trim() ? null : t('Enter a name.')
    });
    if (!requested?.trim() || requested.trim() === current) return;
    const result = await window.electron.renameRecording({ id: entry.id, name: requested.trim() });
    setMessage(result.ok ? 'Recording renamed.' : result.error || 'Unable to rename the recording.');
    if (result.ok) {
      if (playing?.id === entry.id) closeRecording();
      updateRecordingIdentity(entry, result.id);
      await refresh();
    }
  };

  const remove = async (entry: RecordingEntry) => {
    if (!await confirm({
      title: t('Move “{name}” to Trash?', { name: withoutExtension(entry.name) }),
      confirmLabel: t('Move to Trash'),
      tone: 'danger'
    })) return;
    const result = await window.electron.deleteRecording(entry.id);
    setMessage(result.ok ? 'Recording moved to Trash.' : result.error || 'Unable to delete the recording.');
    if (result.ok) {
      if (playing?.id === entry.id) closeRecording();
      updateRecordingIdentity(entry);
      await refresh();
    }
  };

  const totalBytes = recordings.reduce((total, entry) => total + entry.bytes, 0);

  return (
    <div className="recordings-library animate-fade">
      <header className="recordings-header">
        <div className="recordings-heading-copy">
          <div className="recordings-kicker-row">
            <span className="recordings-count">{plural(locale, recordings.length, { one: t('{count} recording'), other: t('{count} recordings') })}</span>
          </div>
          <h2>{t("Recordings")}</h2>
        </div>
        <div className="recordings-header-aside">
          <div className="recordings-summary">
            <span>{t("Storage used")}</span>
            <strong>{formatBytes(totalBytes, locale)}</strong>
          </div>
          <div className="recordings-toolbar">
            <button type="button" className="btn-secondary" onClick={() => void refresh()} disabled={loading}>{t(loading ? 'Scanning…' : 'Refresh')}</button>
            <button type="button" className="btn-secondary" onClick={() => void window.electron.openRecordingDirectory()}>{t("Open folder")}</button>
          </div>
        </div>
      </header>

      <p className="recordings-message" role="status">{message ? t(message) : ''}</p>

      <section className="recordings-grid" aria-label={t("Available recordings")}>
        {recordings.map(entry => (
          <article className={`recording-card ${expandedId === entry.id ? 'is-expanded' : ''} ${playing?.id === entry.id ? 'is-playing' : ''}`} key={entry.id}>
            <div className="recording-card-row">
              <button
                type="button"
                className="recording-card-main"
                onClick={() => void openRecording(entry)}
                aria-expanded={expandedId === entry.id}
                aria-controls={`recording-panel-${entry.id}`}
                aria-label={`${t(expandedId === entry.id ? 'Close' : 'Play')} ${withoutExtension(entry.name)}`}
              >
                <RecordingThumbnail entry={entry} />
                <span className={`recording-play-icon ${expandedId === entry.id ? 'is-open' : ''}`} aria-hidden="true">
                  {expandedId === entry.id
                    ? <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m6 15 6-6 6 6" /></svg>
                    : <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4.5v15L19 12 7 4.5Z" /></svg>}
                </span>
                <span className="recording-card-copy">
                  <strong title={entry.name}>{withoutExtension(entry.name)}</strong>
                  <small><span>{formatBytes(entry.bytes, locale)}</span><span aria-hidden="true">·</span><span>{formatDateTime(entry.modifiedAtUtc, locale)}</span></small>
                </span>
              </button>
              <div className="recording-card-actions">
                <button type="button" className="btn-secondary" onClick={() => void rename(entry)}>{t("Rename")}</button>
                <button type="button" className="recording-delete-button" onClick={() => void remove(entry)} aria-label={t('Move {name} to Trash', { name: withoutExtension(entry.name) })}>{t('Move to Trash')}</button>
              </div>
            </div>
            {expandedId === entry.id && (
              <div className="recording-card-details" id={`recording-panel-${entry.id}`}>
                {playing?.id === entry.id && playbackUrl ? (
                  <div className="recording-inline-player" aria-label={t('Playing {name}', { name: playing.name })}>
                    <div className="recording-player-header">
                      <div><strong title={playing.name}>{withoutExtension(playing.name)}</strong></div>
                      <button type="button" className="recording-close-button" onClick={closeRecording}>{t("Close player")}</button>
                    </div>
                    <video
                      ref={recordingVideoRef}
                      key={playbackUrl}
                      src={playbackUrl}
                      controls
                      autoPlay
                      playsInline
                      className="recording-player-video"
                      onLoadedMetadata={({ currentTarget: video }) => {
                        if (usingCompatibilityPlayer) return;
                        const seconds = recordingPosition(playing);
                        if (seconds > 0 && seconds < video.duration) video.currentTime = seconds;
                      }}
                      onTimeUpdate={({ currentTarget: video }) => {
                        if (video.readyState < 2 || video.seeking || video.ended) return;
                        saveRecordingPosition(playing, compatibilityOffset + video.currentTime, compatibilityOffset + video.duration);
                      }}
                      onPlaying={() => publishRecordingMediaSession(playing)}
                      onPause={() => mediaSessionCoordinator.updatePlaybackState('recording', 'paused')}
                      onEnded={() => {
                        updateRecordingIdentity(playing);
                        mediaSessionCoordinator.updatePlaybackState('recording', 'none');
                      }}
                      onError={() => {
                        if (usingCompatibilityPlayer) {
                          setMessage('The compatibility player could not open this recording.');
                          return;
                        }
                        void startCompatibilityPlayer();
                      }}
                    />
                    {opening && <div className="recording-player-loading">{t("Preparing video…")}</div>}
                    {!usingCompatibilityPlayer && !opening && <button type="button" className="recording-compatibility-link" onClick={() => void startCompatibilityPlayer()}>{t("Use compatibility player")}</button>}
                  </div>
                ) : (
                  <div className="recording-card-loading" role="status">
                    <span className="recording-loader" aria-hidden="true" />
                    <span>{t(opening ? 'Preparing video…' : 'Opening recording…')}</span>
                  </div>
                )}
              </div>
            )}
          </article>
        ))}
      </section>

      {!loading && recordings.length === 0 && <section className="recordings-empty"><strong>{t("No recordings yet.")}</strong><button type="button" className="btn-secondary" onClick={onBrowseChannels}>{t('Browse channels')}</button></section>}
    </div>
  );
};
