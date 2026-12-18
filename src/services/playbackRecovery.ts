import type { AdaptiveBufferLevel, Channel } from '../types';
import { channelEngineKey, type PreferenceStore } from './engineFallback';
import { getChannelBaseName, sha256Short } from './utils';

export function playbackVariantKey(sourceId: string, channel: Channel) {
  return channelEngineKey(sourceId, channel.streamId || channel.attributes?.['stream-id'] || channel.streamUrl);
}

type QualityChoice = { mode: 'manual' | 'auto'; variant: string; updatedAt: number };

// Retry the best available version daily after a transient downgrade. Manual
// choices have no expiry. Neither channel names nor URLs leave this calculation.
const QUALITY_TTL_MS = 24 * 60 * 60 * 1000;

export function qualityGroupKey(sourceId: string, channel: Channel, mappings?: Record<string, string>) {
  const name = getChannelBaseName(channel.name, mappings) || channel.name;
  return 'freaky-quality:' + sha256Short(JSON.stringify([sourceId, channel.groupTitle, name]));
}

export function qualityChoice(key: string, store: PreferenceStore = localStorage): QualityChoice | null {
  try {
    const saved = JSON.parse(store.getItem(key) ?? 'null');
    if (!saved || typeof saved.variant !== 'string' || !Number.isFinite(saved.updatedAt)) return null;
    if (saved.mode === 'manual' || (saved.mode === 'auto' &&
        Date.now() - saved.updatedAt < QUALITY_TTL_MS)) return saved;
  } catch { /* Treat corrupt entries as uncached. */ }
  return null;
}

export function rememberQuality(key: string, variant: string | null, mode: QualityChoice['mode'],
  store: PreferenceStore = localStorage) {
  try {
    if (!variant) return store.removeItem(key);
    const saved = qualityChoice(key, store);
    // Replaying the same fallback must not keep pushing back its expiry.
    if (mode === 'auto' && (saved?.mode === 'manual' || saved?.variant === variant)) return;
    store.setItem(key, JSON.stringify({ mode, variant, updatedAt: Date.now() }));
  } catch { /* Playback is independent of preference persistence. */ }
}

export function preferredQualityChannel(sourceId: string, channel: Channel, mappings?: Record<string, string>,
  autoQuality = true, store: PreferenceStore = localStorage): Channel {
  if (channel.archive || !channel.variants || channel.variants.length < 2) return channel;
  const key = qualityGroupKey(sourceId, channel, mappings);
  const preference = qualityChoice(key, store);
  if (!preference || (!autoQuality && preference.mode === 'auto')) return channel;
  const preferred = channel.variants.find(candidate => playbackVariantKey(sourceId, candidate) === preference.variant);
  if (!preferred) {
    rememberQuality(key, null, 'auto', store);
    return channel;
  }
  return preferred.variants ? preferred : { ...preferred, variants: channel.variants };
}

// Variants are immutable, ordered from highest quality down to the backup.
// Moving strictly forward prevents a cycle, including on duplicated URLs.
export function nextQualityChannel(sourceId: string, channel: Channel) {
  const variants = channel.variants;
  if (channel.archive || !variants) return null;
  const current = variants.findIndex(candidate => candidate.id === channel.id);
  if (current < 0) return null;
  const seen = new Set(variants.slice(0, current + 1).map(variant => playbackVariantKey(sourceId, variant)));
  return variants.slice(current + 1).find(candidate => !seen.has(playbackVariantKey(sourceId, candidate))) ?? null;
}

const RETRY_DELAYS_MS = [1000, 3000];
const STALL_TIMEOUT_MS = 12_000;
const STABLE_PLAYBACK_MS = 90_000;
const STALL_RECOVERY_MS = 3000;
const MAX_STALL_EPISODE_MS = 15_000;
const BUFFER_DECAY_MS = 10 * 60_000;
const STALL_HISTORY_MS = 60_000;

export type StallResponse = 'repeat' | 'buffer' | 'escalate' | 'downgrade';

// Level 0 ramps up quickly: two interruptions in half a minute already mean
// the default target is too tight for this source. Higher levels need stronger
// evidence before trading more latency for stability.
export const adaptiveEscalationThreshold = (level: AdaptiveBufferLevel): { windowMs: number; threshold: number } => (
  level === 0 ? { windowMs: 30_000, threshold: 2 } : { windowMs: 45_000, threshold: 3 }
);

// The decoder's own clock can run past the data it has: Chromium 156 keeps
// advancing currentTime of a progressive live stream (readyState stays
// HAVE_FUTURE_DATA and no 'waiting' event fires) after the connection stops
// delivering. Progress is therefore measured against the buffered data, so a
// clock running over an empty buffer still counts as frozen.
export function playbackProgressPosition(buffered: TimeRanges, currentTime: number): number {
  if (!Number.isFinite(currentTime)) return 0;
  let end: number | null = null;
  for (let index = 0; index < buffered.length; index += 1) {
    if (buffered.start(index) > currentTime + 0.05) break;
    end = buffered.end(index);
  }
  return end === null ? 0 : Math.min(currentTime, end);
}

// A startup that never decoded a frame gets no network retries. Once started,
// tolerate two brief disconnects; a flapping provider cannot reset the budget
// just by sending one frame each time. One list of interruptions drives the
// buffer escalation, the quality downgrade and the stability decay.
export function createLiveRecovery() {
  let retries = 0;
  let lastAdvance = 0;
  let lastPosition = 0;
  let stableSince: number | null = null;
  let waitingForPlayback = false;
  let lastBufferReduction = 0;
  let escalatedAt = -Infinity;
  let started = false;
  let stalls: number[] = [];
  return {
    playing(now: number, position: number) {
      started = true;
      waitingForPlayback = false;
      stableSince ??= now;
      lastAdvance = now;
      lastPosition = position;
    },
    stalled(now: number, level: AdaptiveBufferLevel): StallResponse {
      const lastStall = stalls.at(-1);
      const continuation = lastStall !== undefined && now - lastStall < MAX_STALL_EPISODE_MS &&
        stableSince !== null && now - stableSince < STALL_RECOVERY_MS;
      waitingForPlayback = true;
      stableSince = null;
      if (continuation) return 'repeat';
      stalls = stalls.filter(time => now - time < STALL_HISTORY_MS);
      stalls.push(now);
      if (level === 2) return stalls.length >= 3 ? 'downgrade' : 'buffer';
      const { windowMs, threshold } = adaptiveEscalationThreshold(level);
      const evidence = stalls.filter(time => time > escalatedAt && now - time <= windowMs).length;
      if (evidence < threshold) return 'buffer';
      escalatedAt = now;
      return 'escalate';
    },
    relaxBuffer(now: number) {
      if (stableSince === null || now - Math.max(stableSince, lastBufferReduction) < BUFFER_DECAY_MS) return false;
      lastBufferReduction = now;
      escalatedAt = now;
      return true;
    },
    frozen(now: number, position: number, suspended: boolean) {
      if (suspended || Math.abs(position - lastPosition) >= 0.05) {
        lastAdvance = now;
        lastPosition = position;
        if (suspended) stableSince = null;
        else if (!waitingForPlayback) stableSince ??= now;
        if (stableSince !== null && now - stableSince >= STABLE_PLAYBACK_MS) retries = 0;
      }
      return started && now - lastAdvance >= STALL_TIMEOUT_MS;
    },
    reconnectDelay() {
      stableSince = null;
      if (!started || retries >= RETRY_DELAYS_MS.length) return null;
      return RETRY_DELAYS_MS[retries++];
    }
  };
}
