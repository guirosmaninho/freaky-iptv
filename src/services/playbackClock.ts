export interface PlaybackClockOptions {
  /**
   * When set, a gap longer than this between heartbeats (or between the last
   * heartbeat and a read) is not counted: the computer was asleep or the
   * renderer was frozen. Leave unset for event-only accounting.
   */
  maxHeartbeatGapMs?: number;
}

/** Recommended heartbeat gap limit (contract 7 / sleep-aware watch time). */
export const WATCH_HEARTBEAT_MAX_GAP_MS = 30_000;

export function createPlaybackClock(options: PlaybackClockOptions = {}) {
  const maxGap = options.maxHeartbeatGapMs !== undefined && options.maxHeartbeatGapMs > 0
    ? options.maxHeartbeatGapMs
    : null;
  let playingSince: number | null = null;
  let lastBeat: number | null = null;
  let playedMs = 0;
  let suspended = false;
  let resumeAfterSuspend = false;

  // Counted time from playingSince up to atMs. With heartbeats, time after the
  // last heartbeat only counts while the gap is still within the limit.
  const openSpan = (atMs: number) => {
    if (playingSince === null) return 0;
    if (maxGap !== null && lastBeat !== null && atMs - lastBeat > maxGap) {
      return Math.max(0, lastBeat - playingSince);
    }
    return Math.max(0, atMs - playingSince);
  };
  const elapsedAt = (atMs: number) => playedMs + openSpan(atMs);

  return {
    start(atMs: number) {
      if (suspended) {
        // Playback events that arrive while asleep resume counting on wake.
        resumeAfterSuspend = true;
        return;
      }
      if (playingSince === null) {
        playingSince = atMs;
        lastBeat = atMs;
      }
    },
    pause(atMs: number) {
      playedMs = elapsedAt(atMs);
      playingSince = null;
      lastBeat = null;
      resumeAfterSuspend = false;
    },
    /** Periodic proof that the renderer is awake; closes over-long gaps. */
    heartbeat(atMs: number) {
      if (playingSince === null) return;
      if (maxGap !== null && lastBeat !== null && atMs - lastBeat > maxGap) {
        playedMs += Math.max(0, lastBeat - playingSince);
        playingSince = atMs;
      }
      lastBeat = atMs;
    },
    /** System suspend: stop counting; playback resumes counting on `resume`. */
    suspend(atMs: number) {
      if (suspended) return;
      resumeAfterSuspend = playingSince !== null;
      playedMs = elapsedAt(atMs);
      playingSince = null;
      lastBeat = null;
      suspended = true;
    },
    resume(atMs: number) {
      if (!suspended) return;
      suspended = false;
      if (resumeAfterSuspend) {
        playingSince = atMs;
        lastBeat = atMs;
      }
      resumeAfterSuspend = false;
    },
    isSuspended: () => suspended,
    elapsedAt
  };
}

export type PlaybackClock = ReturnType<typeof createPlaybackClock>;
