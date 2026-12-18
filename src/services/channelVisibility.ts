import type { Channel } from '../types';
import { sha256Short } from './utils';

/** Group of channels without a group-title. Stored in group keys: never translate the value. */
export const UNCATEGORIZED_GROUP = 'Uncategorized';

/** Visible name of a playlist group; provider group names are shown as they are. */
export const groupDisplayName = (title: string, t: (text: string) => string) =>
  title === UNCATEGORIZED_GROUP ? t('Uncategorised') : title;

/** One playlist group as shown in "Manage groups", in the user's order. */
export interface GroupEntry {
  key: string;
  title: string;
  hidden: boolean;
  count: number;
}

export interface ChannelVisibilityOptions {
  playlistId: string;
  hiddenGroupKeys: readonly string[];
  hiddenChannelIds: readonly string[];
  showHidden: boolean;
}

/** Source-scoped group key, identical to settingsValidation's groupPreferenceKey. */
export const groupKey = (playlistId: string, group: string) => `${playlistId}\n${group}`;

/** Host limit for one stored restriction key (settings field `hiddenChannelIds`). */
const MAX_RESTRICTION_KEY_LENGTH = 1024;

const normalizedName = (name: string) => name.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

const restrictionKeys = new WeakMap<Channel, string>();

/**
 * Stable, source-scoped identity of a hidden channel: `${playlistId}\n` plus
 * the tvg-id, or the normalised name when there is none. Unlike channel ids,
 * it does not include the stream URL, so a changed stream token keeps the
 * restriction. Long values are hashed to stay within the host limit.
 */
export function channelRestrictionKey(playlistId: string, channel: Pick<Channel, 'tvgId' | 'name'>): string {
  const tvgId = channel.tvgId?.trim();
  const identity = tvgId ? `tvg:${tvgId}` : `name:${normalizedName(channel.name || '')}`;
  const key = `${playlistId}\n${identity}`;
  return key.length <= MAX_RESTRICTION_KEY_LENGTH ? key : `${playlistId}\nsha:${sha256Short(identity)}`;
}

const cachedRestrictionKey = (playlistId: string, channel: Channel) => {
  const cached = restrictionKeys.get(channel);
  if (cached !== undefined && cached.startsWith(`${playlistId}\n`)) return cached;
  const key = channelRestrictionKey(playlistId, channel);
  restrictionKeys.set(channel, key);
  return key;
};

const channelVariants = (channel: Channel) => channel.variants?.length ? [channel, ...channel.variants] : [channel];

/** Keys to store when hiding a channel: every quality variant, so the choice survives regrouping. */
export const restrictionKeysForChannel = (playlistId: string, channel: Channel): string[] =>
  [...new Set(channelVariants(channel).map(item => cachedRestrictionKey(playlistId, item)))];

/** Whether the stored lists restrict a channel (by group or by any variant's restriction key). */
const isRestricted = (playlistId: string, channel: Channel, hiddenGroupTitles: ReadonlySet<string>, hiddenKeys: ReadonlySet<string>) =>
  channelVariants(channel).some(item =>
    (Boolean(item.groupTitle) && hiddenGroupTitles.has(item.groupTitle)) ||
    (hiddenKeys.size > 0 && hiddenKeys.has(cachedRestrictionKey(playlistId, item))));

const hiddenGroupTitles = (playlistId: string, hiddenGroupKeys: readonly string[]) => {
  const prefix = `${playlistId}\n`;
  const titles = new Set<string>();
  for (const key of hiddenGroupKeys) {
    if (key.startsWith(prefix)) titles.add(key.slice(prefix.length));
  }
  return titles;
};

/**
 * Groups of a playlist in user order: groups listed in `groupOrder` first (in that
 * order), then the remaining groups in their natural (alphabetical) order.
 */
export function buildGroupEntries(
  channels: readonly Channel[],
  playlistId: string,
  hiddenGroupKeys: readonly string[],
  groupOrder: readonly string[]
): GroupEntry[] {
  const counts = new Map<string, number>();
  for (const channel of channels) {
    if (!channel.groupTitle) continue;
    counts.set(channel.groupTitle, (counts.get(channel.groupTitle) ?? 0) + 1);
  }
  const hidden = new Set(hiddenGroupKeys);
  const entryFor = (title: string): GroupEntry => {
    const key = groupKey(playlistId, title);
    return { key, title, hidden: hidden.has(key), count: counts.get(title) ?? 0 };
  };

  const titleByKey = new Map<string, string>();
  for (const title of counts.keys()) titleByKey.set(groupKey(playlistId, title), title);

  const ordered: GroupEntry[] = [];
  const placed = new Set<string>();
  for (const key of groupOrder) {
    const title = titleByKey.get(key);
    if (title === undefined || placed.has(title)) continue;
    placed.add(title);
    ordered.push(entryFor(title));
  }
  const rest = [...counts.keys()].filter(title => !placed.has(title)).sort((a, b) => a.localeCompare(b));
  return [...ordered, ...rest.map(entryFor)];
}

/**
 * Removes hidden groups and channels. Collections are immutable, so the same
 * array is returned when nothing is hidden or hidden items are shown.
 */
