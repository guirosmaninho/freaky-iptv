import type { Channel } from '../types';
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

// A startup that never decoded a frame gets no network retries. Once started,
// tolerate two brief disconnects; a flapping provider cannot reset the budget
// just by sending one frame each time.
export function createLiveRecovery() {
  let retries = 0;
  let lastAdvance = 0;
  let lastPosition = 0;
  let stableSince: number | null = null;
  let started = false;
  let stalls: number[] = [];
  return {
    playing(now: number, position: number) {
      started = true;
      stableSince ??= now;
      lastAdvance = now;
      lastPosition = position;
    },
    stalled(now: number) {
      stableSince = null;
      stalls = stalls.filter(time => now - time < 60_000);
      stalls.push(now);
      return stalls.length >= 3;
    },
    frozen(now: number, position: number, suspended: boolean) {
      if (suspended || Math.abs(position - lastPosition) >= 0.05) {
        lastAdvance = now;
        lastPosition = position;
        if (suspended) stableSince = null;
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
