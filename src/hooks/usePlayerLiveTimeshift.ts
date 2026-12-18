import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import {
  getBufferedSeekTime,
  getForwardTarget,
  getLiveTimeline,
  getRewindTarget,
  LIVE_REWIND_SECONDS
} from '../services/liveTimeshift';
import type { HlsPlayer, MpegTsPlayer } from '../services/playbackMedia';
import { applyHlsRuntimeProfile, applyMpegTsRuntimeProfile, MPEGTS_BUFFER_PROFILES } from '../services/playbackStartupPolicy';
import type { AdaptiveBufferLevel } from '../types';

export type TimeshiftFeature = 'timeshift-rewind' | 'timeshift-go-live';

interface LiveTimeshiftOptions {
  videoRef: RefObject<HTMLVideoElement | null>;
  hlsRef: RefObject<HlsPlayer | null>;
  mpegtsRef: RefObject<MpegTsPlayer | null>;
  adaptiveBufferLevelRef: RefObject<AdaptiveBufferLevel>;
  userPausedRef: RefObject<boolean>;
  archive: boolean;
  sessionId: string;
  enabled: boolean;
  canControlPlayback: boolean;
  /** Poll at 4 Hz only while the controls that show the timeline are visible. */
  fastPolling: boolean;
  onFeatureUsed: (feature: TimeshiftFeature) => void;
}

interface TimelineFlags {
  session: string;
  hasTimeline: boolean;
  available: boolean;
  canRewind: boolean;
}

const TIMELINE_POLL_FAST_MS = 250;
const TIMELINE_POLL_SLOW_MS = 1000;

