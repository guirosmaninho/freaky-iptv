import { startTransition, useCallback, useEffect, useRef, useState } from 'react';
import type { Channel, PlaybackSessionEvent, WatchSession } from '../types';
import { createPlaybackClock, type PlaybackClock } from '../services/playbackClock';
import { resumeWatchTiming, suspendWatchTiming, updateWatchTiming, type WaitingRef } from '../services/watchTiming';
import { historyRetentionCutoffIso, pruneWatchHistory } from '../services/historyRetention';
import { classifyPlaybackFailure } from '../services/playbackFailure';
import { clearShortFailures, recordShortFailure } from '../services/playbackQuality';
import { clearResumePositions } from '../services/resume';
import { scopePlaylistChannelId } from '../services/playlistSources';
import { getChannelBaseName, getChannelBaseNamePreserveCase, getChannelQualityLabel, sha256Short } from '../services/utils';

/**
 * Heartbeats prove the renderer is awake; longer gaps (sleep, frozen renderer)
 * are not counted as watch time. Chromium wakes timers of a hidden, inaudible
 * page only once a minute, so the limit leaves room for muted, minimised
 * playback; real sleep is handled by the power events.
 */
export const WATCH_HEARTBEAT_GAP_MS = 75_000;
const HEARTBEAT_INTERVAL_MS = 5000;
/** Sessions shorter than this are left out of history and statistics. */
const MIN_RECORDED_SESSION_MS = 5000;

type SessionMetrics = Omit<Extract<PlaybackSessionEvent, { type: 'metrics' }>, 'type' | 'atUtc'>;

export interface WatchSessionRefs {
  activeSessionRef: { current: WatchSession | null };
  activeSessionTelemetryRef: { current: SessionMetrics };
  activePlaybackClock: { current: PlaybackClock };
  lastBufferingStartedAtMsRef: WaitingRef;
  watchHistoryRef: { current: WatchSession[] };
  sessionFinalizeQueueRef: { current: Promise<void> };
}

export type WatchSessionBridge = Pick<Window['electron'],
  'appendHistory' | 'pruneHistory' | 'setTelemetryPlaybackState' | 'recordTelemetryPlaybackSession'>;

export const createWatchClock = () => createPlaybackClock({ maxHeartbeatGapMs: WATCH_HEARTBEAT_GAP_MS });

/**
 * End the active session and append it to history. The session is detached
 * synchronously, before queuing persistence, because a channel change can
 * install the next session in the same turn. Saves are serialized so rapid
 * zapping cannot interleave history writes (lost or duplicated rows).
 */
