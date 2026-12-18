import type { Channel, EPGProgram, Reminder, WatchSession } from '../types';
import { browserNavigationStorage } from './navigationState';

const STORAGE_KEY = 'freaky-home-sections:v1';
export const sectionTitles = {
  resume: 'Continue watching',
  soon: 'Starting soon',
  favorites: 'Favourites',
  next: 'Up next in favourites',
  frequent: 'Frequently watched',
  live: 'Live now',
  recent: 'Recently viewed'
};
type Section = keyof typeof sectionTitles;
export type HomeLayout = { id: Section; visible: boolean }[];

export function homeLayout(value?: unknown): HomeLayout {
  const available = new Set(Object.keys(sectionTitles) as Section[]);
  const sections: HomeLayout = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item && available.delete(item.id)) sections.push({ id: item.id, visible: item.visible !== false });
    }
  }
  for (const id of available) sections.push({ id, visible: true });
  return sections;
}

export function loadHomeLayout() {
  try {
    return homeLayout(JSON.parse(browserNavigationStorage(true)?.getItem(STORAGE_KEY) || 'null'));
  } catch {
    return homeLayout();
  }
}

export function saveHomeLayout(layout: HomeLayout) {
  try {
    browserNavigationStorage(true)?.setItem(STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // A full preference store should not block in-session customization.
  }
}

export function moveSection(layout: HomeLayout, index: number, offset: -1 | 1) {
  const to = index + offset;
  if (!layout[index] || !layout[to]) return layout;
  const reordered = [...layout];
  [reordered[to], reordered[index]] = [layout[index], layout[to]];
  return reordered;
}

export function frequentlyWatched(channels: Channel[], history: WatchSession[]) {
  const byId = new Map<string, { plays: number; time: number }>();
  for (const session of history) {
    const duration = session.playingDurationMs ?? (Date.parse(session.endTimeUtc) - Date.parse(session.startTimeUtc));
    if (!(duration >= 5000)) continue;
    const total = byId.get(session.channelId) || { plays: 0, time: 0 };
    total.plays++;
    total.time += duration;
    byId.set(session.channelId, total);
  }
  const ranked = [];
  for (const channel of channels) {
    let plays = 0;
    let time = 0;
    for (const variant of channel.variants?.length ? channel.variants : [channel]) {
      const total = byId.get(variant.id);
      if (total) {
        plays += total.plays;
        time += total.time;
      }
    }
    if (plays > 1) ranked.push({ channel, plays, time });
  }
  return ranked.sort((a, b) => b.plays - a.plays || b.time - a.time).slice(0, 6).map(item => item.channel);
}

export type HomeProgramme = { channel: Channel; programme: EPGProgram; start: number; reminder: boolean };

const HOME_SECTION_SIZE = 6;
const STARTING_SOON_MS = 30 * 60000;

/**
 * "Live now" channels: recently viewed first, then the lineup, skipping
 * favourites (the Favorites section already shows them) so the two sections
 * never repeat the same channels in the same order.
 */
export function liveNowChannels(
  channels: readonly Channel[], favorites: readonly Channel[], recent: readonly Channel[],
  hasCurrentProgramme: (channel: Channel) => boolean, limit = HOME_SECTION_SIZE
): Channel[] {
  const seen = new Set(favorites.map(channel => channel.id));
  const result: Channel[] = [];
  for (const candidates of [recent, channels]) {
    for (const channel of candidates) {
      if (result.length >= limit) return result;
      if (seen.has(channel.id)) continue;
      seen.add(channel.id);
      if (hasCurrentProgramme(channel)) result.push(channel);
    }
  }
  return result;
}

/**
 * Programmes for "Up next in favorites" and "Starting soon". Guide reads are
 * the expensive part, so favourites, recently viewed channels and channels
 * with reminders are read first; the rest of the lineup is only read, in
 * lineup order, until "Starting soon" has enough entries.
 */
export function upcomingProgrammes(
  channels: Channel[], favorites: Channel[], reminders: Reminder[], schedules: ReadonlyMap<string, EPGProgram[]>,
  nowMs: number, read: (channel: Channel) => { upcoming: EPGProgram[] }, recent: readonly Channel[] = []
) {
  const later = new Map<string, Reminder[]>();
  for (const reminder of reminders) {
    if (!(Date.parse(reminder.programmeStartUtc) > nowMs)) continue;
    const list = later.get(reminder.channelId) || [];
    list.push(reminder);
    later.set(reminder.channelId, list);
  }
  const soon: HomeProgramme[] = [];
  const next: HomeProgramme[] = [];
  const favoriteIds = new Set(favorites.map(channel => channel.id));
  const priorityIds = new Set([...favoriteIds, ...recent.map(channel => channel.id)]);
  const order = (a: HomeProgramme, b: HomeProgramme) => a.start - b.start;
  const variantsOf = (channel: Channel) => channel.variants?.length ? channel.variants : [channel];
  let plainSoon = 0;
  const visit = (channel: Channel) => {
    const first = read(channel).upcoming[0];
    const start = first && Date.parse(first.startUtc);
    let scheduled: HomeProgramme | undefined;
    for (const variant of variantsOf(channel)) {
      const entries = later.get(variant.id);
      if (!entries) continue;
      for (const reminder of entries) {
        const programme = schedules.get(variant.id)?.find(entry => entry.startUtc === reminder.programmeStartUtc);
        if (!programme) continue;
        const item = { channel: variant, programme, start: Date.parse(programme.startUtc), reminder: true };
        soon.push(item);
        if (programme.startUtc === first?.startUtc) scheduled = item;
      }
    }
    if (!first || !(start > nowMs)) return;
    const item = scheduled ?? { channel, programme: first, start, reminder: false };
    if (favoriteIds.has(channel.id)) next.push(item);
    else if (!scheduled && start <= nowMs + STARTING_SOON_MS) {
      soon.push(item);
      plainSoon++;
    }
  };
  const deferred: Channel[] = [];
  for (const channel of channels) {
    if (priorityIds.has(channel.id) || variantsOf(channel).some(variant => later.has(variant.id))) visit(channel);
    else deferred.push(channel);
  }
  for (const channel of deferred) {
    if (plainSoon >= HOME_SECTION_SIZE) break;
    visit(channel);
  }
  return {
    next: next.sort(order).slice(0, HOME_SECTION_SIZE),
    soon: soon.sort((a, b) => Number(b.reminder) - Number(a.reminder) || order(a, b)).slice(0, HOME_SECTION_SIZE)
  };
}
