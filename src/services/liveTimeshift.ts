export const LIVE_REWIND_WINDOW_SECONDS = 120;
export const LIVE_REWIND_SECONDS = 10;
export const LIVE_EDGE_SNAP_SECONDS = 0.5;
export const LIVE_REWIND_DISABLED_HLS_BACK_BUFFER_SECONDS = 0;
export const LIVE_REWIND_DISABLED_MPEGTS_MAX_BACKWARD_SECONDS = 6;
export const LIVE_REWIND_DISABLED_MPEGTS_MIN_BACKWARD_SECONDS = 2;

const SEEK_END_MARGIN_SECONDS = 0.1;

export interface LiveTimeline {
  start: number;
  end: number;
  position: number;
}

export function isAtLiveEdge(timeline: LiveTimeline, position = timeline.position): boolean {
  return Number.isFinite(position) && timeline.end - position <= LIVE_EDGE_SNAP_SECONDS;
}

export function getRewindTarget(timeline: LiveTimeline, seconds = LIVE_REWIND_SECONDS): number | null {
  if (!Number.isFinite(seconds) || seconds <= 0 || timeline.position - timeline.start < 1) return null;
  return Math.max(timeline.start, timeline.position - seconds);
}

export function getForwardTarget(
  timeline: LiveTimeline,
  seconds = LIVE_REWIND_SECONDS
): { position: number; goLive: boolean } | null {
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const position = Math.min(timeline.end, timeline.position + seconds);
  return { position, goLive: isAtLiveEdge(timeline, position) };
}

export function getBufferedSeekTime(
  buffered: TimeRanges,
  requested: number,
  minimum = 0,
  maximum = Infinity
): number | null {
  if (!Number.isFinite(requested)) return null;

  let closest: number | null = null;
  for (let index = 0; index < buffered.length; index += 1) {
    const start = Math.max(buffered.start(index), minimum);
    const end = Math.min(buffered.end(index) - SEEK_END_MARGIN_SECONDS, maximum);
    if (start > end) continue;
    const candidate = Math.max(start, Math.min(end, requested));
    if (closest === null || Math.abs(candidate - requested) < Math.abs(closest - requested)) {
      closest = candidate;
    }
  }
  return closest;
}

export function getLiveTimeline(
  buffered: TimeRanges,
  currentTime: number,
  targetLiveTime: number
): LiveTimeline | null {
  if (buffered.length === 0 || !Number.isFinite(currentTime) || !Number.isFinite(targetLiveTime)) return null;

  const end = getBufferedSeekTime(buffered, targetLiveTime, 0, targetLiveTime);
  if (end === null) return null;
  const minimum = end - LIVE_REWIND_WINDOW_SECONDS;
  const start = getBufferedSeekTime(buffered, minimum, minimum, end);
  if (start === null || end - start < 1) return null;

  return { start, end, position: Math.max(start, Math.min(end, currentTime)) };
}

/** Display precision of the live timeline: finer changes are not worth a re-render. */
export const LIVE_TIMELINE_STEP_SECONDS = 0.25;

export function quantizeLiveTimeline(timeline: LiveTimeline, step = LIVE_TIMELINE_STEP_SECONDS): LiveTimeline {
  const round = (value: number) => Math.round(value / step) * step;
  return { start: round(timeline.start), end: round(timeline.end), position: round(timeline.position) };
}

export function sameLiveTimeline(a: LiveTimeline | null, b: LiveTimeline | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.start === b.start && a.end === b.end && a.position === b.position;
}
