import { useI18n } from '../hooks/useI18n';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SecondaryLivePlayer } from './SecondaryLivePlayer';
import { SplitViewToolbar } from './SplitViewToolbar';
import { createPlaybackSessionReporter } from '../services/playbackSessionReporter';
import { classifyPlaybackFailure, playbackFailureMessage, redactPlaybackDiagnostic } from '../services/playbackFailure';
import { normalizeProxyStartResult } from '../services/proxyStartResult';
import { compactPlaybackStateText } from '../services/compactPlaybackState';
import { buildLiveMediaMetadata, buildProgrammePositionState, mediaSessionCoordinator } from '../services/mediaSession';
import { resolveChannelMediaArtwork } from '../services/mediaSessionArtwork';
import {
  adaptiveEscalationThreshold,
  applyHlsRuntimeProfile,
  applyMpegTsRuntimeProfile,
  buildHlsBufferConfig,
  buildMpegTsBufferConfig,
  chooseInitialPlaybackEngine,
  evaluatePlaybackStartup,
  forgetRememberedPlaybackEngine,
  getRememberedAdaptiveBufferLevel,
  getRememberedPlaybackEngine,
  MPEGTS_BUFFER_PROFILES,
  nextAdaptiveBufferState,
  nextPlaybackStartupCheckDelay,
  POST_STALL_BOOST_MS,
  POST_STALL_TARGET_BOOST_SECONDS,
  rememberAdaptiveBufferLevel,
  rememberSuccessfulPlaybackEngine,
  HLS_QUALITY_CONFIG
} from '../services/playbackStartupPolicy';
import type { PlaybackEngine, PlaybackStartupProfile, PlaybackStreamKind } from '../services/playbackStartupPolicy';
import { getChannelBaseNamePreserveCase, getChannelQualityLabel } from '../services/utils';
import {
  getBufferedSeekTime,
  getForwardTarget,
  getLiveTimeline,
  getRewindTarget,
  LIVE_REWIND_SECONDS,
  LIVE_REWIND_WINDOW_SECONDS
} from '../services/liveTimeshift';
import type { LiveTimeline } from '../services/liveTimeshift';
import { isEditableShortcutTarget } from '../services/channelNavigation';
import { LiveTimeshiftControls } from './LiveTimeshiftControls';
import { followGlass, GlassLayer } from './liquid-glass/glass-layer';
import type { GlassOptics } from './liquid-glass/glass-layer';

import type { AdaptiveBufferLevel, Channel, EPGProgram, PlaybackAttempt, PlaybackFailure, PlaybackSessionEvent, PlaybackStatus, RecordingState } from '../types';

interface VideoPlayerProps {
  channel: Channel;
  availableChannels: readonly Channel[];
  volume: number;
  onVolumeChange: (vol: number) => void;
  onStop: () => void;
  onNextChannel: () => void;
  onPrevChannel: () => void;
  sessionId: string;
  onRecordSessionBytes: (sessionId: string, bytes: number, source: 'network' | 'direct-estimate' | 'proxy') => void;
  collapseRequest: number;
  currentProgram: EPGProgram | null;
  currentProgress: number;
  onPlayChannel: (channel: Channel) => void;
  qualityMappings?: Record<string, string>;
  liveTimeshiftEnabled?: boolean;
  onPlaybackEvent?: (sessionId: string, event: PlaybackSessionEvent) => void;
}

const TRANSIENT_BUFFERING_INDICATOR_DELAY_MS = 800;
const IMMERSIVE_CONTROLS_AUTO_HIDE_MS = 2600;
const NETWORK_HISTORY_SAMPLE_COUNT = 36;
const ADAPTIVE_BUFFER_DECAY_MS = 10 * 60 * 1000;
const REBUFFER_TARGET_SECONDS: Record<AdaptiveBufferLevel, number> = { 0: 0, 1: 4, 2: 7 };
const REBUFFER_MAX_WAIT_MS = 8000;
const REBUFFER_CHECK_INTERVAL_MS = 250;

const HUD_GLASS_OPTICS: GlassOptics = {
  tintColor: '#12151e',
  borderColor: '#ffffff',
  borderAlpha: 0.3,
  borderWidth: 1,
  outlineColor: '#000000',
  outlineAlpha: 0.22,
  outlineWidth: 0.5,
  frostMix: 0.88,
  frostEdge: 0.25,
  saturation: 1.4,
  refraction: 1.15,
  bendDepth: 1.1,
  bendCurve: 1.8,
  dispersion: 0.14,
  light: 1,
  rim: 1.1,
  rimWidth: 1,
  fresnel: 1,
  inner: 0.85,
  reflection: 0.9,
  caustic: 0.75,
  mirror: 0.85,
  cursorLight: true,
  shadow: 0.95,
  shadowSoftness: 0.95,
  shadowOffset: 0.42,
  shadowFlush: true
};

const COMPACT_BAR_GLASS_OPTICS: GlassOptics = {
  tintColor: '#161a24',
  borderColor: '#ffffff',
  borderAlpha: 0.28,
  borderWidth: 1,
  outlineColor: '#000000',
  outlineAlpha: 0.22,
  outlineWidth: 0.5,
  frostMix: 0.9,
  frostEdge: 0.3,
  saturation: 1.35,
  refraction: 1.1,
  bendDepth: 1.05,
  bendCurve: 1.8,
  dispersion: 0.12,
  light: 1,
  rim: 1.05,
  rimWidth: 1,
  fresnel: 0.95,
  inner: 0.85,
  reflection: 0.85,
  caustic: 0.7,
  mirror: 0.85,
  cursorLight: true,
  shadow: 0.95,
  shadowSoftness: 0.95,
  shadowOffset: 0.4,
  shadowFlush: true
};

const bufferedSecondsAhead = ({ buffered, currentTime }: HTMLVideoElement) => {
  for (let index = 0; index < buffered.length; index++) {
    const end = buffered.end(index);
    if (buffered.start(index) <= currentTime && currentTime <= end) return end - currentTime;
  }
  return 0;
};

const formatBitrate = (kbps: number) => {
  if (kbps <= 0) return '0 Kbps';
  return kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbps` : `${Math.round(kbps)} Kbps`;
};

const formatRecordingDuration = (startedAtUtc: string | null, now: number) => {
  if (!startedAtUtc) return '00:00';
  const seconds = Math.max(0, Math.floor((now - Date.parse(startedAtUtc)) / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  return hours > 0
    ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`
    : `${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`;
};

const formatRecordingBytes = (bytes: number) => `${(Math.max(0, bytes) / (1024 * 1024)).toFixed(1)} MB`;

type DestroyablePlayer = {
  destroy: () => void;
};

type HlsConstructor = typeof import('hls.js').default;
type HlsPlayer = InstanceType<HlsConstructor>;
type MpegTsModule = typeof import('mpegts.js').default;
type MpegTsPlayer = ReturnType<MpegTsModule['createPlayer']>;
type VlcProxyMode = 'copy' | 'hardware';

let hlsModulePromise: Promise<HlsConstructor> | null = null;
let mpegTsModulePromise: Promise<MpegTsModule> | null = null;

const loadHlsModule = () => {
  hlsModulePromise ??= import('hls.js').then(module => module.default);
  return hlsModulePromise;
};

const loadMpegTsModule = () => {
  mpegTsModulePromise ??= import('mpegts.js').then(module => {
    module.default.LoggingControl.applyConfig({ enableAll: import.meta.env.DEV });
    return module.default;
  });
  return mpegTsModulePromise;
};

const isHlsStreamUrl = (url: string) => {
  const lower = url.toLowerCase();
  return lower.includes('.m3u8') || lower.includes('m3u8');
};

const isDirectMediaFileUrl = (url: string) => {
  const lower = url.toLowerCase().split('?')[0];
  return lower.endsWith('.mp4') || lower.endsWith('.webm') || lower.endsWith('.m4v') || lower.endsWith('.mov');
};