export function finalizeActiveSession(refs: WatchSessionRefs, options: {
  historyRetentionDays: number;
  onHistoryChange: (history: WatchSession[]) => void;
  bridge: WatchSessionBridge;
  nowMs?: number;
}): Promise<void> {
  const session = refs.activeSessionRef.current;
  if (!session) return refs.sessionFinalizeQueueRef.current;
  const { bridge, historyRetentionDays } = options;

  const endMs = options.nowMs ?? Date.now();
  session.endTimeUtc = new Date(endMs).toISOString();
  const durationMs = refs.activePlaybackClock.current.elapsedAt(endMs);
  session.playingDurationMs = durationMs;

  const waitingSince = refs.lastBufferingStartedAtMsRef.current;
  if (waitingSince !== null && Number.isFinite(endMs)) {
    const stallMs = Math.max(0, endMs - waitingSince);
    session.stallDurationMs = (session.stallDurationMs || 0) + stallMs;
    session.bufferingDurationMs = (session.bufferingDurationMs || 0) + stallMs;
    refs.lastBufferingStartedAtMsRef.current = null;
  }

  const completedSession = { ...session };
  const sessionMetrics = { ...refs.activeSessionTelemetryRef.current };
  refs.activeSessionRef.current = null;
  refs.activeSessionTelemetryRef.current = {};
  void bridge.setTelemetryPlaybackState?.({ playing: false, bytesSource: completedSession.bytesSource })?.catch(() => {});
  if ((durationMs >= MIN_RECORDED_SESSION_MS || completedSession.failureReason) && bridge.recordTelemetryPlaybackSession) {
    void bridge.recordTelemetryPlaybackSession({
      playingDurationMs: durationMs,
      startupLatencyMs: completedSession.startupLatencyMs,
      bufferingDurationMs: completedSession.bufferingDurationMs,
      stallCount: completedSession.stallCount,
      streamMode: completedSession.streamMode,
      bytesSource: completedSession.bytesSource,
      failureCode: completedSession.failureReason ? classifyPlaybackFailure(completedSession.failureReason) : undefined,
      qualityTier: completedSession.qualityLabel,
      videoHeight: sessionMetrics.videoHeight,
      videoCodec: sessionMetrics.videoCodec,
      audioCodec: sessionMetrics.audioCodec,
      fps: sessionMetrics.fps,
      droppedFrames: sessionMetrics.droppedFrames,
      totalVideoFrames: sessionMetrics.totalVideoFrames,
      adaptiveBufferLevel: sessionMetrics.adaptiveBufferLevel,
      fallbackCount: sessionMetrics.fallbackCount,
      timeshiftUsed: sessionMetrics.timeshiftUsed,
      splitViewUsed: sessionMetrics.splitViewUsed,
      fullscreenUsed: sessionMetrics.fullscreenUsed,
      pipUsed: sessionMetrics.pipUsed
    })?.catch(() => {});
  }

  const run = refs.sessionFinalizeQueueRef.current.then(async () => {
    if (durationMs < MIN_RECORDED_SESSION_MS) return;
    const appendedHistory = [...refs.watchHistoryRef.current, completedSession];
    const updatedHistory = pruneWatchHistory(appendedHistory, historyRetentionDays);
    refs.watchHistoryRef.current = updatedHistory;
    options.onHistoryChange(updatedHistory);
    try {
      // appendHistory is the only write in normal flow; retention deletes by start time.
      if (!await bridge.appendHistory(completedSession)) throw new Error('Failed to save history.');
      const cutoff = updatedHistory.length !== appendedHistory.length ? historyRetentionCutoffIso(historyRetentionDays) : null;
      if (cutoff && !await bridge.pruneHistory(cutoff)) throw new Error('Failed to save history.');
    } catch (err) {
      console.error('Failed to save history:', err);
    }
  });
  refs.sessionFinalizeQueueRef.current = run.catch(() => {});
  return run;
}

/** Create the record of a session that starts now on `channel` of playlist `sourceId`. */
export function createWatchSession(channel: Channel, sourceId: string, qualityMappings: Record<string, string>, nowMs = Date.now()): WatchSession {
  const selectedAtUtc = new Date(nowMs).toISOString();
  const canonicalBaseName = getChannelBaseName(channel.name, qualityMappings) || channel.name;
  return {
    sessionId: `${nowMs}-${sha256Short(`${channel.id}|${selectedAtUtc}`).slice(0, 12)}`,
    channelId: channel.id,
    canonicalChannelId: scopePlaylistChannelId(sourceId, sha256Short(`${channel.groupTitle || ''}|${canonicalBaseName}`)),
    channelName: channel.name,
    baseChannelName: getChannelBaseNamePreserveCase(channel.name, qualityMappings) || channel.name,
    channelGroup: channel.groupTitle || '',
    selectedAtUtc,
    startTimeUtc: selectedAtUtc,
    endTimeUtc: selectedAtUtc,
    bytesConsumed: 0,
    playingDurationMs: 0,
    bufferingDurationMs: 0,
    stallCount: 0,
    stallDurationMs: 0,
    ...(channel.archive && { isArchive: true }),
    streamMode: 'automatic',
    qualityLabel: getChannelQualityLabel(channel.name, qualityMappings)
  };
}

/**
 * Watch sessions: timing (sleep-aware), byte accounting and history. Timing and
 * bytes are stored independently of the diagnostics the player shows.
 */
