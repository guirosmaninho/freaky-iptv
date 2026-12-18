import { useVolumeNormalization } from '../hooks/useVolumeNormalization';
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../hooks/useI18n';
import { loadHlsModule, loadMpegTsModule, playMedia, releaseMedia, type HlsPlayer, type MpegTsPlayer } from '../services/playbackMedia';
import { getPlaybackStreamKind } from '../services/playbackStreamKind';
import { buildHlsBufferConfig, buildMpegTsBufferConfig } from '../services/playbackStartupPolicy';
import type { Channel } from '../types';
import './secondary-live-player.css';

interface SecondaryLivePlayerProps {
  channel: Channel;
  volume: number;
  muted: boolean;
  normalizeVolume?: boolean;
}

type PlaybackStatus = 'opening' | 'playing' | 'buffering' | 'manual' | 'error';

interface PlaybackView {
  sourceUrl: string;
  attempt: number;
  status: PlaybackStatus;
}

const PLAYBACK_TIMEOUT_MS = 15_000;

export function SecondaryLivePlayer({ channel, volume, muted, normalizeVolume = false }: SecondaryLivePlayerProps) {
  const { t } = useI18n();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [view, setView] = useState<PlaybackView | null>(null);
  const sourceUrl = channel.streamUrl;
  const nativeAudio = getPlaybackStreamKind(sourceUrl) === 'native';
  useVolumeNormalization(videoRef, normalizeVolume, nativeAudio);
  const status = view?.sourceUrl === sourceUrl && view.attempt === attempt ? view.status : 'opening';

  useEffect(() => {
    const video = videoRef.current;
    if (video) video.volume = Math.max(0, Math.min(1, volume / 100));
  }, [volume, nativeAudio]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    let disposed = false;
    let hasPlayed = false;
    let deadline: number | undefined;
    let hls: HlsPlayer | null = null;
    let mpegts: MpegTsPlayer | null = null;

    const updateStatus = (nextStatus: PlaybackStatus) => {
      if (!disposed) setView({ sourceUrl, attempt, status: nextStatus });
    };

    const clearDeadline = () => {
      window.clearTimeout(deadline);
      deadline = undefined;
    };

    const dispose = () => {
      if (disposed) return;
      disposed = true;
      clearDeadline();
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('error', fail);
      video.removeEventListener('ended', fail);
      // The same teardown as the primary player: engines first, then the element.
      releaseMedia(video, hls, mpegts);
      hls = null;
      mpegts = null;
    };

    const fail = () => {
      updateStatus('error');
      dispose();
    };

    const startDeadline = () => {
      deadline ??= window.setTimeout(fail, PLAYBACK_TIMEOUT_MS);
    };

    const onPlaying = () => {
      hasPlayed = true;
      clearDeadline();
      updateStatus('playing');
    };

    const onWaiting = () => {
      if (!hasPlayed || video.paused) return;
      updateStatus('buffering');
      startDeadline();
    };

    const play = () => {
      if (disposed) return;
      void playMedia(video).then(result => {
        if (disposed || result === 'playing' || result === 'aborted') return;
        if (result === 'blocked') {
          clearDeadline();
          updateStatus('manual');
          return;
        }
        fail();
      });
    };

    const playNative = () => {
      video.crossOrigin = 'anonymous';
      video.src = sourceUrl;
      play();
    };

    const start = async () => {
      switch (getPlaybackStreamKind(sourceUrl)) {
        case 'native':
          playNative();
          return;
        case 'hls': {
          const Hls = await loadHlsModule();
          if (disposed) return;
          if (Hls.isSupported()) {
            const player = new Hls({
              ...buildHlsBufferConfig(0),
              enableWorker: true,
              backBufferLength: 15,
              maxBufferSize: 32 * 1024 * 1024
            });
            hls = player;
            player.on(Hls.Events.MANIFEST_PARSED, play);
            player.on(Hls.Events.ERROR, (_event, data) => {
              if (data.fatal) queueMicrotask(fail);
            });
            player.loadSource(sourceUrl);
            player.attachMedia(video);
            return;
          }
          if (video.canPlayType('application/vnd.apple.mpegurl')) playNative();
          else fail();
          return;
        }
        case 'mpegts': {
          const mpegtsModule = await loadMpegTsModule();
          if (disposed) return;
          if (!mpegtsModule.isSupported()) {
            if (video.canPlayType('video/mp2t')) playNative();
            else fail();
            return;
          }
          // A relay or compatibility proxy may already belong to the primary player.
          const player = mpegtsModule.createPlayer({ type: 'mpegts', url: sourceUrl, isLive: true }, {
            ...buildMpegTsBufferConfig(0),
            enableWorker: true,
            lazyLoad: false,
            autoCleanupSourceBuffer: true,
            autoCleanupMaxBackwardDuration: 30,
            autoCleanupMinBackwardDuration: 15,
            fixAudioTimestampGap: true
          });
          mpegts = player;
          player.on(mpegtsModule.Events.ERROR, () => queueMicrotask(fail));
          player.attachMediaElement(video);
          player.load();
          play();
          return;
        }
        case null:
          fail();
      }
    };

    video.addEventListener('playing', onPlaying);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('error', fail);
    video.addEventListener('ended', fail);
    startDeadline();
    void start().catch(fail);
    return dispose;
  }, [sourceUrl, attempt]);

  const retry = () => {
    videoRef.current?.focus();
    setAttempt((value) => value + 1);
  };

  const playManually = () => {
    const video = videoRef.current;
    if (!video) return;
    void video.play().then(() => video.focus()).catch(() => {});
  };

  return (
    <section className="secondary-live-player" aria-label={t('Second player')}>
      <div className="secondary-live-player-stage">
        <video
          key={nativeAudio ? 'native' : 'stream'}
          ref={videoRef}
          aria-label={t('{channel} live video', { channel: channel.name })}
          tabIndex={-1}
          muted={muted}
          playsInline
        />
        {status !== 'playing' && (
          <div className="secondary-live-player-feedback">
            {status === 'error' ? (
              <>
                <span role="alert">{t('The second channel could not be played.')}</span>
                <button type="button" className="btn-secondary" onClick={retry}>{t('Retry')}</button>
              </>
            ) : status === 'manual' ? (
              <button
                type="button"
                className="btn-secondary"
                onClick={playManually}
              >
                {t('Click to start playback')}
              </button>
            ) : (
              <span role="status">{t(status === 'opening' ? 'Opening stream' : 'Buffering')}</span>
            )}
          </div>
        )}
      </div>
      <h3 className="secondary-live-player-title" title={channel.name}>{channel.name}</h3>
    </section>
  );
}
