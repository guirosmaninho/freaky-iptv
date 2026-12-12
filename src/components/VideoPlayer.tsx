import { useVolumeNormalization } from '../hooks/useVolumeNormalization';
import { saveArchivePosition } from '../services/resume';
import { useI18n } from '../hooks/useI18n';
import React, { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { ArchiveControls } from './ArchiveControls';
import { archiveWindow } from '../services/archivePlayback';
import { PlayerPopover } from './PlayerPopover';
import { formatProgrammeTime } from '../services/programmeTime';
import {
  bufferedSecondsAhead, isDirectMediaFileUrl, isHlsStreamUrl, jumpBufferGaps, loadHlsModule,
  loadMpegTsModule, releaseMedia, unsupportedAudio, type HlsPlayer, type MpegTsPlayer
} from '../services/playbackMedia';
import { PlaybackQualityMenu } from './PlaybackQualityMenu';
import { createLiveRecovery, nextQualityChannel, playbackVariantKey, qualityChoice, qualityGroupKey, rememberQuality } from '../services/playbackRecovery';
import { channelEngineKey, createEngineAttempt, enginePreference, migrateEnginePreference, FRAME_TIMEOUT_MS, frameTimedOut, type Engine, type EngineMode } from '../services/engineFallback';
import { SecondaryLivePlayer } from './SecondaryLivePlayer';
import { SplitViewToolbar } from './SplitViewToolbar';
import { createPlaybackSessionReporter } from '../services/playbackSessionReporter';
import { classifyPlaybackFailure, playbackFailureMessage, redactPlaybackDiagnostic } from '../services/playbackFailure';
import { normalizeProxyStartResult } from '../services/proxyStartResult';
import { compactPlaybackStateText } from '../services/compactPlaybackState';
import { getProgrammeMinutes } from '../services/epgSchedule';
import { buildLiveMediaMetadata, buildProgrammePositionState, mediaSessionCoordinator } from '../services/mediaSession';
import { resolveChannelMediaArtwork } from '../services/mediaSessionArtwork';
import {
  adaptiveEscalationThreshold,
  applyHlsRuntimeProfile,
  applyMpegTsRuntimeProfile,
  buildHlsBufferConfig,
  buildMpegTsBufferConfig,
  getRememberedAdaptiveBufferLevel,
  MPEGTS_BUFFER_PROFILES,
  nextAdaptiveBufferState,
  POST_STALL_BOOST_MS,
  POST_STALL_TARGET_BOOST_SECONDS,
  rememberAdaptiveBufferLevel,
  HLS_QUALITY_CONFIG
} from '../services/playbackStartupPolicy';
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
  settingsOpen: boolean;
  channel: Channel;
  sourceId: string;
  globalEngine: EngineMode;
  autoQuality?: boolean;
  autoReconnect?: boolean;
  smartEngine?: boolean;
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
  epgTickMs: number;
  onPlayChannel: (channel: Channel) => void;
  qualityMappings?: Record<string, string>;
  liveTimeshiftEnabled?: boolean;
  normalizeVolume?: boolean;
  singleConnection?: boolean;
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

export const VideoPlayer: React.FC<VideoPlayerProps> = ({
  settingsOpen,
  channel,
  sourceId,
  globalEngine,
  autoQuality = true,
  autoReconnect = true,
  smartEngine = true,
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
  epgTickMs,
  onPlayChannel,
  qualityMappings,
  liveTimeshiftEnabled: allowTimeshift = true,
  normalizeVolume = false,
  singleConnection = false,
  onPlaybackEvent
}) => {
  const { t, locale } = useI18n();
  const videoRef = useRef<HTMLVideoElement>(null);
  const { archive, streamId, resumeSeconds = 0 } = channel;
  const nativeAudio = isDirectMediaFileUrl(channel.streamUrl);
  useVolumeNormalization(videoRef, normalizeVolume, nativeAudio);
  const liveTimeshiftEnabled = allowTimeshift && !archive;
  const [archiveSeek, setArchiveSeek] = useState<{ sessionId: string; position: number }>();
  const [archivePosition, setArchivePosition] = useState(0);
  const windowForArchive = useMemo(() => archive
    ? archiveWindow(archive, archiveSeek?.sessionId === sessionId ? archiveSeek.position : resumeSeconds)
    : null, [archive, archiveSeek, resumeSeconds, sessionId]);

  const hlsRef = useRef<HlsPlayer | null>(null);
  const mpegtsRef = useRef<MpegTsPlayer | null>(null);
  const bytesRef = useRef<number>(0);
  const trafficCounterRef = useRef({ offset: 0 });
  const channelKey = useMemo(() => playbackVariantKey(sourceId, channel), [sourceId, channel]);
  const legacyKey = useMemo(() => channelEngineKey(sourceId, channel.attributes?.['stream-id'] || channel.streamUrl, true), [sourceId, channel]);
  const groupKey = useMemo(() => qualityGroupKey(sourceId, channel, qualityMappings), [sourceId, channel, qualityMappings]);
  const [activeEngine, setActiveEngine] = useState<Engine | null>(null);
  const lastTimeRef = useRef<number>(0);
  const onRecordSessionBytesRef = useRef(onRecordSessionBytes);
  const onPlaybackEventRef = useRef(onPlaybackEvent);
  const playbackReporterRef = useRef<ReturnType<typeof createPlaybackSessionReporter> | null>(null);
  const onStopRef = useRef(onStop);
  const onNextChannelRef = useRef(onNextChannel);
  const onPrevChannelRef = useRef(onPrevChannel);
  const currentProgramRef = useRef(currentProgram);
  const mediaPosition = useCallback(() => {
    const video = videoRef.current;
    return windowForArchive && video
      ? { duration: windowForArchive.duration, position: Math.max(0, Math.min(windowForArchive.duration,
        windowForArchive.offset + video.currentTime)), playbackRate: 1 }
      : buildProgrammePositionState(currentProgramRef.current, Date.now());
  }, [windowForArchive]);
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
  const mediaCodecsRef = useRef<{ videoCodec: string; audioCodec: string }>({ videoCodec: '', audioCodec: '' });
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
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const rewindButtonRef = useRef<HTMLButtonElement>(null);
  const playPauseButtonRef = useRef<HTMLButtonElement>(null);
  const isExpanded = expandedPresentation.request === collapseRequest && expandedPresentation.expanded;
  const activeSplitView = !archive && splitView?.request === collapseRequest ? splitView : null;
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
    if (archive) return;
    const allowTimeshift = liveTimeshiftEnabledRef.current;
    applyHlsRuntimeProfile(hlsRef.current, adaptiveBufferLevelRef.current, targetBoostSeconds, delayedPlaybackRef.current, allowTimeshift);
    applyMpegTsRuntimeProfile(mpegtsRef.current, adaptiveBufferLevelRef.current, targetBoostSeconds, delayedPlaybackRef.current, allowTimeshift);
  }, [archive]);

  const setDelayedPlayback = useCallback((delayed: boolean) => {
    const nextDelayed = liveTimeshiftEnabledRef.current ? delayed : false;
    delayedPlaybackRef.current = nextDelayed;
    setDelayedSession({ session: sessionId, delayed: nextDelayed });
    applyLiveBufferProfiles();
    const video = videoRef.current;
    if (video && video.playbackRate !== 1) video.playbackRate = 1;
  }, [applyLiveBufferProfiles, sessionId]);

  const getTargetLiveTime = useCallback((video: HTMLVideoElement): number | null => {
    if (archive) return null;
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
  }, [archive]);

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
    if (!liveTimeshiftEnabled || !canControlPlayback) return;
    const initialTimer = window.setTimeout(refreshLiveTimeline, 0);
    const timer = window.setInterval(refreshLiveTimeline, 250);
    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(timer);
    };
  }, [canControlPlayback, liveTimeshiftEnabled, refreshLiveTimeline]);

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
    if (archive && video.ended) {
      setArchiveSeek({ sessionId, position: 0 });
      return;
    }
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
  }, [archive, getTargetLiveTime, sessionId]);

  const seekArchive = useCallback((position: number) => {
    const video = videoRef.current;
    if (!windowForArchive || !video) return;
    const target = Math.min(position, windowForArchive.duration - 0.1);
    const local = target - windowForArchive.offset;
    setArchivePosition(target);
    if (!video.ended && getBufferedSeekTime(video.buffered, local) === local) {
      video.currentTime = local;
      return;
    }
    // Archives may lack a byte index. Reopen at the requested programme
    // minute instead of relying on the provider to support HTTP range seeks.
    playbackReporterRef.current?.paused();
    setArchiveSeek({ sessionId, position: target });
  }, [sessionId, windowForArchive]);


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
    if (archive) {
      adaptiveBufferLevelRef.current = 0;
      return;
    }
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
  }, [applyLiveBufferProfiles, archive, channel.streamUrl]);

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
    if (archive || recordingState.status === 'finalizing') return;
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
      showMediaNotice(error instanceof Error ? redactPlaybackDiagnostic(error.message) : 'Recording action failed.');
    }
  }, [archive, channel.name, channel.streamUrl, recordingState.status, showMediaNotice]);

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
      showMediaNotice(error instanceof Error ? redactPlaybackDiagnostic(error.message) : 'Screenshot failed.');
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
      if (hudShellRef.current?.querySelector(':popover-open, .player-volume:hover')) return;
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

  const cleanupPlayers = useCallback((video: HTMLVideoElement) => {
    releaseMedia(video, hlsRef.current, mpegtsRef.current);
    hlsRef.current = null;
    mpegtsRef.current = null;
  }, []);

  // Re-sync video volume when prop changes
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.volume = volume / 100;
    }
  }, [volume, nativeAudio]);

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

  const canLeaveSource = useEffectEvent(() =>
    !archive && !userPausedRef.current && !delayedPlaybackRef.current &&
    recordingState.status !== 'recording' && recordingState.status !== 'finalizing');

  const lowerQuality = useEffectEvent(() => {
    if (!autoQuality || isSplitView || !canLeaveSource() || enginePreference(channelKey)?.mode === 'manual' ||
        qualityChoice(groupKey)?.mode === 'manual') return null;
    return nextQualityChannel(sourceId, channel);
  });

  const switchQuality = useEffectEvent((variant: Channel) => {
    showMediaNotice(t('Switching quality to {quality}…', { quality: getChannelQualityLabel(variant.name, qualityMappings) }));
    onPlayChannel(variant);
  });

  const saveQuality = useEffectEvent(() => {
    if (!archive && autoQuality && channel.variants && channel.variants.length > 1) {
      rememberQuality(groupKey, channelKey, 'auto');
    }
  });

  // Main playback logic
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    // Reset session bytes tracking
    if (sessionTelemetryRef.current.sessionId !== sessionId) bytesRef.current = 0;
    trafficCounterRef.current = { offset: bytesRef.current };
    setActiveEngine(null);
    const keepPaused = Boolean(archive && sessionTelemetryRef.current.sessionId === sessionId && userPausedRef.current);
    userPausedRef.current = keepPaused;
    delayedPlaybackRef.current = false;
    video.autoplay = !keepPaused;
    video.playbackRate = 1;
    mpegtsSpeedKbpsRef.current = null;
    connectionSpeedKbpsRef.current = 0;
    isLocalProxyPlaybackRef.current = false;
    lastTimeRef.current = Date.now();
    setBufferingText('Opening stream');
    setIsPlaying(false);
    setIsUserPaused(keepPaused);
    if (windowForArchive) setArchivePosition(windowForArchive.target);
    setDelayedSession({ session: sessionId, delayed: false });
    setIsBuffering(true);
    setPlaybackStatus('starting');
    setPlaybackFailure(null);
    setPlaybackAttempts([]);

    // Clean up previous instances
    cleanupPlayers(video);
    mediaCodecsRef.current = { videoCodec: '', audioCodec: '' };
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
    let reconnectTimer: number | undefined;
    let recovery = createLiveRecovery();
    let videoFrameCallback: number | null = null;
    let engineAttempt: ReturnType<typeof createEngineAttempt> | null = null;
    let pendingProxyStart = false;
    let proxyId: string | undefined;
    let mediaAttached = false;
    let hasDecodedFrame = false;
    let terminalFailure = false;
    let bufferingIndicatorTimer: number | null = null;
    let activeAttemptId = 0;
    let attempts: PlaybackAttempt[] = [];
    let recoveringFromStall = false;
    let rebufferTimer: number | null = null;
    let activeTargetBoostSeconds = 0;
    let stallRecoveryBoostTimer: number | null = null;
    let performedLiveEdgeJoin = false;

    const publishAttempts = () => setPlaybackAttempts(attempts.map(attempt => ({ ...attempt })));
    const isCurrentAttempt = (attemptId: number) => !isCancelled && activeAttemptId === attemptId;
    const failPendingAttempt = (message: string) => {
      const active = attempts.at(-1);
      if (!active || active.result === 'failed') return;
      active.result = 'failed';
      active.durationMs = Math.max(0, Date.now() - Date.parse(active.startedAtUtc));
      active.failureCode = classifyPlaybackFailure(message);
      publishAttempts();
    };
    const beginAttempt = (engine: PlaybackAttempt['engine']) => {
      activeAttemptId += 1;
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

    let sourceUrl = channel.streamUrl;
    let pendingPosition = 0;
    const isHls = !archive && isHlsStreamUrl(sourceUrl);
    const isNativeMediaFile = isDirectMediaFileUrl(sourceUrl);
    const isMpegTs = !isHls && !isNativeMediaFile;
    let activeRelayId: string | null = null;
    let relayRequest: Promise<string | null> | null = null;
    const playbackReporter = createPlaybackSessionReporter(
      sessionId,
      (reportedSessionId, event) => onPlaybackEventRef.current?.(reportedSessionId, event)
    );
    playbackReporterRef.current = playbackReporter;

    const getCurrentStreamMode = () => {
      if (engineAttempt?.engine === 'ffmpeg') return engineAttempt.ffmpegMode;
      if (engineAttempt?.engine === 'libvlc') return 'libvlc';
      return isHls ? 'hls' : (isNativeMediaFile ? 'native' : (activeRelayId ? 'mpegts-relay' : 'direct'));
    };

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
      stopFrameCheck();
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

    const stopFrameCheck = () => {
      clearStartupTimer();
      if (videoFrameCallback !== null) video.cancelVideoFrameCallback(videoFrameCallback);
      videoFrameCallback = null;
    };

    const detachAttempt = () => {
      mediaAttached = false;
      stopFrameCheck();
      clearBufferingIndicatorTimer();
      clearRebufferTimer();
      if (pendingProxyStart || proxyId) {
        void window.electron.stopVlcProxy(proxyId).catch(() => {});
        pendingProxyStart = false;
        proxyId = undefined;
      }
      cleanupPlayers(video);
      isLocalProxyPlaybackRef.current = false;
    };

    // An upstream relay belongs to the channel session. All engine attempts share
    // this one connection, including when a previous relay request is still in flight.
    const ensureRelay = () => {
      relayRequest ??= window.electron.startPlaybackRelay(sourceUrl, autoReconnect).then(result => {
        if (!result.ok || !result.relayId || !result.url) return null;
        if (isCancelled || terminalFailure) {
          void window.electron.stopPlaybackRelay(result.relayId).catch(() => {});
          return null;
        }
        activeRelayId = result.relayId;
        playbackRelayRef.current = { id: activeRelayId, url: result.url, sourceUrl };
        return result.url;
      }).catch(() => null);
      return relayRequest;
    };

    const releaseRelay = () => {
      if (!activeRelayId) return;
      void window.electron.stopPlaybackRelay(activeRelayId).catch(() => {});
      if (playbackRelayRef.current?.id === activeRelayId) playbackRelayRef.current = null;
      activeRelayId = null;
    };

    const confirmFirstFrame = (attemptId: number) => {
      if (!isCurrentAttempt(attemptId) || !mediaAttached || hasDecodedFrame || terminalFailure) return;
      hasDecodedFrame = true;
      stopFrameCheck();
      engineAttempt?.success(mediaCodecsRef.current);
      saveQuality();
      if (archive && userPausedRef.current) {
        setIsBuffering(false);
        setBufferingText('Paused');
      }
      queueMicrotask(() => {
        if (isCurrentAttempt(attemptId) && !hasStartedPlayback && !video.paused) handlePlaying();
      });
      const active = attempts.at(-1);
      if (active) {
        active.result = 'playing';
        active.durationMs = Math.max(0, Date.now() - Date.parse(active.startedAtUtc));
        publishAttempts();
      }
    };

    const observeFrames = (attemptId: number) => {
      mediaAttached = true;
      if (typeof video.requestVideoFrameCallback === 'function') {
        videoFrameCallback = video.requestVideoFrameCallback(() => confirmFirstFrame(attemptId));
      }
    };

    const playAttachedMedia = () => {
      if (userPausedRef.current || pendingPosition > 0) return;
      const attemptId = activeAttemptId;
      void video.play().catch((error: unknown) => {
        if (!isCurrentAttempt(attemptId)) return;
        if (error instanceof DOMException && error.name === 'NotAllowedError') {
          clearStartupTimer();
          setIsBuffering(false);
          setBufferingText('Click to start playback');
        }
      });
    };

    const failEngine = (attemptId: number, message: string, downgrade?: Channel) => {
      if (!isCurrentAttempt(attemptId) || terminalFailure) return;
      // Retain a paused live buffer. The watchdog resumes only with the user.
      if (!archive && userPausedRef.current && hasStartedPlayback) return;
      // Invalidate queued HLS, media and proxy callbacks before tearing down
      // their source, even if several failure signals arrive in the same tick.
      activeAttemptId += 1;
      failPendingAttempt(message);
      // Remuxing preserves the video bitstream. If MPEG-TS identified a video
      // track but Chromium could not render it, FFmpeg must convert the video.
      const needsConversion = isMpegTs && (message === 'Stream decode error' ||
        (message === 'Playback timeout' && (video.videoWidth > 0 || !!mediaCodecsRef.current.videoCodec)));
      const current = engineAttempt?.engine;
      const interrupted = message === 'Stream network error' || message === 'Playback timeout';
      const retryDelay = !downgrade && current && interrupted && autoReconnect && canLeaveSource()
        ? recovery.reconnectDelay() : null;
      const next = retryDelay !== null ? current : downgrade ? null :
        engineAttempt?.fail(needsConversion ? 'video' : undefined);
      const variant = next ? null : downgrade ?? lowerQuality();
      mediaAttached = false;
      stopFrameCheck();
      if (hasStartedPlayback && !recoveringFromStall) playbackReporter.stalled();
      if (retryDelay !== null) {
        setIsPlaying(false);
        setIsBuffering(true);
        setBufferingText('Reconnecting…');
        setPlaybackStatus('recovering');
      } else if (next) {
        recovery = createLiveRecovery();
        const transition = next === 'ffmpeg' ? 'Switching to FFmpeg...' :
          next === 'libvlc' ? 'Switching to LibVLC...' : 'Switching to Direct...';
        showMediaNotice(transition);
        setPlaybackStatus('recovering');
      } else {
        terminalFailure = true;
        setActiveEngine(null);
        if (variant) playbackReporter.failure(message);
        else markPlaybackFailed(message);
      }
      // Avoid destroying mpegts.js/HLS synchronously inside its own event bus.
      queueMicrotask(() => {
        if (isCancelled) return;
        detachAttempt();
        if (next && retryDelay !== null) {
          // A disconnected relay can replay stale bytes. Give the previous
          // connection time to close before asking for a fresh one.
          releaseRelay();
          relayRequest = null;
          reconnectTimer = window.setTimeout(() => {
            if (isCancelled) return;
            if (canLeaveSource()) void startEngine(next);
            else markPlaybackFailed(message);
          }, retryDelay);
        } else if (next) void startEngine(next);
        else {
          releaseRelay();
          if (variant) switchQuality(variant);
        }
      });
    };

    const startMpegTsPlayback = async (url: string, attemptId: number) => {
      const mpegts = await loadMpegTsModule();
      if (!isCurrentAttempt(attemptId)) return;
      observeFrames(attemptId);
      if (!mpegts.isSupported()) {
        video.src = url;
        playAttachedMedia();
        return;
      }
      const player = mpegts.createPlayer({
        type: 'mpegts', url, isLive: !archive,
        duration: windowForArchive ? (windowForArchive.duration - windowForArchive.offset) * 1000 : undefined
      }, {
        ...(archive ? { autoCleanupSourceBuffer: true, lazyLoadMaxDuration: 120 }
          : buildMpegTsBufferConfig(adaptiveBufferLevelRef.current, liveTimeshiftEnabledRef.current)),
        enableWorker: true,
        lazyLoad: Boolean(archive),
        fixAudioTimestampGap: true
      });
      mpegtsRef.current = player;
      player.on(mpegts.Events.MEDIA_INFO, mediaInfo => {
        if (!isCurrentAttempt(attemptId)) return;
        const videoCodec = typeof mediaInfo.videoCodec === 'string' ? mediaInfo.videoCodec.trim() : '';
        const audioCodec = typeof mediaInfo.audioCodec === 'string' ? mediaInfo.audioCodec.trim() : '';
        if (videoCodec) sessionTelemetryRef.current.videoCodec = videoCodec;
        if (audioCodec) sessionTelemetryRef.current.audioCodec = audioCodec;
        mediaCodecsRef.current = { videoCodec, audioCodec };
        emitSessionMetrics();
        if (mediaInfo.hasAudio && unsupportedAudio(audioCodec)) failEngine(attemptId, 'Unsupported audio codec');
      });
      player.on(mpegts.Events.STATISTICS_INFO, (info: { speed?: number }) => {
        if (isCurrentAttempt(attemptId) && Number.isFinite(info.speed) && Number(info.speed) > 0) {
          mpegtsSpeedKbpsRef.current = Number(info.speed) * 8;
        }
      });
      player.on(mpegts.Events.ERROR, (type) => {
        failEngine(attemptId, String(type).toLowerCase().includes('network') ? 'Stream network error' : 'Stream decode error');
      });
      player.attachMediaElement(video);
      player.load();
      if (delayedPlaybackRef.current) applyLiveBufferProfiles();
      playAttachedMedia();
    };

    const startHlsPlayback = async (attemptId: number) => {
      const Hls = await loadHlsModule();
      if (!isCurrentAttempt(attemptId)) return;
      observeFrames(attemptId);
      if (!Hls.isSupported()) {
        if (!video.canPlayType('application/vnd.apple.mpegurl')) return failEngine(attemptId, 'Unsupported stream');
        video.src = sourceUrl;
        playAttachedMedia();
        return;
      }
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
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (isCurrentAttempt(attemptId)) playAttachedMedia();
      });
      hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
        if (!isCurrentAttempt(attemptId)) return;
        const level = hls.levels[data.level];
        mediaCodecsRef.current = { videoCodec: level?.videoCodec ?? '', audioCodec: level?.audioCodec ?? '' };
        if (unsupportedAudio(level?.audioCodec)) failEngine(attemptId, 'Unsupported audio codec');
      });
      hls.on(Hls.Events.FRAG_LOADED, (_event, data) => {
        if (!isCurrentAttempt(attemptId)) return;
        bytesRef.current += data.payload.byteLength;
        onRecordSessionBytesRef.current(sessionId, bytesRef.current, 'network');
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) failEngine(attemptId, data.type === Hls.ErrorTypes.NETWORK_ERROR ? 'Stream network error' : 'Stream decode error');
      });
      hls.loadSource(sourceUrl);
      hls.attachMedia(video);
    };

    const startEngine = async (engine: Engine) => {
      if (isCancelled) return;
      const ffmpegMode = engineAttempt?.ffmpegMode ?? 'copy';
      const attemptId = beginAttempt(engine === 'direct' ? (isHls ? 'hls' : isMpegTs ? 'mpegts' : 'native')
        : engine === 'ffmpeg' ? (ffmpegMode === 'hardware' ? 'proxy-hardware' : 'proxy-copy') : 'libvlc');
      setActiveEngine(engine);
      setIsPlaying(false);
      setIsBuffering(true);
      setBufferingText('Opening stream');
      hasStartedPlayback = false;
      hasDecodedFrame = false;
      performedLiveEdgeJoin = false;
      recoveringFromStall = false;
      mpegtsSpeedKbpsRef.current = null;
      mediaCodecsRef.current = { videoCodec: '', audioCodec: '' };
      sessionTelemetryRef.current.videoCodec = '';
      sessionTelemetryRef.current.audioCodec = '';
      clearStallRecoveryBoost();
      pendingPosition = windowForArchive?.localPosition ?? 0;
      video.autoplay = !userPausedRef.current && pendingPosition === 0;
      isLocalProxyPlaybackRef.current = engine !== 'direct';
      if (!activeRelayId) trafficCounterRef.current = { offset: bytesRef.current };
      let started = performance.now();
      const checkFrame = () => {
        if (!isCurrentAttempt(attemptId)) return;
        const elapsed = performance.now() - started;
        if (frameTimedOut(elapsed, hasDecodedFrame)) {
          if (mediaAttached && video.videoWidth > 0 && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
              (video.getVideoPlaybackQuality?.().totalVideoFrames || 0) > 0) confirmFirstFrame(attemptId);
          else failEngine(attemptId, 'Playback timeout');
        } else if (!hasDecodedFrame) {
          startupTimer = window.setTimeout(checkFrame, Math.max(1, FRAME_TIMEOUT_MS - elapsed));
        }
      };
      startupTimer = window.setTimeout(checkFrame, FRAME_TIMEOUT_MS);
      try {
        const relayUrl = isMpegTs && !archive ? await ensureRelay() : null;
        if (!isCurrentAttempt(attemptId)) return;
        if (engine === 'direct') {
          if (isHls) return await startHlsPlayback(attemptId);
          if (isMpegTs) return await startMpegTsPlayback(relayUrl || sourceUrl, attemptId);
          observeFrames(attemptId);
          video.src = sourceUrl;
          playAttachedMedia();
          return;
        }
        pendingProxyStart = true;
        // The host bounds cold native plugin loading separately. Start the
        // frame deadline once LibVLC exposes its media endpoint.
        if (engine === 'libvlc') clearStartupTimer();
        const result = normalizeProxyStartResult(await window.electron.startVlcProxy(sourceUrl, {
          mode: engine === 'ffmpeg' ? ffmpegMode : 'libvlc', relayId: activeRelayId
        }));
        if (!isCurrentAttempt(attemptId)) {
          if (result.proxyId) void window.electron.stopVlcProxy(result.proxyId).catch(() => {});
          return;
        }
        pendingProxyStart = false;
        if (!result.ok || !result.url) return failEngine(attemptId, 'Compatibility proxy failed');
        proxyId = result.proxyId;
        if (engine === 'libvlc') {
          started = performance.now();
          startupTimer = window.setTimeout(checkFrame, FRAME_TIMEOUT_MS);
        }
        await startMpegTsPlayback(result.url, attemptId);
      } catch {
        failEngine(attemptId, engine === 'direct' ? 'Stream decode error' : 'Compatibility proxy failed');
      }
    };

    const setupPlayer = async () => {
      if (windowForArchive && windowForArchive.offset > 0) {
        try {
          if (!streamId) throw new Error('Missing stream ID.');
          sourceUrl = await window.electron.xtreamArchiveUrl(
            sourceId, streamId, windowForArchive.startUtc, windowForArchive.durationMinutes
          );
        } catch {
          return markPlaybackFailed('Archive unavailable.');
        }
        if (isCancelled) return;
      }
      let engines: readonly Engine[] = ['direct'];
      try {
        engines = await window.electron.getPlaybackEngines();
      } catch {
        if (window.electron.platform === 'win32' || window.electron.platform === 'darwin') {
          engines = ['direct', 'ffmpeg', 'libvlc'];
        }
      }
      if (isCancelled) return;
      if (!archive) migrateEnginePreference(channelKey, legacyKey);
      engineAttempt = createEngineAttempt(channelKey, engines, globalEngine, window.localStorage,
        archive ? undefined : sourceUrl, smartEngine);
      if (engineAttempt.engine) await startEngine(engineAttempt.engine);
      else markPlaybackFailed('Playback engine unavailable');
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
      if (video.paused || !mediaAttached || terminalFailure) return;
      if (!hasDecodedFrame && video.videoWidth > 0 && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
          (video.getVideoPlaybackQuality?.().totalVideoFrames || 0) > 0) confirmFirstFrame(activeAttemptId);
      if (!hasDecodedFrame) return;
      hasStartedPlayback = true;
      recovery.playing(performance.now(), video.currentTime);
      userPausedRef.current = false;
      setIsUserPaused(false);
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
        mediaPosition()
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
      if (!archive) joinLiveEdgeOnce();
      playbackReporter.playing(getCurrentStreamMode());
      if (video.videoHeight > 0) sessionTelemetryRef.current.videoHeight = video.videoHeight;
      emitSessionMetrics();
    };
    
    const handleBufferInterruption = (event: Event) => {
      if (!hasStartedPlayback) {
        jumpBufferGaps(video);
        return;
      }
      if (recoveringFromStall || video.paused) return;
      if (event.type === 'stalled' && video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) return;

      recoveringFromStall = true;
      playbackReporter.stalled();
      if (!archive && !delayedPlaybackRef.current && recovery.stalled(performance.now())) {
        const variant = lowerQuality();
        if (variant) return failEngine(activeAttemptId, 'Stream network error', variant);
      }
      showBufferingIndicator();
      if (!archive) increaseAdaptiveBufferIfNeeded();
      jumpBufferGaps(video);
      refillBeforeResuming();
    };

    const handlePause = () => {
      if (isCancelled || !mediaAttached || !hasStartedPlayback || rebufferTimer !== null) return;
      setIsPlaying(false);
      setBufferingText('Paused');
      mediaSessionCoordinator.updatePlaybackState(
        'live',
        'paused',
        mediaPosition()
      );
    };

    const handleEnded = () => {
      if (!mediaAttached || terminalFailure) return;
      if (!hasDecodedFrame) return failEngine(activeAttemptId, 'Stream decode error');
      if (channel.duration <= 0 && autoReconnect && canLeaveSource()) return failEngine(activeAttemptId, 'Stream network error');
      clearBufferingIndicatorTimer();
      clearRebufferTimer();
      setIsBuffering(false);
      setBufferingText('Stream ended');
      setIsPlaying(false);
      setPlaybackStatus('idle');
      if (archive) {
        userPausedRef.current = true;
        setIsUserPaused(true);
      }
      mediaSessionCoordinator.updatePlaybackState('live', 'none', null);
      playbackReporter.ended();
    };

    const handleError = () => {
      if (!mediaAttached || !video.error || video.error.code === MediaError.MEDIA_ERR_ABORTED) return;
      failEngine(activeAttemptId, video.error.code === MediaError.MEDIA_ERR_NETWORK ? 'Stream network error' : 'Stream decode error');
    };

    let savedPosition = -3;
    const updateArchive = () => {
      if (!windowForArchive || !mediaAttached || terminalFailure || isCancelled) return;
      if (pendingPosition > 0) {
        if (getBufferedSeekTime(video.buffered, pendingPosition) !== pendingPosition) return;
        video.currentTime = pendingPosition;
        pendingPosition = 0;
        playAttachedMedia();
      }
      const position = Math.max(0, windowForArchive.offset + video.currentTime);
      setArchivePosition(Math.min(position, windowForArchive.duration));
      if (hasDecodedFrame && video.currentTime > 0 &&
          (Math.abs(position - savedPosition) >= 3 || position >= windowForArchive.duration)) {
        saveArchivePosition(channel, position);
        savedPosition = position;
      }
      if (position >= windowForArchive.duration && !video.ended && !video.paused) {
        video.pause();
        onStopRef.current();
      }
    };
    // A provider can deliver a whole minute before the requested frame.
    // Wait for that frame to be buffered before issuing the in-minute seek.
    const archiveTimer = archive ? window.setInterval(updateArchive, 200) : undefined;
    video.addEventListener('playing', handlePlaying);
    video.addEventListener('pause', handlePause);
    video.addEventListener('waiting', handleBufferInterruption);
    video.addEventListener('stalled', handleBufferInterruption);
    video.addEventListener('ended', handleEnded);
    video.addEventListener('error', handleError);

    // Recover small PTS gaps without competing with the decoder. This runs
    // less often and only after the first frame is playing; during a display
    // change (for example when HDMI is attached) Chromium can briefly report
    // transient buffered ranges and repeated seeks/play() calls make the
    // interruption much worse.
    const gapSkipperInterval = setInterval(() => {
      if (mediaAttached && hasStartedPlayback && autoReconnect && !archive && !video.ended &&
          recovery.frozen(performance.now(), video.currentTime, !canLeaveSource() || video.seeking)) {
        failEngine(activeAttemptId, 'Stream network error');
        return;
      }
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
      jumpBufferGaps(video);
      if (rebufferTimer === null && video.currentTime !== prevTime && video.paused) {
        video.play().catch(() => {});
      }
    }, 1000);

    void setupPlayer();

    return () => {
      if (windowForArchive && hasDecodedFrame && pendingPosition === 0 && video.currentTime > 0) {
        saveArchivePosition(channel, windowForArchive.offset + video.currentTime);
      }
      isCancelled = true;
      if (playbackReporterRef.current === playbackReporter) playbackReporterRef.current = null;
      clearStallRecoveryBoost();
      detachAttempt();
      releaseRelay();
      video.removeEventListener('playing', handlePlaying);
      video.removeEventListener('pause', handlePause);
      video.removeEventListener('waiting', handleBufferInterruption);
      video.removeEventListener('stalled', handleBufferInterruption);
      video.removeEventListener('ended', handleEnded);
      video.removeEventListener('error', handleError);
      window.clearTimeout(reconnectTimer);
      clearInterval(gapSkipperInterval);
      window.clearInterval(archiveTimer);
    };
  }, [applyLiveBufferProfiles, archive, autoReconnect, channelKey, legacyKey, smartEngine, channel, cleanupPlayers, emitSessionMetrics, globalEngine,
    mediaPosition, retryNonce, sessionId, showMediaNotice, sourceId, streamId, windowForArchive]);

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
          fallbackSubtitle: archive ? t('Archive') : t('Live TV'),
          artwork: artwork.src ? [artwork] : []
        }),
        playbackState: getPlaybackState(),
        positionState: mediaPosition(),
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
  }, [archive, channel.logoUrl, channel.name, currentProgram, mediaPosition, pausePlayback, qualityMappings, resumePlayback, t]);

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
      const relay = playbackRelayRef.current?.sourceUrl === channel.streamUrl ? playbackRelayRef.current : null;
      if (relay || isLocalProxyPlaybackRef.current) {
        const counter = trafficCounterRef.current;
        try {
          const bytes = relay ? await window.electron.getPlaybackRelayTraffic(relay.id) : await window.electron.getProxyTraffic();
          // A new helper starts at zero; a shared relay keeps its byte counter
          // across attempts. Ignore responses already superseded by a new source.
          if (cancelled || counter !== trafficCounterRef.current) return;
          if (Number.isFinite(bytes) && bytes > 0) {
            bytesRef.current = Math.max(bytesRef.current, counter.offset + bytes);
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
        videoCodec = mediaCodecsRef.current.videoCodec || 'Unknown';
        audioCodec = mediaCodecsRef.current.audioCodec || 'Unknown';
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
    } catch {
      console.error('PIP Toggle failed.');
    }
  };

  const requestFullscreen = async (requestedFullscreen: boolean) => {
    if (fullscreenTransitioningRef.current) return;
    fullscreenTransitioningRef.current = true;
    setIsFullscreenTransitioning(true);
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
    } catch {
      if (fullscreenTransitionTimerRef.current !== null) {
        window.clearTimeout(fullscreenTransitionTimerRef.current);
        fullscreenTransitionTimerRef.current = null;
      }
      fullscreenTransitioningRef.current = false;
      setIsFullscreenTransitioning(false);
      console.error('Fullscreen toggle failed.');
    }
  };

  const handleFullscreenToggle = () => requestFullscreen(!isFullscreenRef.current);

  const collapsePlayer = () => {
    setExpandedPresentation({ request: collapseRequest, expanded: false });
    if (isFullscreenRef.current) void requestFullscreen(false);
  };

  const expandPlayer = useCallback(() => {
    if (!immersiveControlsVisibleRef.current) {
      immersiveControlsVisibleRef.current = true;
      setAreImmersiveControlsVisible(true);
    }
    setExpandedPresentation({ request: collapseRequest, expanded: true });
  }, [collapseRequest]);

  const closeSplitView = () => {
    setSplitView(null);
    window.requestAnimationFrame(() => moreButtonRef.current?.focus());
  };

  const openSplitView = () => {
    if (singleConnection && !window.confirm(t('This account allows one connection. Playing a second channel may interrupt the first. Continue?'))) return;
    if (document.pictureInPictureElement === videoRef.current && document.pictureInPictureElement) {
      void document.exitPictureInPicture().catch(() => {});
    }
    sessionTelemetryRef.current.splitViewUsed = true;
    emitSessionMetrics();
    void window.electron.recordTelemetryFeatureEvent?.('split-view-opened')?.catch(() => {});
    setSplitView({ request: collapseRequest, channelId: '', secondAudio: false });
  };

  const splitViewAction = !isSplitView && !archive && availableChannels.length > 1 && (
    <button type="button" className="player-menu-action"
      title={t('Watch two channels')} aria-label={t('Watch two channels')}
      onClick={openSplitView}>
      <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" fill="none" aria-hidden="true">
        <rect x="3" y="5" width="18" height="14" rx="2" /><path d="M12 5v14" />
      </svg>
      {t('Watch two channels')}
    </button>
  );

  const renderQualitySelector = (mode: 'compact' | 'immersive') => (
    <PlaybackQualityMenu key={groupKey + channelKey} mode={mode} channel={channel} channelKey={channelKey} sourceId={sourceId}
      groupKey={groupKey} globalEngine={globalEngine} activeEngine={activeEngine} qualityMappings={qualityMappings}
      autoQuality={autoQuality} onPlayChannel={onPlayChannel} onRetry={() => setRetryNonce(value => value + 1)} />
  );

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
      if (event.key === 'Escape' && isFullscreenRef.current && !hudShellRef.current?.querySelector(':popover-open')) {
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
    const variant = variants[(currentIndex + 1 + variants.length) % variants.length];
    rememberQuality(groupKey, playbackVariantKey(sourceId, variant), 'manual');
    onPlayChannel(variant);
  }, [channel, groupKey, sourceId, onPlayChannel]);

  const finalizingRecording = recordingState.status === 'finalizing';
  const recordingAction = finalizingRecording ? 'Finalizing' : recordingState.status === 'recording' ? 'Stop recording' : 'Start recording';

  const isRecording = recordingState.status === 'recording' || finalizingRecording;
  const renderMediaActions = () => (
    <>
      <button onClick={captureFrame} className="player-menu-action" title={t("Take screenshot")} aria-label={t("Take screenshot")}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
          <path d="M5 7h3l2-2h4l2 2h3a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z" />
          <circle cx="12" cy="13" r="3.5" />
        </svg>
        {t("Take screenshot")}
      </button>
      {!archive && <button
        onClick={toggleRecording}
        className="player-menu-action"
        disabled={finalizingRecording}
        aria-busy={finalizingRecording}
        title={t(recordingAction === 'Start recording' ? 'Record source as MKV' : recordingAction)}
        aria-label={t(recordingAction)}
      >
        <span className="player-record-dot" />
        {t(recordingAction)}
      </button>}
      {isRecording && (
        <span className="player-recording-status" role="status">
          {recordingState.status === 'finalizing' ? t('Finalizing') : formatRecordingDuration(recordingState.startedAtUtc, recordingClock)}
          {' · '}{formatRecordingBytes(recordingState.bytes)}
        </span>
      )}
    </>
  );

  const networkHistoryPeak = Math.max(1, ...stats.networkHistory);
  const displayChannelName = getChannelBaseNamePreserveCase(channel.name, qualityMappings) || channel.name;
  const minutes = isImmersive && !archive && currentProgram
    ? getProgrammeMinutes(currentProgram, epgTickMs) : null;
  const programmeTime = minutes && t(
    minutes.remaining === 1 ? '{duration} min · 1 min left' : '{duration} min · {remaining} min left',
    minutes
  );
  const startTime = currentProgram && formatProgrammeTime(currentProgram.startUtc, locale);
  const endTime = currentProgram && formatProgrammeTime(currentProgram.stopUtc, locale);
  const playPauseLabel = t(showPlayAction ? 'Play' : 'Pause');
  const rewindLabel = t('Rewind {seconds} seconds', { seconds: LIVE_REWIND_SECONDS });

  const timeshiftControls = liveTimeshiftEnabled && (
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
  );

  const playerControls = (
    <>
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

        {isImmersive && liveTimeshiftEnabled && (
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

        {(isImmersive || Boolean(archive)) && (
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
        )}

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
          <div className="hud-volume-slider">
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
        </div>

        <PlayerPopover label={t('More options')} buttonRef={moreButtonRef} align="right"
          buttonClass="player-ghost-button hud-more" button={
            <>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" />
              </svg>
              {isRecording && <span className="player-record-dot" role="status" aria-label={t('Recording in progress')} />}
            </>
          }>
          {renderMediaActions()}
          <button type="button" className="player-menu-action" aria-pressed={showStats}
            onClick={() => {
              if (!showStats) void window.electron.recordTelemetryFeatureEvent?.('stats-overlay-opened')?.catch(() => {});
              setShowStats(!showStats);
            }}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
              <path d="M6 20v-6m6 6V4m6 16V10" />
            </svg>
            {t('Playback statistics')}
          </button>
          {splitViewAction}
        </PlayerPopover>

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

        {!isSplitView && (
          <button
            type="button"
            onClick={isImmersive ? collapsePlayer : expandPlayer}
            className="player-ghost-button"
            title={t(isImmersive ? 'Collapse player' : 'Expand Player')}
            disabled={isFullscreenTransitioning}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <polyline points={isImmersive ? '6 9 12 15 18 9' : '18 15 12 9 6 15'} />
            </svg>
          </button>
        )}
      </div>
    </>
  );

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
        if (event.key === 'Escape' && isSplitView && !isFullscreen && !hudShellRef.current?.querySelector(':popover-open')) closeSplitView();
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
          blur={settingsOpen ? 3 : 7}
          optics={COMPACT_BAR_GLASS_OPTICS}
        />
      )}
      {/* Video element (Always rendered to avoid unmounting, styled relative to the player state) */}
      <video
        key={nativeAudio ? 'native' : 'stream'}
        ref={videoRef}
        autoPlay
        playsInline
        muted={listenToSecond}
        preload="auto"
        className={`player-video ${isImmersive ? 'player-video--immersive' : 'player-video--compact'}`}
        tabIndex={0}
        aria-label={t(archive ? '{channel} archive video' : '{channel} live video', { channel: displayChannelName })}
        onClick={isImmersive ? revealImmersiveControls : expandPlayer}
        onKeyDown={(event) => {
          if (event.key !== ' ' && event.key !== 'Enter') return;
          event.preventDefault();
          if (isImmersive) revealImmersiveControls();
          else expandPlayer();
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
              ? <SecondaryLivePlayer normalizeVolume={normalizeVolume} channel={secondChannel} volume={volume} muted={!listenToSecond} />
              : <p className="split-view-placeholder">{t('Select second channel')}</p>}
          </div>
        </>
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
              {t(bufferingText)}
            </span>
          )}
        </div>
      )}

      {/* Playback Stats Panel Overlay */}
      {showStats && (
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
            <span>{t("Viewport / Frames")}</span><strong>{t(stats.resolution)} {t("·")} {t(stats.fps)} {t("·")} {stats.droppedFrames} {t("dropped")}</strong>
            <span>{t("Current bitrate")}</span><strong>{t(stats.inputBitrate)}</strong>
            <span>{t("Codecs")}</span><strong>{t(stats.videoCodec)} {t("/")} {t(stats.audioCodec)}</strong>
            <span>{t("Transferred")}</span><strong>{stats.readBytes}</strong>
          </div>

          <div className="player-stats-live-metrics">
            <div className="player-stats-meter-row">
              <span>{t("Connection speed")}</span>
              <div className="player-stats-speed-track" aria-hidden="true">
                <i style={{ width: `${Math.min(100, (stats.connectionSpeedKbps / 25000) * 100)}%` }} />
              </div>
              <strong>{t(stats.connectionSpeed)}</strong>
            </div>
            <div className="player-stats-meter-row">
              <span>{t("Network activity")}</span>
              <div className="player-network-chart" aria-label={t('Network activity: {activity}', { activity: t(stats.networkActivity) })}>
                {stats.networkHistory.map((sample, index) => (
                  <i key={`${index}-${sample}`} style={{ height: `${Math.max(3, (sample / networkHistoryPeak) * 100)}%` }} />
                ))}
              </div>
              <strong>{t(stats.networkActivity)}</strong>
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
          className={`hud-controls-shell ${areImmersiveControlsVisible ? 'hud-controls-shell--visible' : 'hud-controls-shell--hidden'} ${isTimeshiftOpen || archive ? 'hud-controls-shell--timeshift' : ''}`}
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
              restHeight={94}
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
          {windowForArchive && (
            <div className="live-timeshift-tray live-timeshift-tray--open">
              <ArchiveControls key={sessionId} duration={windowForArchive.duration} position={archivePosition} onSeek={seekArchive} />
            </div>
          )}
          {timeshiftControls}
          <div className="hud-controls-inner">
          {/* Left Section: Active Channel Details */}
          <div className="hud-details">
            <div className="hud-channel">
              <div className="hud-title-row">
                <h4 className="hud-title" title={displayChannelName}>{displayChannelName}</h4>
                {renderQualitySelector('immersive')}
              </div>
            </div>
            {currentProgram && programmeTime && (
              <div className="hud-programme" title={currentProgram.title}>
                <strong>{currentProgram.title}</strong>
                <div className="hud-programme-timeline">
                  <time dateTime={currentProgram.startUtc}>{startTime}</time>
                  <div className="player-progress" role="progressbar" aria-label={currentProgram.title}
                    aria-valuenow={Math.round(currentProgress)} aria-valuetext={`${startTime} – ${endTime} · ${programmeTime}`}>
                    <div className="player-progress-fill" style={{ width: `${currentProgress}%` }} />
                  </div>
                  <time dateTime={currentProgram.stopUtc}>{endTime}</time>
                </div>
                <span aria-hidden="true">{programmeTime}</span>
              </div>
            )}
          </div>

          {playerControls}
          </div>
        </div>
      )}

      {/* Compact Mode Layout next to Video Canvas */}
      {!isImmersive && (
        <>
          {timeshiftControls}
          <div className="compact-bar-inner">
            <div className="compact-lead">
              {/* Video Placeholder in flex flow (only in compact mode to reserve space for absolute video element) */}
              <button
                type="button"
                className="player-preview-spacer"
                onClick={expandPlayer}
                title={t("Expand player inside app")}
                aria-label={t('Expand {channel} player', { channel: displayChannelName })}
              />

              {/* Details Column */}
              <div className="compact-details">
                <div className="compact-title-row">
                  <span className="compact-channel" title={displayChannelName}>
                    {displayChannelName}
                  </span>
                  {renderQualitySelector('compact')}
                  <span className="compact-program-space">
                    <span className="compact-program" title={currentProgram?.title}>
                      {currentProgram ? currentProgram.title : t('No guide programme')}
                    </span>
                  </span>
                </div>

                {windowForArchive ? (
                  <ArchiveControls key={sessionId} compact duration={windowForArchive.duration} position={archivePosition} onSeek={seekArchive} />
                ) : currentProgram && (
                  <div className="compact-progress-row">
                    <div className="player-progress">
                      <div className="player-progress-fill" style={{ width: `${currentProgress}%` }} />
                    </div>
                    <span className="compact-time">
                      {startTime} {t("-")} {endTime}
                    </span>
                  </div>
                )}

                <div className={`compact-state ${isPlaying ? 'compact-state--connected' : ''}`}>
                  {t(compactPlaybackStateText({ isPlaying, bufferingText }))}
                </div>
              </div>
            </div>

            {playerControls}
          </div>
        </>
      )}

      {playbackFailure && (
        <div className="player-error-panel" role="alert">
          <strong>{t(playbackFailure.message)}</strong>
          <span>{t('{count} playback attempts.', { count: playbackAttempts.length })}</span>
          <div>
            <button type="button" onClick={() => setRetryNonce(value => value + 1)}>{t("Retry")}</button>
            {!archive && (channel.variants?.length || 0) > 1 && <button type="button" onClick={tryAnotherQuality}>{t("Try another quality")}</button>}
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
