import { useEffect, useRef, useState, type RefObject } from 'react';
import type { PlaybackStats, SessionTelemetry, TrafficCounter } from '../components/player/playerTypes';
import { emptyPlaybackStats } from '../components/player/playerTypes';
import { bufferedSecondsAhead, type HlsPlayer, type MpegTsPlayer } from '../services/playbackMedia';
import { REBUFFER_TARGET_SECONDS, reservePercent } from '../services/playbackStartupPolicy';
import type { AdaptiveBufferLevel } from '../types';
import type { PlaybackRelayHandle } from './usePlayerRecordingState';

const NETWORK_HISTORY_SAMPLE_COUNT = 36;

export type ByteSource = 'network' | 'direct-estimate' | 'proxy';

export interface PlaybackStatsSources {
  videoRef: RefObject<HTMLVideoElement | null>;
  hlsRef: RefObject<HlsPlayer | null>;
  mpegtsRef: RefObject<MpegTsPlayer | null>;
  bytesRef: RefObject<number>;
  trafficCounterRef: RefObject<TrafficCounter>;
  playbackRelayRef: RefObject<PlaybackRelayHandle | null>;
  isLocalProxyPlaybackRef: RefObject<boolean>;
  mpegtsSpeedKbpsRef: RefObject<number | null>;
  connectionSpeedKbpsRef: RefObject<number>;
  mediaCodecsRef: RefObject<{ videoCodec: string; audioCodec: string }>;
  sessionTelemetryRef: RefObject<SessionTelemetry>;
  reserveTargetRef: RefObject<number | null>;
  adaptiveBufferLevelRef: RefObject<AdaptiveBufferLevel>;
  userPausedRef: RefObject<boolean>;
  onRecordSessionBytesRef: RefObject<(sessionId: string, bytes: number, source: ByteSource) => void>;
  emitSessionMetrics: () => void;
}

interface PlaybackStatsOptions extends PlaybackStatsSources {
  sessionId: string;
  sourceUrl: string;
  showStats: boolean;
  isBuffering: boolean;
  isPlaying: boolean;
}

/** Session bytes from a relay's or helper's cumulative counter, measured from where this attempt began. */
export function countedSessionBytes(counter: TrafficCounter, cumulative: number) {
  return counter.offset + Math.max(0, cumulative - counter.baseline);
}

