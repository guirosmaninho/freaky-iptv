import type { WatchSession } from '../types';
import { channelBelongsToPlaylist } from './playlistSources';
import type { NormalizedWatchSession } from './statsCalculator';

export interface ShortFailure {
  key: string;
  name: string;
  at: number;
}

const STORAGE_KEY = 'freaky-short-failures-v1';
const MAX_FAILURES = 1000;

// Failed starts are not watch history. Never store error text, URLs, media
// attributes, or provider identifiers, even if they appear in a channel label.
function safeFailure(value: ShortFailure): ShortFailure | null {
  if (!value || typeof value.key !== 'string' || !/^(?:[\w-]{1,48}:)?[0-9a-f]{16}$/.test(value.key)
    || !Number.isSafeInteger(value.at) || value.at <= 0) return null;
  const name = typeof value.name === 'string' && !/[:/\\@?=%]|\b(?:password|token|username|bearer)\b/i.test(value.name)
    ? value.name.slice(0, 100) : '';
  return { key: value.key, name, at: value.at };
}

export function loadShortFailures(retentionDays = 0): ShortFailure[] {
  try {
    const rows = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    if (!Array.isArray(rows)) return [];
    const cutoff = retentionDays > 0 ? Date.now() - retentionDays * 86400000 : 0;
    return rows.slice(-MAX_FAILURES).map(safeFailure)
      .filter((entry): entry is ShortFailure => entry !== null && entry.at >= cutoff);
  } catch {
    return [];
  }
}

function persist(rows: ShortFailure[]) {
  try {
    if (rows.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(rows.slice(-MAX_FAILURES)));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Statistics must never prevent stopping playback or saving history.
  }
}

export function recordShortFailure(session: WatchSession, retentionDays: number) {
  if (!session.failureReason || (session.playingDurationMs ?? 0) >= 5000) return;
  const entry = safeFailure({
    key: session.canonicalChannelId || session.channelId,
    name: session.baseChannelName || session.channelName,
    at: Date.parse(session.endTimeUtc)
  });
  if (entry) persist([...loadShortFailures(retentionDays), entry]);
}

export function pruneShortFailures(retentionDays: number) {
  persist(loadShortFailures(retentionDays));
}

export function clearShortFailures() {
  persist([]);
}

export interface StatsFilters {
  playlist: string;
  channel: string;
  from: string;
  to: string;
}

export const emptyStatsFilters: StatsFilters = { playlist: '', channel: '', from: '', to: '' };

export function localStatsRange(filters: StatsFilters) {
  const end = filters.to ? new Date(filters.to + 'T00:00:00') : undefined;
  if (end) end.setDate(end.getDate() + 1);
  return {
    rangeStart: filters.from ? new Date(filters.from + 'T00:00:00').getTime() : undefined,
    rangeEnd: end?.getTime()
  };
}

export function matchesStatsChannel(key: string, filters: StatsFilters) {
  return (!filters.playlist || channelBelongsToPlaylist(key, filters.playlist))
    && (!filters.channel || filters.channel === key);
}

export function filterShortFailures(entries: ShortFailure[], filters: StatsFilters) {
  const { rangeStart, rangeEnd } = localStatsRange(filters);
  return entries.filter(row => matchesStatsChannel(row.key, filters)
    && (rangeStart === undefined || row.at >= rangeStart)
    && (rangeEnd === undefined || row.at < rangeEnd));
}

function playbackEngine(mode?: string) {
  switch (mode) {
    case 'hls': case 'mpegts': case 'mpegts-relay': case 'native': case 'direct':
      return 'Direct';
    case 'copy': case 'hardware': case 'proxy-copy': case 'proxy-hardware': case 'ffmpeg':
      return 'FFmpeg';
    case 'libvlc':
      return 'LibVLC';
  }
}

export function summarizePlayback(sessions: NormalizedWatchSession[], shortFailures: ShortFailure[]) {
  let startupMs = 0;
  let starts = 0;
  let bufferingMs = 0;
  let measuredMs = 0;
  let bytes = 0;
  let successes = 0;
  const failures = new Map<string, number>();
  const engines = new Map<string, { waiting: number; elapsed: number }>();
  const quality = new Map<string, number>();
  const failed = (key: string) => failures.set(key, (failures.get(key) || 0) + 1);
  for (const row of shortFailures) failed(row.key);

  for (const session of sessions) {
    const { statDurationMs: duration, statBytes, statChannelKey, qualityLabel } = session;
    if (session.failureReason) failed(statChannelKey);
    else successes++;

    if (statBytes > 0 && (session.bytesSource === 'network' || session.bytesSource === 'proxy')) {
      measuredMs += duration;
      bytes += statBytes;
    }
    const startup = Math.max(0, session.startupLatencyMs || 0);
    if (startup > 0) {
      startupMs += startup;
      starts++;
    }
    const buffering = Math.max(0, session.bufferingDurationMs || 0);
    bufferingMs += buffering;
    if (qualityLabel) quality.set(qualityLabel, (quality.get(qualityLabel) || 0) + duration);

    // Compare the share of elapsed time spent waiting for video. This weights
    // sessions by duration and excludes legacy entries with unknown engines.
    const engine = playbackEngine(session.streamMode);
    if (engine && startup > 0 && !session.failureReason) {
      const current = engines.get(engine) || { waiting: 0, elapsed: 0 };
      current.waiting += startup + buffering;
      current.elapsed += duration + startup + buffering;
      engines.set(engine, current);
    }
  }
  const attempts = sessions.length + shortFailures.length;
  const efficiency = Array.from(engines, ([engine, data]) => ({
    engine, waitFraction: data.waiting / data.elapsed
  })).sort((a, b) => a.waitFraction - b.waitFraction);
  return {
    attempts,
    successes,
    startupMs: starts ? startupMs / starts : undefined,
    bufferingMs,
    bytesPerHour: measuredMs ? bytes * 3600000 / measuredMs : undefined,
    bestEngine: efficiency[0],
    mostWatchedQuality: [...quality].sort((a, b) => b[1] - a[1])[0]?.[0],
    topFailures: [...failures].sort((a, b) => b[1] - a[1]).slice(0, 5)
  };
}