export function useWatchSession(historyRetentionDays: number) {
  const [watchHistory, setWatchHistory] = useState<WatchSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState('');
  const [currentPlayStartTime, setCurrentPlayStartTime] = useState('');

  const activeSessionRef = useRef<WatchSession | null>(null);
  const activeSessionTelemetryRef = useRef<SessionMetrics>({});
  const activePlaybackClock = useRef<PlaybackClock>(createWatchClock());
  const lastBufferingStartedAtMsRef = useRef<number | null>(null) as WaitingRef;
  const watchHistoryRef = useRef<WatchSession[]>([]);
  const sessionFinalizeQueueRef = useRef<Promise<void>>(Promise.resolve());
  const endCurrentSessionRef = useRef<() => Promise<void>>(async () => {});
  const refs: WatchSessionRefs = {
    activeSessionRef, activeSessionTelemetryRef, activePlaybackClock, lastBufferingStartedAtMsRef, watchHistoryRef, sessionFinalizeQueueRef
  };
  const refsRef = useRef(refs);

  const endCurrentSession = useCallback(() => finalizeActiveSession(refsRef.current, {
    historyRetentionDays,
    onHistoryChange: history => startTransition(() => setWatchHistory(history)),
    bridge: window.electron
  }), [historyRetentionDays]);

  useEffect(() => {
    endCurrentSessionRef.current = endCurrentSession;
  }, [endCurrentSession]);

  /** Start timing a new session; the previous one must already be detached. */
  const startSession = useCallback((channel: Channel, sourceId: string, qualityMappings: Record<string, string>) => {
    const session = createWatchSession(channel, sourceId, qualityMappings);
    activePlaybackClock.current = createWatchClock();
    activeSessionTelemetryRef.current = {};
    activeSessionRef.current = session;
    lastBufferingStartedAtMsRef.current = null;
    lastBufferingStartedAtMsRef.suspendedWhileWaiting = false;
    setActiveSessionId(session.sessionId!);
    setCurrentPlayStartTime(session.selectedAtUtc!);
    return session;
  }, []);

  const clearActiveSession = useCallback(() => {
    setActiveSessionId('');
    setCurrentPlayStartTime('');
  }, []);

  const handlePlaybackEvent = useCallback((sessionId: string, event: PlaybackSessionEvent) => {
    const session = activeSessionRef.current;
    if (!session || session.sessionId !== sessionId) return;
    const eventMs = Date.parse(event.atUtc);
    if (!Number.isFinite(eventMs)) return;

    if (event.type === 'metrics') {
      const current = activeSessionTelemetryRef.current;
      if (event.videoHeight !== undefined) current.videoHeight = event.videoHeight;
      if (event.videoCodec !== undefined) current.videoCodec = event.videoCodec;
      if (event.audioCodec !== undefined) current.audioCodec = event.audioCodec;
      if (event.fps !== undefined) current.fps = event.fps;
      if (event.droppedFrames !== undefined) current.droppedFrames = event.droppedFrames;
      if (event.totalVideoFrames !== undefined) current.totalVideoFrames = event.totalVideoFrames;
      if (event.adaptiveBufferLevel !== undefined) current.adaptiveBufferLevel = event.adaptiveBufferLevel;
      if (event.fallbackCount !== undefined) current.fallbackCount = event.fallbackCount;
      if (event.timeshiftUsed) current.timeshiftUsed = true;
      if (event.splitViewUsed) current.splitViewUsed = true;
      if (event.fullscreenUsed) current.fullscreenUsed = true;
      if (event.pipUsed) current.pipUsed = true;
      return;
    }

    activePlaybackClock.current.heartbeat(Date.now());
    updateWatchTiming(session, activePlaybackClock.current, lastBufferingStartedAtMsRef, event);
    if (event.type === 'failure') {
      // Record the failed attempt now, even if the viewer stays on the error
      // screen or explicitly retries and succeeds within this session.
      recordShortFailure({ ...session, endTimeUtc: event.atUtc,
        playingDurationMs: activePlaybackClock.current.elapsedAt(eventMs) }, historyRetentionDays);
    }
    if (event.type === 'playing' || event.type === 'paused' || event.type === 'failure') {
      void window.electron.setTelemetryPlaybackState({
        playing: event.type === 'playing', bytesSource: session.bytesSource
      }).catch(() => {});
    }
    if (event.type === 'ended') {
      void endCurrentSessionRef.current();
      setCurrentPlayStartTime('');
      window.electron.clearDiscordActivity().catch(() => {});
    }
  }, [historyRetentionDays]);

  const handleRecordSessionBytes = useCallback((sessionId: string, bytes: number, source: 'network' | 'direct-estimate' | 'proxy') => {
    const session = activeSessionRef.current;
    if (session?.sessionId !== sessionId) return;
    activePlaybackClock.current.heartbeat(Date.now());
    session.bytesConsumed = Math.max(0, Math.round(bytes));
    session.bytesSource = source;
    void window.electron.recordTelemetryPlaybackBytes(sessionId, session.bytesConsumed, source).catch(() => {});
  }, []);

  // Proof of wakefulness while a session exists (see WATCH_HEARTBEAT_GAP_MS).
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (activeSessionRef.current) activePlaybackClock.current.heartbeat(Date.now());
    }, HEARTBEAT_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, []);

  // System sleep is never watch, buffering or stall time.
  useEffect(() => window.electron.onPowerStateChange?.(state => {
    const now = Date.now();
    if (state === 'suspend') {
      const session = activeSessionRef.current;
      if (session) suspendWatchTiming(session, activePlaybackClock.current, lastBufferingStartedAtMsRef, now);
    } else {
      resumeWatchTiming(activePlaybackClock.current, lastBufferingStartedAtMsRef, now);
    }
  }), [lastBufferingStartedAtMsRef]);

  /** Startup: keep history within retention (deleting by start time like the host). */
  const adoptLoadedHistory = useCallback(async (history: WatchSession[], retentionDays: number) => {
    const retained = pruneWatchHistory(history, retentionDays);
    watchHistoryRef.current = retained;
    setWatchHistory(retained);
    const cutoff = historyRetentionCutoffIso(retentionDays);
    if (retained !== history && cutoff && !await window.electron.pruneHistory(cutoff)) {
      throw new Error('Failed to save pruned history.');
    }
    return retained;
  }, []);

  /** Settings save: apply a new retention period. Returns the retained history when rows were removed. */
  const applyRetention = useCallback(async (retentionDays: number) => {
    const retained = pruneWatchHistory(watchHistoryRef.current, retentionDays);
    if (retained === watchHistoryRef.current) return null;
    const cutoff = historyRetentionCutoffIso(retentionDays);
    if (cutoff && !await window.electron.pruneHistory(cutoff)) throw new Error('Failed to save pruned history.');
    watchHistoryRef.current = retained;
    setWatchHistory(retained);
    return retained;
  }, []);

  const clearHistory = useCallback(async () => {
    await sessionFinalizeQueueRef.current;
    if (!await window.electron.clearHistory()) throw new Error('Failed to clear history.');
    clearShortFailures();
    clearResumePositions();
    watchHistoryRef.current = [];
    setWatchHistory([]);
  }, []);

  /** Saved history plus the running session (when long enough), for statistics. */
  const loadStatisticsHistory = useCallback(async () => {
    await sessionFinalizeQueueRef.current;
    const history: WatchSession[] = await window.electron.loadHistory();
    const retainedHistory = pruneWatchHistory(history, historyRetentionDays);
    const mergedHistory = [...retainedHistory];
    const now = Date.now();
    const playingDurationMs = activePlaybackClock.current.elapsedAt(now);
    const active = activeSessionRef.current;
    if (active && playingDurationMs >= MIN_RECORDED_SESSION_MS) {
      mergedHistory.push({
        ...active,
        bufferingDurationMs: (active.bufferingDurationMs || 0) + Math.max(0, now - (lastBufferingStartedAtMsRef.current ?? now)),
        playingDurationMs,
        endTimeUtc: new Date(now).toISOString()
      });
    }
    watchHistoryRef.current = retainedHistory;
    setWatchHistory(retainedHistory);
    return mergedHistory;
  }, [historyRetentionDays, lastBufferingStartedAtMsRef]);

  return {
    watchHistory, activeSessionId, currentPlayStartTime, endCurrentSessionRef, sessionFinalizeQueueRef,
    startSession, clearActiveSession, endCurrentSession, handlePlaybackEvent, handleRecordSessionBytes,
    adoptLoadedHistory, applyRetention, clearHistory, loadStatisticsHistory
  };
}