// Byte accounting and anonymous session metrics run while the statistics panel
// is hidden (every 5 s); the panel itself only adds the display sampling (1 s).
export function usePlaybackStats(options: PlaybackStatsOptions) {
  const { sessionId, sourceUrl, showStats, isBuffering, isPlaying, emitSessionMetrics } = options;
  const sourcesRef = useRef<PlaybackStatsSources>(options);
  const statsTickInFlightRef = useRef(false);
  const [stats, setStats] = useState<PlaybackStats>(() => emptyPlaybackStats(sessionId));

  useEffect(() => {
    sourcesRef.current = options;
  });

  useEffect(() => {
    let cancelled = false;
    const sources = sourcesRef.current;
    let lastFrameCount = sources.videoRef.current?.getVideoPlaybackQuality?.().totalVideoFrames ?? 0;
    let lastTime = Date.now();
    let lastBytes = sources.bytesRef.current;

    const tick = async () => {
      const {
        videoRef, hlsRef, mpegtsRef, bytesRef, trafficCounterRef, playbackRelayRef, isLocalProxyPlaybackRef,
        mpegtsSpeedKbpsRef, connectionSpeedKbpsRef, mediaCodecsRef, sessionTelemetryRef, reserveTargetRef,
        adaptiveBufferLevelRef, userPausedRef, onRecordSessionBytesRef
      } = sourcesRef.current;
      const video = videoRef.current;
      if (!video || (video.paused && !isPlaying && !userPausedRef.current && reserveTargetRef.current === null) ||
          video.ended || statsTickInFlightRef.current) return;
      statsTickInFlightRef.current = true;

      try {
        const now = Date.now();
        const timeDiffSec = (now - lastTime) / 1000;
        lastTime = now;

        const relay = playbackRelayRef.current?.sourceUrl === sourceUrl ? playbackRelayRef.current : null;
        if (relay || isLocalProxyPlaybackRef.current) {
          const counter = trafficCounterRef.current;
          try {
            const bytes = relay ? await window.electron.getPlaybackRelayTraffic(relay.id) : await window.electron.getProxyTraffic();
            // Ignore responses already superseded by a new attempt or source.
            if (cancelled || counter !== trafficCounterRef.current) return;
            if (Number.isFinite(bytes) && bytes > 0) {
              bytesRef.current = Math.max(bytesRef.current, countedSessionBytes(counter, bytes));
              onRecordSessionBytesRef.current(sessionId, bytesRef.current, relay ? 'network' : 'proxy');
            }
          } catch { /* The host may already have retired this counter. */ }
        } else {
          const measuredMpegTsKbps = mpegtsSpeedKbpsRef.current;
          if (!hlsRef.current && measuredMpegTsKbps && measuredMpegTsKbps > 0) {
            bytesRef.current += Math.round(((measuredMpegTsKbps * 1024) / 8) * timeDiffSec);
            onRecordSessionBytesRef.current(sessionId, bytesRef.current, 'direct-estimate');
          }
        }

        const bytesDiff = bytesRef.current - lastBytes;
        lastBytes = bytesRef.current;
        if (cancelled) return;

        // Lightweight session quality metrics for anonymous telemetry, also while the panel is closed.
        let measuredFps = 0;
        let droppedFrames = 0;
        const telemetry = sessionTelemetryRef.current;
        if (video.videoHeight > 0 && telemetry.sessionId === sessionId) telemetry.videoHeight = video.videoHeight;
        if (video.getVideoPlaybackQuality) {
          const quality = video.getVideoPlaybackQuality();
          const frameDiff = Math.max(0, quality.totalVideoFrames - lastFrameCount);
          lastFrameCount = quality.totalVideoFrames;
          if (timeDiffSec > 0) measuredFps = Math.round(frameDiff / timeDiffSec);
          droppedFrames = quality.droppedVideoFrames;
          if (telemetry.sessionId === sessionId) {
            if (quality.totalVideoFrames < telemetry.baselineTotalFrames) {
              telemetry.baselineTotalFrames = 0;
              telemetry.baselineDroppedFrames = 0;
            }
            telemetry.totalVideoFrames = Math.max(0, quality.totalVideoFrames - telemetry.baselineTotalFrames);
            telemetry.droppedFrames = Math.max(0, quality.droppedVideoFrames - telemetry.baselineDroppedFrames);
            if (measuredFps > 0) telemetry.fps = measuredFps;
          }
        }

        let videoCodec = '';
        let audioCodec = '';
        const hls = hlsRef.current;
        if (hls) {
          const activeLevel = hls.levels[hls.currentLevel];
          if (activeLevel) {
            const parts = (activeLevel.attrs.CODECS || '').split(',');
            if (parts[0]) videoCodec = parts[0].trim().split('.')[0];
            if (parts[1]) audioCodec = parts[1].trim().split('.')[0];
          }
        } else if (mpegtsRef.current) {
          videoCodec = mediaCodecsRef.current.videoCodec;
          audioCodec = mediaCodecsRef.current.audioCodec;
        }

        if (telemetry.sessionId === sessionId) {
          if (videoCodec) telemetry.videoCodec = videoCodec;
          if (audioCodec) telemetry.audioCodec = audioCodec;
          emitSessionMetrics();
        }

        if (!showStats) return;

        const bitrateKbps = timeDiffSec > 0 ? Math.round((bytesDiff * 8) / (1024 * timeDiffSec)) : 0;
        if (bitrateKbps > 0) {
          connectionSpeedKbpsRef.current = connectionSpeedKbpsRef.current > 0
            ? Math.round((connectionSpeedKbpsRef.current * 0.72) + (bitrateKbps * 0.28))
            : bitrateKbps;
        }
        const bufferHealth = bufferedSecondsAhead(video);
        const target = reserveTargetRef.current ?? REBUFFER_TARGET_SECONDS[adaptiveBufferLevelRef.current];

        setStats(current => ({
          sessionId,
          width: video.videoWidth,
          height: video.videoHeight,
          fps: measuredFps,
          droppedFrames,
          bitrateKbps: bitrateKbps > 0 ? bitrateKbps : null,
          connectionSpeedKbps: connectionSpeedKbpsRef.current,
          networkActivityKbps: bitrateKbps,
          networkHistory: current.sessionId === sessionId
            ? [...current.networkHistory, bitrateKbps].slice(-NETWORK_HISTORY_SAMPLE_COUNT)
            : [bitrateKbps],
          readBytes: bytesRef.current,
          bufferHealth,
          bufferPercent: reservePercent(bufferHealth, target),
          videoCodec,
          audioCodec
        }));
      } finally {
        statsTickInFlightRef.current = false;
      }
    };

    const timer = window.setInterval(() => {
      void tick();
    }, showStats || isBuffering ? 1000 : 5000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [emitSessionMetrics, isBuffering, isPlaying, sessionId, showStats, sourceUrl]);

  return stats;
}
