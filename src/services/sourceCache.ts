import type { CacheSnapshot, Channel, EPGProgram, EpgGuide } from '../types';
import { computeChannelProgramLookup } from './channelEpgLookup';
import { parseXmlTvDate } from './programmeTime';
import { normalizeSourceValidators, type SourceDownloadFailureCode, type SourceValidators } from './sourceDownload';
import { sha256Short } from './utils';

export const CACHE_SCHEMA_VERSION = 1;
/**
 * v2 (this release): programmes no longer carry rawStart/rawStop, channels no
 * longer repeat tvg-id/tvg-logo/group-title in `attributes` nor carry UI
 * fields (isFavorite, variants, contentRevision), and snapshots may include
 * per-source HTTP validators. v1 snapshots are still restored (and the
 * pre-guideUpdatedAtUtc local-time migration still applies to them); the next
 * save rewrites them as v2. Channel ids are unchanged.
 */
export const CACHE_PARSER_VERSION = 'react-ts-v2';
export const LEGACY_CACHE_PARSER_VERSIONS: readonly string[] = ['react-ts-v1'];

export interface CachedSources {
  playlistUrl: string;
  channels: Channel[];
  savedAtUtc: string;
  epgUrl: string;
  guide: EpgGuide;
  guideUpdatedAtUtc: string | null;
  guideEndsAtMs: number;
  /** HTTP validators of the cached playlist/guide download, if the host returned any. */
  playlistValidators?: SourceValidators;
  guideValidators?: SourceValidators;
}

/** CacheSnapshot plus the v2 optional validators block. */
export type SourceCacheSnapshot = CacheSnapshot & {
  sourceValidators?: { playlist?: SourceValidators; guide?: SourceValidators };
};

export const emptyGuide = (): EpgGuide => ({
  programsByChannel: Object.create(null), displayNames: Object.create(null), normalizedNames: Object.create(null), issues: []
});

export function guideEndsAt(guide: EpgGuide) {
  let latest = '';
  for (const schedule of Object.values(guide.programsByChannel)) {
    for (const programme of schedule) {
      // The parser stores canonical UTC ISO strings, which sort chronologically.
      if (programme.stopUtc > latest) latest = programme.stopUtc;
    }
  }
  return Date.parse(latest) || 0;
}

export function restoreSourceCache(snapshot: SourceCacheSnapshot | null, playlistUrl: string, epgUrl: string): CachedSources | null {
  const legacy = LEGACY_CACHE_PARSER_VERSIONS.includes(snapshot?.parserVersion ?? '');
  if (!snapshot?.channels?.length || !playlistUrl || snapshot.schemaVersion !== CACHE_SCHEMA_VERSION ||
      (snapshot.parserVersion !== CACHE_PARSER_VERSION && !legacy) ||
      snapshot.playlistUrlHash !== sha256Short(playlistUrl.trim())) return null;

  const guide = emptyGuide();
  const matches = snapshot.epgUrlHash === (epgUrl ? sha256Short(epgUrl.trim()) : '');
  if (matches) {
    const reordered = new Set<string>();
    for (const entry of snapshot.programs || []) {
      let programme = entry;
      // Previous releases interpreted XMLTV timestamps without offsets in local time.
      // Only v1 snapshots carry the raw timestamps this needs.
      const rawStart = entry.rawStart ?? '';
      const rawStop = entry.rawStop ?? '';
      if (legacy && snapshot.guideUpdatedAtUtc === undefined && (/^\d{14}$/.test(rawStart) || /^\d{14}$/.test(rawStop))) {
        const start = parseXmlTvDate(rawStart);
        const stop = parseXmlTvDate(rawStop);
        if (!start || !stop || stop <= start) continue;
        programme = { ...entry, startUtc: start, stopUtc: stop };
        reordered.add(entry.channelId);
      }
      (guide.programsByChannel[programme.channelId] ||= []).push(programme);
    }
    for (const id of reordered) guide.programsByChannel[id].sort((a, b) => a.startUtc.localeCompare(b.startUtc));
    guide.displayNames = snapshot.epgChannelDisplayNames || {};
    guide.normalizedNames = snapshot.epgNormalizedNameMap || {};
  }
  const playlistValidators = normalizeSourceValidators(snapshot.sourceValidators?.playlist);
  const guideValidators = matches ? normalizeSourceValidators(snapshot.sourceValidators?.guide) : undefined;
  return {
    playlistUrl, channels: snapshot.channels, savedAtUtc: snapshot.savedAtUtc, epgUrl, guide,
    guideUpdatedAtUtc: matches ? (snapshot.guideUpdatedAtUtc === undefined ? snapshot.savedAtUtc : snapshot.guideUpdatedAtUtc) : null,
    guideEndsAtMs: guideEndsAt(guide),
    ...(playlistValidators ? { playlistValidators } : {}),
    ...(guideValidators ? { guideValidators } : {})
  };
}

