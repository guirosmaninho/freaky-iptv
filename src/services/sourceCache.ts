import type { CacheSnapshot, Channel, EpgGuide } from '../types';
import { buildChannelProgramLookup } from './channelEpgLookup';
import { parseXmlTvDate } from './programmeTime';
import { sha256Short } from './utils';

export const CACHE_SCHEMA_VERSION = 1;
export const CACHE_PARSER_VERSION = 'react-ts-v1';

export interface CachedSources {
  playlistUrl: string;
  channels: Channel[];
  savedAtUtc: string;
  epgUrl: string;
  guide: EpgGuide;
  guideUpdatedAtUtc: string | null;
  guideEndsAtMs: number;
}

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

export function restoreSourceCache(snapshot: CacheSnapshot | null, playlistUrl: string, epgUrl: string): CachedSources | null {
  if (!snapshot?.channels?.length || !playlistUrl || snapshot.schemaVersion !== CACHE_SCHEMA_VERSION ||
      snapshot.parserVersion !== CACHE_PARSER_VERSION || snapshot.playlistUrlHash !== sha256Short(playlistUrl.trim())) return null;

  const guide = emptyGuide();
  const matches = snapshot.epgUrlHash === (epgUrl ? sha256Short(epgUrl.trim()) : '');
  if (matches) {
    const reordered = new Set<string>();
    for (const entry of snapshot.programs || []) {
      let programme = entry;
      // Previous releases interpreted XMLTV timestamps without offsets in local time.
      if (snapshot.guideUpdatedAtUtc === undefined && (/^\d{14}$/.test(entry.rawStart) || /^\d{14}$/.test(entry.rawStop))) {
        const start = parseXmlTvDate(entry.rawStart);
        const stop = parseXmlTvDate(entry.rawStop);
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
  return {
    playlistUrl, channels: snapshot.channels, savedAtUtc: snapshot.savedAtUtc, epgUrl, guide,
    guideUpdatedAtUtc: matches ? (snapshot.guideUpdatedAtUtc === undefined ? snapshot.savedAtUtc : snapshot.guideUpdatedAtUtc) : null,
    guideEndsAtMs: guideEndsAt(guide)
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
  const { programs } = buildChannelProgramLookup(channels, previous, mappings);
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
