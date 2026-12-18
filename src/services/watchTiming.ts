import type { PlaybackSessionEvent, WatchSession } from '../types';
import type { createPlaybackClock } from './playbackClock';
import { classifyPlaybackFailure } from './playbackFailure';

type TimingEvent = Exclude<PlaybackSessionEvent, { type: 'metrics' }>;

// Exactly one of watching, waiting and paused contributes to each interval.
// Keep the clock independent of diagnostic sampling and telemetry consent.
export function updateWatchTiming(
  session: WatchSession,
  clock: ReturnType<typeof createPlaybackClock>,
  waiting: WaitingRef,
  event: TimingEvent
) {
  const at = Date.parse(event.atUtc);
  if (!Number.isFinite(at)) return;
  // Events delivered while suspended only update state; timing restarts on
  // resume. The saved waiting state changes together with the clock, so
  // exactly one of watching or waiting continues on resume: playback that
  // recovered (or ended) while asleep ends a stall that was open at suspend.
  // Stalls reported while asleep are sleep artefacts and add nothing.
  if (clock.isSuspended()) {
    if (event.type === 'buffering-start' || event.type === 'stalled') {
      clock.pause(at);
      return;
    }
    waiting.suspendedWhileWaiting = false;
    if (event.type === 'playing') clock.start(at);
    else clock.pause(at);
    if (event.type === 'failure') session.failureReason = classifyPlaybackFailure(event.reason);
    return;
  }
  if (event.type === 'buffering-start' || event.type === 'stalled') {
    clock.pause(at);
    if (waiting.current === null && session.playbackStartedAtUtc) {
      waiting.current = at;
      if (event.type !== 'stalled' || !event.continuation) {
        session.stallCount = (session.stallCount || 0) + 1;
      }
    }
    return;
  }
  if (waiting.current !== null) {
    const elapsed = Math.max(0, at - waiting.current);
    session.stallDurationMs = (session.stallDurationMs || 0) + elapsed;
    session.bufferingDurationMs = (session.bufferingDurationMs || 0) + elapsed;
    waiting.current = null;
  }

  if (event.type !== 'playing') {
    clock.pause(at);
    if (event.type === 'failure') session.failureReason = classifyPlaybackFailure(event.reason);
    return;
  }
  clock.start(at);
  if (!session.playbackStartedAtUtc) {
    session.playbackStartedAtUtc = event.atUtc;
    session.startTimeUtc = event.atUtc;
    session.startupLatencyMs = Math.max(0, Math.round(event.startupLatencyMs));
  }
  session.streamMode = event.streamMode || session.streamMode;
  if (['copy', 'hardware', 'ffmpeg', 'libvlc'].includes(event.streamMode)) session.bytesSource = 'proxy';
  session.failureReason = undefined;
}

/** The buffering ref also remembers whether a stall was open at suspend time. */
export type WaitingRef = { current: number | null; suspendedWhileWaiting?: boolean };

/**
 * System suspend (contract 7 `onPowerStateChange('suspend')`): close the
 * open watching or waiting interval at `atMs` so sleep never counts as
 * watch, buffering or stall time.
 */
export function suspendWatchTiming(
  session: WatchSession, clock: ReturnType<typeof createPlaybackClock>, waiting: WaitingRef, atMs: number
) {
  if (!Number.isFinite(atMs) || clock.isSuspended()) return;
  clock.suspend(atMs);
  waiting.suspendedWhileWaiting = waiting.current !== null;
  if (waiting.current !== null) {
    const elapsed = Math.max(0, atMs - waiting.current);
    session.stallDurationMs = (session.stallDurationMs || 0) + elapsed;
    session.bufferingDurationMs = (session.bufferingDurationMs || 0) + elapsed;
    waiting.current = null;
  }
}

/** System resume: continue the interval that was open, without a new stall. */
export function resumeWatchTiming(clock: ReturnType<typeof createPlaybackClock>, waiting: WaitingRef, atMs: number) {
  if (!Number.isFinite(atMs) || !clock.isSuspended()) return;
  clock.resume(atMs);
  if (waiting.suspendedWhileWaiting && waiting.current === null) waiting.current = atMs;
  waiting.suspendedWhileWaiting = false;
}
