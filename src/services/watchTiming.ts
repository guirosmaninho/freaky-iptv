import type { PlaybackSessionEvent, WatchSession } from '../types';
import type { createPlaybackClock } from './playbackClock';
import { classifyPlaybackFailure } from './playbackFailure';

type TimingEvent = Exclude<PlaybackSessionEvent, { type: 'metrics' }>;

// Exactly one of watching, waiting and paused contributes to each interval.
// Keep the clock independent of diagnostic sampling and telemetry consent.
export function updateWatchTiming(
  session: WatchSession,
  clock: ReturnType<typeof createPlaybackClock>,
  waiting: { current: number | null },
  event: TimingEvent
) {
  const at = Date.parse(event.atUtc);
  if (!Number.isFinite(at)) return;
  if (event.type === 'buffering-start' || event.type === 'stalled') {
    clock.pause(at);
    if (waiting.current === null && session.playbackStartedAtUtc) {
      waiting.current = at;
      session.stallCount = (session.stallCount || 0) + 1;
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