// The live timeline itself (start, end, position) changes on every frame. The
// player keeps only the three facts its controls depend on, which change
// rarely; the open timeshift tray reads the timeline itself (LiveTimeshiftControls).
export function useLiveTimeshift({
  videoRef, hlsRef, mpegtsRef, adaptiveBufferLevelRef, userPausedRef, archive, sessionId, enabled,
  canControlPlayback, fastPolling, onFeatureUsed
}: LiveTimeshiftOptions) {
  const enabledRef = useRef(enabled);
  const delayedPlaybackRef = useRef(false);
  const [delayedSession, setDelayedSession] = useState({ session: sessionId, delayed: false });
  const [flags, setFlags] = useState<TimelineFlags>({ session: sessionId, hasTimeline: false, available: false, canRewind: false });
  const [timelineRevision, setTimelineRevision] = useState(0);
  const onFeatureUsedRef = useRef(onFeatureUsed);

  useEffect(() => {
    onFeatureUsedRef.current = onFeatureUsed;
  }, [onFeatureUsed]);

  const applyLiveBufferProfiles = useCallback((targetBoostSeconds = 0) => {
    if (archive) return;
    const allowTimeshift = enabledRef.current;
    applyHlsRuntimeProfile(hlsRef.current, adaptiveBufferLevelRef.current, targetBoostSeconds, delayedPlaybackRef.current, allowTimeshift);
    applyMpegTsRuntimeProfile(mpegtsRef.current, adaptiveBufferLevelRef.current, targetBoostSeconds, delayedPlaybackRef.current, allowTimeshift);
  }, [adaptiveBufferLevelRef, archive, hlsRef, mpegtsRef]);

  const setDelayedPlayback = useCallback((delayed: boolean) => {
    const nextDelayed = enabledRef.current ? delayed : false;
    delayedPlaybackRef.current = nextDelayed;
    setDelayedSession({ session: sessionId, delayed: nextDelayed });
    applyLiveBufferProfiles();
    const video = videoRef.current;
    if (video && video.playbackRate !== 1) video.playbackRate = 1;
  }, [applyLiveBufferProfiles, sessionId, videoRef]);

  /** A new engine attempt always starts at the live edge. */
  const resetDelayedPlayback = useCallback(() => {
    delayedPlaybackRef.current = false;
    setDelayedSession({ session: sessionId, delayed: false });
  }, [sessionId]);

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
  }, [adaptiveBufferLevelRef, archive, hlsRef, mpegtsRef]);

  useEffect(() => {
    enabledRef.current = enabled;
    if (!enabled && delayedPlaybackRef.current) {
      delayedPlaybackRef.current = false;
      const video = videoRef.current;
      if (video) {
        const target = getTargetLiveTime(video);
        const liveTime = target === null
          ? null
          : (hlsRef.current ? target : getBufferedSeekTime(video.buffered, target));
        if (liveTime !== null && !userPausedRef.current) video.currentTime = liveTime;
        if (video.playbackRate !== 1) video.playbackRate = 1;
      }
    }
    applyLiveBufferProfiles();
  }, [applyLiveBufferProfiles, enabled, getTargetLiveTime, hlsRef, userPausedRef, videoRef]);

  const readLiveTimeline = useCallback(() => {
    if (!enabledRef.current) return null;
    const video = videoRef.current;
    if (!video) return null;
    const liveTime = getTargetLiveTime(video);
    return liveTime === null ? null : getLiveTimeline(video.buffered, video.currentTime, liveTime);
  }, [getTargetLiveTime, videoRef]);

  const refreshTimeline = useCallback(() => {
    if (!enabledRef.current) return;
    const timeline = readLiveTimeline();
    setFlags(current => {
      const active = current.session === sessionId ? current : { session: sessionId, hasTimeline: false, available: false, canRewind: false };
      // Some engines temporarily report no buffered range after a seek: keep the tray open.
      const next = timeline
        ? { session: sessionId, hasTimeline: true, available: true, canRewind: getRewindTarget(timeline, LIVE_REWIND_SECONDS) !== null }
        : { ...active, available: false, canRewind: false };
      return next.session === current.session && next.hasTimeline === current.hasTimeline &&
        next.available === current.available && next.canRewind === current.canRewind ? current : next;
    });
  }, [readLiveTimeline, sessionId]);

  useEffect(() => {
    if (!enabled || !canControlPlayback) return;
    const initialTimer = window.setTimeout(refreshTimeline, 0);
    const timer = window.setInterval(refreshTimeline, fastPolling ? TIMELINE_POLL_FAST_MS : TIMELINE_POLL_SLOW_MS);
    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(timer);
    };
  }, [canControlPlayback, enabled, fastPolling, refreshTimeline]);

  const seekLivePlayback = useCallback((position: number) => {
    if (!enabledRef.current) return;
    const video = videoRef.current;
    const timeline = readLiveTimeline();
    if (!video || !timeline) return;
    const target = getBufferedSeekTime(video.buffered, position, timeline.start, timeline.end);
    if (target === null) return;
    setDelayedPlayback(true);
    video.currentTime = target;
    refreshTimeline();
    setTimelineRevision(value => value + 1);
  }, [readLiveTimeline, refreshTimeline, setDelayedPlayback, videoRef]);

  const rewindLivePlayback = useCallback(() => {
    if (!enabledRef.current) return false;
    const timeline = readLiveTimeline();
    if (!timeline) return false;
    const targetPosition = getRewindTarget(timeline, LIVE_REWIND_SECONDS);
    if (targetPosition === null) return false;
    seekLivePlayback(targetPosition);
    onFeatureUsedRef.current('timeshift-rewind');
    return true;
  }, [readLiveTimeline, seekLivePlayback]);

  const goLive = useCallback((resume: () => void) => {
    const video = videoRef.current;
    if (!video) return;
    const target = getTargetLiveTime(video);
    if (target === null) return;
    const liveTime = hlsRef.current ? target : getBufferedSeekTime(video.buffered, target);
    if (liveTime === null) return;
    setDelayedPlayback(false);
    video.currentTime = liveTime;
    resume();
    refreshTimeline();
    setTimelineRevision(value => value + 1);
    onFeatureUsedRef.current('timeshift-go-live');
  }, [getTargetLiveTime, hlsRef, refreshTimeline, setDelayedPlayback, videoRef]);

  const forwardLivePlayback = useCallback((resume: () => void) => {
    if (!enabledRef.current || !delayedPlaybackRef.current) return false;
    const timeline = readLiveTimeline();
    if (!timeline) return false;
    const target = getForwardTarget(timeline, LIVE_REWIND_SECONDS);
    if (!target) return false;
    if (target.goLive) goLive(resume);
    else seekLivePlayback(target.position);
    return true;
  }, [goLive, readLiveTimeline, seekLivePlayback]);

  const activeFlags = enabled && flags.session === sessionId ? flags : null;
  return {
    enabledRef,
    delayedPlaybackRef,
    isDelayedPlayback: enabled && delayedSession.session === sessionId && delayedSession.delayed,
    hasTimeline: Boolean(activeFlags?.hasTimeline),
    timelineAvailable: Boolean(activeFlags?.available),
    canRewind: Boolean(activeFlags?.canRewind),
    timelineRevision,
    applyLiveBufferProfiles,
    setDelayedPlayback,
    resetDelayedPlayback,
    getTargetLiveTime,
    readLiveTimeline,
    refreshTimeline,
    seekLivePlayback,
    rewindLivePlayback,
    forwardLivePlayback,
    goLive
  };
}