export const VideoPlayer: React.FC<VideoPlayerProps> = ({
  channel,
  availableChannels,
  volume,
  onVolumeChange,
  onStop,
  onNextChannel,
  onPrevChannel,
  sessionId,
  onRecordSessionBytes,
  collapseRequest,
  currentProgram,
  currentProgress,
  onPlayChannel,
  qualityMappings,
  liveTimeshiftEnabled = true,
  onPlaybackEvent
}) => {
  const { t } = useI18n();
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<HlsPlayer | null>(null);
  const mpegtsRef = useRef<MpegTsPlayer | null>(null);
  const playerRef = useRef<DestroyablePlayer | null>(null);
  const bytesRef = useRef<number>(0);
  const lastTimeRef = useRef<number>(0);
  const onRecordSessionBytesRef = useRef(onRecordSessionBytes);
  const onPlaybackEventRef = useRef(onPlaybackEvent);
  const playbackReporterRef = useRef<ReturnType<typeof createPlaybackSessionReporter> | null>(null);
  const onStopRef = useRef(onStop);
  const onNextChannelRef = useRef(onNextChannel);
  const onPrevChannelRef = useRef(onPrevChannel);
  const currentProgramRef = useRef(currentProgram);
  const userPausedRef = useRef(false);
  const delayedPlaybackRef = useRef(false);
  const liveTimeshiftEnabledRef = useRef(liveTimeshiftEnabled);
  const isLocalProxyPlaybackRef = useRef(false);
  const playbackRelayRef = useRef<{ id: string; url: string; sourceUrl: string } | null>(null);
  const controlsHideTimerRef = useRef<number | null>(null);
  const fullscreenTransitionTimerRef = useRef<number | null>(null);
  const fullscreenTransitioningRef = useRef(false);
  const isFullscreenRef = useRef(false);
  const isSplitViewRef = useRef(false);
  const sessionIdRef = useRef(sessionId);
  const mpegtsMediaCodecsRef = useRef<{ videoCodec: string; audioCodec: string }>({ videoCodec: '', audioCodec: '' });
  const sessionTelemetryRef = useRef({
    sessionId: '',
    baselineDroppedFrames: 0,
    baselineTotalFrames: 0,
    droppedFrames: 0,
    totalVideoFrames: 0,
    videoHeight: 0,
    fps: 0,
    videoCodec: '',
    audioCodec: '',
    fallbackCount: 0,
    timeshiftUsed: false,
    splitViewUsed: false,
    fullscreenUsed: false,
    pipUsed: false
  });
  const immersiveControlsVisibleRef = useRef(true);
  const statsTickInFlightRef = useRef(false);
  const mpegtsSpeedKbpsRef = useRef<number | null>(null);
  const connectionSpeedKbpsRef = useRef(0);
  const adaptiveBufferLevelRef = useRef<AdaptiveBufferLevel>(0);
  const stallEventsRef = useRef<number[]>([]);
  const lastAdaptiveStallAtRef = useRef<number | null>(null);
  const mediaNoticeTimerRef = useRef<number | null>(null);
  
  const [isPlaying, setIsPlaying] = useState(false);
  const [isUserPaused, setIsUserPaused] = useState(false);
  const [delayedSession, setDelayedSession] = useState<{ session: string; delayed: boolean }>({ session: sessionId, delayed: false });
  const [liveTimelineSnapshot, setLiveTimelineSnapshot] = useState<{
    session: string;
    timeline: LiveTimeline;
    available: boolean;
  } | null>(null);
  const [isBuffering, setIsBuffering] = useState(false);
  const [bufferingText, setBufferingText] = useState('Idle');
  const [showStats, setShowStats] = useState(false);
  const [isQualityOpen, setIsQualityOpen] = useState(false);
  const [expandedPresentation, setExpandedPresentation] = useState({ request: collapseRequest, expanded: false });
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isFullscreenTransitioning, setIsFullscreenTransitioning] = useState(false);
  const [isPictureInPicture, setIsPictureInPicture] = useState(false);
  const [areImmersiveControlsVisible, setAreImmersiveControlsVisible] = useState(true);
  const [recordingState, setRecordingState] = useState<RecordingState>({ status: 'idle', mode: null, path: null, startedAtUtc: null, bytes: 0, error: null });
  const [recordingClock, setRecordingClock] = useState(() => Date.now());
  const [mediaNotice, setMediaNotice] = useState('');
  const [isCapturing, setIsCapturing] = useState(false);
  const [playbackStatus, setPlaybackStatus] = useState<PlaybackStatus>('idle');
  const [playbackFailure, setPlaybackFailure] = useState<PlaybackFailure | null>(null);
  const [playbackAttempts, setPlaybackAttempts] = useState<PlaybackAttempt[]>([]);
  const [retryNonce, setRetryNonce] = useState(0);
  
  // Playback statistics state
  const [stats, setStats] = useState({
    resolution: 'Unavailable',
    fps: 'Unavailable',
    inputBitrate: '0 kbps',
    connectionSpeed: '0 Kbps',
    connectionSpeedKbps: 0,
    networkActivity: '0 Kbps',
    networkHistory: [] as number[],
    sessionId,
    readBytes: '0.0 MB',
    bufferHealth: 0,
    droppedFrames: '0',
    videoCodec: 'Unknown',
    audioCodec: 'Unknown'
  });

  const [preMuteVolume, setPreMuteVolume] = useState(80);
  const [splitView, setSplitView] = useState<{ request: number; channelId: string; secondAudio: boolean } | null>(null);
  const [prefersReducedTransparency, setPrefersReducedTransparency] = useState(
    () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-transparency: reduce)').matches
  );
  const [isHudGlassLive, setIsHudGlassLive] = useState(true);
  const hudShellRef = useRef<HTMLDivElement>(null);
  const splitToggleRef = useRef<HTMLButtonElement>(null);
  const rewindButtonRef = useRef<HTMLButtonElement>(null);
  const playPauseButtonRef = useRef<HTMLButtonElement>(null);
  const isExpanded = expandedPresentation.request === collapseRequest && expandedPresentation.expanded;
  const activeSplitView = splitView?.request === collapseRequest ? splitView : null;
  const isSplitView = activeSplitView !== null;
  const isImmersive = isExpanded || isFullscreen || isSplitView;
  const showPlayAction = isUserPaused || bufferingText === 'Click to start playback';
  const canControlPlayback = showPlayAction || playbackStatus === 'playing' || playbackStatus === 'buffering';
  const isDelayedPlayback = liveTimeshiftEnabled && delayedSession.session === sessionId && delayedSession.delayed;
  const activeLiveSnapshot = liveTimeshiftEnabled && liveTimelineSnapshot?.session === sessionId ? liveTimelineSnapshot : null;
  const liveTimeline = activeLiveSnapshot?.timeline ?? null;
  const liveTimelineAvailable = Boolean(activeLiveSnapshot?.available);
  const canRewindLive = Boolean(
    liveTimeshiftEnabled && canControlPlayback && liveTimelineAvailable && liveTimeline && getRewindTarget(liveTimeline, LIVE_REWIND_SECONDS) !== null
  );
  const isTimeshiftOpen = liveTimeshiftEnabled && isDelayedPlayback && liveTimeline !== null;
  const secondChannelOptions = useMemo(() => {
    if (!isSplitView) return [];
    const primaryVariants = [channel, ...(channel.variants ?? [])];
    const primaryIds = new Set(primaryVariants.map(variant => variant.id));
    const primaryUrls = new Set(primaryVariants.map(variant => variant.streamUrl));
    const representsPrimary = (candidate: Channel) => primaryIds.has(candidate.id) || primaryUrls.has(candidate.streamUrl);
    return availableChannels.filter(candidate => !representsPrimary(candidate) && !candidate.variants?.some(representsPrimary));
  }, [availableChannels, channel, isSplitView]);
  const secondChannel = secondChannelOptions.find(candidate => candidate.id === activeSplitView?.channelId);
  const listenToSecond = Boolean(secondChannel && activeSplitView?.secondAudio);

  useEffect(() => {
    isFullscreenRef.current = isFullscreen;
  }, [isFullscreen]);

  useEffect(() => {
    isSplitViewRef.current = isSplitView;
  }, [isSplitView]);

  useEffect(() => {
    sessionIdRef.current = sessionId;
  }, [sessionId]);

  const emitSessionMetrics = useCallback(() => {
    const currentSessionId = sessionIdRef.current;
    if (!currentSessionId) return;
    const metrics = sessionTelemetryRef.current;
    if (metrics.sessionId !== currentSessionId) return;
    onPlaybackEventRef.current?.(currentSessionId, {
      type: 'metrics',
      atUtc: new Date().toISOString(),
      videoHeight: metrics.videoHeight > 0 ? metrics.videoHeight : undefined,
      videoCodec: metrics.videoCodec || undefined,
      audioCodec: metrics.audioCodec || undefined,
      fps: metrics.fps > 0 ? metrics.fps : undefined,
      droppedFrames: metrics.droppedFrames,
      totalVideoFrames: metrics.totalVideoFrames,
      adaptiveBufferLevel: adaptiveBufferLevelRef.current,
      fallbackCount: metrics.fallbackCount,
      timeshiftUsed: metrics.timeshiftUsed,
      splitViewUsed: metrics.splitViewUsed,
      fullscreenUsed: metrics.fullscreenUsed,
      pipUsed: metrics.pipUsed
    });
  }, []);

  const handleTimeshiftScrub = useCallback(() => {
    sessionTelemetryRef.current.timeshiftUsed = true;
    emitSessionMetrics();
    void window.electron.recordTelemetryFeatureEvent?.('timeshift-scrub')?.catch(() => {});
  }, [emitSessionMetrics]);

  useEffect(() => {
    immersiveControlsVisibleRef.current = areImmersiveControlsVisible;
  }, [areImmersiveControlsVisible]);

  useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-transparency: reduce)');
    if (!query) return;
    const onChange = (event: MediaQueryListEvent) => setPrefersReducedTransparency(event.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (!isImmersive || isSplitView || prefersReducedTransparency) {
      const stopTimer = window.setTimeout(() => setIsHudGlassLive(false), 0);
      return () => window.clearTimeout(stopTimer);
    }
    if (areImmersiveControlsVisible) {
      const startTimer = window.setTimeout(() => setIsHudGlassLive(true), 0);
      return () => window.clearTimeout(startTimer);
    }
    // Let the 240ms HUD fade-out finish before pausing the live WebGL2 backdrop loop.
    const pauseTimer = window.setTimeout(() => setIsHudGlassLive(false), 260);
    return () => window.clearTimeout(pauseTimer);
  }, [areImmersiveControlsVisible, isImmersive, isSplitView, prefersReducedTransparency]);

  useEffect(() => {
    const hud = hudShellRef.current;
    if (!hud || !isImmersive || isSplitView) return;
    followGlass(hud);
  }, [isImmersive, isSplitView, isTimeshiftOpen]);

  useEffect(() => {
    onRecordSessionBytesRef.current = onRecordSessionBytes;
  }, [onRecordSessionBytes]);

  useEffect(() => {
    onPlaybackEventRef.current = onPlaybackEvent;
  }, [onPlaybackEvent]);

  useEffect(() => {
    onStopRef.current = onStop;
  }, [onStop]);

  useEffect(() => {
    onNextChannelRef.current = onNextChannel;
  }, [onNextChannel]);

  useEffect(() => {
    onPrevChannelRef.current = onPrevChannel;
  }, [onPrevChannel]);

  useEffect(() => {
    currentProgramRef.current = currentProgram;
  }, [currentProgram]);

  const applyLiveBufferProfiles = useCallback((targetBoostSeconds = 0) => {
    const allowTimeshift = liveTimeshiftEnabledRef.current;
    applyHlsRuntimeProfile(hlsRef.current, adaptiveBufferLevelRef.current, targetBoostSeconds, delayedPlaybackRef.current, allowTimeshift);
    applyMpegTsRuntimeProfile(mpegtsRef.current, adaptiveBufferLevelRef.current, targetBoostSeconds, delayedPlaybackRef.current, allowTimeshift);
  }, []);

  const setDelayedPlayback = useCallback((delayed: boolean) => {
    const nextDelayed = liveTimeshiftEnabledRef.current ? delayed : false;
    delayedPlaybackRef.current = nextDelayed;
    setDelayedSession({ session: sessionId, delayed: nextDelayed });
    applyLiveBufferProfiles();
    const video = videoRef.current;
    if (video && video.playbackRate !== 1) video.playbackRate = 1;
  }, [applyLiveBufferProfiles, sessionId]);

  const getTargetLiveTime = useCallback((video: HTMLVideoElement): number | null => {
    const hls = hlsRef.current;
    if (hls) return hls.latestLevelDetails?.live ? hls.liveSyncPosition : null;

    const lastBuffered = video.buffered.length - 1;
    if (mpegtsRef.current && lastBuffered >= 0) {
      const { liveSyncTargetLatency } = MPEGTS_BUFFER_PROFILES[adaptiveBufferLevelRef.current];
      return Math.max(video.buffered.start(lastBuffered), video.buffered.end(lastBuffered) - liveSyncTargetLatency);
    }

    const lastSeekable = video.seekable.length - 1;
    if (video.duration === Infinity && lastSeekable >= 0) {
      return Math.max(video.seekable.start(lastSeekable), video.seekable.end(lastSeekable) - 2);
    }

    return null;
  }, []);

  useEffect(() => {
    liveTimeshiftEnabledRef.current = liveTimeshiftEnabled;
    if (!liveTimeshiftEnabled && delayedPlaybackRef.current) {
      delayedPlaybackRef.current = false;
      const video = videoRef.current;
      if (video) {
        const target = getTargetLiveTime(video);
        const liveTime = target === null
          ? null
          : (hlsRef.current ? target : getBufferedSeekTime(video.buffered, target));
        if (liveTime !== null && !userPausedRef.current) {
          video.currentTime = liveTime;
        }
        if (video.playbackRate !== 1) video.playbackRate = 1;
      }
    }
    applyLiveBufferProfiles();
  }, [applyLiveBufferProfiles, getTargetLiveTime, liveTimeshiftEnabled]);

  const readLiveTimeline = useCallback(() => {
    if (!liveTimeshiftEnabledRef.current) return null;
    const video = videoRef.current;
    if (!video) return null;
    const liveTime = getTargetLiveTime(video);
    return liveTime === null ? null : getLiveTimeline(video.buffered, video.currentTime, liveTime);
  }, [getTargetLiveTime]);

  const refreshLiveTimeline = useCallback(() => {
    if (!liveTimeshiftEnabledRef.current) return;
    const timeline = readLiveTimeline();
    setLiveTimelineSnapshot(current => {
      const active = current?.session === sessionId ? current : null;
      // Some engines temporarily report no buffered range after a seek.
      if (!timeline) return active?.available ? { ...active, available: false } : active;
      const last = active?.timeline;
      if (active?.available && last?.start === timeline.start && last.end === timeline.end && last.position === timeline.position) {
        return active;
      }
      return { session: sessionId, timeline, available: true };
    });
  }, [readLiveTimeline, sessionId]);

  useEffect(() => {
    if (!liveTimeshiftEnabled || !isImmersive || !canControlPlayback) return;
    const initialTimer = window.setTimeout(refreshLiveTimeline, 0);
    const timer = window.setInterval(refreshLiveTimeline, 250);
    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(timer);
    };
  }, [canControlPlayback, isImmersive, liveTimeshiftEnabled, refreshLiveTimeline]);

  const pausePlayback = useCallback(() => {
    const video = videoRef.current;
    if (!video || userPausedRef.current) return;
    userPausedRef.current = true;
    video.autoplay = false;
    setIsUserPaused(true);
    if (liveTimeshiftEnabledRef.current) {
      setDelayedPlayback(true);
      sessionTelemetryRef.current.timeshiftUsed = true;
      emitSessionMetrics();
      void window.electron.recordTelemetryFeatureEvent?.('timeshift-pause')?.catch(() => {});
    }
    video.pause();
    if (liveTimeshiftEnabledRef.current) refreshLiveTimeline();
    playbackReporterRef.current?.paused();
  }, [emitSessionMetrics, refreshLiveTimeline, setDelayedPlayback]);

  const resumePlayback = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    userPausedRef.current = false;
    video.autoplay = true;
    setIsUserPaused(false);
    const targetLive = getTargetLiveTime(video);
    if (targetLive !== null) {
      if (!liveTimeshiftEnabledRef.current) {
        const liveTime = hlsRef.current ? targetLive : getBufferedSeekTime(video.buffered, targetLive);
        if (liveTime !== null && Math.abs(liveTime - video.currentTime) > 0.1) video.currentTime = liveTime;
      } else if (delayedPlaybackRef.current) {
        const position = getBufferedSeekTime(video.buffered, video.currentTime);
        if (position !== null && Math.abs(position - video.currentTime) > 0.1) video.currentTime = position;
      }
    }
    video.play().catch(() => {
      if (videoRef.current === video && video.paused && !video.ended) setIsUserPaused(true);
    });
  }, [getTargetLiveTime]);

  const seekLivePlayback = useCallback((position: number) => {
    if (!liveTimeshiftEnabledRef.current) return;
    const video = videoRef.current;
    const timeline = readLiveTimeline();
    if (!video || !timeline) return;
    const target = getBufferedSeekTime(video.buffered, position, timeline.start, timeline.end);
    if (target === null) return;
    setDelayedPlayback(true);
    video.currentTime = target;
    refreshLiveTimeline();
  }, [readLiveTimeline, refreshLiveTimeline, setDelayedPlayback]);

  const rewindLivePlayback = useCallback(() => {
    if (!liveTimeshiftEnabledRef.current) return false;
    const timeline = readLiveTimeline();
    if (!timeline) return false;
    const targetPosition = getRewindTarget(timeline, LIVE_REWIND_SECONDS);
    if (targetPosition === null) return false;
    seekLivePlayback(targetPosition);
    sessionTelemetryRef.current.timeshiftUsed = true;
    emitSessionMetrics();
    void window.electron.recordTelemetryFeatureEvent?.('timeshift-rewind')?.catch(() => {});
    return true;
  }, [emitSessionMetrics, readLiveTimeline, seekLivePlayback]);

  const goLive = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const target = getTargetLiveTime(video);
    if (target === null) return;
    const liveTime = hlsRef.current ? target : getBufferedSeekTime(video.buffered, target);
    if (liveTime === null) return;
    setDelayedPlayback(false);
    video.currentTime = liveTime;
    resumePlayback();
    refreshLiveTimeline();
    void window.electron.recordTelemetryFeatureEvent?.('timeshift-go-live')?.catch(() => {});
  }, [getTargetLiveTime, refreshLiveTimeline, resumePlayback, setDelayedPlayback]);

  const forwardLivePlayback = useCallback(() => {
    if (!liveTimeshiftEnabledRef.current || !delayedPlaybackRef.current) return false;
    const timeline = readLiveTimeline();
    if (!timeline) return false;
    const target = getForwardTarget(timeline, LIVE_REWIND_SECONDS);
    if (!target) return false;
    if (target.goLive) {
      goLive();
    } else {
      seekLivePlayback(target.position);
    }
    return true;
  }, [goLive, readLiveTimeline, seekLivePlayback]);

  useEffect(() => {
    if (!liveTimeshiftEnabled || !canControlPlayback) return;
    const handleTimeshiftKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        isEditableShortcutTarget(event.target as HTMLElement | null)
      ) {
        return;
      }
      if (document.querySelector('.annual-review')) return;
      const role = (event.target as HTMLElement | null)?.getAttribute?.('role');
      if (role === 'tab' || role === 'radio' || role === 'menuitemradio') return;

      if (event.key === 'ArrowLeft') {
        if (rewindLivePlayback() || isImmersive) {
          event.preventDefault();
        }
      } else if (event.key === 'ArrowRight') {
        if (forwardLivePlayback() || isImmersive) {
          event.preventDefault();
        }
      }
    };
    window.addEventListener('keydown', handleTimeshiftKeyDown);
    return () => window.removeEventListener('keydown', handleTimeshiftKeyDown);
  }, [canControlPlayback, forwardLivePlayback, isImmersive, liveTimeshiftEnabled, rewindLivePlayback]);

  const focusTransportAfterTimeshiftClose = useCallback(() => {
    if (rewindButtonRef.current && !rewindButtonRef.current.disabled) {
      rewindButtonRef.current.focus();
    } else {
      playPauseButtonRef.current?.focus();
    }
  }, []);

  useEffect(() => {
    // Buffer pressure belongs to one source only: a channel that needed a
    // deeper buffer starts there again on the next tuning, while its problems
    // never leak into the following channel.
    const sourceUrl = channel.streamUrl;
    adaptiveBufferLevelRef.current = getRememberedAdaptiveBufferLevel(sourceUrl, window.localStorage);
    stallEventsRef.current = [];
    lastAdaptiveStallAtRef.current = null;

    const decayTimer = window.setInterval(() => {
      const lastStallAt = lastAdaptiveStallAtRef.current;
      if (!lastStallAt || Date.now() - lastStallAt < ADAPTIVE_BUFFER_DECAY_MS) return;
      if (adaptiveBufferLevelRef.current > 0) {
        adaptiveBufferLevelRef.current = (adaptiveBufferLevelRef.current - 1) as AdaptiveBufferLevel;
        lastAdaptiveStallAtRef.current = Date.now();
        applyLiveBufferProfiles(0);
      }
    }, 60_000);

    return () => {
      window.clearInterval(decayTimer);
      rememberAdaptiveBufferLevel(sourceUrl, adaptiveBufferLevelRef.current, window.localStorage);
    };
  }, [applyLiveBufferProfiles, channel.streamUrl]);

  useEffect(() => {
    let cancelled = false;
    void window.electron.getRecordingState()
      .then(state => { if (!cancelled) setRecordingState(state); })
      .catch(() => {});
    const unsubscribe = window.electron.onRecordingStateChange(setRecordingState);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (recordingState.status !== 'recording' && recordingState.status !== 'finalizing') return;
    const timer = window.setInterval(() => {
      setRecordingClock(Date.now());
      void window.electron.getRecordingState()
        .then(setRecordingState)
        .catch(() => {});
    }, 1000);
    return () => window.clearInterval(timer);
  }, [recordingState.status]);

  const showMediaNotice = useCallback((message: string) => {
    if (mediaNoticeTimerRef.current !== null) window.clearTimeout(mediaNoticeTimerRef.current);
    setMediaNotice(message);
    mediaNoticeTimerRef.current = window.setTimeout(() => {
      mediaNoticeTimerRef.current = null;
      setMediaNotice('');
    }, 3500);
  }, []);

  useEffect(() => () => {
    if (mediaNoticeTimerRef.current !== null) window.clearTimeout(mediaNoticeTimerRef.current);
  }, []);

  const toggleRecording = useCallback(async () => {
    if (recordingState.status === 'finalizing') return;
    try {
      if (recordingState.status === 'recording') {
        setRecordingState(current => ({ ...current, status: 'finalizing' }));
        const state = await window.electron.stopSourceRecording();
        setRecordingState(state);
        if (state.status !== 'completed') {
          throw new Error(state.error || 'Recording could not be finalized.');
        }
        showMediaNotice('MKV recording saved.');
        return;
      }
      const relay = playbackRelayRef.current?.sourceUrl === channel.streamUrl ? playbackRelayRef.current : null;
      const result = await window.electron.startSourceRecording({
        sourceUrl: channel.streamUrl,
        channelName: channel.name,
        relayId: relay?.id || null
      });
      if (!result.ok) throw new Error(result.error || 'Recording could not start.');
      showMediaNotice('Recording started.');
    } catch (error) {
      console.error('[VideoPlayer] Recording action failed:', error);
      showMediaNotice(error instanceof Error ? error.message : 'Recording action failed.');
    }
  }, [channel.name, channel.streamUrl, recordingState.status, showMediaNotice]);

  const captureFrame = useCallback(async () => {
    const video = videoRef.current;
    if (!video) return;
    setIsCapturing(true);
    try {
      if (video.videoWidth <= 0 || video.videoHeight <= 0) throw new Error('No video frame is available yet.');
      let result;
      try {
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Canvas is not available.');
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        result = await window.electron.capturePlaybackFrame({
          channelName: channel.name,
          pngDataUrl: canvas.toDataURL('image/png')
        });
      } catch (error) {
        if (!(error instanceof DOMException) || error.name !== 'SecurityError') throw error;
        setIsCapturing(true);
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        const rect = video.getBoundingClientRect();
        result = await window.electron.capturePlaybackFrame({
          bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          channelName: channel.name
        });
      }
      if (!result.ok) throw new Error(result.error || 'Screenshot could not be saved.');
      showMediaNotice(result.error || 'Screenshot saved and copied to the clipboard.');
    } catch (error) {
      showMediaNotice(error instanceof Error ? error.message : 'Screenshot failed.');
    } finally {
      setIsCapturing(false);
    }
  }, [channel.name, showMediaNotice]);

  useEffect(() => {
    void window.electron.setPlaybackActive(true);
    return () => {
      void window.electron.setPlaybackActive(false);
    };
  }, []);

  const clearControlsHideTimer = useCallback(() => {
    if (controlsHideTimerRef.current !== null) {
      window.clearTimeout(controlsHideTimerRef.current);
      controlsHideTimerRef.current = null;
    }
  }, []);

  const revealImmersiveControls = useCallback(() => {
    if (!immersiveControlsVisibleRef.current) {
      immersiveControlsVisibleRef.current = true;
      setAreImmersiveControlsVisible(true);
    }
    clearControlsHideTimer();

    if (!isImmersive) return;

    controlsHideTimerRef.current = window.setTimeout(() => {
      immersiveControlsVisibleRef.current = false;
      setAreImmersiveControlsVisible(false);
      controlsHideTimerRef.current = null;
    }, IMMERSIVE_CONTROLS_AUTO_HIDE_MS);
  }, [clearControlsHideTimer, isImmersive]);

  useEffect(() => {
    clearControlsHideTimer();

    if (!isImmersive) {
      immersiveControlsVisibleRef.current = true;
      return;
    }

    // Restart auto-hide even when entering fullscreen from the already expanded player.
    const revealTimer = window.setTimeout(revealImmersiveControls, 0);

    return () => {
      window.clearTimeout(revealTimer);
      clearControlsHideTimer();
    };
  }, [clearControlsHideTimer, isFullscreen, isImmersive, revealImmersiveControls]);

  useEffect(() => {
    if (!isImmersive) return;

    window.addEventListener('keydown', revealImmersiveControls);
    return () => window.removeEventListener('keydown', revealImmersiveControls);
  }, [isImmersive, revealImmersiveControls]);

  useEffect(() => {
    if (!isQualityOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsQualityOpen(false);
    };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [isQualityOpen]);

  const cleanupPlayers = useCallback(() => {
    if (hlsRef.current) {
      try {
        hlsRef.current.destroy();
      } catch {
        // Best-effort cleanup during channel switches.
      }
      hlsRef.current = null;
    }
    if (mpegtsRef.current) {
      try {
        mpegtsRef.current.pause();
        mpegtsRef.current.unload();
        mpegtsRef.current.detachMediaElement();
        mpegtsRef.current.destroy();
      } catch {
        // Best-effort cleanup during channel switches.
      }
      mpegtsRef.current = null;
    }
    if (playerRef.current) {
      try {
        playerRef.current.destroy();
      } catch {
        // Best-effort cleanup
      }
      playerRef.current = null;
    }
    const video = videoRef.current;
    if (video) {
      try {
        video.pause();
        video.src = '';
        video.removeAttribute('src');
        video.load();
      } catch {
        // Best-effort cleanup during channel switches.
      }
    }
  }, []);

  // Format program times
  const formatTime = (isoString: string) => {
    try {
      const date = new Date(isoString);
      return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  };

  // Re-sync video volume when prop changes
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.volume = volume / 100;
    }
  }, [volume]);

  // Periodic video state debugger for console troubleshooting
  useEffect(() => {
    if (window.localStorage.getItem('debugVideo') !== '1') return;

    const logTimer = setInterval(() => {
      const video = videoRef.current;
      if (video) {
        const bufferedRanges = [];
        for (let i = 0; i < video.buffered.length; i++) {
          bufferedRanges.push(`[${video.buffered.start(i).toFixed(2)}, ${video.buffered.end(i).toFixed(2)}]`);
        }
        console.log(`[Video State Debug] paused=${video.paused}, currentTime=${video.currentTime.toFixed(2)}, readyState=${video.readyState}, buffered=[${bufferedRanges.join(', ')}], error=${video.error ? video.error.code : 'none'}`);
      }
    }, 10000);
    return () => clearInterval(logTimer);
  }, []);

  // Main playback logic
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    // Reset session bytes tracking
    bytesRef.current = 0;
    userPausedRef.current = false;
    delayedPlaybackRef.current = false;
    video.autoplay = true;
    video.playbackRate = 1;
    mpegtsSpeedKbpsRef.current = null;
    connectionSpeedKbpsRef.current = 0;
    isLocalProxyPlaybackRef.current = false;
    lastTimeRef.current = Date.now();
    setBufferingText('Opening stream');
    setIsPlaying(false);
    setIsUserPaused(false);
    setDelayedSession({ session: sessionId, delayed: false });
    setIsBuffering(true);
    setPlaybackStatus('starting');
    setPlaybackFailure(null);
    setPlaybackAttempts([]);

    // Clean up previous instances
    cleanupPlayers();
    mpegtsMediaCodecsRef.current = { videoCodec: '', audioCodec: '' };
    const initialPlaybackQuality = video.getVideoPlaybackQuality?.();
    sessionTelemetryRef.current = {
      sessionId,
      baselineDroppedFrames: initialPlaybackQuality?.droppedVideoFrames ?? 0,
      baselineTotalFrames: initialPlaybackQuality?.totalVideoFrames ?? 0,
      droppedFrames: 0,
      totalVideoFrames: 0,
      videoHeight: 0,
      fps: 0,
      videoCodec: '',
      audioCodec: '',
      fallbackCount: 0,
      timeshiftUsed: false,
      splitViewUsed: isSplitViewRef.current,
      fullscreenUsed: isFullscreenRef.current,
      pipUsed: document.pictureInPictureElement === video
    };
    sessionIdRef.current = sessionId;
    emitSessionMetrics();

    let isCancelled = false;
    let hasStartedPlayback = false;
    let startupTimer: number | null = null;
    let proxyTrafficTimer: number | null = null;
    let lastProxyTrafficBytes: number | null = null;
    let bufferingIndicatorTimer: number | null = null;
    let suppressVideoError = false;
    let copyProxyAttempted = false;
    let vlcProxyStartedThisRun = false;
    let hardwareProxyAttempted = false;
    let currentProxyMode: VlcProxyMode | null = null;
    let currentEngine: PlaybackAttempt['engine'] | null = null;
    let activeAttemptId = 0;
    let startupAttemptStartedAt = Date.now();
    let firstStartupDataAt: number | null = null;
    let lastStartupDataAt: number | null = null;
    let startupFallback: (() => void | Promise<void>) | null = null;
    let attempts: PlaybackAttempt[] = [];
    let recoveringFromStall = false;
    let rebufferTimer: number | null = null;
    let activeTargetBoostSeconds = 0;
    let stallRecoveryBoostTimer: number | null = null;
    let performedLiveEdgeJoin = false;

    const publishAttempts = () => setPlaybackAttempts(attempts.map(attempt => ({ ...attempt })));
    const isCurrentAttempt = (attemptId: number) => !isCancelled && activeAttemptId === attemptId;
    const clearProxyTrafficPolling = () => {
      if (proxyTrafficTimer !== null) {
        window.clearInterval(proxyTrafficTimer);
        proxyTrafficTimer = null;
      }
      lastProxyTrafficBytes = null;
    };
    const failPendingAttempt = (message: string) => {
      const active = attempts.at(-1);
      if (!active || active.result !== 'pending') return;
      active.result = 'failed';
      active.durationMs = Math.max(0, Date.now() - Date.parse(active.startedAtUtc));
      active.failureCode = classifyPlaybackFailure(message);
      publishAttempts();
    };
    const beginAttempt = (engine: PlaybackAttempt['engine']) => {
      failPendingAttempt('Playback engine fallback');
      clearProxyTrafficPolling();
      activeAttemptId += 1;
      currentEngine = engine;
      startupAttemptStartedAt = Date.now();
      firstStartupDataAt = null;
      lastStartupDataAt = null;
      attempts = [...attempts, { engine, startedAtUtc: new Date().toISOString(), result: 'pending' }];
      if (attempts.length > 1) {
        sessionTelemetryRef.current.fallbackCount = Math.max(
          sessionTelemetryRef.current.fallbackCount,
          attempts.length - 1
        );
        emitSessionMetrics();
      }
      publishAttempts();
      return activeAttemptId;
    };

    const sourceUrl = channel.streamUrl;
    const isHls = isHlsStreamUrl(sourceUrl);
    const isNativeMediaFile = isDirectMediaFileUrl(sourceUrl);
    const isMpegTs = !isHls && !isNativeMediaFile;
    const streamKind: PlaybackStreamKind = isHls ? 'hls' : (isMpegTs ? 'mpegts' : 'native');
    const qualityLabel = getChannelQualityLabel(channel.name, qualityMappings);
    const shouldUseFastFallback = qualityLabel === 'FHD' || qualityLabel === 'HEVC' || qualityLabel === '4K';
    let activeRelayId: string | null = null;
    let activeRelayUrl: string | null = null;
    const playbackReporter = createPlaybackSessionReporter(
      sessionId,
      (reportedSessionId, event) => onPlaybackEventRef.current?.(reportedSessionId, event)
    );
    playbackReporterRef.current = playbackReporter;

    const getCurrentStreamMode = () => currentProxyMode
      || (isHls ? 'hls' : (isNativeMediaFile ? 'native' : (activeRelayId ? 'mpegts-relay' : 'direct')));

    const clearStartupTimer = () => {
      if (startupTimer !== null) {
        window.clearTimeout(startupTimer);
        startupTimer = null;
      }
    };

    const clearBufferingIndicatorTimer = () => {
      if (bufferingIndicatorTimer !== null) {
        window.clearTimeout(bufferingIndicatorTimer);
        bufferingIndicatorTimer = null;
      }
    };

    const clearRebufferTimer = () => {
      if (rebufferTimer !== null) {
        window.clearInterval(rebufferTimer);
        rebufferTimer = null;
      }
    };

    const showBufferingIndicator = (text = 'Buffering') => {
      clearBufferingIndicatorTimer();

      if (!hasStartedPlayback) {
        setBufferingText(text);
        setIsBuffering(true);
        setPlaybackStatus('starting');
        return;
      }

      bufferingIndicatorTimer = window.setTimeout(() => {
        if (isCancelled) return;
        setBufferingText(text);
        setIsBuffering(true);
        setPlaybackStatus('buffering');
      }, TRANSIENT_BUFFERING_INDICATOR_DELAY_MS);
    };

    const markPlaybackFailed = (message = 'Playback error') => {
      if (isCancelled) return;
      clearStartupTimer();
      clearProxyTrafficPolling();
      clearBufferingIndicatorTimer();
      clearRebufferTimer();
      setIsBuffering(false);
      setBufferingText(message);
      setIsPlaying(false);
      failPendingAttempt(message);
      const code = classifyPlaybackFailure(message);
      setPlaybackStatus('failed');
      setPlaybackFailure({ code, message: playbackFailureMessage(code), attempts: attempts.map(attempt => ({ ...attempt })) });
      mediaSessionCoordinator.updatePlaybackState('live', 'none', null);
      playbackReporter.failure(message);
    };

    const resetForRetry = () => {
      suppressVideoError = true;
      clearRebufferTimer();
      cleanupPlayers();
      window.setTimeout(() => {
        suppressVideoError = false;
      }, 0);
    };

    const playAttachedMedia = () => {
      if (userPausedRef.current) return;
      const playPromise = video.play();
      if (playPromise) {
        playPromise.catch((e: unknown) => {
          const err = e as Error;
          console.warn('[VideoPlayer] Direct/HLS Autoplay prevented:', {
            name: err?.name,
            message: err?.message,
            stack: err?.stack
          });
          if (!isCancelled && !hasStartedPlayback && err?.name !== 'AbortError') {
            setIsBuffering(false);
            setBufferingText('Click to start playback');
          }
        });
      }
    };

    const playElementUrl = (url: string) => {
      video.src = url;
      playAttachedMedia();
    };

    const getStartupProfile = (): PlaybackStartupProfile => {
      if (currentProxyMode) return 'proxy';
      return shouldUseFastFallback ? 'fast-fallback' : 'default';
    };

    const scheduleStartupCheck = () => {
      clearStartupTimer();
      const scheduledAttemptId = activeAttemptId;
      const now = Date.now();
      const snapshot = {
        now,
        attemptStartedAt: startupAttemptStartedAt,
        firstDataAt: firstStartupDataAt,
        lastDataAt: lastStartupDataAt,
        hasFirstFrame: hasStartedPlayback,
        profile: getStartupProfile()
      };
      const delay = nextPlaybackStartupCheckDelay(snapshot);
      if (delay === null) return;
      startupTimer = window.setTimeout(() => {
        if (!isCurrentAttempt(scheduledAttemptId) || hasStartedPlayback) return;
        const action = evaluatePlaybackStartup({
          now: Date.now(),
          attemptStartedAt: startupAttemptStartedAt,
          firstDataAt: firstStartupDataAt,
          lastDataAt: lastStartupDataAt,
          hasFirstFrame: hasStartedPlayback,
          profile: getStartupProfile()
        });
        if (action === 'fallback' && startupFallback) {
          void startupFallback();
        } else if (action === 'network-error') {
          if (currentProxyMode && startupFallback) {
            void startupFallback();
            return;
          }
          markPlaybackFailed('No stream network data received');
        } else {
          scheduleStartupCheck();
        }
      }, delay);
    };

    const armStartupTimeout = (onFallback: () => void | Promise<void>) => {
      const fallbackAttemptId = activeAttemptId;
      startupFallback = () => {
        if (!isCurrentAttempt(fallbackAttemptId)) return;
        return onFallback();
      };
      scheduleStartupCheck();
    };

    const noteStartupData = (attemptId = activeAttemptId) => {
      if (!isCurrentAttempt(attemptId) || hasStartedPlayback) return;
      const now = Date.now();
      if (firstStartupDataAt === null) firstStartupDataAt = now;
      lastStartupDataAt = now;
      scheduleStartupCheck();
    };

    const startProxyTrafficPolling = (attemptId: number) => {
      clearProxyTrafficPolling();
      const poll = async () => {
        if (!isCurrentAttempt(attemptId) || hasStartedPlayback) {
          clearProxyTrafficPolling();
          return;
        }
        try {
          const bytes = Number(await window.electron.getProxyTraffic());
          if (!Number.isFinite(bytes) || bytes < 0) return;
          if (lastProxyTrafficBytes === null) {
            lastProxyTrafficBytes = bytes;
            if (bytes > 0) noteStartupData(attemptId);
            return;
          }
          if (bytes > lastProxyTrafficBytes) {
            lastProxyTrafficBytes = bytes;
            noteStartupData(attemptId);
          }
        } catch (error) {
          console.warn('[VideoPlayer] Failed to poll proxy startup traffic:', error);
        }
      };
      void poll();
      proxyTrafficTimer = window.setInterval(() => {
        void poll();
      }, 250);
    };

    const ensurePlaybackRelay = async () => {
      if (activeRelayId && activeRelayUrl) return { relayId: activeRelayId, url: activeRelayUrl };
      const relayResult = await window.electron.startPlaybackRelay(sourceUrl);
      if (!relayResult.ok || !relayResult.relayId || !relayResult.url) {
        throw new Error(relayResult.error || 'The live stream relay could not start.');
      }
      activeRelayId = relayResult.relayId;
      activeRelayUrl = relayResult.url;
      playbackRelayRef.current = { id: activeRelayId, url: activeRelayUrl, sourceUrl };
      return { relayId: activeRelayId, url: activeRelayUrl };
    };

    const startMpegTsPlayback = async (
      url: string,
      allowVlcFallback: boolean,
      proxyMode: VlcProxyMode | null = null
    ) => {
      const attemptId = activeAttemptId;
      currentProxyMode = proxyMode;
      isLocalProxyPlaybackRef.current = proxyMode !== null;
      setBufferingText('Opening stream');
      setIsBuffering(true);

      const mpegts = await loadMpegTsModule();
      if (!isCurrentAttempt(attemptId)) return;

      if (!mpegts.isSupported()) {
        if (allowVlcFallback && !copyProxyAttempted) {
          void startVlcProxyPlayback('Starting compatibility video engine...', false, 'copy');
          return;
        }
        if (proxyMode === 'copy' && !hardwareProxyAttempted) {
          void startVlcProxyPlayback('Retrying with GPU video engine...', false, 'hardware');
          return;
        }
        playElementUrl(url);
        armStartupTimeout(() => markPlaybackFailed('Stream data could not be decoded'));
        return;
      }

      const player = mpegts.createPlayer({
        type: 'mpegts',
        url,
        isLive: true
      }, {
        ...buildMpegTsBufferConfig(adaptiveBufferLevelRef.current, liveTimeshiftEnabledRef.current),
        enableWorker: true,
        lazyLoad: false,
        fixAudioTimestampGap: true
      });

      mpegtsRef.current = player;
      player.attachMediaElement(video);
      player.load();
      if (delayedPlaybackRef.current) applyLiveBufferProfiles();
      const playPromise = userPausedRef.current ? undefined : player.play();
      if (playPromise) {
        playPromise.catch((e: unknown) => {
          if (!isCurrentAttempt(attemptId)) return;
          const err = e as Error;
          console.warn(`[VideoPlayer] MPEG-TS play() rejected (${err?.name || 'UnknownError'}): ${err?.message || 'No error message'}`);
          if (!isCancelled && !hasStartedPlayback && err?.name !== 'AbortError') {
            setIsBuffering(false);
            setBufferingText('Click to start playback');
          }
        });
      }

      player.on(mpegts.Events.MEDIA_INFO, (mediaInfo) => {
        if (!isCurrentAttempt(attemptId)) return;
        const detectedVideoCodec = typeof mediaInfo.videoCodec === 'string' ? mediaInfo.videoCodec.trim() : '';
        const detectedAudioCodec = typeof mediaInfo.audioCodec === 'string' ? mediaInfo.audioCodec.trim() : '';
        if (detectedVideoCodec || detectedAudioCodec) {
          mpegtsMediaCodecsRef.current = {
            videoCodec: detectedVideoCodec || mpegtsMediaCodecsRef.current.videoCodec,
            audioCodec: detectedAudioCodec || mpegtsMediaCodecsRef.current.audioCodec
          };
          if (detectedVideoCodec) sessionTelemetryRef.current.videoCodec = detectedVideoCodec;
          if (detectedAudioCodec) sessionTelemetryRef.current.audioCodec = detectedAudioCodec;
          emitSessionMetrics();
        }
        if (!allowVlcFallback || copyProxyAttempted) return;
        
        // If audio is present but not a supported format (like AC3/EAC3 or MP3 in some Chromium builds), fallback to VLC
        const codecStr = mediaInfo.audioCodec ? mediaInfo.audioCodec.toLowerCase() : '';
        const audioUnsupported = mediaInfo.hasAudio && codecStr && !codecStr.includes('aac') && !codecStr.includes('mp4a');
        
        if (audioUnsupported) {
          console.warn(`Unsupported audio codec (${mediaInfo.audioCodec}), falling back to low CPU proxy`);
          window.setTimeout(() => {
            if (!isCurrentAttempt(attemptId)) return;
            void startVlcProxyPlayback('Starting compatibility video engine...', false, 'copy');
          }, 0);
        }
      });

      player.on(mpegts.Events.STATISTICS_INFO, (statisticsInfo: { speed?: number }) => {
        if (!isCurrentAttempt(attemptId)) return;
        const speedKBps = Number(statisticsInfo.speed);
        if (!Number.isFinite(speedKBps) || speedKBps <= 0) return;
        noteStartupData(attemptId);
        mpegtsSpeedKbpsRef.current = speedKBps * 8;
      });

      player.on(mpegts.Events.ERROR, (type, detail, info) => {
        if (!isCurrentAttempt(attemptId)) return;
        console.error('MPEGTS error:', type, detail, info);
        const errorText = `${String(type)} ${String(detail)}`.toLowerCase();
        if (errorText.includes('network') && !hasStartedPlayback && tryProxyRecovery('Retrying through compatibility video engine...')) {
          return;
        }
        if (errorText.includes('network')) {
          markPlaybackFailed('Stream network error');
          return;
        }
        if (proxyMode === 'copy' && !hardwareProxyAttempted) {
          window.setTimeout(() => {
            if (!isCurrentAttempt(attemptId)) return;
            void startVlcProxyPlayback('Retrying with GPU video engine...', false, 'hardware');
          }, 0);
          return;
        }
        if (proxyMode === 'hardware' && !copyProxyAttempted) {
          window.setTimeout(() => {
            if (!isCurrentAttempt(attemptId)) return;
            void startVlcProxyPlayback('Retrying through compatibility video engine...', false, 'copy');
          }, 0);
          return;
        }
        if (allowVlcFallback && !copyProxyAttempted) {
          window.setTimeout(() => {
            if (!isCurrentAttempt(attemptId)) return;
            void startVlcProxyPlayback('Starting compatibility video engine...', false, 'copy');
          }, 0);
          return;
        }
        if (allowVlcFallback && !hardwareProxyAttempted) {
          window.setTimeout(() => {
            if (!isCurrentAttempt(attemptId)) return;
            void startVlcProxyPlayback('Starting GPU video engine...', false, 'hardware');
          }, 0);
          return;
        }
        markPlaybackFailed();
      });

      armStartupTimeout(() => {
        if (proxyMode === 'copy' && !hardwareProxyAttempted) {
          return startVlcProxyPlayback('Retrying with GPU video engine...', false, 'hardware');
        }
        if (proxyMode === 'hardware' && !copyProxyAttempted) {
          return startVlcProxyPlayback('Retrying through compatibility video engine...', false, 'copy');
        }
        if (allowVlcFallback && !copyProxyAttempted) {
          return startVlcProxyPlayback('Starting compatibility video engine...', false, 'copy');
        }
        if (allowVlcFallback && !hardwareProxyAttempted) {
          return startVlcProxyPlayback('Starting GPU video engine...', false, 'hardware');
        }
        markPlaybackFailed('Playback timeout');
      });
    };

    const startVlcProxyPlayback = async (
      message: string,
      allowDirectFallback: boolean,
      mode: VlcProxyMode = 'copy'
    ) => {
      if (isCancelled) return;
      if (mode === 'copy' && copyProxyAttempted) return;
      if (mode === 'hardware' && hardwareProxyAttempted) return;

      if (import.meta.env.DEV) console.warn(`[VideoPlayer] Requesting FFmpeg ${mode} proxy`);
      if (mode === 'copy') {
        copyProxyAttempted = true;
      } else {
        hardwareProxyAttempted = true;
      }
      const attemptId = beginAttempt(mode === 'copy' ? 'proxy-copy' : 'proxy-hardware');
      setPlaybackStatus('recovering');
      clearStartupTimer();
      resetForRetry();
      setBufferingText(message);
      setIsBuffering(true);

      if (isMpegTs && !activeRelayId) {
        try {
          await ensurePlaybackRelay();
        } catch (error) {
          console.warn('[VideoPlayer] Proxy will start without shared playback relay:', error);
        }
      }

      const proxyResult = normalizeProxyStartResult(await window.electron.startVlcProxy(sourceUrl, { mode, relayId: activeRelayId }));
      if (!isCurrentAttempt(attemptId)) return;
      if (proxyResult.ok && proxyResult.url) vlcProxyStartedThisRun = true;

      if (!proxyResult.ok || !proxyResult.url) {
        if (allowDirectFallback) {
          console.warn('[VideoPlayer] VLC proxy unavailable, falling back to direct MPEG-TS playback');
          void startMpegTsPlayback(activeRelayUrl || sourceUrl, false);
          return;
        }

        if (getRememberedPlaybackEngine(sourceUrl, window.localStorage) === `proxy-${mode}`) {
          forgetRememberedPlaybackEngine(sourceUrl, window.localStorage);
          if (isHls) {
            beginAttempt('hls');
            void startHlsPlayback();
          } else if (isMpegTs) {
            beginAttempt('mpegts');
            void startMpegTsPlayback(activeRelayUrl || sourceUrl, true);
          } else {
            beginAttempt('native');
            playElementUrl(sourceUrl);
            armStartupTimeout(() => startVlcProxyPlayback(
              'Retrying through compatibility video engine...',
              false,
              mode === 'copy' ? 'hardware' : 'copy'
            ));
          }
          return;
        }

        markPlaybackFailed(proxyResult.error || 'Compatibility proxy failed');
        return;
      }

      console.warn('[VideoPlayer] Playing FFmpeg proxy stream via mpegts.js...');
      void startMpegTsPlayback(proxyResult.url, false, mode);
      startProxyTrafficPolling(attemptId);
    };

    const tryProxyRecovery = (message: string) => {
      if (currentProxyMode === 'copy' && !hardwareProxyAttempted) {
        void startVlcProxyPlayback('Retrying with GPU video engine...', false, 'hardware');
        return true;
      }
      if (currentProxyMode === 'hardware' && !copyProxyAttempted) {
        void startVlcProxyPlayback(message, false, 'copy');
        return true;
      }
      if (!copyProxyAttempted) {
        void startVlcProxyPlayback(message, false, 'copy');
        return true;
      }
      if (!hardwareProxyAttempted) {
        void startVlcProxyPlayback('Retrying with GPU video engine...', false, 'hardware');
        return true;
      }
      return false;
    };

    const startHlsPlayback = async () => {
      const attemptId = activeAttemptId;
      setBufferingText('Opening stream');
      setIsBuffering(true);

      const Hls = await loadHlsModule();
      if (!isCurrentAttempt(attemptId)) return;

      if (Hls.isSupported()) {
        const hls = new Hls({
          ...buildHlsBufferConfig(adaptiveBufferLevelRef.current, delayedPlaybackRef.current, liveTimeshiftEnabledRef.current),
          ...HLS_QUALITY_CONFIG,
          startLevel: -1,
          maxBufferSize: 60 * 1000 * 1000,
          maxBufferHole: 0.5,
          nudgeOffset: 0.2,
          nudgeMaxRetry: 5,
          enableWorker: true
        });
        hlsRef.current = hls;
        hls.loadSource(sourceUrl);
        hls.attachMedia(video);
        
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (!isCurrentAttempt(attemptId)) return;
          playAttachedMedia();
        });
        
        hls.on(Hls.Events.FRAG_LOADED, (_event, data) => {
          if (!isCurrentAttempt(attemptId)) return;
          noteStartupData(attemptId);
          bytesRef.current += data.payload.byteLength;
          onRecordSessionBytesRef.current(sessionId, bytesRef.current, 'network');
        });

        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!isCurrentAttempt(attemptId)) return;
          if (!data.fatal) return;

          console.error('Fatal HLS error:', data);
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && !hasStartedPlayback && tryProxyRecovery('Retrying through compatibility video engine...')) {
            return;
          }
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            markPlaybackFailed('Stream network error');
            return;
          }
          void startVlcProxyPlayback('Retrying through compatibility video engine...', false, 'copy');
        });

        armStartupTimeout(() => startVlcProxyPlayback('Retrying through compatibility video engine...', false, 'copy'));
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        playElementUrl(sourceUrl);
        armStartupTimeout(() => startVlcProxyPlayback('Retrying through compatibility video engine...', false, 'copy'));
      } else {
        void startVlcProxyPlayback('Starting compatibility video engine...', false, 'copy');
      }
    };

    const startInitialEngine = (engine: PlaybackEngine) => {
      if (engine === 'proxy-copy' || engine === 'proxy-hardware') {
        const message = getRememberedPlaybackEngine(sourceUrl, window.localStorage) === engine
          ? 'Opening with the last working video engine...'
          : 'Opening with GPU video engine...';
        void startVlcProxyPlayback(message, false, engine === 'proxy-copy' ? 'copy' : 'hardware');
        return;
      }

      if (engine === 'hls') {
        beginAttempt('hls');
        void startHlsPlayback();
        return;
      }

      if (engine === 'mpegts') {
        beginAttempt('mpegts');
        void (async () => {
          try {
            const relay = await ensurePlaybackRelay();
            if (isCancelled) return;
            void startMpegTsPlayback(relay.url, true);
          } catch (error) {
            console.warn('[VideoPlayer] Playback relay unavailable, falling back to direct MPEG-TS playback:', error);
            if (!isCancelled) void startMpegTsPlayback(sourceUrl, true);
          }
        })();
        return;
      }

      beginAttempt('native');
      playElementUrl(sourceUrl);
      armStartupTimeout(() => startVlcProxyPlayback('Retrying through compatibility video engine...', false, 'copy'));
    };

    const setupPlayer = () => {
      startInitialEngine(chooseInitialPlaybackEngine({
        sourceUrl,
        streamKind,
        qualityLabel,
        platform: window.electron.platform,
        storage: window.localStorage
      }));
    };

    const jumpBufferGaps = () => {
      if (!video || video.buffered.length === 0) return;
      const currentTime = video.currentTime;
      
      // 1. Check if we are behind the first buffered range (classic PTS gap at startup)
      const firstStart = video.buffered.start(0);
      if (currentTime < firstStart - 0.1) {
        console.warn(`[Gap Skipper] Jumping to start of first buffer range: ${currentTime.toFixed(2)} -> ${(firstStart + 0.2).toFixed(2)}`);
        video.currentTime = firstStart + 0.2;
        return;
      }
      
      // 2. Check if we are stuck in a gap between buffered ranges, or right at the end of a range with a new range starting soon
      for (let i = 0; i < video.buffered.length; i++) {
        const start = video.buffered.start(i);
        const end = video.buffered.end(i);
        
        // If we are currently inside this buffered range, check if we are near the end of it and the next range starts soon
        if (currentTime >= start && currentTime <= end) {
          if (end - currentTime < 0.3 && i + 1 < video.buffered.length) {
            const nextStart = video.buffered.start(i + 1);
            const gapSize = nextStart - end;
            if (gapSize > 0 && gapSize <= 1.5) {
              console.warn(`[Gap Skipper] Jumping over gap between ranges ${i} and ${i+1}: ${currentTime.toFixed(2)} -> ${(nextStart + 0.2).toFixed(2)} (gap: ${gapSize.toFixed(2)}s)`);
              video.currentTime = nextStart + 0.2;
              return;
            }
          }
        }
        
        // If we are in a gap between range i-1 and range i
        if (i > 0) {
          const prevEnd = video.buffered.end(i - 1);
          if (currentTime > prevEnd && currentTime < start) {
            const gapSize = start - prevEnd;
            if (gapSize > 0 && gapSize <= 1.5) {
              console.warn(`[Gap Skipper] Jumping over gap from within gap: ${currentTime.toFixed(2)} -> ${(start + 0.2).toFixed(2)} (gap: ${gapSize.toFixed(2)}s)`);
              video.currentTime = start + 0.2;
              return;
            }
          }
        }
      }
    };

    const clearStallRecoveryBoost = () => {
      if (stallRecoveryBoostTimer !== null) {
        window.clearTimeout(stallRecoveryBoostTimer);
        stallRecoveryBoostTimer = null;
      }
      activeTargetBoostSeconds = 0;
    };

    const increaseAdaptiveBufferIfNeeded = () => {
      const now = Date.now();
      lastAdaptiveStallAtRef.current = now;
      const { windowMs, threshold } = adaptiveEscalationThreshold(adaptiveBufferLevelRef.current);
      const nextBufferState = nextAdaptiveBufferState({
        now,
        currentLevel: adaptiveBufferLevelRef.current,
        stallEvents: stallEventsRef.current,
        hasStartedPlayback,
        windowMs,
        threshold
      });

      adaptiveBufferLevelRef.current = nextBufferState.level;
      stallEventsRef.current = nextBufferState.stallEvents;
      if (!nextBufferState.increased) return;
      setBufferingText('Increasing live buffer');
      rememberAdaptiveBufferLevel(sourceUrl, adaptiveBufferLevelRef.current, window.localStorage);
      applyLiveBufferProfiles(activeTargetBoostSeconds);
      emitSessionMetrics();
    };

    const refillBeforeResuming = () => {
      const targetSeconds = REBUFFER_TARGET_SECONDS[adaptiveBufferLevelRef.current];
      if (targetSeconds === 0 || bufferedSecondsAhead(video) >= targetSeconds) return;

      video.pause();
      const deadline = performance.now() + REBUFFER_MAX_WAIT_MS;
      rebufferTimer = window.setInterval(() => {
        const ready = video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA
          && bufferedSecondsAhead(video) >= targetSeconds;
        if (!ready && performance.now() < deadline) return;
        clearRebufferTimer();
        playAttachedMedia();
      }, REBUFFER_CHECK_INTERVAL_MS);
    };

    const joinLiveEdgeOnce = () => {
      if (performedLiveEdgeJoin || delayedPlaybackRef.current || !mpegtsRef.current || video.buffered.length === 0) return;
      performedLiveEdgeJoin = true;
      const targetLatency = MPEGTS_BUFFER_PROFILES[adaptiveBufferLevelRef.current].liveSyncTargetLatency;
      const bufferedEnd = video.buffered.end(video.buffered.length - 1);
      const latency = bufferedEnd - video.currentTime;
      if (latency <= targetLatency + 3) return;
      // A relay replay (engine fallback or retry on the same channel) hands
      // mpegts.js seconds of back-buffer; jump once to the live target
      // instead of playing through it.
      video.currentTime = bufferedEnd - (targetLatency + 1);
    };

    // Video events listeners
    const handlePlaying = () => {
      if (video.paused) return;
      console.log('[VideoPlayer] Video playing event fired. Playback successfully started.');
      hasStartedPlayback = true;
      userPausedRef.current = false;
      setIsUserPaused(false);
      clearStartupTimer();
      clearProxyTrafficPolling();
      clearBufferingIndicatorTimer();
      clearRebufferTimer();
      setIsPlaying(true);
      setIsBuffering(false);
      setBufferingText('Playing');
      setPlaybackStatus('playing');
      setPlaybackFailure(null);
      mediaSessionCoordinator.updatePlaybackState(
        'live',
        'playing',
        buildProgrammePositionState(currentProgramRef.current, Date.now())
      );
      if (recoveringFromStall) {
        // Right after a stall the stream is at its most fragile: accept a
        // little extra latency for a short window, then let rate catch-up
        // hand it back smoothly instead of hard-seeking.
        recoveringFromStall = false;
        clearStallRecoveryBoost();
        activeTargetBoostSeconds = POST_STALL_TARGET_BOOST_SECONDS;
        applyLiveBufferProfiles(activeTargetBoostSeconds);
        stallRecoveryBoostTimer = window.setTimeout(() => {
          stallRecoveryBoostTimer = null;
          activeTargetBoostSeconds = 0;
          applyLiveBufferProfiles(0);
        }, POST_STALL_BOOST_MS);
      }
      joinLiveEdgeOnce();
      playbackReporter.playing(getCurrentStreamMode());
      if (video.videoHeight > 0) sessionTelemetryRef.current.videoHeight = video.videoHeight;
      emitSessionMetrics();

      const activeAttempt = attempts.at(-1);
      if (activeAttempt?.result === 'pending') {
        activeAttempt.result = 'playing';
        activeAttempt.durationMs = Math.max(0, Date.now() - Date.parse(activeAttempt.startedAtUtc));
        publishAttempts();
        if (currentEngine) rememberSuccessfulPlaybackEngine(sourceUrl, currentEngine, window.localStorage);
      }
    };
    
    const handleBufferInterruption = (event: Event) => {
      if (!hasStartedPlayback) {
        jumpBufferGaps();
        return;
      }
      if (recoveringFromStall || video.paused) return;
      if (event.type === 'stalled' && video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) return;

      recoveringFromStall = true;
      if (event.type === 'stalled') playbackReporter.stalled();
      else playbackReporter.bufferingStart();
      showBufferingIndicator();
      increaseAdaptiveBufferIfNeeded();
      jumpBufferGaps();
      refillBeforeResuming();
    };

    const handlePause = () => {
      if (isCancelled || !hasStartedPlayback || rebufferTimer !== null) return;
      setIsPlaying(false);
      setBufferingText('Paused');
      mediaSessionCoordinator.updatePlaybackState(
        'live',
        'paused',
        buildProgrammePositionState(currentProgramRef.current, Date.now())
      );
    };

    const handleEnded = () => {
      clearBufferingIndicatorTimer();
      clearRebufferTimer();
      setIsBuffering(false);
      setBufferingText('Stream ended');
      setIsPlaying(false);
      setPlaybackStatus('idle');
      mediaSessionCoordinator.updatePlaybackState('live', 'none', null);
      playbackReporter.ended();
    };

    const handleError = () => {
      if (isCancelled || suppressVideoError) return;

      const error = video.error;
      console.error('[VideoPlayer] Video element error event:', error ? { code: error.code, message: error.message } : 'unknown error');
      if (!error || error.code === 1) {
        return;
      }

      if (error.code === MediaError.MEDIA_ERR_NETWORK && !hasStartedPlayback && tryProxyRecovery('Retrying through compatibility video engine...')) {
        return;
      }

      if (error.code === MediaError.MEDIA_ERR_NETWORK) {
        markPlaybackFailed('Stream network error');
        return;
      }

      if (currentProxyMode === 'copy' && !hardwareProxyAttempted) {
        void startVlcProxyPlayback('Retrying with GPU video engine...', false, 'hardware');
        return;
      }

      if (!copyProxyAttempted) {
        void startVlcProxyPlayback('Retrying through compatibility video engine...', isMpegTs, 'copy');
        return;
      }

      if (!hardwareProxyAttempted) {
        void startVlcProxyPlayback('Starting GPU video engine...', false, 'hardware');
        return;
      }

      markPlaybackFailed();
    };

    const handleProgress = () => {
      if (video.buffered.length > 0) noteStartupData();
    };

    video.addEventListener('playing', handlePlaying);
    video.addEventListener('pause', handlePause);
    video.addEventListener('waiting', handleBufferInterruption);
    video.addEventListener('stalled', handleBufferInterruption);
    video.addEventListener('ended', handleEnded);
    video.addEventListener('error', handleError);
    video.addEventListener('progress', handleProgress);

    // Recover small PTS gaps without competing with the decoder. This runs
    // less often and only after the first frame is playing; during a display
    // change (for example when HDMI is attached) Chromium can briefly report
    // transient buffered ranges and repeated seeks/play() calls make the
    // interruption much worse.
    const gapSkipperInterval = setInterval(() => {
      if (userPausedRef.current) {
        if (!liveTimeshiftEnabledRef.current) return;
        const lastBuffered = video.buffered.length - 1;
        if (lastBuffered >= 0 && (mpegtsRef.current || hlsRef.current?.latestLevelDetails?.live)) {
          const cutoff = video.buffered.end(lastBuffered) - LIVE_REWIND_WINDOW_SECONDS;
          if (cutoff - video.currentTime > 1) {
            const position = getBufferedSeekTime(video.buffered, cutoff, cutoff);
            if (position !== null) video.currentTime = position;
          }
        }
        return;
      }
      if (!video || !hasStartedPlayback || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
      const prevTime = video.currentTime;
      jumpBufferGaps();
      if (rebufferTimer === null && video.currentTime !== prevTime && video.paused) {
        video.play().catch(e => console.warn('Play interrupted:', e));
      }
    }, 1000);

    setupPlayer();

    return () => {
      isCancelled = true;
      if (playbackReporterRef.current === playbackReporter) playbackReporterRef.current = null;
      clearStartupTimer();
      clearProxyTrafficPolling();
      clearBufferingIndicatorTimer();
      clearRebufferTimer();
      clearStallRecoveryBoost();
      // Only stop a proxy this effect run actually started; an unconditional
      // stop would kill proxy state for unrelated cleanups (e.g. quality
      // mapping changes).
      if (vlcProxyStartedThisRun) window.electron.stopVlcProxy().catch(() => {});
      const relayIdToStop = activeRelayId;
      if (relayIdToStop) {
        window.electron.stopPlaybackRelay(relayIdToStop).catch(() => {});
        if (playbackRelayRef.current?.id === relayIdToStop) playbackRelayRef.current = null;
      }
      video.removeEventListener('playing', handlePlaying);
      video.removeEventListener('pause', handlePause);
      video.removeEventListener('waiting', handleBufferInterruption);
      video.removeEventListener('stalled', handleBufferInterruption);
      video.removeEventListener('ended', handleEnded);
      video.removeEventListener('error', handleError);
      video.removeEventListener('progress', handleProgress);
      clearInterval(gapSkipperInterval);
      cleanupPlayers();
    };
  }, [applyLiveBufferProfiles, channel.name, channel.streamUrl, cleanupPlayers, emitSessionMetrics, qualityMappings, retryNonce, sessionId]);

  // Publish system Now Playing metadata (macOS Control Center / notch widgets, Windows SMTC, Linux MPRIS)
  useEffect(() => {
    let cancelled = false;
    const handlers = {
      play: resumePlayback,
      pause: pausePlayback,
      stop: () => onStopRef.current(),
      previoustrack: () => onPrevChannelRef.current(),
      nexttrack: () => onNextChannelRef.current()
    };

    const getPlaybackState = (): MediaSessionPlaybackState => {
      const video = videoRef.current;
      if (video && video.ended) return 'none';
      if (video && video.paused && userPausedRef.current) return 'paused';
      return 'playing';
    };

    const publish = (artwork: MediaImage) => {
      mediaSessionCoordinator.publish('live', {
        metadata: buildLiveMediaMetadata({
          channelName: channel.name,
          qualityMappings,
          programTitle: currentProgram?.title || '',
          fallbackSubtitle: t('Live TV'),
          artwork: artwork.src ? [artwork] : []
        }),
        playbackState: getPlaybackState(),
        positionState: buildProgrammePositionState(currentProgram, Date.now()),
        handlers
      });
    };

    const { immediate, promise } = resolveChannelMediaArtwork(channel.logoUrl, channel.name);
    publish(immediate);

    if (promise) {
      void promise.then(resolved => {
        if (cancelled) return;
        if (resolved.src && resolved.src !== immediate.src) {
          publish(resolved);
        }
      });
    }

    return () => {
      cancelled = true;
    };
  }, [channel.logoUrl, channel.name, currentProgram, pausePlayback, qualityMappings, resumePlayback, t]);

  useEffect(() => () => {
    mediaSessionCoordinator.clear('live');
  }, []);

  // Periodic statistics updater timer
  useEffect(() => {
    let cancelled = false;
    let lastFrameCount = videoRef.current?.getVideoPlaybackQuality?.().totalVideoFrames ?? 0;
    let lastTime = Date.now();
    let lastBytes = bytesRef.current;

    const tick = async () => {
      const video = videoRef.current;
      if (!video || (video.paused && !isPlaying && !userPausedRef.current) || video.ended || statsTickInFlightRef.current) return;
      statsTickInFlightRef.current = true;

      try {

      const now = Date.now();
      const timeDiffSec = (now - lastTime) / 1000;
      lastTime = now;

      // Byte accounting is kept active at a lower frequency even when the
      // diagnostics panel is hidden. The remaining metrics are display-only.
      if (isLocalProxyPlaybackRef.current) {
        try {
          const bytes = await window.electron.getProxyTraffic();
          if (bytes !== null && bytes !== undefined && bytes > 0) {
            bytesRef.current = bytes;
            onRecordSessionBytesRef.current(sessionId, bytesRef.current, 'proxy');
          }
        } catch (err) {
          console.warn('Failed to get proxy traffic:', err);
        }
      } else if (playbackRelayRef.current?.sourceUrl === channel.streamUrl) {
        try {
          const bytes = await window.electron.getPlaybackRelayTraffic(playbackRelayRef.current.id);
          if (bytes !== null && bytes !== undefined && bytes > 0) {
            bytesRef.current = bytes;
            onRecordSessionBytesRef.current(sessionId, bytesRef.current, 'network');
          }
        } catch (err) {
          console.warn('Failed to get playback relay traffic:', err);
        }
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

      // Capture lightweight session quality metrics for anonymous telemetry even when the stats HUD is closed
      let measuredFps = 0;
      let droppedText = '0';
      const telemetryMetrics = sessionTelemetryRef.current;
      if (video.videoHeight > 0 && telemetryMetrics.sessionId === sessionId) {
        telemetryMetrics.videoHeight = video.videoHeight;
      }
      if (video.getVideoPlaybackQuality) {
        const quality = video.getVideoPlaybackQuality();
        const frameDiff = Math.max(0, quality.totalVideoFrames - lastFrameCount);
        lastFrameCount = quality.totalVideoFrames;
        if (timeDiffSec > 0) {
          measuredFps = Math.round(frameDiff / timeDiffSec);
        }
        droppedText = quality.droppedVideoFrames.toString();
        if (telemetryMetrics.sessionId === sessionId) {
          if (quality.totalVideoFrames < telemetryMetrics.baselineTotalFrames) {
            telemetryMetrics.baselineTotalFrames = 0;
            telemetryMetrics.baselineDroppedFrames = 0;
          }
          telemetryMetrics.totalVideoFrames = Math.max(0, quality.totalVideoFrames - telemetryMetrics.baselineTotalFrames);
          telemetryMetrics.droppedFrames = Math.max(0, quality.droppedVideoFrames - telemetryMetrics.baselineDroppedFrames);
          if (measuredFps > 0) telemetryMetrics.fps = measuredFps;
        }
      }

      // Codecs detection
      let videoCodec = 'Unknown';
      let audioCodec = 'Unknown';
      if (hlsRef.current) {
        const activeLevel = hlsRef.current.levels[hlsRef.current.currentLevel];
        if (activeLevel) {
          const codecStr = activeLevel.attrs.CODECS || '';
          const parts = codecStr.split(',');
          if (parts[0]) videoCodec = parts[0].trim().split('.')[0];
          if (parts[1]) audioCodec = parts[1].trim().split('.')[0];
        }
      } else if (mpegtsRef.current) {
        videoCodec = mpegtsMediaCodecsRef.current.videoCodec || 'h264';
        audioCodec = mpegtsMediaCodecsRef.current.audioCodec || 'aac';
      } else if (video.videoHeight > 0 || isPlaying) {
        videoCodec = 'h264';
        audioCodec = 'aac';
      }

      if (telemetryMetrics.sessionId === sessionId) {
        if (videoCodec !== 'Unknown') telemetryMetrics.videoCodec = videoCodec;
        if (audioCodec !== 'Unknown') telemetryMetrics.audioCodec = audioCodec;
        emitSessionMetrics();
      }

      if (!showStats && !isBuffering) return;

      // Extract resolution
      const resolution = video.videoWidth > 0 && video.videoHeight > 0
        ? `${video.videoWidth}x${video.videoHeight}`
        : 'Unavailable';

      const fpsText = measuredFps > 0 ? `${measuredFps} fps` : 'Unavailable';

      const curBitrateKbps = timeDiffSec > 0 ? Math.round((bytesDiff * 8) / (1024 * timeDiffSec)) : 0;
      if (curBitrateKbps > 0) {
        connectionSpeedKbpsRef.current = connectionSpeedKbpsRef.current > 0
          ? Math.round((connectionSpeedKbpsRef.current * 0.72) + (curBitrateKbps * 0.28))
          : curBitrateKbps;
      }
      
      const inputBitrate = curBitrateKbps > 0 ? formatBitrate(curBitrateKbps) : 'Measuring';

      const readBytes = `${(bytesRef.current / (1024 * 1024)).toFixed(1)} MB`;

      // Buffer Percentage
      const bufferHealth = bufferedSecondsAhead(video);
      if (video.buffered.length > 0) {
        const percent = Math.min(100, Math.round((bufferHealth / 10) * 100));
        
        if (isBuffering) {
          const nextBufferingText = `Buffering ${percent}%`;
          setBufferingText(current => current === nextBufferingText ? current : nextBufferingText);
        }
      }

      if (showStats) {
        setStats(current => ({
          resolution,
          fps: fpsText,
          inputBitrate,
          connectionSpeed: formatBitrate(connectionSpeedKbpsRef.current),
          connectionSpeedKbps: connectionSpeedKbpsRef.current,
          networkActivity: formatBitrate(curBitrateKbps),
          networkHistory: current.sessionId === sessionId
            ? [...current.networkHistory, curBitrateKbps].slice(-NETWORK_HISTORY_SAMPLE_COUNT)
            : [curBitrateKbps],
          sessionId,
          readBytes,
          bufferHealth,
          droppedFrames: droppedText,
          videoCodec,
          audioCodec
        }));
      }
      } finally {
        statsTickInFlightRef.current = false;
      }
    };

    const timer = window.setInterval(() => {
      void tick();
    }, showStats || isBuffering ? 1000 : 5000);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [channel.streamUrl, emitSessionMetrics, isPlaying, isBuffering, sessionId, showStats]);

  const handleMuteToggle = () => {
    if (volume > 0) {
      setPreMuteVolume(volume);
      onVolumeChange(0);
    } else {
      onVolumeChange(preMuteVolume > 0 ? preMuteVolume : 80);
    }
  };

  const handlePipToggle = async () => {
    const video = videoRef.current;
    if (!video) return;

    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        await video.requestPictureInPicture();
      }
    } catch (err) {
      console.error('PIP Toggle failed:', err);
    }
  };

  const handleFullscreenToggle = async () => {
    if (fullscreenTransitioningRef.current) return;
    fullscreenTransitioningRef.current = true;
    setIsFullscreenTransitioning(true);
    const requestedFullscreen = !isFullscreenRef.current;
    if (requestedFullscreen && !immersiveControlsVisibleRef.current) {
      immersiveControlsVisibleRef.current = true;
      setAreImmersiveControlsVisible(true);
    }

    if (fullscreenTransitionTimerRef.current !== null) {
      window.clearTimeout(fullscreenTransitionTimerRef.current);
    }
    fullscreenTransitionTimerRef.current = window.setTimeout(() => {
      fullscreenTransitionTimerRef.current = null;
      fullscreenTransitioningRef.current = false;
      setIsFullscreenTransitioning(false);
    }, 4_000);

    try {
      await window.electron.setWindowFullscreen(requestedFullscreen);
    } catch (error) {
      if (fullscreenTransitionTimerRef.current !== null) {
        window.clearTimeout(fullscreenTransitionTimerRef.current);
        fullscreenTransitionTimerRef.current = null;
      }
      fullscreenTransitioningRef.current = false;
      setIsFullscreenTransitioning(false);
      console.error('Fullscreen toggle failed:', error);
    }
  };

  const toggleExpanded = useCallback(() => {
    if (!isExpanded && !immersiveControlsVisibleRef.current) {
      immersiveControlsVisibleRef.current = true;
      setAreImmersiveControlsVisible(true);
    }
    setExpandedPresentation(current => ({
      request: collapseRequest,
      expanded: current.request === collapseRequest ? !current.expanded : true
    }));
  }, [collapseRequest, isExpanded]);

  const closeSplitView = () => {
    setSplitView(null);
    window.requestAnimationFrame(() => splitToggleRef.current?.focus());
  };

  const renderSplitViewToggle = () => availableChannels.length > 1 && (
    <button ref={splitToggleRef} type="button" className="player-ghost-button split-view-toggle"
      title={t('Watch two channels')} aria-label={t('Watch two channels')}
      onClick={() => {
        if (document.pictureInPictureElement === videoRef.current && document.pictureInPictureElement) {
          void document.exitPictureInPicture().catch(() => {});
        }
        sessionTelemetryRef.current.splitViewUsed = true;
        emitSessionMetrics();
        void window.electron.recordTelemetryFeatureEvent?.('split-view-opened')?.catch(() => {});
        setSplitView({ request: collapseRequest, channelId: '', secondAudio: false });
      }}>
      <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" fill="none" aria-hidden="true">
        <rect x="3" y="5" width="18" height="14" rx="2" /><path d="M12 5v14" />
      </svg>
    </button>
  );

  const renderQualitySelector = (mode: 'compact' | 'immersive') => {
    if (!channel.variants || channel.variants.length <= 1) return null;

    const currentQuality = getChannelQualityLabel(channel.name, qualityMappings);

    return (
      <div className={`player-quality-selector player-quality-selector--${mode}`}>
        <button
          onClick={() => setIsQualityOpen(!isQualityOpen)}
          className={`player-ghost-button player-quality-button ${isQualityOpen ? 'is-active' : ''}`}
          title={t("Choose stream quality")}
          aria-haspopup="menu"
          aria-expanded={isQualityOpen}
          aria-label={t('Choose stream quality. Current quality: {quality}', { quality: currentQuality })}
        >
          <span className="player-quality-current">{currentQuality}</span>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
            <path d="M4 7h16" />
            <path d="M7 12h10" />
            <path d="M10 17h4" />
          </svg>
        </button>

        {isQualityOpen && (
          <>
            <div className="player-quality-dismiss" onClick={() => setIsQualityOpen(false)} />
            <div className={`player-quality-popover player-quality-popover--${mode}`} role="menu" aria-label={t("Stream quality")}>
              <div className="player-quality-title">
                {t("Quality")}
              </div>
              {channel.variants.map((variant) => {
                const quality = getChannelQualityLabel(variant.name, qualityMappings);
                const isSelected = variant.id === channel.id;
                return (
                  <button
                    key={variant.id}
                    onClick={() => {
                      setIsQualityOpen(false);
                      if (!isSelected) {
                        void window.electron.recordTelemetryFeatureEvent?.('quality-switched')?.catch(() => {});
                      }
                      onPlayChannel(variant);
                    }}
                    className={`player-quality-option ${isSelected ? 'is-selected' : ''}`}
                    role="menuitemradio"
                    aria-checked={isSelected}
                  >
                    <span>{quality}</span>
                    {isSelected && (
                      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5">
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    )}
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>
    );
  };

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const handleEnterPictureInPicture = () => {
      setIsPictureInPicture(true);
      sessionTelemetryRef.current.pipUsed = true;
      emitSessionMetrics();
      void window.electron.recordTelemetryFeatureEvent('pip').catch(() => {});
    };
    const handleLeavePictureInPicture = () => {
      setIsPictureInPicture(false);
      void window.electron.focusAppWindow();
    };

    video.addEventListener('enterpictureinpicture', handleEnterPictureInPicture);
    video.addEventListener('leavepictureinpicture', handleLeavePictureInPicture);
    return () => {
      video.removeEventListener('enterpictureinpicture', handleEnterPictureInPicture);
      video.removeEventListener('leavepictureinpicture', handleLeavePictureInPicture);
    };
  }, [emitSessionMetrics]);

  // Commit the renderer change only when macOS has completed its native
  // fullscreen transition. This prevents a competing layout pass mid-animation.
  useEffect(() => {
    const settleFullscreenTransition = (active: boolean) => {
      if (fullscreenTransitionTimerRef.current !== null) {
        window.clearTimeout(fullscreenTransitionTimerRef.current);
        fullscreenTransitionTimerRef.current = null;
      }
      const wasFullscreen = isFullscreenRef.current;
      fullscreenTransitioningRef.current = false;
      isFullscreenRef.current = active;
      if (active && !wasFullscreen) {
        sessionTelemetryRef.current.fullscreenUsed = true;
        emitSessionMetrics();
        void window.electron.recordTelemetryFeatureEvent?.('fullscreen-entered')?.catch(() => {});
      }
      if (active && !immersiveControlsVisibleRef.current) {
        immersiveControlsVisibleRef.current = true;
        setAreImmersiveControlsVisible(true);
      }
      setIsFullscreenTransitioning(false);
      setIsFullscreen(active);
    };
    const removeListener = window.electron.onWindowFullscreenChange(settleFullscreenTransition);
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && isFullscreenRef.current) {
        void window.electron.setWindowFullscreen(false);
      }
    };
    document.addEventListener('keydown', handleEscape);
    return () => {
      removeListener();
      document.removeEventListener('keydown', handleEscape);
      if (fullscreenTransitionTimerRef.current !== null) {
        window.clearTimeout(fullscreenTransitionTimerRef.current);
      }
    };
  }, [emitSessionMetrics]);

  const copyDiagnostics = useCallback(() => {
    const diagnostic = redactPlaybackDiagnostic(JSON.stringify({
      channel: channel.name,
      status: playbackStatus,
      failure: playbackFailure,
      attempts: playbackAttempts,
      createdAtUtc: new Date().toISOString()
    }, null, 2));
    void window.electron.copyText(diagnostic).then(() => {
      void window.electron.recordTelemetryFeatureEvent?.('diagnostics-exported')?.catch(() => {});
      showMediaNotice('Playback diagnostics copied.');
    });
  }, [channel.name, playbackAttempts, playbackFailure, playbackStatus, showMediaNotice]);

  const tryAnotherQuality = useCallback(() => {
    const variants = channel.variants || [];
    if (variants.length < 2) return;
    const currentIndex = variants.findIndex(variant => variant.id === channel.id);
    void window.electron.recordTelemetryFeatureEvent?.('quality-switched')?.catch(() => {});
    onPlayChannel(variants[(currentIndex + 1 + variants.length) % variants.length]);
  }, [channel, onPlayChannel]);

  const finalizingRecording = recordingState.status === 'finalizing';
  const recordingAction = finalizingRecording ? 'Finalizing' : recordingState.status === 'recording' ? 'Stop recording' : 'Start recording';

  const renderMediaActions = (size: number) => (
    <>
      <button onClick={captureFrame} className="player-ghost-button player-capture-button" title={t("Take screenshot")} aria-label={t("Take screenshot")}>
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
          <path d="M5 7h3l2-2h4l2 2h3a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z" />
          <circle cx="12" cy="13" r="3.5" />
        </svg>
      </button>
      <button
        onClick={toggleRecording}
        className={`player-ghost-button player-record-button ${recordingState.status === 'recording' ? 'is-recording' : ''}`}
        disabled={finalizingRecording}
        aria-busy={finalizingRecording}
        title={t(recordingAction === 'Start recording' ? 'Record source as MKV' : recordingAction)}
        aria-label={t(recordingAction)}
      >
        <span className="player-record-dot" />
      </button>
      {(recordingState.status === 'recording' || recordingState.status === 'finalizing') && (
        <span className="player-recording-status" role="status">
          {recordingState.status === 'finalizing' ? t('Finalizing') : formatRecordingDuration(recordingState.startedAtUtc, recordingClock)}
          {' · '}{formatRecordingBytes(recordingState.bytes)}
        </span>
      )}
    </>
  );

  const networkHistoryPeak = Math.max(1, ...stats.networkHistory);
  const displayChannelName = getChannelBaseNamePreserveCase(channel.name, qualityMappings) || channel.name;
  const playPauseLabel = t(showPlayAction ? 'Play' : 'Pause');
  const rewindLabel = t('Rewind {seconds} seconds', { seconds: LIVE_REWIND_SECONDS });

  return (
    <div 
      id="player-container"
      data-glass-host={isImmersive ? undefined : ''}
      className={`player-shell ${isImmersive ? 'player-shell--immersive' : 'player-shell--compact'} ${isExpanded ? 'player-shell--expanded' : ''} ${isFullscreen ? 'player-shell--fullscreen' : ''} ${isSplitView ? 'player-shell--split' : ''} ${isImmersive && !isSplitView && !areImmersiveControlsVisible ? 'player-shell--controls-hidden' : ''} ${isCapturing ? 'player-shell--capturing' : ''}`}
      onMouseMove={isImmersive ? revealImmersiveControls : undefined}
      onPointerDown={isImmersive ? revealImmersiveControls : undefined}
      onTouchStart={isImmersive ? revealImmersiveControls : undefined}
      onFocusCapture={isImmersive ? revealImmersiveControls : undefined}
      onKeyDown={event => {
        if (event.key === 'Escape' && isSplitView && !isFullscreen && !isQualityOpen) closeSplitView();
      }}
    >
      {!isImmersive && (
        <GlassLayer
          material="clear"
          backdrop=".app-main-surface"
          except=".player-shell--compact"
          live={false}
          disabled={prefersReducedTransparency}
          swell={false}
          pull={false}
          restHeight={148}
          tint={0.38}
          blur={7}
          optics={COMPACT_BAR_GLASS_OPTICS}
        />
      )}
      {/* Video element (Always rendered to avoid unmounting, styled relative to the player state) */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={listenToSecond}
        preload="auto"
        className={`player-video ${isImmersive ? 'player-video--immersive' : 'player-video--compact'}`}
        tabIndex={0}
        aria-label={t('{channel} live video', { channel: displayChannelName })}
        onClick={isImmersive ? revealImmersiveControls : toggleExpanded}
        onKeyDown={(event) => {
          if (event.key !== ' ' && event.key !== 'Enter') return;
          event.preventDefault();
          if (isImmersive) revealImmersiveControls();
          else toggleExpanded();
        }}
      />

      {isSplitView && (
        <>
          <SplitViewToolbar channels={secondChannelOptions} secondChannel={secondChannel} secondAudio={listenToSecond}
            onSelect={channelId => setSplitView(current => current && { ...current, channelId })}
            onSelectAudio={secondAudio => setSplitView(current => {
              if (!current) return current;
              if (current.secondAudio !== secondAudio) {
                void window.electron.recordTelemetryFeatureEvent?.('split-view-audio-switch')?.catch(() => {});
              }
              return { ...current, secondAudio };
            })}
            onClose={closeSplitView} />
          <div className="split-view-pane">
            {secondChannel
              ? <SecondaryLivePlayer channel={secondChannel} volume={volume} muted={!listenToSecond} />
              : <p className="split-view-placeholder">{t('Select second channel')}</p>}
          </div>
        </>
      )}

      {/* Video Placeholder in flex flow (only in compact mode to reserve space for absolute video element) */}
      {!isImmersive && (
        <button
          type="button"
          className="player-preview-spacer"
          onClick={toggleExpanded}
          title={t("Expand player inside app")}
          aria-label={t('Expand {channel} player', { channel: displayChannelName })}
        />
      )}

      {/* Buffering/Loading Indicator Overlay */}
      {isBuffering && (
        <div 
          className={`player-loading ${isImmersive ? 'player-loading--immersive' : 'player-loading--compact'}`}
          role="status"
          aria-live="polite"
        >
          <svg className="animate-spin" width={isImmersive ? "28" : "22"} height={isImmersive ? "28" : "22"} viewBox="0 0 24 24" fill="none" stroke="var(--accent-primary)" strokeWidth="3.5" style={{ animation: 'spin 1s linear infinite' }}>
            <circle cx="12" cy="12" r="10" stroke="rgba(255,255,255,0.1)"/>
            <path d="M4 12a8 8 0 0 1 8-8" />
          </svg>
          {isImmersive && (
            <span style={{ fontSize: '13px', color: 'var(--text-primary)', fontWeight: 600 }}>
              {bufferingText}
            </span>
          )}
        </div>
      )}

      {/* Playback Stats Panel Overlay */}
      {showStats && isImmersive && (
        <div 
          className={`player-stats-panel ${!isImmersive ? 'player-stats-panel--compact' : ''}`}
          role="region"
          aria-label={t("Playback statistics")}
        >
          <div className="player-stats-header">
            <span>{t("PLAYBACK STATISTICS")}</span>
            <button onClick={() => setShowStats(false)} aria-label={t("Close playback statistics")}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
          <div className="player-stats-details">
            <span>{t("Viewport / Frames")}</span><strong>{stats.resolution} {t("·")} {stats.fps} {t("·")} {stats.droppedFrames} {t("dropped")}</strong>
            <span>{t("Current bitrate")}</span><strong>{stats.inputBitrate}</strong>
            <span>{t("Codecs")}</span><strong>{stats.videoCodec} {t("/")} {stats.audioCodec}</strong>
            <span>{t("Transferred")}</span><strong>{stats.readBytes}</strong>
          </div>

          <div className="player-stats-live-metrics">
            <div className="player-stats-meter-row">
              <span>{t("Connection speed")}</span>
              <div className="player-stats-speed-track" aria-hidden="true">
                <i style={{ width: `${Math.min(100, (stats.connectionSpeedKbps / 25000) * 100)}%` }} />
              </div>
              <strong>{stats.connectionSpeed}</strong>
            </div>
            <div className="player-stats-meter-row">
              <span>{t("Network activity")}</span>
              <div className="player-network-chart" aria-label={t('Network activity: {activity}', { activity: t(stats.networkActivity) })}>
                {stats.networkHistory.map((sample, index) => (
                  <i key={`${index}-${sample}`} style={{ height: `${Math.max(3, (sample / networkHistoryPeak) * 100)}%` }} />
                ))}
              </div>
              <strong>{stats.networkActivity}</strong>
            </div>
            <div className="player-stats-meter-row">
              <span>{t("Buffer health")}</span>
              <div className="player-buffer-health" aria-hidden="true">
                <i style={{ width: `${Math.min(100, (stats.bufferHealth / 30) * 100)}%` }} />
              </div>
              <strong>{stats.bufferHealth.toFixed(1)} {t("s")}</strong>
            </div>
          </div>
        </div>
      )}

      {/* Expanded Controls Overlay Bar - Liquid Glass floating HUD dock */}
      {isImmersive && (
        <div
          ref={hudShellRef}
          data-glass-host={isSplitView ? undefined : ''}
          className={`hud-controls-shell ${areImmersiveControlsVisible ? 'hud-controls-shell--visible' : 'hud-controls-shell--hidden'} ${isTimeshiftOpen ? 'hud-controls-shell--timeshift' : ''}`}
          onTransitionEnd={(event) => {
            if (event.target === hudShellRef.current) {
              hudShellRef.current.dispatchEvent(new Event('glass-measure'));
            }
          }}
        >
          {!isSplitView && (
            <GlassLayer
              material="clear"
              backdrop="#player-container"
              except=".player-loading, .player-stats-panel, .player-error-panel, .player-media-notice, .pip-return-prompt"
              live={isHudGlassLive}
              disabled={prefersReducedTransparency}
              swell={false}
              pull={false}
              restHeight={110}
              tint={isTimeshiftOpen ? 0.34 : 0.24}
              blur={isTimeshiftOpen ? 7 : 5}
              optics={HUD_GLASS_OPTICS}
            />
          )}
          <div
            className="hud-glass-layer"
            data-glass-fallback={isSplitView ? undefined : ''}
            aria-hidden="true"
          />
          {liveTimeshiftEnabled && (
            <LiveTimeshiftControls
              key={sessionId}
              open={isTimeshiftOpen}
              enabled={canControlPlayback}
              timeline={liveTimeline}
              available={liveTimelineAvailable}
              onSeek={seekLivePlayback}
              onGoLive={goLive}
              onScrubStart={handleTimeshiftScrub}
              onCollapseFocus={focusTransportAfterTimeshiftClose}
            />
          )}
          <div className="hud-controls-inner">
          {/* Left Section: Active Channel Details */}
          <div className="hud-channel">
            <div className="hud-title-row">
              <h4 className="hud-title">
                {displayChannelName}
              </h4>
              {renderQualitySelector('immersive')}
            </div>
          </div>

          {/* Center Section: Core Media Buttons */}
          <div className="hud-transport">
            <button
              onClick={onPrevChannel}
              className="player-circle-button"
              title={t("Previous channel")}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <polygon points="19 20 9 12 19 4 19 20" />
                <line x1="5" y1="19" x2="5" y2="5" />
              </svg>
            </button>

            {liveTimeshiftEnabled && (
              <button
                ref={rewindButtonRef}
                type="button"
                className="player-circle-button live-timeshift-rewind"
                aria-label={rewindLabel}
                title={rewindLabel}
                disabled={!canRewindLive}
                onClick={rewindLivePlayback}
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4 9.5a8.5 8.5 0 1 1 1.2 8" />
                  <path d="M4 4.5v5h5" />
                  <path d="M8.5 11.4 9.8 10.5V16" strokeWidth="1.8" />
                  <rect x="12.3" y="10.5" width="3.5" height="5.5" rx="1.75" strokeWidth="1.8" />
                </svg>
              </button>
            )}

            <button
              onClick={onStop}
              className="player-stop-button"
              title={t("Stop playback")}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                <rect x="4" y="4" width="16" height="16" rx="2" />
              </svg>
            </button>

            <button
              ref={playPauseButtonRef}
              type="button"
              className="player-circle-button"
              aria-label={playPauseLabel}
              title={playPauseLabel}
              disabled={!canControlPlayback}
              onClick={showPlayAction ? resumePlayback : pausePlayback}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                {showPlayAction ? <path d="M8 5v14l11-7z" /> : <path d="M7 5h4v14H7zm6 0h4v14h-4z" />}
              </svg>
            </button>

            <button
              onClick={onNextChannel}
              className="player-circle-button"
              title={t("Next channel")}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <polygon points="5 4 15 12 5 20 5 4" />
                <line x1="19" y1="5" x2="19" y2="19" />
              </svg>
            </button>

          </div>

          {/* Right Section: Volume & Fullscreen / PIP / HUD Controls */}
          <div className="hud-utilities">
            <div className="player-volume">
              <button onClick={handleMuteToggle} className="player-ghost-button" title={t(volume === 0 ? 'Unmute' : 'Mute')}>
                {volume === 0 ? (
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                    <line x1="23" y1="9" x2="17" y2="15" />
                    <line x1="17" y1="9" x2="23" y2="15" />
                  </svg>
                ) : (
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                    <path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07" />
                  </svg>
                )}
              </button>
              <input
                type="range"
                min="0"
                max="100"
                value={volume}
                aria-label={t("Playback volume")}
                onChange={(e) => onVolumeChange(parseInt(e.target.value))}
                className="player-range player-range--wide"
                style={{ '--range-fill': `${volume}%` } as React.CSSProperties}
              />
            </div>

            {renderMediaActions(15)}

            <button onClick={() => setShowStats(current => {
              const next = !current;
              if (next) void window.electron.recordTelemetryFeatureEvent?.('stats-overlay-opened')?.catch(() => {});
              return next;
            })} className={`player-ghost-button ${showStats ? 'is-active' : ''}`} title={t("Playback statistics")}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <line x1="18" y1="20" x2="18" y2="10" />
                <line x1="12" y1="20" x2="12" y2="4" />
                <line x1="6" y1="20" x2="6" y2="14" />
              </svg>
            </button>

            {!isSplitView && renderSplitViewToggle()}
            <button onClick={handlePipToggle} className="player-ghost-button" disabled={isSplitView} title={t("Picture-in-Picture")}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <rect x="2" y="4" width="20" height="16" rx="2" ry="2" />
                <rect x="13" y="11" width="7" height="7" rx="1" />
              </svg>
            </button>

            <button onClick={handleFullscreenToggle} className="player-ghost-button" title={t(isFullscreen ? 'Exit fullscreen' : 'Fullscreen')} disabled={isFullscreenTransitioning} aria-busy={isFullscreenTransitioning}>
              {isFullscreen ? (
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                  <path d="M4 14h6v6M20 10h-6V4M14 10l7-7M10 14l-7 7" />
                </svg>
              ) : (
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                  <path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3" />
                </svg>
              )}
            </button>

            {!isSplitView && <button onClick={toggleExpanded} className="player-ghost-button" title={t("Collapse player")}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </button>}
          </div>
          </div>
        </div>
      )}

      {/* Compact Mode Layout next to Video Canvas */}
      {!isImmersive && (
        <>
          {/* Details Column */}
          <div className="compact-details">
            <div className="compact-title-row">
              <span className="compact-channel">
                {displayChannelName}
              </span>
              {renderQualitySelector('compact')}
              <span className="compact-separator">{t("|")}</span>
              <span className="compact-program">
                {currentProgram ? currentProgram.title : 'No guide programme'}
              </span>
            </div>

            {currentProgram && (
              <div className="compact-progress-row">
                <div className="player-progress">
                  <div className="player-progress-fill" style={{ width: `${currentProgress}%` }} />
                </div>
                <span className="compact-time">
                  {formatTime(currentProgram.startUtc)} {t("-")} {formatTime(currentProgram.stopUtc)}
                </span>
              </div>
            )}

            <div className={`compact-state ${isPlaying ? 'compact-state--connected' : ''}`}>
              {compactPlaybackStateText({ isPlaying, bufferingText })}
            </div>
          </div>

          {/* Compact Controls Column */}
          <div className="compact-controls">
            {/* Prev Channel */}
            <button 
              onClick={onPrevChannel}
              className="player-circle-button player-circle-button--compact"
              title={t("Previous channel")}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <polygon points="19 20 9 12 19 4 19 20" />
                <line x1="5" y1="19" x2="5" y2="5" />
              </svg>
            </button>

            {/* Stop Playback */}
            <button 
              onClick={onStop}
              className="player-stop-button player-stop-button--compact"
              title={t("Stop playback")}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
                <rect x="4" y="4" width="16" height="16" rx="2" />
              </svg>
            </button>

            {/* Next Channel */}
            <button 
              onClick={onNextChannel}
              className="player-circle-button player-circle-button--compact"
              title={t("Next channel")}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <polygon points="5 4 15 12 5 20 5 4" />
                <line x1="19" y1="5" x2="19" y2="19" />
              </svg>
            </button>

            <div className="player-divider" />

            {/* Volume Control */}
            <div className="player-volume">
              <button 
                onClick={handleMuteToggle}
                className="player-ghost-button"
                title={t(volume === 0 ? 'Unmute' : 'Mute')}
              >
                {volume === 0 ? (
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                    <line x1="23" y1="9" x2="17" y2="15" />
                    <line x1="17" y1="9" x2="23" y2="15" />
                  </svg>
                ) : (
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                    <path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07" />
                  </svg>
                )}
              </button>
              <input 
                type="range"
                min="0"
                max="100"
                value={volume}
                aria-label={t("Playback volume")}
                onChange={(e) => onVolumeChange(parseInt(e.target.value))}
                className="player-range player-range--compact"
                style={{ '--range-fill': `${volume}%` } as React.CSSProperties}
              />
            </div>

            {/* PIP Toggle */}
            <button 
              onClick={handlePipToggle}
              className="player-ghost-button"
              title={t("Picture-in-Picture")}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <rect x="2" y="4" width="20" height="16" rx="2" ry="2" />
                <rect x="13" y="11" width="7" height="7" rx="1" />
              </svg>
            </button>

            {/* Fullscreen Toggle */}
            <button 
              onClick={handleFullscreenToggle}
              className="player-ghost-button"
              title={t("Fullscreen")}
              disabled={isFullscreenTransitioning}
              aria-busy={isFullscreenTransitioning}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3" />
              </svg>
            </button>

            {/* Expand Toggle */}
            {renderSplitViewToggle()}
            <button 
              onClick={toggleExpanded}
              className="player-ghost-button"
              title={t("Expand Player")}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <polyline points="18 15 12 9 6 15" />
              </svg>
            </button>
          </div>
        </>
      )}

      {playbackFailure && (
        <div className="player-error-panel" role="alert">
          <strong>{t(playbackFailure.message)}</strong>
          <span>{t('{count} playback engines tried.', { count: playbackAttempts.length })}</span>
          <div>
            <button type="button" onClick={() => setRetryNonce(value => value + 1)}>{t("Retry")}</button>
            {(channel.variants?.length || 0) > 1 && <button type="button" onClick={tryAnotherQuality}>{t("Try another quality")}</button>}
            <button type="button" onClick={copyDiagnostics}>{t("Copy diagnostics")}</button>
            <button type="button" onClick={onNextChannel}>{t("Next channel")}</button>
          </div>
        </div>
      )}

      {mediaNotice && <div className="player-media-notice" role="status" aria-live="polite">{t(mediaNotice)}</div>}

      {isPictureInPicture && (
        <div className={`pip-return-prompt ${isImmersive ? 'pip-return-prompt--immersive' : 'pip-return-prompt--compact'}`} role="status" aria-live="polite">
          <button
            type="button"
            className={`pip-return-button ${isImmersive ? '' : 'pip-return-button--compact'}`}
            onClick={handlePipToggle}
            title={t("Return broadcast to app")}
          >
            <svg aria-hidden="true" width={isImmersive ? "18" : "14"} height={isImmersive ? "18" : "14"} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9 7H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4" />
              <path d="M14 5h7v7" />
              <path d="m21 5-9 9" />
            </svg>
            {isImmersive ? 'Return broadcast to app' : 'Return'}
          </button>
        </div>
      )}
    </div>
  );
};
