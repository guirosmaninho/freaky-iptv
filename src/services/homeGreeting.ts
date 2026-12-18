import { getLocale, translate } from './i18n';
import type { Channel, EPGProgram, WatchSession } from '../types';
import { getChannelBaseNamePreserveCase } from './utils';

export type GreetingPeriod = 'morning' | 'afternoon' | 'evening' | 'night' | 'late-night';
export type HomeGreetingFamily = 'top-program' | 'program' | 'top-channel' | 'recent' | 'favorite' | 'generic';

export type HomeGreetingAction =
  | { kind: 'play-channel'; label: string; channelId: string }
  | { kind: 'navigate'; label: string; section: 'Live' | 'Guide' };

export interface HomeGreeting {
  id: string;
  period: GreetingPeriod;
  highlight?: string;
  programTitle?: string;
  action: HomeGreetingAction;
}

export interface HomeGreetingSelection {
  id: string;
  period: GreetingPeriod;
  family: HomeGreetingFamily;
}

export interface HomeGreetingContext {
  locale?: string;
  now: Date;
  channels: Channel[];
  recentChannelIds: string[];
  favoriteChannelIds: ReadonlySet<string>;
  watchHistory: WatchSession[];
  qualityMappings?: Record<string, string>;
  getCurrentProgram: (channel: Channel) => EPGProgram | null;
}

export interface GreetingHistoryStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

type GreetingTemplate = {
  id: string;
  family: HomeGreetingFamily;
};

type GreetingSubject = {
  channel: Channel;
  program: EPGProgram | null;
};

const GREETING_HISTORY_KEY = 'freaky-home-greeting-history:v1';
const GREETING_HISTORY_LIMIT = 20;

// Template ids are persisted in greeting history (localStorage) and choose
// the fallback action, so the per-family counts must stay stable. Home only
// renders the subject channel, programme and action, not template copy.
const TEMPLATE_COUNTS: Record<HomeGreetingFamily, number> = {
  'top-program': 15,
  program: 15,
  'top-channel': 10,
  recent: 8,
  favorite: 8,
  generic: 25
};

const templatesByFamily = Object.fromEntries(
  (Object.keys(TEMPLATE_COUNTS) as HomeGreetingFamily[]).map(family => [family, Array.from(
    { length: TEMPLATE_COUNTS[family] },
    (_, index): GreetingTemplate => ({ id: `${family}-${String(index + 1).padStart(2, '0')}`, family })
  )])
) as Record<HomeGreetingFamily, GreetingTemplate[]>;

const allTemplates = Object.values(templatesByFamily).flat();
const templateById = new Map(allTemplates.map(template => [template.id, template]));

export const HOME_GREETING_TEMPLATE_IDS = Object.freeze(allTemplates.map(template => template.id));
export const GENERIC_HOME_GREETING_TEMPLATE_IDS = Object.freeze(templatesByFamily.generic.map(template => template.id));

export const getGreetingPeriod = (date: Date): GreetingPeriod => {
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 17) return 'afternoon';
  if (hour >= 17 && hour < 21) return 'evening';
  if (hour >= 21 || hour < 1) return 'night';
  return 'late-night';
};

const channelIds = (channel: Channel) => [channel.id, ...(channel.variants || []).map(variant => variant.id)];

const channelIndexCache = new WeakMap<Channel[], { length: number; index: Map<string, Channel> }>();

const getChannelIndex = (channels: Channel[]) => {
  const cached = channelIndexCache.get(channels);
  if (cached?.length === channels.length) return cached.index;

  const index = new Map<string, Channel>();
  for (const channel of channels) {
    for (const id of channelIds(channel)) index.set(id, channel);
  }
  channelIndexCache.set(channels, { length: channels.length, index });
  return index;
};

const findChannel = (channels: Channel[], id: string) =>
  getChannelIndex(channels).get(id);

const orderedRecentChannels = (context: HomeGreetingContext) => {
  const result: Channel[] = [];
  const seen = new Set<string>();
  for (const id of context.recentChannelIds) {
    const candidate = findChannel(context.channels, id);
    if (candidate && !seen.has(candidate.id)) {
      seen.add(candidate.id);
      result.push(candidate);
    }
  }
  return result;
};

const favoriteChannels = (context: HomeGreetingContext) =>
  context.channels.filter(channel => channelIds(channel).some(id => context.favoriteChannelIds.has(id)));

const sessionDurationMs = (session: WatchSession) => {
  const explicit = Number(session.playingDurationMs);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  const start = Date.parse(session.playbackStartedAtUtc || session.startTimeUtc);
  const end = Date.parse(session.endTimeUtc);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 0;
  return Math.max(0, end - start);
};

const topChannel = (context: HomeGreetingContext): Channel | null => {
  const totals = new Map<string, number>();
  for (const session of context.watchHistory) {
    const channel = (session.canonicalChannelId && findChannel(context.channels, session.canonicalChannelId)) ||
      findChannel(context.channels, session.channelId);
    if (!channel) continue;
    totals.set(channel.id, (totals.get(channel.id) || 0) + sessionDurationMs(session));
  }

  let winner: Channel | null = null;
  let winnerMs = 0;
  for (const channel of context.channels) {
    const total = totals.get(channel.id) || 0;
    if (total > winnerMs) {
      winner = channel;
      winnerMs = total;
    }
  }
  return winner;
};

const currentSubject = (channel: Channel | null, context: HomeGreetingContext): GreetingSubject | null => {
  if (!channel) return null;
  return { channel, program: context.getCurrentProgram(channel) };
};