export function sourceRefreshNeeds(cache: CachedSources | null, playlistUrl: string, epgUrl: string, hours: number, now: number) {
  if (!cache || cache.playlistUrl !== playlistUrl) return { playlist: true, guide: Boolean(epgUrl) };
  if (hours <= 0) return { playlist: false, guide: false };
  const cutoff = now - hours * 3600000;
  const isFresh = (timestamp: string | null) => timestamp !== null && Date.parse(timestamp) > cutoff;
  return {
    playlist: !isFresh(cache.savedAtUtc),
    guide: Boolean(epgUrl) && (cache.epgUrl !== epgUrl || !isFresh(cache.guideUpdatedAtUtc) || cache.guideEndsAtMs <= now)
  };
}

// Map through the same conflict-aware lookup used by the guide, including
// aliases and quality variants. Never apply one provider-wide archive window.
function archiveCutoffs(channels: Channel[], previous: EpgGuide, now: number, mappings?: Record<string, string>) {
  const cutoffs = new Map<string, number>();
  if (!channels.some(channel => channel.tvArchive)) return cutoffs;
  const { programs } = computeChannelProgramLookup(channels, previous, mappings);
  for (const channel of channels) {
    const days = channel.tvArchiveDuration || 0;
    if (channel.tvArchive !== 1 || !channel.streamId || !Number.isFinite(days) || days <= 0) continue;
    const id = programs.get(channel.id)?.[0]?.channelId;
    if (id) cutoffs.set(id, Math.min(cutoffs.get(id) ?? now, now - days * 86_400_000));
  }
  return cutoffs;
}

export function guideRefreshFailure(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  if (/ECONNRESET/.test(message)) return 'The guide source closed the connection.';
  if (/XML parsing error|invalid XMLTV/i.test(message)) return 'The TV guide source returned invalid XMLTV.';
  if (/ETIMEDOUT|timed out/i.test(message)) return 'The guide source timed out.';
  if (/401|403/.test(message)) return 'The guide source denied access.';
  return 'Guide refresh failed.';
}

/** Preserve omitted channels and any still-playable catch-up history. */
export function retainMissingSchedules(downloaded: EpgGuide, previous: EpgGuide, now: number,
  channels: Channel[] = [], mappings?: Record<string, string>): EpgGuide {
  const cutoffs = archiveCutoffs(channels, previous, now, mappings);
  const schedules: EpgGuide['programsByChannel'] = Object.assign(Object.create(null), downloaded.programsByChannel);
  const names: Record<string, string> = Object.assign(Object.create(null), downloaded.displayNames);
  const aliases: Record<string, string> = Object.assign(Object.create(null), downloaded.normalizedNames);
  const retained = new Set<string>();
  for (const [id, programmes] of Object.entries(previous.programsByChannel)) {
    const fresh = schedules[id] || [];
    const cutoff = cutoffs.get(id);
    if (fresh.length && cutoff === undefined) continue;
    if (Object.hasOwn(names, id) && Object.hasOwn(previous.displayNames, id) && names[id] !== previous.displayNames[id]) continue;
    const seen = new Set(fresh.map(programme => programme.startUtc));
    const remaining = programmes.filter(programme => {
      if (programme.channelId !== id || seen.has(programme.startUtc)) return false;
      const start = Date.parse(programme.startUtc);
      const stop = Date.parse(programme.stopUtc);
      if (!(start < stop)) return false;
      if (stop > now ? fresh.length > 0 : cutoff === undefined || start < cutoff) return false;
      seen.add(programme.startUtc);
      return true;
    });
    if (!remaining.length) continue;
    schedules[id] = [...remaining, ...fresh].sort((a, b) => a.startUtc.localeCompare(b.startUtc));
    if (!Object.hasOwn(names, id) && Object.hasOwn(previous.displayNames, id)) {
      names[id] = previous.displayNames[id];
    }
    retained.add(id);
  }
  if (!retained.size) return downloaded;
  for (const [alias, id] of Object.entries(previous.normalizedNames)) {
    if (retained.has(id) && !Object.hasOwn(aliases, alias)) aliases[alias] = id;
  }
  return { ...downloaded, programsByChannel: schedules, displayNames: names, normalizedNames: aliases };
}

