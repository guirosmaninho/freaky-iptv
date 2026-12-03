import type { CacheSnapshot, Channel, EpgGuide } from '../types';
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

/** A partial XMLTV feed can omit a channel that still has valid cached listings. */
export function retainMissingSchedules(downloaded: EpgGuide, previous: EpgGuide, now: number): EpgGuide {
  const schedules: EpgGuide['programsByChannel'] = Object.assign(Object.create(null), downloaded.programsByChannel);
  const names: Record<string, string> = Object.assign(Object.create(null), downloaded.displayNames);
  const aliases: Record<string, string> = Object.assign(Object.create(null), downloaded.normalizedNames);
  const retained = new Set<string>();
  for (const [id, programmes] of Object.entries(previous.programsByChannel)) {
    if (Object.hasOwn(schedules, id)) continue;
    if (Object.hasOwn(names, id) && names[id] !== previous.displayNames[id]) continue;
    const remaining = programmes.filter(programme => Date.parse(programme.stopUtc) > now);
    if (!remaining.length) continue;
    schedules[id] = remaining;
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