const relevantProgramSubject = (context: HomeGreetingContext): GreetingSubject | null => {
  const top = topChannel(context);
  const relevant = [top, ...orderedRecentChannels(context), ...favoriteChannels(context)];
  const seen = new Set<string>();

  for (const channel of relevant) {
    if (!channel || seen.has(channel.id)) continue;
    seen.add(channel.id);
    const program = context.getCurrentProgram(channel);
    if (program) return { channel, program };
  }
  return null;
};

const resolveSubject = (family: HomeGreetingFamily, context: HomeGreetingContext): GreetingSubject | null => {
  if (family === 'top-program') {
    const subject = currentSubject(topChannel(context), context);
    return subject?.program ? subject : relevantProgramSubject(context);
  }
  if (family === 'program') return relevantProgramSubject(context);
  if (family === 'top-channel') return currentSubject(topChannel(context), context);
  if (family === 'recent') return currentSubject(orderedRecentChannels(context)[0] || null, context);
  if (family === 'favorite') return currentSubject(favoriteChannels(context)[0] || null, context);
  return null;
};

const eligibleFamilies = (context: HomeGreetingContext): HomeGreetingFamily[] => {
  const families: HomeGreetingFamily[] = [];
  const top = topChannel(context);
  if (top && context.getCurrentProgram(top)) families.push('top-program');
  if (relevantProgramSubject(context)) families.push('program');
  if (top) families.push('top-channel');
  if (orderedRecentChannels(context).length > 0) families.push('recent');
  if (favoriteChannels(context).length > 0) families.push('favorite');
  families.push('generic');
  return families;
};

const pickIndex = (length: number, random: () => number) => {
  const value = random();
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(length - 1, Math.floor(value * length));
};

export const selectHomeGreetingTemplate = (
  context: HomeGreetingContext,
  recentIds: readonly string[],
  random: () => number = Math.random
): HomeGreetingSelection => {
  const recent = new Set(recentIds);
  const families = eligibleFamilies(context);

  for (const family of families) {
    const available = templatesByFamily[family].filter(template => !recent.has(template.id));
    if (available.length > 0) {
      const selected = available[pickIndex(available.length, random)];
      return { id: selected.id, period: getGreetingPeriod(context.now), family: selected.family };
    }
  }

  const eligible = families.flatMap(family => templatesByFamily[family]);
  const leastRecent = eligible.reduce((oldest, candidate) => {
    const oldestIndex = recentIds.lastIndexOf(oldest.id);
    const candidateIndex = recentIds.lastIndexOf(candidate.id);
    return candidateIndex > oldestIndex ? candidate : oldest;
  });
  return { id: leastRecent.id, period: getGreetingPeriod(context.now), family: leastRecent.family };
};

const displayChannelName = (subject: GreetingSubject, context: HomeGreetingContext) =>
  getChannelBaseNamePreserveCase(subject.channel.name, context.qualityMappings) || subject.channel.name;

const fallbackTemplate = (selection: HomeGreetingSelection) => {
  let hash = 0;
  for (const character of selection.id) hash = ((hash * 31) + character.charCodeAt(0)) >>> 0;
  return templatesByFamily.generic[hash % templatesByFamily.generic.length];
};

export const resolveHomeGreeting = (
  selection: HomeGreetingSelection,
  context: HomeGreetingContext
): HomeGreeting => {
  const selectedTemplate = templateById.get(selection.id) || templatesByFamily.generic[0];
  const subject = resolveSubject(selection.family, context);
  const needsSubject = selection.family !== 'generic';
  const template = needsSubject && !subject ? fallbackTemplate(selection) : selectedTemplate;
  const hasPlayableSubject = Boolean(subject && findChannel(context.channels, subject.channel.id));
  const channelName = subject ? displayChannelName(subject, context) : undefined;

  return {
    id: selection.id,
    period: selection.period,
    highlight: channelName,
    programTitle: subject?.program?.title,
    action: hasPlayableSubject && subject
      ? { kind: 'play-channel', label: translate('Watch {channel}', context.locale || getLocale(), { channel: channelName || subject.channel.name }), channelId: subject.channel.id }
      : template.id.endsWith('02') || template.id.endsWith('11') || template.id.endsWith('17') || template.id.endsWith('22')
        ? { kind: 'navigate', label: translate('Open TV guide', context.locale || getLocale()), section: 'Guide' }
        : { kind: 'navigate', label: translate('Browse live TV', context.locale || getLocale()), section: 'Live' }
  };
};

export const loadGreetingHistory = (storage: GreetingHistoryStorage | null | undefined): string[] => {
  if (!storage) return [];
  try {
    const parsed: unknown = JSON.parse(storage.getItem(GREETING_HISTORY_KEY) || '[]');
    if (!Array.isArray(parsed)) return [];
    const validIds = new Set(HOME_GREETING_TEMPLATE_IDS);
    const seen = new Set<string>();
    const result: string[] = [];
    for (const value of parsed) {
      if (typeof value !== 'string' || !validIds.has(value) || seen.has(value)) continue;
      seen.add(value);
      result.push(value);
      if (result.length === GREETING_HISTORY_LIMIT) break;
    }
    return result;
  } catch {
    return [];
  }
};

export const rememberGreetingId = (
  storage: GreetingHistoryStorage | null | undefined,
  id: string
): void => {
  if (!storage || !templateById.has(id)) return;
  try {
    const history = loadGreetingHistory(storage).filter(existing => existing !== id);
    storage.setItem(GREETING_HISTORY_KEY, JSON.stringify([id, ...history].slice(0, GREETING_HISTORY_LIMIT)));
  } catch {
    // Greeting history is an optional enhancement and must never block the Home screen.
  }
};
