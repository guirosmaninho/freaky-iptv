import type { Channel, EPGProgram } from '../types';

/** Normalize text for case- and accent-insensitive substring searches. */
export function normalizeSearchText(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

// Channel collections and schedules are immutable (AGENTS.md), so each
// object's normalised text is computed once instead of on every keystroke.
const channelNames = new WeakMap<Channel, string>();
const programmeTitles = new WeakMap<EPGProgram, string>();

export function channelSearchText(channel: Channel): string {
  let text = channelNames.get(channel);
  if (text === undefined) {
    text = normalizeSearchText(channel.name || '');
    channelNames.set(channel, text);
  }
  return text;
}

export function programmeSearchText(programme: EPGProgram): string {
  let text = programmeTitles.get(programme);
  if (text === undefined) {
    text = normalizeSearchText(programme.title || '');
    programmeTitles.set(programme, text);
  }
  return text;
}

/** `query` must already be normalised (normalizeSearchText of the trimmed input). */
export const channelMatchesQuery = (channel: Channel, query: string) => !query || channelSearchText(channel).includes(query);
export const programmeMatchesQuery = (programme: EPGProgram | null | undefined, query: string) =>
  Boolean(programme) && (!query || programmeSearchText(programme!).includes(query));

export interface ChannelQueryResult {
  /** The collection that was filtered (identity). */
  source: readonly Channel[];
  /** Normalised query used for this result. */
  query: string;
  /** Caller-defined key for extra predicate inputs (e.g. guide tick); results only narrow while it is unchanged. */
  key?: unknown;
  /** False when `limit` cut the result short, so it cannot be narrowed further. */
  complete: boolean;
  channels: Channel[];
}

export interface ChannelQueryOptions {
  /** Stop after this many matches (suggestion lists). */
  limit?: number;
  /** Additional match, e.g. the current programme title; called only when the name does not match. */
  alsoMatch?: (channel: Channel, query: string) => boolean;
  /** Identity of whatever `alsoMatch` depends on. */
  key?: unknown;
  /**
   * Caller name (e.g. 'live', 'guide', 'split-view'). With a scope and no
   * `previous`, the latest result of that scope for the same collection is
   * reused, so React render code needs no ref. Each scope must always use the
   * same `alsoMatch` semantics and `limit`.
   */
  scope?: string;
}

const latestResults = new WeakMap<readonly Channel[], Map<string, ChannelQueryResult>>();

/**
 * Filter channels by a raw search query. When the new normalised query
 * contains the previous one and the source/key are unchanged, every match is
 * already in `previous.channels`, so only that subset is scanned. Order
 * follows `channels`. With `options.scope`, omit `previous` to reuse that
 * scope's latest result; pass `null` to force a full scan.
 */
export function filterChannelsByQuery(
  channels: readonly Channel[], rawQuery: string, previous?: ChannelQueryResult | null, options: ChannelQueryOptions = {}
): ChannelQueryResult {
  const { scope } = options;
  let scoped = scope === undefined ? undefined : latestResults.get(channels);
  const remembered = previous === undefined && scope !== undefined ? scoped?.get(scope) : undefined;
  const result = filterWithPrevious(channels, rawQuery, previous === undefined ? remembered : previous, options);
  if (scope !== undefined) {
    if (!scoped) latestResults.set(channels, scoped = new Map());
    scoped.set(scope, result);
  }
  return result;
}

function filterWithPrevious(
  channels: readonly Channel[], rawQuery: string, previous: ChannelQueryResult | null | undefined, options: ChannelQueryOptions
): ChannelQueryResult {
  const query = normalizeSearchText(rawQuery.trim());
  const { limit = Infinity, alsoMatch, key } = options;
  if (!query) {
    const all = Number.isFinite(limit) ? channels.slice(0, limit) : channels.slice();
    return { source: channels, query, key, complete: all.length === channels.length, channels: all };
  }
  if (previous && previous.source === channels && previous.key === key && previous.query === query) return previous;
  const candidates = previous && previous.complete && previous.source === channels && previous.key === key &&
    previous.query && query.includes(previous.query) ? previous.channels : channels;
  const matches: Channel[] = [];
  let complete = true;
  for (const channel of candidates) {
    if (channelSearchText(channel).includes(query) || alsoMatch?.(channel, query)) {
      if (matches.length >= limit) { complete = false; break; }
      matches.push(channel);
    }
  }
  return { source: channels, query, key, complete, channels: matches };
}