export function applyChannelVisibility<T extends Channel>(channels: T[], options: ChannelVisibilityOptions): T[] {
  if (options.showHidden || (!options.hiddenGroupKeys.length && !options.hiddenChannelIds.length)) return channels;
  const groups = hiddenGroupTitles(options.playlistId, options.hiddenGroupKeys);
  const prefix = `${options.playlistId}\n`;
  const keys = new Set(options.hiddenChannelIds.filter(key => key.startsWith(prefix)));
  if (!groups.size && !keys.size) return channels;

  const visible = channels.filter(channel => !isRestricted(options.playlistId, channel, groups, keys));
  return visible.length === channels.length ? channels : visible;
}

/** Category filter values for the visible groups, in the user's group order. */
export function visibleCategories(entries: readonly GroupEntry[], showHidden: boolean): string[] {
  return ['All channels', ...entries.filter(entry => showHidden || !entry.hidden).map(entry => entry.title)];
}

/** Move one group up (-1) or down (+1); returns the complete new order of keys. */
export function moveGroup(entries: readonly GroupEntry[], key: string, offset: -1 | 1): string[] {
  const keys = entries.map(entry => entry.key);
  const index = keys.indexOf(key);
  const target = index + offset;
  if (index < 0 || target < 0 || target >= keys.length) return keys;
  [keys[index], keys[target]] = [keys[target], keys[index]];
  return keys;
}

/** Stored visibility lists (all playlists). */
export interface ChannelVisibilityLists {
  hiddenGroupKeys: string[];
  groupOrder: string[];
  hiddenChannelIds: string[];
}

/**
 * A change from "Manage groups" for the active playlist: hide or show one
 * group, or the complete order of the listed groups.
 */
export interface ChannelVisibilityPatch {
  groupVisibility?: { key: string; hidden: boolean };
  groupOrder?: string[];
}

/** Host limits for the stored lists (contract settings fields). */
export const VISIBILITY_LIMITS = { hiddenGroupKeys: 2000, groupOrder: 2000, hiddenChannelIds: 20000 } as const;

/** A restriction list is full: nothing was changed and existing restrictions are kept. */
export class VisibilityLimitError extends Error {
  readonly list: 'hiddenGroupKeys' | 'hiddenChannelIds';
  constructor(list: 'hiddenGroupKeys' | 'hiddenChannelIds') {
    super('Visibility list is full.');
    this.name = 'VisibilityLimitError';
    this.list = list;
  }
}

const unique = (values: readonly string[]) => [...new Set(values)];

// Restrictions are never evicted: adding past the limit is refused.
const withinLimit = (values: readonly string[], list: VisibilityLimitError['list']) => {
  const result = unique(values);
  if (result.length > VISIBILITY_LIMITS[list]) throw new VisibilityLimitError(list);
  return result;
};

// The group order is a preference, not a restriction: oldest entries give way first.
const boundedOrder = (values: readonly string[]) => {
  const list = unique(values);
  return list.length > VISIBILITY_LIMITS.groupOrder ? list.slice(list.length - VISIBILITY_LIMITS.groupOrder) : list;
};

/**
 * Apply a "Manage groups" change for the active playlist. Hiding or showing a
 * group changes that key only, so restrictions of groups that are missing
 * from the current download are kept. Returns only the changed lists; throws
 * VisibilityLimitError when a restriction list is full.
 */
export function mergeVisibilityPatch(
  current: ChannelVisibilityLists, patch: ChannelVisibilityPatch, playlistId: string
): Partial<ChannelVisibilityLists> {
  const prefix = `${playlistId}\n`;
  const merged: Partial<ChannelVisibilityLists> = {};
  const change = patch.groupVisibility;
  if (change && change.key.startsWith(prefix)) {
    const rest = current.hiddenGroupKeys.filter(key => key !== change.key);
    merged.hiddenGroupKeys = change.hidden ? withinLimit([...rest, change.key], 'hiddenGroupKeys') : rest;
  }
  if (patch.groupOrder) {
    const listed = new Set(patch.groupOrder);
    // Groups missing from the current download keep their saved position after the listed ones.
    const absent = current.groupOrder.filter(key => key.startsWith(prefix) && !listed.has(key));
    merged.groupOrder = boundedOrder([
      ...current.groupOrder.filter(key => !key.startsWith(prefix)), ...patch.groupOrder.filter(key => key.startsWith(prefix)), ...absent
    ]);
  }
  return merged;
}

/** Hide (or show again) one channel with all of its quality variants. Throws VisibilityLimitError when full. */
export function toggleHiddenChannel(hiddenChannelIds: readonly string[], playlistId: string, channel: Channel, hidden: boolean): string[] {
  const keys = new Set(restrictionKeysForChannel(playlistId, channel));
  const rest = hiddenChannelIds.filter(key => !keys.has(key));
  return hidden ? withinLimit([...rest, ...keys], 'hiddenChannelIds') : rest;
}

/** Predicate for channels that are hidden (by group or by restriction key), for marking and for the playback gate. */
export function hiddenChannelPredicate(playlistId: string, hiddenGroupKeys: readonly string[], hiddenChannelIds: readonly string[]) {
  const groups = hiddenGroupTitles(playlistId, hiddenGroupKeys);
  const prefix = `${playlistId}\n`;
  const keys = new Set(hiddenChannelIds.filter(key => key.startsWith(prefix)));
  return (channel: Channel) => isRestricted(playlistId, channel, groups, keys);
}
