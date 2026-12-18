import { useVolumeNormalization } from '../hooks/useVolumeNormalization';
import { displayProgrammeTitle } from '../services/epgShared';
import { saveArchivePosition } from '../services/resume';
import { useI18n } from '../hooks/useI18n';
import { useConfirm } from '../hooks/useConfirm';
import React, { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ArchiveControls } from './ArchiveControls';
import { archiveWindow } from '../services/archivePlayback';
import { pluralKey } from '../services/plural';
import { formatPercent } from '../services/localeFormat';
import { formatProgrammeTime } from '../services/programmeTime';
import {
  bufferedSecondsAhead, jumpBufferGaps, loadHlsModule, loadMpegTsModule, playMedia, releaseMedia, unsupportedAudio,
  type HlsPlayer, type MpegTsPlayer
} from '../services/playbackMedia';
import { playbackStreamKindOrDefault } from '../services/playbackStreamKind';
import { PlaybackQualityMenu } from './PlaybackQualityMenu';
import {
  createLiveRecovery, nextQualityChannel, playbackProgressPosition, playbackVariantKey, qualityChoice, qualityGroupKey,
  rememberQuality
} from '../services/playbackRecovery';
import { channelEngineKey, createEngineAttempt, enginePreference, migrateEnginePreference, FRAME_TIMEOUT_MS, frameTimedOut, type Engine, type EngineMode } from '../services/engineFallback';
import { SecondaryLivePlayer } from './SecondaryLivePlayer';
import { SplitViewToolbar } from './SplitViewToolbar';
import { createPlaybackSessionReporter } from '../services/playbackSessionReporter';
import { classifyPlaybackFailure, playbackFailureMessage, redactPlaybackDiagnostic } from '../services/playbackFailure';
import { normalizeProxyStartResult } from '../services/proxyStartResult';
import { compactPlaybackStateText } from '../services/compactPlaybackState';
import { getProgrammeMinutes } from '../services/epgSchedule';
import { buildLiveMediaMetadata, buildProgrammePositionState, mediaSessionCoordinator } from '../services/mediaSession';
import { renderInitialsArtwork, resolveChannelMediaArtwork } from '../services/mediaSessionArtwork';
import {
  buildHlsBufferConfig,
  buildMpegTsBufferConfig,
  getRememberedAdaptiveBufferLevel,
  MPEGTS_BUFFER_PROFILES,
  POST_STALL_BOOST_MS,
  POST_STALL_TARGET_BOOST_SECONDS,
  REBUFFER_TARGET_SECONDS,
  rememberAdaptiveBufferLevel,
  reservePercent,
  STARTUP_RESERVE_SECONDS,
  HLS_QUALITY_CONFIG
} from '../services/playbackStartupPolicy';
import { getChannelBaseNamePreserveCase, getChannelQualityLabel } from '../services/utils';
import { getBufferedSeekTime, LIVE_REWIND_WINDOW_SECONDS } from '../services/liveTimeshift';
import { describeTracks, NO_PLAYBACK_TRACKS, type PlaybackTracks, type RawTrack } from '../services/playbackTracks';
import { sleepTimerDeadline, type SleepTimerChoice } from '../services/playbackSleepTimer';
import type { PlayerShortcutAction } from '../services/playbackShortcuts';
import { LiveTimeshiftControls } from './LiveTimeshiftControls';
import { followGlass, GlassLayer } from './liquid-glass/glass-layer';
import type { GlassOptics } from './liquid-glass/glass-layer';
import { PlayerControls } from './player/PlayerControls';
import { PlayerMoreMenu } from './player/PlayerMoreMenu';
import { PlayerStatsPanel } from './player/PlayerStatsPanel';
import type { PlayerVideoFit, SessionTelemetry, TrafficCounter } from './player/playerTypes';
import { useRecordingState, type PlaybackRelayHandle } from '../hooks/usePlayerRecordingState';
import { useImmersiveControls } from '../hooks/usePlayerImmersiveControls';
import { useNativeFullscreen } from '../hooks/usePlayerNativeFullscreen';
import { usePlaybackStats } from '../hooks/usePlayerPlaybackStats';
import { useLiveTimeshift, type TimeshiftFeature } from '../hooks/usePlayerLiveTimeshift';
import { usePlayerShortcuts } from '../hooks/usePlayerShortcuts';
import './player/player.css';

import type { Channel, EPGProgram, PlaybackAttempt, PlaybackFailure, PlaybackSessionEvent, PlaybackStatus } from '../types';

export type { PlayerVideoFit } from './player/playerTypes';

interface VideoPlayerProps {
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
  /** How the expanded picture fills the player. Uncontrolled ('contain') when omitted. */
  videoFit?: PlayerVideoFit;
  onVideoFitChange?: (fit: PlayerVideoFit) => void;
  /** Solid surfaces: no WebGL glass and no backdrop blur. */
  reduceVisualEffects?: boolean;
  /** Called when the sleep timer elapses. Playback stops (onStop) when omitted. */
  onSleepTimerElapsed?: () => void;
}

const TRANSIENT_BUFFERING_INDICATOR_DELAY_MS = 800;
const REBUFFER_MAX_WAIT_MS = 8000;
const REBUFFER_CHECK_INTERVAL_MS = 250;
const ARCHIVE_SEEK_STEP_SECONDS = 10;
// Fetch channel artwork for the system media controls only once the viewer
// stays on a channel; zapping through channels requests no logos.
const MEDIA_ARTWORK_DWELL_MS = 1000;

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

function mediaQueryStore(query: string) {
  return {
    subscribe(onChange: () => void) {
      const list = window.matchMedia?.(query);
      list?.addEventListener('change', onChange);
      return () => list?.removeEventListener('change', onChange);
    },
    matches: () => Boolean(window.matchMedia?.(query).matches)
  };
}

const reducedTransparencyQuery = mediaQueryStore('(prefers-reduced-transparency: reduce)');
const reducedMotionQuery = mediaQueryStore('(prefers-reduced-motion: reduce)');

interface RawTrackState {
  session: string;
  audio: RawTrack[];
  audioId: number | null;
  subtitles: RawTrack[];
  subtitleId: number;
}

const subtitleTextTracks = (video: HTMLVideoElement) =>
  Array.from(video.textTracks).filter(track => track.kind === 'subtitles' || track.kind === 'captions');

type AlwaysOnTopBridge = { setAlwaysOnTop?: (enabled: boolean) => Promise<boolean> };

const setWindowAlwaysOnTop = (enabled: boolean) => {
  // Bridge contract: setAlwaysOnTop(enabled). Older hosts simply lack it.
  void (window.electron as AlwaysOnTopBridge).setAlwaysOnTop?.(enabled)?.catch(() => {});
};