const PROMOTED_CHANNEL_ATTRIBUTES = new Set(['tvg-id', 'tvg-logo', 'group-title']);

/** Persisted channel shape: drops UI-only fields and attributes repeated as fields. */
function cacheableChannel(channel: Channel): Channel {
  const attributes = channel.attributes;
  const hasPromoted = Boolean(attributes) && (Object.hasOwn(attributes, 'tvg-id') || Object.hasOwn(attributes, 'tvg-logo') ||
    Object.hasOwn(attributes, 'group-title'));
  if (!hasPromoted && !('variants' in channel) && !('contentRevision' in channel) && !('isFavorite' in channel)) return channel;
  const { variants: _variants, contentRevision: _revision, isFavorite: _favorite, ...rest } =
    channel as Channel & { isFavorite?: boolean };
  void _variants; void _revision; void _favorite;
  if (hasPromoted) {
    const kept: Record<string, string> = {};
    for (const [key, value] of Object.entries(attributes)) {
      if (!PROMOTED_CHANNEL_ATTRIBUTES.has(key)) Object.defineProperty(kept, key, { value, enumerable: true, writable: true, configurable: true });
    }
    rest.attributes = kept;
  }
  return rest;
}

/** Persisted programme shape: v2 snapshots never carry raw XMLTV timestamps. */
function cacheableProgramme(programme: EPGProgram): EPGProgram {
  if (programme.rawStart === undefined && programme.rawStop === undefined) return programme;
  const { rawStart: _start, rawStop: _stop, ...rest } = programme;
  void _start; void _stop;
  return rest as EPGProgram;
}

/** Build the v2 snapshot for `sources` (replaces the object literal in App.tsx). */
export function createCacheSnapshot(sources: CachedSources): SourceCacheSnapshot {
  const programs: EPGProgram[] = [];
  for (const schedule of Object.values(sources.guide.programsByChannel)) {
    for (const programme of schedule) programs.push(programme);
  }
  const playlist = normalizeSourceValidators(sources.playlistValidators);
  const guide = sources.epgUrl ? normalizeSourceValidators(sources.guideValidators) : undefined;
  return {
    schemaVersion: CACHE_SCHEMA_VERSION,
    parserVersion: CACHE_PARSER_VERSION,
    playlistUrlHash: sha256Short(sources.playlistUrl.trim()),
    epgUrlHash: sources.epgUrl ? sha256Short(sources.epgUrl.trim()) : '',
    savedAtUtc: sources.savedAtUtc,
    guideUpdatedAtUtc: sources.guideUpdatedAtUtc,
    channels: sources.channels,
    programs,
    epgChannelDisplayNames: sources.guide.displayNames,
    epgNormalizedNameMap: sources.guide.normalizedNames,
    ...(playlist || guide ? { sourceValidators: { ...(playlist ? { playlist } : {}), ...(guide ? { guide } : {}) } } : {})
  };
}

const ENCODE_CHUNK_ITEMS = 2_000;

