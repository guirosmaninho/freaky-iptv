import type { WatchSession } from '../types';

const DAY_MS = 86_400_000;

/** Oldest kept session start, or null when retention is unlimited (days <= 0). */
export function historyRetentionCutoffMs(retentionDays: number, nowMs = Date.now()): number | null {
  return Number.isFinite(retentionDays) && retentionDays > 0 ? nowMs - retentionDays * DAY_MS : null;
}

/** ISO cutoff for `window.electron.pruneHistory` (contract 5), or null for unlimited retention. */
export function historyRetentionCutoffIso(retentionDays: number, nowMs = Date.now()): string | null {
  const cutoff = historyRetentionCutoffMs(retentionDays, nowMs);
  return cutoff === null ? null : new Date(cutoff).toISOString();
}

const sessionStartMs = (session: WatchSession) => {
  const legacy = session as WatchSession & { StartTime?: string };
  return Date.parse(typeof session.startTimeUtc === 'string' ? session.startTimeUtc : legacy.StartTime || '');
};

/**
 * In-memory counterpart of the host's `pruneHistory`, which deletes rows whose
 * stored start time is before the cutoff. Using the same criterion keeps the
 * renderer list and the database identical. Returns the input when nothing
 * is removed, so callers can skip state updates.
 */
export function pruneWatchHistory(history: WatchSession[], retentionDays: number, nowMs = Date.now()): WatchSession[] {
  const cutoff = historyRetentionCutoffMs(retentionDays, nowMs);
  if (cutoff === null) return history;
  const kept = history.filter(session => sessionStartMs(session) >= cutoff);
  return kept.length === history.length ? history : kept;
}