export const VideoPlayer: React.FC<VideoPlayerProps> = ({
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
  onPlaybackEvent,
  videoFit: controlledVideoFit,
  onVideoFitChange,
  reduceVisualEffects = false,
  onSleepTimerElapsed
}) => {
  const { t, locale } = useI18n();
  const confirm = useConfirm();
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  // The element itself (not only the ref) so listeners follow a remounted <video>.
  const [videoElement, setVideoElement] = useState<HTMLVideoElement | null>(null);
  const attachVideo = useCallback((element: HTMLVideoElement | null) => {
    videoRef.current = element;
    setVideoElement(element);
  }, []);
  const { archive, streamId, resumeSeconds = 0 } = channel;
  const nativeAudio = playbackStreamKindOrDefault(channel.streamUrl) === 'native';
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
  const trafficCounterRef = useRef<TrafficCounter>({ offset: 0, baseline: 0 });
  const channelKey = useMemo(() => playbackVariantKey(sourceId, channel), [sourceId, channel]);
  const legacyKey = useMemo(() => channelEngineKey(sourceId, channel.attributes?.['stream-id'] || channel.streamUrl, true), [sourceId, channel]);
  const groupKey = useMemo(() => qualityGroupKey(sourceId, channel, qualityMappings), [sourceId, channel, qualityMappings]);
  const [activeEngine, setActiveEngine] = useState<Engine | null>(null);
  const onRecordSessionBytesRef = useRef(onRecordSessionBytes);
  const onPlaybackEventRef = useRef(onPlaybackEvent);
  const playbackReporterRef = useRef<ReturnType<typeof createPlaybackSessionReporter> | null>(null);
  const onStopRef = useRef(onStop);
  const onNextChannelRef = useRef(onNextChannel);
  const onPrevChannelRef = useRef(onPrevChannel);
  const onSleepTimerElapsedRef = useRef(onSleepTimerElapsed);
  const currentProgramRef = useRef(currentProgram);
  const mediaPosition = useCallback(() => {
    const video = videoRef.current;
    return windowForArchive && video
      ? { duration: windowForArchive.duration, position: Math.max(0, Math.min(windowForArchive.duration,
        windowForArchive.offset + video.currentTime)), playbackRate: 1 }
      : buildProgrammePositionState(currentProgramRef.current, Date.now());
  }, [windowForArchive]);
  const userPausedRef = useRef(false);
  const isLocalProxyPlaybackRef = useRef(false);
  const playbackRelayRef = useRef<PlaybackRelayHandle | null>(null);
  const isSplitViewRef = useRef(false);
  const sessionIdRef = useRef(sessionId);
  const mediaCodecsRef = useRef<{ videoCodec: string; audioCodec: string }>({ videoCodec: '', audioCodec: '' });
  const sessionTelemetryRef = useRef<SessionTelemetry>({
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
  const mpegtsSpeedKbpsRef = useRef<number | null>(null);
  const connectionSpeedKbpsRef = useRef(0);
  const adaptiveBufferLevelRef = useRef<0 | 1 | 2>(0);
  const reserveTargetRef = useRef<number | null>(null);
  const mediaNoticeTimerRef = useRef<number | null>(null);
  const showControlsRef = useRef<() => void>(() => {});

  const [isPlaying, setIsPlaying] = useState(false);
  const [isUserPaused, setIsUserPaused] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [bufferingText, setBufferingText] = useState('Idle');
  const [showStats, setShowStats] = useState(false);
  const [expandedPresentation, setExpandedPresentation] = useState({ request: collapseRequest, expanded: false });
  const [miniPresentation, setMiniPresentation] = useState({ request: collapseRequest, mini: false });
  const [isPictureInPicture, setIsPictureInPicture] = useState(false);
  const [mediaNotice, setMediaNotice] = useState('');
  const [isCapturing, setIsCapturing] = useState(false);
  const [playbackStatus, setPlaybackStatus] = useState<PlaybackStatus>('idle');
  const [playbackFailure, setPlaybackFailure] = useState<PlaybackFailure | null>(null);
  // The compact bar has no room for the failure panel: it shows a short status
  // there and floats the panel above the bar only when the user opens it.
  const [openedFailure, setOpenedFailure] = useState<PlaybackFailure | null>(null);
  const [playbackAttempts, setPlaybackAttempts] = useState<PlaybackAttempt[]>([]);
  const [retryNonce, setRetryNonce] = useState(0);
  const [rawTracks, setRawTracks] = useState<RawTrackState>({ session: '', audio: [], audioId: null, subtitles: [], subtitleId: -1 });
  const [localVideoFit, setLocalVideoFit] = useState<PlayerVideoFit>(controlledVideoFit ?? 'contain');
  const [sleepTimer, setSleepTimer] = useState<{ choice: SleepTimerChoice; deadline: number } | null>(null);
  const [resolvedArtwork, setResolvedArtwork] = useState<{ key: string; image: MediaImage } | null>(null);

  const [preMuteVolume, setPreMuteVolume] = useState(80);
  const [splitView, setSplitView] = useState<{ request: number; channelId: string; secondAudio: boolean } | null>(null);
  const prefersReducedTransparency = useSyncExternalStore(reducedTransparencyQuery.subscribe, reducedTransparencyQuery.matches);
  const prefersReducedMotion = useSyncExternalStore(reducedMotionQuery.subscribe, reducedMotionQuery.matches);
  const plainSurfaces = reduceVisualEffects || prefersReducedTransparency;
  const [isHudGlassLive, setIsHudGlassLive] = useState(true);
  const hudShellRef = useRef<HTMLDivElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const rewindButtonRef = useRef<HTMLButtonElement>(null);
  const playPauseButtonRef = useRef<HTMLButtonElement>(null);
  const videoFit = controlledVideoFit ?? localVideoFit;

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

  const handleFullscreenEntered = useCallback(() => {
    sessionTelemetryRef.current.fullscreenUsed = true;
    emitSessionMetrics();
    void window.electron.recordTelemetryFeatureEvent?.('fullscreen-entered')?.catch(() => {});
  }, [emitSessionMetrics]);

  const showControls = useCallback(() => showControlsRef.current(), []);
  const {
    isFullscreen, isFullscreenRef, isTransitioning: isFullscreenTransitioning, requestFullscreen, toggleFullscreen
  } = useNativeFullscreen({ hudShellRef, showControls, onEntered: handleFullscreenEntered });

  const isExpanded = expandedPresentation.request === collapseRequest && expandedPresentation.expanded;
  const activeSplitView = !archive && splitView?.request === collapseRequest ? splitView : null;
  const isSplitView = activeSplitView !== null;
  const isMini = !isSplitView && miniPresentation.request === collapseRequest && miniPresentation.mini;
  const isImmersive = isExpanded || isFullscreen || isSplitView || isMini;
  const {
    visible: areImmersiveControlsVisible, reveal: revealImmersiveControls, show: showImmersiveControls
  } = useImmersiveControls({ isImmersive, restartKey: isFullscreen, hudShellRef });

  useEffect(() => {
    showControlsRef.current = showImmersiveControls;
  }, [showImmersiveControls]);

  const showPlayAction = isUserPaused || bufferingText === 'Click to start playback';
  const canControlPlayback = showPlayAction || playbackStatus === 'playing' || playbackStatus === 'buffering';

  const recordTimeshiftFeature = useCallback((feature: TimeshiftFeature) => {
    if (feature === 'timeshift-rewind') {
      sessionTelemetryRef.current.timeshiftUsed = true;
      emitSessionMetrics();
    }
    void window.electron.recordTelemetryFeatureEvent?.(feature)?.catch(() => {});
  }, [emitSessionMetrics]);

  const timeshift = useLiveTimeshift({
    videoRef,
    hlsRef,
    mpegtsRef,
    adaptiveBufferLevelRef,
    userPausedRef,
    archive: Boolean(archive),
    sessionId,
    enabled: liveTimeshiftEnabled,
    canControlPlayback,
    fastPolling: areImmersiveControlsVisible,
    onFeatureUsed: recordTimeshiftFeature
  });
  const {
    enabledRef: liveTimeshiftEnabledRef, delayedPlaybackRef, applyLiveBufferProfiles, setDelayedPlayback,
    resetDelayedPlayback, getTargetLiveTime, refreshTimeline, readLiveTimeline, seekLivePlayback
  } = timeshift;
  const isTimeshiftOpen = liveTimeshiftEnabled && timeshift.isDelayedPlayback && timeshift.hasTimeline;
  const canRewindLive = liveTimeshiftEnabled && canControlPlayback && timeshift.timelineAvailable && timeshift.canRewind;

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
    isSplitViewRef.current = isSplitView;
  }, [isSplitView]);

  useEffect(() => {
    sessionIdRef.current = sessionId;
  }, [sessionId]);

  const handleTimeshiftScrub = useCallback(() => {
    sessionTelemetryRef.current.timeshiftUsed = true;
    emitSessionMetrics();
    void window.electron.recordTelemetryFeatureEvent?.('timeshift-scrub')?.catch(() => {});
  }, [emitSessionMetrics]);

  useEffect(() => {
    if (!isImmersive || isSplitView || plainSurfaces) {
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
  }, [areImmersiveControlsVisible, isImmersive, isSplitView, plainSurfaces]);

  useEffect(() => {
    const hud = hudShellRef.current;
    if (!hud || !isImmersive || isSplitView) return;
    followGlass(hud);
  }, [isImmersive, isSplitView, isTimeshiftOpen]);

  useEffect(() => {
    onRecordSessionBytesRef.current = onRecordSessionBytes;
    onPlaybackEventRef.current = onPlaybackEvent;
    onStopRef.current = onStop;
    onNextChannelRef.current = onNextChannel;
    onPrevChannelRef.current = onPrevChannel;
    onSleepTimerElapsedRef.current = onSleepTimerElapsed;
    currentProgramRef.current = currentProgram;
  }, [currentProgram, onNextChannel, onPlaybackEvent, onPrevChannel, onRecordSessionBytes, onSleepTimerElapsed, onStop]);

  const pausePlayback = useCallback(() => {
    const video = videoRef.current;
    if (!video || userPausedRef.current) return;
    userPausedRef.current = true;
    video.autoplay = false;
    setIsPlaying(false);
    setIsBuffering(false);
    setBufferingText('Paused');
    setIsUserPaused(true);
    if (liveTimeshiftEnabledRef.current) {
      setDelayedPlayback(true);
      sessionTelemetryRef.current.timeshiftUsed = true;
      emitSessionMetrics();
      void window.electron.recordTelemetryFeatureEvent?.('timeshift-pause')?.catch(() => {});
    }
    video.pause();
    if (liveTimeshiftEnabledRef.current) refreshTimeline();
    playbackReporterRef.current?.paused();
  }, [emitSessionMetrics, liveTimeshiftEnabledRef, refreshTimeline, setDelayedPlayback]);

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
    void playMedia(video).then(result => {
      if (result !== 'playing' && videoRef.current === video && video.paused && !video.ended) setIsUserPaused(true);
    });
  }, [archive, delayedPlaybackRef, getTargetLiveTime, liveTimeshiftEnabledRef, sessionId]);

  const seekArchive = useCallback((position: number) => {
    const video = videoRef.current;
    if (!windowForArchive || !video) return;
    const target = Math.max(0, Math.min(position, windowForArchive.duration - 0.1));
    const local = target - windowForArchive.offset;
    setArchivePosition(target);
    if (!video.ended && local >= 0 && getBufferedSeekTime(video.buffered, local) === local) {
      video.currentTime = local;
      return;
    }
    // Archives may lack a byte index. Reopen at the requested programme
    // minute instead of relying on the provider to support HTTP range seeks.
    playbackReporterRef.current?.paused();
    setArchiveSeek({ sessionId, position: target });
  }, [sessionId, windowForArchive]);

  const goLive = useCallback(() => timeshift.goLive(resumePlayback), [resumePlayback, timeshift]);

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
    adaptiveBufferLevelRef.current = getRememberedAdaptiveBufferLevel(channel.streamUrl, window.localStorage);
  }, [archive, channel.streamUrl]);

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

  const { recordingState, isRecording, finalizingRecording, toggleRecording } = useRecordingState({
    archive: Boolean(archive),
    channelName: channel.name,
    sourceUrl: channel.streamUrl,
    playbackRelayRef,
    showMediaNotice
  });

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

  const cleanupPlayers = useCallback((video: HTMLVideoElement) => {
    releaseMedia(video, hlsRef.current, mpegtsRef.current);
    hlsRef.current = null;
    mpegtsRef.current = null;
  }, []);

  // Audio and subtitle tracks come from hls.js, or from the media element for
  // native files. Labels are resolved at render time (locale).
  const refreshTracks = useCallback(() => {
    const video = videoRef.current;
    const hls = hlsRef.current;
    const session = sessionIdRef.current;
    let next: RawTrackState = { session, audio: [], audioId: null, subtitles: [], subtitleId: -1 };
    if (hls) {
      next = {
        session,
        audio: hls.audioTracks.map(track => ({ name: track.name, lang: track.lang })),
        audioId: hls.audioTracks.length > 0 ? hls.audioTrack : null,
        subtitles: hls.subtitleTracks.map(track => ({ name: track.name, lang: track.lang })),
        subtitleId: hls.subtitleTracks.length > 0 && hls.subtitleDisplay ? hls.subtitleTrack : -1
      };
    } else if (video) {
      const text = subtitleTextTracks(video);
      next = {
        session,
        audio: [],
        audioId: null,
        subtitles: text.map(track => ({ label: track.label, language: track.language })),
        subtitleId: text.findIndex(track => track.mode === 'showing')
      };
    }
    setRawTracks(current => JSON.stringify(current) === JSON.stringify(next) ? current : next);
  }, []);

  const tracks = useMemo<PlaybackTracks>(() => {
    if (rawTracks.session !== sessionId) return NO_PLAYBACK_TRACKS;
    const fallback = (index: number) => t('Track {index}', { index });
    return {
      audio: describeTracks(rawTracks.audio, locale, fallback),
      audioId: rawTracks.audioId,
      subtitles: describeTracks(rawTracks.subtitles, locale, fallback),
      subtitleId: rawTracks.subtitleId
    };
  }, [locale, rawTracks, sessionId, t]);

  const selectAudioTrack = useCallback((id: number) => {
    const hls = hlsRef.current;
    if (hls && id >= 0 && id < hls.audioTracks.length) hls.audioTrack = id;
    refreshTracks();
  }, [refreshTracks]);

  const selectSubtitleTrack = useCallback((id: number) => {
    const hls = hlsRef.current;
    const video = videoRef.current;
    if (hls) {
      hls.subtitleDisplay = id >= 0;
      hls.subtitleTrack = id;
    } else if (video) {
      subtitleTextTracks(video).forEach((track, index) => {
        track.mode = index === id ? 'showing' : 'disabled';
      });
    }
    refreshTracks();
  }, [refreshTracks]);

  useEffect(() => {
    if (!videoElement) return;
    const textTracks = videoElement.textTracks;
    textTracks.addEventListener('addtrack', refreshTracks);
    textTracks.addEventListener('removetrack', refreshTracks);
    textTracks.addEventListener('change', refreshTracks);
    return () => {
      textTracks.removeEventListener('addtrack', refreshTracks);
      textTracks.removeEventListener('removetrack', refreshTracks);
      textTracks.removeEventListener('change', refreshTracks);
    };
  }, [refreshTracks, videoElement]);

  // Re-sync video volume when prop changes
  useEffect(() => {
    const video = videoRef.current;
    if (video) video.volume = volume / 100;
  }, [volume, videoElement]);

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
    trafficCounterRef.current = { offset: bytesRef.current, baseline: 0 };
    setActiveEngine(null);
    const keepPaused = Boolean(archive && sessionTelemetryRef.current.sessionId === sessionId && userPausedRef.current);
    userPausedRef.current = keepPaused;
    resetDelayedPlayback();
    video.autoplay = !keepPaused;
    video.playbackRate = 1;
    mpegtsSpeedKbpsRef.current = null;
    connectionSpeedKbpsRef.current = 0;
    isLocalProxyPlaybackRef.current = false;
    setBufferingText('Opening stream');
    setIsPlaying(false);
    setIsUserPaused(keepPaused);
    if (windowForArchive) setArchivePosition(windowForArchive.target);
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
    const streamKind = playbackStreamKindOrDefault(sourceUrl);
    const isHls = !archive && streamKind === 'hls';
    const isNativeMediaFile = streamKind === 'native';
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
      reserveTargetRef.current = null;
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
        if (isCancelled || userPausedRef.current) return;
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
      // A terminal failure supersedes any "switching engine" notice still on screen.
      if (mediaNoticeTimerRef.current !== null) window.clearTimeout(mediaNoticeTimerRef.current);
      mediaNoticeTimerRef.current = null;
      setMediaNotice('');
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
    // The host may hand back a relay that is already open (a recording keeps it
    // alive), so this session counts its bytes from the relay's current total.
    const ensureRelay = () => {
      relayRequest ??= window.electron.startPlaybackRelay(sourceUrl, autoReconnect).then(async result => {
        if (!result.ok || !result.relayId || !result.url) return null;
        const releaseUnused = () => {
          void window.electron.stopPlaybackRelay(result.relayId).catch(() => {});
          return null;
        };
        if (isCancelled || terminalFailure) return releaseUnused();
        const baseline = await window.electron.getPlaybackRelayTraffic(result.relayId).catch(() => 0);
        if (isCancelled || terminalFailure) return releaseUnused();
        activeRelayId = result.relayId;
        trafficCounterRef.current = { offset: bytesRef.current, baseline: Number.isFinite(baseline) && baseline > 0 ? baseline : 0 };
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
      void playMedia(video).then(result => {
        if (!isCurrentAttempt(attemptId) || result !== 'blocked') return;
        clearStartupTimer();
        setIsBuffering(false);
        setBufferingText('Click to start playback');
      });
    };

    const waitForReserve = (startup: boolean) => {
      const target = (startup ? STARTUP_RESERVE_SECONDS : REBUFFER_TARGET_SECONDS)[adaptiveBufferLevelRef.current];
      if (archive || delayedPlaybackRef.current || userPausedRef.current || bufferedSecondsAhead(video) >= target) {
        if (startup) playAttachedMedia();
        return;
      }
      clearRebufferTimer();
      reserveTargetRef.current = target;
      if (!startup) video.pause();
      const start = performance.now();
      const maxWait = startup ? (target + 1) * 1000 : REBUFFER_MAX_WAIT_MS;
      rebufferTimer = window.setInterval(() => {
        if (userPausedRef.current || !mediaAttached || isCancelled) return clearRebufferTimer();
        const elapsed = performance.now() - start;
        const seconds = bufferedSecondsAhead(video);
        const ready = video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA && seconds >= target;
        if (!ready && elapsed < maxWait) {
          if (startup || elapsed >= TRANSIENT_BUFFERING_INDICATOR_DELAY_MS) {
            setBufferingText(seconds > 0 ? `Buffering ${reservePercent(seconds, target)}%` : 'Buffering');
          }
          return;
        }
        clearRebufferTimer();
        if (!ready) setBufferingText('Buffering');
        playAttachedMedia();
      }, REBUFFER_CHECK_INTERVAL_MS);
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
        const transition = next === 'ffmpeg' ? 'Switching to FFmpeg…' :
          next === 'libvlc' ? 'Switching to LibVLC…' : 'Switching to Direct…';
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
        refreshTracks();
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
        // The app:// renderer is cross-origin to every stream; CORS mode keeps frames and audio readable.
        video.crossOrigin = 'anonymous';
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
      if (!archive) video.autoplay = false;
      player.attachMediaElement(video);
      player.load();
      if (delayedPlaybackRef.current) applyLiveBufferProfiles();
      waitForReserve(true);
    };

    const startHlsPlayback = async (attemptId: number) => {
      const Hls = await loadHlsModule();
      if (!isCurrentAttempt(attemptId)) return;
      observeFrames(attemptId);
      if (!Hls.isSupported()) {
        if (!video.canPlayType('application/vnd.apple.mpegurl')) return failEngine(attemptId, 'Unsupported stream');
        // The app:// renderer is cross-origin to every stream; CORS mode keeps frames and audio readable.
        video.crossOrigin = 'anonymous';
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
      video.autoplay = false;
      hlsRef.current = hls;
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (isCurrentAttempt(attemptId) && !hasStartedPlayback) waitForReserve(true);
      });
      hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
        if (!isCurrentAttempt(attemptId)) return;
        const level = hls.levels[data.level];
        mediaCodecsRef.current = { videoCodec: level?.videoCodec ?? '', audioCodec: level?.audioCodec ?? '' };
        if (unsupportedAudio(level?.audioCodec)) failEngine(attemptId, 'Unsupported audio codec');
      });
      const onTracksChanged = () => {
        if (isCurrentAttempt(attemptId)) refreshTracks();
      };
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, onTracksChanged);
      hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, onTracksChanged);
      hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, onTracksChanged);
      hls.on(Hls.Events.SUBTITLE_TRACK_SWITCH, onTracksChanged);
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
      // A new compatibility helper counts from zero; a shared relay keeps its counter (see ensureRelay).
      if (!activeRelayId) trafficCounterRef.current = { offset: bytesRef.current, baseline: 0 };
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
          // The app:// renderer is cross-origin to every stream; CORS mode keeps frames and audio readable.
          video.crossOrigin = 'anonymous';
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

    // The recovery decides when interruptions justify a deeper buffer (see
    // createLiveRecovery); the level is remembered for this source only.
    const escalateAdaptiveBuffer = () => {
      const level = adaptiveBufferLevelRef.current;
      if (level >= 2) return;
      adaptiveBufferLevelRef.current = level === 0 ? 1 : 2;
      setBufferingText('Increasing live buffer');
      rememberAdaptiveBufferLevel(sourceUrl, adaptiveBufferLevelRef.current, window.localStorage);
      applyLiveBufferProfiles(activeTargetBoostSeconds);
      emitSessionMetrics();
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
      // Chromium 156 fires 'playing' when a rebuffer wait ends even if no new
      // data arrived. Such a resume must not restart the frozen-stream deadline.
      const resumedWithoutData = hasStartedPlayback && bufferedSecondsAhead(video) <= 0;
      hasStartedPlayback = true;
      if (!resumedWithoutData) recovery.playing(performance.now(), playbackProgressPosition(video.buffered, video.currentTime));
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
      refreshTracks();
    };

    const handleBufferInterruption = (event: Event) => {
      if (!hasStartedPlayback) {
        jumpBufferGaps(video);
        return;
      }
      if (recoveringFromStall || video.paused || video.seeking || !mediaAttached) return;
      // A 'stalled' network event with data still ahead is not an interruption.
      // Chromium 156 can report HAVE_FUTURE_DATA after its clock has run past
      // the buffered data, so the data ahead is checked as well.
      if (event.type === 'stalled' && video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA && bufferedSecondsAhead(video) > 0) return;

      recoveringFromStall = true;
      const response = archive || delayedPlaybackRef.current ? null
        : recovery.stalled(performance.now(), adaptiveBufferLevelRef.current);
      playbackReporter.stalled(response === 'repeat');
      if (response === 'downgrade') {
        const variant = lowerQuality();
        if (variant) return failEngine(activeAttemptId, 'Stream network error', variant);
      }
      showBufferingIndicator();
      if (response === 'escalate') escalateAdaptiveBuffer();
      jumpBufferGaps(video);
      if (response) waitForReserve(false);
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
      if (mediaAttached && hasStartedPlayback && !archive && !video.ended) {
        const now = performance.now();
        const suspended = !canLeaveSource() || video.seeking;
        // Progress is measured against the buffered data: the media clock
        // alone can keep running after a progressive stream stops delivering.
        const frozen = recovery.frozen(now, playbackProgressPosition(video.buffered, video.currentTime), suspended);
        if (frozen && autoReconnect) {
          failEngine(activeAttemptId, 'Stream network error');
          return;
        }
        if (!frozen && !recoveringFromStall && adaptiveBufferLevelRef.current > 0 && recovery.relaxBuffer(now)) {
          adaptiveBufferLevelRef.current = adaptiveBufferLevelRef.current === 2 ? 1 : 0;
          rememberAdaptiveBufferLevel(sourceUrl, adaptiveBufferLevelRef.current, window.localStorage);
          applyLiveBufferProfiles();
          emitSessionMetrics();
        }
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
  }, [applyLiveBufferProfiles, archive, autoReconnect, channelKey, legacyKey, smartEngine, channel, cleanupPlayers, delayedPlaybackRef,
    emitSessionMetrics, globalEngine, isFullscreenRef, liveTimeshiftEnabledRef, mediaPosition, refreshTracks, resetDelayedPlayback,
    retryNonce, sessionId, showMediaNotice, sourceId, streamId, windowForArchive]);

  // Channel artwork for the system media controls: initials at once, the
  // channel logo after a short dwell on the channel.
  const artworkKey = `${channel.logoUrl}\n${channel.name}`;
  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const { immediate, promise } = resolveChannelMediaArtwork(channel.logoUrl, channel.name);
      if (!promise) {
        setResolvedArtwork({ key: artworkKey, image: immediate });
        return;
      }
      void promise.then(image => {
        if (!cancelled) setResolvedArtwork({ key: artworkKey, image });
      });
    }, MEDIA_ARTWORK_DWELL_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [artworkKey, channel.logoUrl, channel.name]);
  const mediaArtwork = useMemo(() => resolvedArtwork?.key === artworkKey
    ? resolvedArtwork.image
    : renderInitialsArtwork(channel.name), [artworkKey, channel.name, resolvedArtwork]);

  // Publish system Now Playing metadata (macOS Control Center / notch widgets, Windows SMTC, Linux MPRIS)
  useEffect(() => {
    const handlers = {
      play: resumePlayback,
      pause: pausePlayback,
      stop: () => onStopRef.current(),
      previoustrack: () => onPrevChannelRef.current(),
      nexttrack: () => onNextChannelRef.current()
    };
    const video = videoRef.current;
    const playbackState: MediaSessionPlaybackState = video?.ended ? 'none'
      : video?.paused && userPausedRef.current ? 'paused' : 'playing';
    mediaSessionCoordinator.publish('live', {
      metadata: buildLiveMediaMetadata({
        channelName: channel.name,
        qualityMappings,
        programTitle: currentProgram?.title || '',
        fallbackSubtitle: archive ? t('Archive') : t('Live TV'),
        artwork: mediaArtwork.src ? [mediaArtwork] : []
      }),
      playbackState,
      positionState: mediaPosition(),
      handlers
    });
  }, [archive, channel.name, currentProgram, mediaArtwork, mediaPosition, pausePlayback, qualityMappings, resumePlayback, t]);

  useEffect(() => () => {
    mediaSessionCoordinator.clear('live');
  }, []);

  const stats = usePlaybackStats({
    sessionId,
    sourceUrl: channel.streamUrl,
    showStats,
    isBuffering,
    isPlaying,
    videoRef,
    hlsRef,
    mpegtsRef,
    bytesRef,
    trafficCounterRef,
    playbackRelayRef,
    isLocalProxyPlaybackRef,
    mpegtsSpeedKbpsRef,
    connectionSpeedKbpsRef,
    mediaCodecsRef,
    sessionTelemetryRef,
    reserveTargetRef,
    adaptiveBufferLevelRef,
    userPausedRef,
    onRecordSessionBytesRef,
    emitSessionMetrics
  });

  const handleMuteToggle = useCallback(() => {
    if (volume > 0) {
      setPreMuteVolume(volume);
      onVolumeChange(0);
    } else {
      onVolumeChange(preMuteVolume > 0 ? preMuteVolume : 80);
    }
  }, [onVolumeChange, preMuteVolume, volume]);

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

  const collapsePlayer = () => {
    setExpandedPresentation({ request: collapseRequest, expanded: false });
    setMiniPresentation({ request: collapseRequest, mini: false });
    if (isFullscreenRef.current) void requestFullscreen(false);
  };

  const expandPlayer = useCallback(() => {
    showImmersiveControls();
    setExpandedPresentation({ request: collapseRequest, expanded: true });
  }, [collapseRequest, showImmersiveControls]);

  const toggleMiniPlayer = () => {
    const mini = !isMini;
    if (mini && isFullscreenRef.current) void requestFullscreen(false);
    showImmersiveControls();
    setMiniPresentation({ request: collapseRequest, mini });
  };

  // The window stays above other windows only while the mini player is shown.
  useEffect(() => {
    if (!isMini) return;
    setWindowAlwaysOnTop(true);
    return () => setWindowAlwaysOnTop(false);
  }, [isMini]);

  const closeSplitView = () => {
    setSplitView(null);
    window.requestAnimationFrame(() => moreButtonRef.current?.focus());
  };

  const openSplitView = async () => {
    if (singleConnection && !await confirm({
      title: t('Watch two channels'),
      message: t('This account allows one connection. Playing a second channel may interrupt the first. Continue?'),
      confirmLabel: t('Continue')
    })) return;
    if (document.pictureInPictureElement === videoRef.current && document.pictureInPictureElement) {
      void document.exitPictureInPicture().catch(() => {});
    }
    sessionTelemetryRef.current.splitViewUsed = true;
    emitSessionMetrics();
    void window.electron.recordTelemetryFeatureEvent?.('split-view-opened')?.catch(() => {});
    setMiniPresentation({ request: collapseRequest, mini: false });
    setSplitView({ request: collapseRequest, channelId: '', secondAudio: false });
  };

  const changeVideoFit = (fit: PlayerVideoFit) => {
    setLocalVideoFit(fit);
    onVideoFitChange?.(fit);
  };

  const hasProgrammeEnd = Boolean(!archive && currentProgram && Date.parse(currentProgram.stopUtc) > epgTickMs);
  const changeSleepTimer = (choice: SleepTimerChoice | null) => {
    if (choice === null) {
      setSleepTimer(null);
      return;
    }
    const deadline = sleepTimerDeadline(choice, Date.now(), currentProgram?.stopUtc);
    setSleepTimer(deadline === null ? null : { choice, deadline });
  };

  useEffect(() => {
    if (!sleepTimer) return;
    const timer = window.setTimeout(() => {
      setSleepTimer(null);
      (onSleepTimerElapsedRef.current ?? onStopRef.current)();
    }, Math.max(0, sleepTimer.deadline - Date.now()));
    return () => window.clearTimeout(timer);
  }, [sleepTimer]);

  const renderQualitySelector = (mode: 'compact' | 'immersive') => (
    <PlaybackQualityMenu key={groupKey + channelKey} mode={mode} channel={channel} channelKey={channelKey} sourceId={sourceId}
      groupKey={groupKey} globalEngine={globalEngine} activeEngine={activeEngine} qualityMappings={qualityMappings}
      autoQuality={autoQuality} onPlayChannel={onPlayChannel} onRetry={() => setRetryNonce(value => value + 1)} />
  );

  // Picture-in-Picture events follow the current <video> element.
  useEffect(() => {
    if (!videoElement) return;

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

    videoElement.addEventListener('enterpictureinpicture', handleEnterPictureInPicture);
    videoElement.addEventListener('leavepictureinpicture', handleLeavePictureInPicture);
    return () => {
      videoElement.removeEventListener('enterpictureinpicture', handleEnterPictureInPicture);
      videoElement.removeEventListener('leavepictureinpicture', handleLeavePictureInPicture);
    };
  }, [emitSessionMetrics, videoElement]);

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

  const handleShortcut = (action: PlayerShortcutAction) => {
    switch (action) {
      case 'toggle-play':
        if (!canControlPlayback) return false;
        if (showPlayAction) resumePlayback();
        else pausePlayback();
        return true;
      case 'fullscreen':
        if (isFullscreenTransitioning || isSplitView || isMini) return false;
        void toggleFullscreen();
        return true;
      case 'mute':
        handleMuteToggle();
        return true;
      case 'rewind':
      case 'forward': {
        const step = action === 'rewind' ? -ARCHIVE_SEEK_STEP_SECONDS : ARCHIVE_SEEK_STEP_SECONDS;
        if (windowForArchive) {
          if (!canControlPlayback) return false;
          seekArchive(archivePosition + step);
          return true;
        }
        if (!liveTimeshiftEnabled || !canControlPlayback) return false;
        return action === 'rewind' ? timeshift.rewindLivePlayback() : timeshift.forwardLivePlayback(resumePlayback);
      }
    }
  };

  usePlayerShortcuts({ containerRef, isImmersive, enabled: true, onAction: handleShortcut });

  const displayChannelName = getChannelBaseNamePreserveCase(channel.name, qualityMappings) || channel.name;
  const minutes = isImmersive && !archive && currentProgram
    ? getProgrammeMinutes(currentProgram, epgTickMs) : null;
  const programmeDuration = minutes && t('{duration} min', minutes);
  const programmeRemaining = minutes && t(minutes.remaining === 1 ? '1 min left' : '{remaining} min left', minutes);
  const startTime = currentProgram && formatProgrammeTime(currentProgram.startUtc, locale);
  const endTime = currentProgram && formatProgrammeTime(currentProgram.stopUtc, locale);
  const bufferingProgress = /^Buffering (\d+)%$/.exec(bufferingText)?.[1];
  const bufferingLabel = bufferingProgress ? t('Buffering {progress}', { progress: formatPercent(Number(bufferingProgress), locale) }) : t(bufferingText);
  const compactState = compactPlaybackStateText({ isPlaying, bufferingText });
  const compactStateProgress = /^Buffering (\d+)%$/.exec(compactState)?.[1];
  const compactStateLabel = compactStateProgress ? t('Buffering {progress}', { progress: formatPercent(Number(compactStateProgress), locale) }) : t(compactState);
  const canSplitView = !isSplitView && !isMini && !archive && availableChannels.length > 1;
  const glassHud = !isSplitView && !reduceVisualEffects;

  const timeshiftControls = liveTimeshiftEnabled && (
    <LiveTimeshiftControls
      key={sessionId}
      open={isTimeshiftOpen}
      enabled={canControlPlayback}
      available={timeshift.timelineAvailable}
      readTimeline={readLiveTimeline}
      revision={timeshift.timelineRevision}
      onSeek={seekLivePlayback}
      onGoLive={goLive}
      onScrubStart={handleTimeshiftScrub}
      onCollapseFocus={focusTransportAfterTimeshiftClose}
    />
  );

  const moreMenu = (
    <PlayerMoreMenu
      archive={Boolean(archive)}
      recordingState={recordingState}
      isRecording={isRecording}
      finalizingRecording={finalizingRecording}
      showStats={showStats}
      canSplitView={canSplitView}
      isMini={isMini}
      tracks={tracks}
      videoFit={videoFit}
      sleepTimer={sleepTimer}
      hasProgrammeEnd={hasProgrammeEnd}
      onCaptureFrame={() => void captureFrame()}
      onToggleRecording={() => void toggleRecording()}
      onToggleStats={() => {
        if (!showStats) void window.electron.recordTelemetryFeatureEvent?.('stats-overlay-opened')?.catch(() => {});
        setShowStats(!showStats);
      }}
      onOpenSplitView={() => void openSplitView()}
      onToggleMini={toggleMiniPlayer}
      onSelectAudioTrack={selectAudioTrack}
      onSelectSubtitleTrack={selectSubtitleTrack}
      onVideoFitChange={changeVideoFit}
      onSleepTimerChange={changeSleepTimer}
    />
  );

  const playerControls = (
    <PlayerControls
      variant={isMini ? 'mini' : isImmersive ? 'immersive' : 'compact'}
      isSplitView={isSplitView}
      isFullscreen={isFullscreen}
      isFullscreenTransitioning={isFullscreenTransitioning}
      showRewind={isImmersive && liveTimeshiftEnabled}
      canRewind={canRewindLive}
      showPlayAction={showPlayAction}
      canControlPlayback={canControlPlayback}
      isRecording={isRecording}
      volume={volume}
      rewindButtonRef={rewindButtonRef}
      playPauseButtonRef={playPauseButtonRef}
      moreButtonRef={moreButtonRef}
      moreMenu={moreMenu}
      onPrevChannel={onPrevChannel}
      onNextChannel={onNextChannel}
      onStop={onStop}
      onPlay={resumePlayback}
      onPause={pausePlayback}
      onRewind={() => {
        timeshift.rewindLivePlayback();
      }}
      onVolumeChange={onVolumeChange}
      onMuteToggle={handleMuteToggle}
      onPipToggle={() => void handlePipToggle()}
      onFullscreenToggle={() => void toggleFullscreen()}
      onCollapse={collapsePlayer}
      onExpand={expandPlayer}
      onExitMini={toggleMiniPlayer}
    />
  );

  const shellClasses = [
    'player-shell',
    isImmersive ? 'player-shell--immersive' : 'player-shell--compact',
    isExpanded && 'player-shell--expanded',
    isFullscreen && 'player-shell--fullscreen',
    isSplitView && 'player-shell--split',
    isMini && 'player-shell--mini',
    isImmersive && !isSplitView && !areImmersiveControlsVisible && 'player-shell--controls-hidden',
    isCapturing && 'player-shell--capturing',
    plainSurfaces && 'player-shell--reduced-effects'
  ].filter(Boolean).join(' ');

  return (
    <div
      id="player-container"
      ref={containerRef}
      className={shellClasses}
      onMouseMove={isImmersive ? revealImmersiveControls : undefined}
      onPointerDown={isImmersive ? revealImmersiveControls : undefined}
      onTouchStart={isImmersive ? revealImmersiveControls : undefined}
      onFocusCapture={isImmersive ? revealImmersiveControls : undefined}
      onKeyDown={event => {
        if (event.key !== 'Escape' || isFullscreen || hudShellRef.current?.querySelector(':popover-open')) return;
        if (isSplitView) closeSplitView();
        else if (isMini) toggleMiniPlayer();
      }}
    >
      {/* Video element (Always rendered to avoid unmounting, styled relative to the player state) */}
      <video
        key={nativeAudio ? 'native' : 'stream'}
        ref={attachVideo}
        autoPlay
        playsInline
        muted={listenToSecond}
        preload="auto"
        className={`player-video ${isImmersive ? 'player-video--immersive' : 'player-video--compact'}`}
        data-fit={videoFit}
        // The compact bar has its own expand button; the expanded picture takes focus.
        tabIndex={isImmersive ? 0 : -1}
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
          aria-label={isImmersive ? undefined : bufferingLabel}
        >
          <svg className="animate-spin" width={isImmersive ? '28' : '22'} height={isImmersive ? '28' : '22'} viewBox="0 0 24 24" fill="none" stroke="var(--accent-primary)" strokeWidth="3.5" style={{ animation: 'spin 1s linear infinite' }} aria-hidden="true" focusable="false">
            <circle cx="12" cy="12" r="10" stroke="rgba(255,255,255,0.1)"/>
            <path d="M4 12a8 8 0 0 1 8-8" />
          </svg>
          {isImmersive && (
            <span style={{ fontSize: '13px', color: 'var(--text-primary)', fontWeight: 600 }}>
              {bufferingLabel}
            </span>
          )}
        </div>
      )}

      {showStats && <PlayerStatsPanel stats={stats} compact={!isImmersive} onClose={() => setShowStats(false)} />}

      {/* Expanded Controls Overlay Bar - Liquid Glass floating HUD dock */}
      {isImmersive && (
        <div
          ref={hudShellRef}
          data-glass-host={glassHud ? '' : undefined}
          className={`hud-controls-shell ${areImmersiveControlsVisible ? 'hud-controls-shell--visible' : 'hud-controls-shell--hidden'} ${isTimeshiftOpen || archive ? 'hud-controls-shell--timeshift' : ''}`}
          onTransitionEnd={(event) => {
            if (event.target === hudShellRef.current) {
              hudShellRef.current.dispatchEvent(new Event('glass-measure'));
            }
          }}
        >
          {glassHud && (
            <GlassLayer
              material="clear"
              backdrop="#player-container"
              except=".player-loading, .player-stats-panel, .player-error-panel, .player-media-notice, .pip-return-prompt"
              live={isHudGlassLive && !prefersReducedMotion}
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
          {windowForArchive && !isMini && (
            <div className="live-timeshift-tray live-timeshift-tray--open">
              <ArchiveControls key={sessionId} duration={windowForArchive.duration} position={archivePosition} onSeek={seekArchive} />
            </div>
          )}
          {!isMini && timeshiftControls}
          <div className="hud-controls-inner">
            {/* Left Section: Active Channel Details */}
            <div className="hud-details">
              <div className="hud-channel">
                <div className="hud-title-row">
                  <h4 className="hud-title" title={displayChannelName}>{displayChannelName}</h4>
                  {renderQualitySelector('immersive')}
                </div>
              </div>
              {currentProgram && minutes && (
                <div className="hud-programme" title={displayProgrammeTitle(currentProgram.title, t)}>
                  <strong>{displayProgrammeTitle(currentProgram.title, t)}</strong>
                  <div className="hud-programme-timeline">
                    <time dateTime={currentProgram.startUtc}>{startTime}</time>
                    <div className="player-progress" role="progressbar" aria-label={displayProgrammeTitle(currentProgram.title, t)}
                      aria-valuenow={Math.round(currentProgress)} aria-valuetext={`${startTime} – ${endTime} · ${programmeDuration} · ${programmeRemaining}`}>
                      <div className="player-progress-fill" style={{ width: `${currentProgress}%` }} />
                    </div>
                    <time dateTime={currentProgram.stopUtc}>{endTime}</time>
                  </div>
                  <div className="hud-programme-minutes" aria-hidden="true">
                    <span>{programmeDuration}</span>
                    <span>{programmeRemaining}</span>
                  </div>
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
                title={t('Expand player inside app')}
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
                    <span className="compact-program" title={currentProgram ? displayProgrammeTitle(currentProgram.title, t) : undefined}>
                      {currentProgram ? displayProgrammeTitle(currentProgram.title, t) : t('No guide programme')}
                    </span>
                  </span>
                </div>

                {windowForArchive ? (
                  <ArchiveControls key={sessionId} compact duration={windowForArchive.duration} position={archivePosition} onSeek={seekArchive} />
                ) : currentProgram && (
                  <div className="compact-progress-row">
                    <div className="player-progress" aria-hidden="true">
                      <div className="player-progress-fill" style={{ width: `${currentProgress}%` }} />
                    </div>
                    <span className="compact-time">
                      {`${startTime} – ${endTime}`}
                    </span>
                  </div>
                )}

                {playbackFailure ? (
                  <span className="compact-state" role="alert">
                    <button
                      type="button"
                      className="compact-state--failed"
                      aria-expanded={openedFailure === playbackFailure}
                      aria-label={t('Playback failed. Show details')}
                      onClick={() => setOpenedFailure(current => current === playbackFailure ? null : playbackFailure)}
                    >
                      {t('Playback failed')}
                    </button>
                  </span>
                ) : (
                  <div className={`compact-state ${isPlaying ? 'compact-state--connected' : ''}`}>
                    {compactStateLabel}
                  </div>
                )}
              </div>
            </div>

            {playerControls}
          </div>
        </>
      )}

      {playbackFailure && isMini && (
        // Mini window: a compact panel that always keeps the exit reachable, even with the controls hidden.
        <div className="player-error-panel player-error-panel--mini" role="alert">
          <strong>{t(playbackFailure.message)}</strong>
          <div>
            <button type="button" onClick={() => setRetryNonce(value => value + 1)}>{t('Retry')}</button>
            <button type="button" onClick={onNextChannel}>{t('Next channel')}</button>
            <button type="button" onClick={toggleMiniPlayer}>{t('Exit mini player')}</button>
          </div>
        </div>
      )}

      {playbackFailure && !isMini && (isImmersive || openedFailure === playbackFailure) && (
        <div className="player-error-panel" role="alert">
          <strong>{t(playbackFailure.message)}</strong>
          <span>{t(pluralKey(playbackAttempts.length, { one: '{count} playback attempt.', other: '{count} playback attempts.' }), { count: playbackAttempts.length.toLocaleString(locale) })}</span>
          <div>
            <button type="button" onClick={() => setRetryNonce(value => value + 1)}>{t('Retry')}</button>
            {!archive && (channel.variants?.length || 0) > 1 && <button type="button" onClick={tryAnotherQuality}>{t('Try another quality')}</button>}
            <button type="button" onClick={copyDiagnostics}>{t('Copy diagnostics')}</button>
            <button type="button" onClick={onNextChannel}>{t('Next channel')}</button>
            {!isImmersive && <button type="button" onClick={() => setOpenedFailure(null)}>{t('Close')}</button>}
          </div>
        </div>
      )}

      {/* Mounted for the whole session so screen readers announce every notice. */}
      <div className="player-media-notice-region" role="status" aria-live="polite">
        {mediaNotice && <div className="player-media-notice">{t(mediaNotice)}</div>}
      </div>

      {isPictureInPicture && (
        <div className={`pip-return-prompt ${isImmersive ? 'pip-return-prompt--immersive' : 'pip-return-prompt--compact'}`}>
          <button
            type="button"
            className={`pip-return-button ${isImmersive ? '' : 'pip-return-button--compact'}`}
            onClick={() => void handlePipToggle()}
            aria-label={t('Return broadcast to app')}
            title={t('Return broadcast to app')}
          >
            <svg aria-hidden="true" focusable="false" width={isImmersive ? '18' : '14'} height={isImmersive ? '18' : '14'} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9 7H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4" />
              <path d="M14 5h7v7" />
              <path d="m21 5-9 9" />
            </svg>
            {isImmersive ? t('Return broadcast to app') : t('Return')}
          </button>
        </div>
      )}
    </div>
  );
};