/**
 * UTF-8 JSON bytes for `saveCacheBytes` (contract 4). Arrays are serialised in
 * chunks so a 150k-channel / 1M-programme cache never becomes one giant
 * string; v2 field stripping happens here, so callers may pass live objects.
 */
export function encodeCacheSnapshot(snapshot: SourceCacheSnapshot): Uint8Array {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  let length = 0;
  const write = (text: string) => {
    const bytes = encoder.encode(text);
    parts.push(bytes);
    length += bytes.length;
  };
  const writeArray = <T,>(items: readonly T[], map: (item: T) => unknown) => {
    write('[');
    for (let start = 0; start < items.length; start += ENCODE_CHUNK_ITEMS) {
      const chunk = items.slice(start, start + ENCODE_CHUNK_ITEMS).map(map);
      const json = JSON.stringify(chunk);
      write((start ? ',' : '') + json.slice(1, -1));
    }
    write(']');
  };
  const { channels, programs, ...header } = snapshot;
  const headerJson = JSON.stringify({ ...header, parserVersion: CACHE_PARSER_VERSION });
  write(headerJson.slice(0, -1));
  write(headerJson.length > 2 ? ',"channels":' : '"channels":');
  writeArray(channels || [], cacheableChannel);
  write(',"programs":');
  writeArray(programs || [], cacheableProgramme);
  write('}');

  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

const isStringRecord = (value: unknown): value is Record<string, string> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * Parse bytes from `loadCacheBytes`. Returns null for corrupt or foreign data
 * instead of throwing; restoreSourceCache does the source/version checks.
 */
export function decodeCacheSnapshot(bytes: Uint8Array | null | undefined): SourceCacheSnapshot | null {
  if (!bytes?.length) return null;
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const snapshot = value as Partial<SourceCacheSnapshot>;
    if (typeof snapshot.schemaVersion !== 'number' || typeof snapshot.parserVersion !== 'string' ||
        typeof snapshot.playlistUrlHash !== 'string' || typeof snapshot.savedAtUtc !== 'string' ||
        !Array.isArray(snapshot.channels)) return null;
    return {
      ...snapshot,
      epgUrlHash: typeof snapshot.epgUrlHash === 'string' ? snapshot.epgUrlHash : '',
      programs: Array.isArray(snapshot.programs) ? snapshot.programs : [],
      epgChannelDisplayNames: isStringRecord(snapshot.epgChannelDisplayNames) ? snapshot.epgChannelDisplayNames : {},
      epgNormalizedNameMap: isStringRecord(snapshot.epgNormalizedNameMap) ? snapshot.epgNormalizedNameMap : {}
    } as SourceCacheSnapshot;
  } catch {
    return null;
  }
}

/** Stored cache bytes exist but are not a valid snapshot (see readStoredCacheSnapshot). */
export class CacheUnreadableError extends Error {
  constructor() {
    super('The stored cache could not be decoded.');
    this.name = 'CacheUnreadableError';
  }
}

/**
 * Bytes from `loadCacheBytes`: null when no cache exists; throws
 * CacheUnreadableError when bytes are present but do not decode into a
 * snapshot, so callers report an unreadable cache instead of "no cache".
 */
export function readStoredCacheSnapshot(bytes: Uint8Array | null | undefined): SourceCacheSnapshot | null {
  if (!bytes?.length) return null;
  const snapshot = decodeCacheSnapshot(bytes);
  if (!snapshot) throw new CacheUnreadableError();
  return snapshot;
}

const MINUTE_MS = 60_000;
/** Automatic retry delays after consecutive failures, then the normal period. */
export const REFRESH_BACKOFF_MS: readonly number[] = [5 * MINUTE_MS, 15 * MINUTE_MS, 60 * MINUTE_MS];

/**
 * Delay before the next automatic refresh attempt: 5 → 15 → 60 minutes after
 * the first three consecutive failures, then the configured period. Never
 * longer than the period itself. `null` means no automatic refresh
 * (autoRefreshHours = 0, manual only).
 */
export function nextRefreshDelay(failures: number, autoRefreshHours: number): number | null {
  if (!(autoRefreshHours > 0)) return null;
  const period = autoRefreshHours * 3_600_000;
  const count = Math.max(0, Math.floor(Number.isFinite(failures) ? failures : 0));
  if (count === 0 || count > REFRESH_BACKOFF_MS.length) return period;
  return Math.min(REFRESH_BACKOFF_MS[count - 1], period);
}

/** Retry bookkeeping for one source kind (playlist or guide). Holds no URL. */
export interface SourceRefreshState {
  /** sha256Short of the source URL; a different key resets the state. */
  sourceKey: string;
  failures: number;
  lastAttemptMs: number;
  /** Terminal failure: no automatic retries until the source changes. */
  blocked: Extract<SourceDownloadFailureCode, 'too-large'> | null;
}

export const sourceRefreshKey = (url: string) => url.trim() ? sha256Short(url.trim()) : '';

/** Record an attempt's outcome. `code` is the failure code, omitted on success. */
export function recordSourceRefresh(
  state: SourceRefreshState | null, url: string, atMs: number, failure?: SourceDownloadFailureCode
): SourceRefreshState {
  const sourceKey = sourceRefreshKey(url);
  const previous = state?.sourceKey === sourceKey ? state : null;
  if (!failure) return { sourceKey, failures: 0, lastAttemptMs: atMs, blocked: null };
  return {
    sourceKey,
    failures: (previous?.failures || 0) + 1,
    lastAttemptMs: atMs,
    blocked: failure === 'too-large' ? 'too-large' : null
  };
}

/**
 * Whether an automatic (not user-requested) refresh may run now. Manual
 * refreshes ignore this; saving settings should reset the state to null.
 */
export function canAutoRefreshSource(
  state: SourceRefreshState | null, url: string, autoRefreshHours: number, nowMs: number
): boolean {
  if (!state || state.sourceKey !== sourceRefreshKey(url)) return true;
  if (state.blocked) return false;
  if (state.failures === 0) return true;
  const delay = nextRefreshDelay(state.failures, autoRefreshHours);
  return delay !== null && nowMs - state.lastAttemptMs >= delay;
}

/** Without automatic refreshes, failed cold starts still retry on the backoff, then daily. */
const COLD_START_RETRY_HOURS = 24;

/**
 * Which sources an automatic check refreshes now. Scheduling follows the
 * source state (cache freshness and per-source retry state), never the text of
 * a notice. The backoff applies whether or not a cache exists; with no cache,
 * the first load still runs at once and keeps retrying on the backoff even
 * when automatic refreshes are off. Manual refreshes do not use this.
 */
export function planAutomaticRefresh(input: {
  cache: CachedSources | null;
  playlistUrl: string;
  epgUrl: string;
  autoRefreshHours: number;
  nowMs: number;
  states: { playlist: SourceRefreshState | null; guide: SourceRefreshState | null };
}): { playlist: boolean; guide: boolean } {
  const { cache, playlistUrl, epgUrl, autoRefreshHours, nowMs, states } = input;
  const needs = sourceRefreshNeeds(cache, playlistUrl, epgUrl, autoRefreshHours, nowMs);
  const coldStart = !cache || cache.playlistUrl !== playlistUrl;
  const retryHours = coldStart && !(autoRefreshHours > 0) ? COLD_START_RETRY_HOURS : autoRefreshHours;
  // A guide whose last attempt failed is retried on its backoff, even while the cached copy is still fresh.
  const guideFailed = Boolean(epgUrl) && autoRefreshHours > 0 && states.guide !== null &&
    states.guide.sourceKey === sourceRefreshKey(epgUrl) && states.guide.failures > 0;
  if (guideFailed) needs.guide = true;
  if (needs.playlist && !canAutoRefreshSource(states.playlist, playlistUrl, retryHours, nowMs)) needs.playlist = false;
  // The guide is matched to channels: without cached channels it waits for the playlist.
  if (coldStart && !needs.playlist) return { playlist: false, guide: false };
  if (needs.guide && !canAutoRefreshSource(states.guide, epgUrl, retryHours, nowMs)) needs.guide = false;
  return needs;
}
