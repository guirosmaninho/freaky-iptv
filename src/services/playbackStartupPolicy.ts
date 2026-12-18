import type { AdaptiveBufferLevel } from '../types';
import {
  LIVE_REWIND_DISABLED_HLS_BACK_BUFFER_SECONDS,
  LIVE_REWIND_DISABLED_MPEGTS_MAX_BACKWARD_SECONDS,
  LIVE_REWIND_DISABLED_MPEGTS_MIN_BACKWARD_SECONDS,
  LIVE_REWIND_WINDOW_SECONDS
} from './liveTimeshift';
import { sha256Short } from './utils';

// Engine names of the legacy per-URL cache. engineFallback.ts reads it once to
// migrate a remembered transcode to the per-channel preference.
export type PlaybackEngine = 'native' | 'hls' | 'mpegts' | 'proxy-copy' | 'proxy-hardware';

const REMEMBERED_PLAYBACK_ENGINES_STORAGE_KEY = 'freaky-playback-engine-cache-v1';
const MAX_REMEMBERED_PLAYBACK_ENGINES = 128;

export interface PlaybackEnginePreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface MpegTsBufferProfile {
  stashInitialSize: number;
  liveSyncTargetLatency: number;
  liveSyncMaxLatency: number;
  liveSyncPlaybackRate: number;
  liveBufferLatencyMaxLatency: number;
  liveBufferLatencyMinRemain: number;
}

export const MPEGTS_BUFFER_PROFILES: Record<AdaptiveBufferLevel, MpegTsBufferProfile> = {
  // stashInitialSize: internal read-ahead buffer for mpegts.js.
  // FHD streams run at 6-8 Mbps, so 384 KB ~= 0.4 s is too small to decode
  // H.264 High Profile without artefacts. 1 MB ~= 1.3 s gives a stable margin.
  // liveSync holds the live target with a gentle playback-rate catch-up;
  // latency chasing stays armed only as a catastrophic backstop so recovering
  // from a stall never hard-seeks forward into the next stall.
  0: {
    stashInitialSize: 1024 * 1024,
    liveSyncTargetLatency: 5,
    liveSyncMaxLatency: 6.5,
    liveSyncPlaybackRate: 1.1,
    liveBufferLatencyMaxLatency: 16,
    liveBufferLatencyMinRemain: 5
  },
  1: {
    stashInitialSize: 2 * 1024 * 1024,
    liveSyncTargetLatency: 8,
    liveSyncMaxLatency: 10,
    liveSyncPlaybackRate: 1.1,
    liveBufferLatencyMaxLatency: 22,
    liveBufferLatencyMinRemain: 7
  },
  2: {
    stashInitialSize: 4 * 1024 * 1024,
    liveSyncTargetLatency: 12,
    liveSyncMaxLatency: 14.5,
    liveSyncPlaybackRate: 1.1,
    liveBufferLatencyMaxLatency: 30,
    liveBufferLatencyMinRemain: 10
  }
};

export interface HlsBufferProfile {
  liveSyncDuration: number;
  liveMaxLatencyDuration: number;
  maxBufferLength: number;
  maxMaxBufferLength: number;
}

export const HLS_BUFFER_PROFILES: Record<AdaptiveBufferLevel, HlsBufferProfile> = {
  0: { liveSyncDuration: 6, liveMaxLatencyDuration: 30, maxBufferLength: 30, maxMaxBufferLength: 45 },
  1: { liveSyncDuration: 10, liveMaxLatencyDuration: 40, maxBufferLength: 45, maxMaxBufferLength: 60 },
  2: { liveSyncDuration: 14, liveMaxLatencyDuration: 55, maxBufferLength: 60, maxMaxBufferLength: 75 }
};

// hls.js never applies playback-rate catch-up when this is exactly 1; anything
// above 1 lets it drift back to the live target at a gentle 1.1x instead of
// hard-seeking at liveMaxLatencyDuration.
export const HLS_LIVE_CATCH_UP_PLAYBACK_RATE = 1.1;

// After a stall the stream is at its most fragile: briefly accept a little
// more latency, then let rate catch-up hand it back smoothly.
export const POST_STALL_TARGET_BOOST_SECONDS = 2.5;
export const POST_STALL_BOOST_MS = 45_000;

export const buildMpegTsBufferConfig = (level: AdaptiveBufferLevel, liveTimeshiftEnabled = true) => {
  const profile = MPEGTS_BUFFER_PROFILES[level];
  return {
    enableStashBuffer: true,
    stashInitialSize: profile.stashInitialSize,
    liveSync: true,
    liveSyncTargetLatency: profile.liveSyncTargetLatency,
    liveSyncMaxLatency: profile.liveSyncMaxLatency,
    liveSyncPlaybackRate: profile.liveSyncPlaybackRate,
    liveBufferLatencyChasing: true,
    liveBufferLatencyMaxLatency: profile.liveBufferLatencyMaxLatency,
    liveBufferLatencyMinRemain: profile.liveBufferLatencyMinRemain,
    autoCleanupSourceBuffer: true,
    autoCleanupMaxBackwardDuration: liveTimeshiftEnabled
      ? LIVE_REWIND_WINDOW_SECONDS
      : LIVE_REWIND_DISABLED_MPEGTS_MAX_BACKWARD_SECONDS,
    autoCleanupMinBackwardDuration: liveTimeshiftEnabled
      ? LIVE_REWIND_WINDOW_SECONDS - 30
      : LIVE_REWIND_DISABLED_MPEGTS_MIN_BACKWARD_SECONDS
  };
};

export const buildHlsBufferConfig = (
  level: AdaptiveBufferLevel,
  delayedPlayback = false,
  liveTimeshiftEnabled = true
) => {
  const profile = HLS_BUFFER_PROFILES[level];
  const holdDelay = liveTimeshiftEnabled && delayedPlayback;
  return {
    liveSyncDuration: profile.liveSyncDuration,
    liveMaxLatencyDuration: holdDelay ? Infinity : profile.liveMaxLatencyDuration,
    maxLiveSyncPlaybackRate: holdDelay ? 1 : HLS_LIVE_CATCH_UP_PLAYBACK_RATE,
    lowLatencyMode: true,
    maxBufferLength: profile.maxBufferLength,
    maxMaxBufferLength: profile.maxMaxBufferLength,
    backBufferLength: liveTimeshiftEnabled
      ? LIVE_REWIND_WINDOW_SECONDS
      : LIVE_REWIND_DISABLED_HLS_BACK_BUFFER_SECONDS
  };
};

// Start near the top of the HLS ladder: sport needs a sharp picture from the
// first second, and IPTV relays are usually far faster than the stream itself.
export const HLS_QUALITY_CONFIG = {
  testBandwidth: false,
  abrEwmaDefaultEstimate: 8_000_000,
  abrBandWidthUpFactor: 0.85
} as const;

export interface HlsRuntimeBufferConfig {
  config: {
    liveSyncDuration?: number;
    liveMaxLatencyDuration?: number;
    maxBufferLength?: number;
    maxMaxBufferLength?: number;
    maxLiveSyncPlaybackRate?: number;
    backBufferLength?: number;
  };
}

// hls.js controllers re-read hls.config on every tick, so mutating it applies
// a new latency target to a running stream.
export const applyHlsRuntimeProfile = (
  hls: HlsRuntimeBufferConfig | null,
  level: AdaptiveBufferLevel,
  targetBoostSeconds = 0,
  delayedPlayback = false,
  liveTimeshiftEnabled = true
) => {
  if (!hls?.config) return;
  const profile = HLS_BUFFER_PROFILES[level];
  const holdDelay = liveTimeshiftEnabled && delayedPlayback;
  hls.config.liveSyncDuration = profile.liveSyncDuration + targetBoostSeconds;
  hls.config.liveMaxLatencyDuration = holdDelay ? Infinity : profile.liveMaxLatencyDuration;
  hls.config.maxBufferLength = profile.maxBufferLength;
  hls.config.maxMaxBufferLength = profile.maxMaxBufferLength;
  hls.config.maxLiveSyncPlaybackRate = holdDelay ? 1 : HLS_LIVE_CATCH_UP_PLAYBACK_RATE;
  hls.config.backBufferLength = liveTimeshiftEnabled
    ? LIVE_REWIND_WINDOW_SECONDS
    : LIVE_REWIND_DISABLED_HLS_BACK_BUFFER_SECONDS;
};

interface MpegTsRuntimeConfig {
  liveSync?: boolean;
  liveBufferLatencyChasing?: boolean;
  liveSyncTargetLatency?: number;
  liveSyncMaxLatency?: number;
  liveBufferLatencyMaxLatency?: number;
  liveBufferLatencyMinRemain?: number;
  autoCleanupMaxBackwardDuration?: number;
  autoCleanupMinBackwardDuration?: number;
}

// mpegts.js copies the config passed to createPlayer, but its latency
// controllers re-read the player's internal config object continuously. That
// object is not part of the public API, so reach in defensively: if internals
// ever change, this returns false and the per-URL level memory still applies
// the profile on the next tuning.
export const applyMpegTsRuntimeProfile = (
  player: unknown,
  level: AdaptiveBufferLevel,
  targetBoostSeconds = 0,
  delayedPlayback = false,
  liveTimeshiftEnabled = true
): boolean => {
  try {
    const config = (player as { _player_engine?: { _config?: MpegTsRuntimeConfig } } | null)?._player_engine?._config;
    if (!config || typeof config.liveSyncTargetLatency !== 'number') return false;
    const profile = MPEGTS_BUFFER_PROFILES[level];
    const holdDelay = liveTimeshiftEnabled && delayedPlayback;
    config.liveSync = !holdDelay;
    config.liveBufferLatencyChasing = !holdDelay;
    config.liveSyncTargetLatency = profile.liveSyncTargetLatency + targetBoostSeconds;
    config.liveSyncMaxLatency = profile.liveSyncMaxLatency + targetBoostSeconds;
    config.liveBufferLatencyMaxLatency = profile.liveBufferLatencyMaxLatency;
    config.liveBufferLatencyMinRemain = profile.liveBufferLatencyMinRemain;
    config.autoCleanupMaxBackwardDuration = liveTimeshiftEnabled
      ? LIVE_REWIND_WINDOW_SECONDS
      : LIVE_REWIND_DISABLED_MPEGTS_MAX_BACKWARD_SECONDS;
    config.autoCleanupMinBackwardDuration = liveTimeshiftEnabled
      ? LIVE_REWIND_WINDOW_SECONDS - 30
      : LIVE_REWIND_DISABLED_MPEGTS_MIN_BACKWARD_SECONDS;
    return true;
  } catch {
    return false;
  }
};

interface StoredPlaybackEngine {
  urlHash: string;
  engine: PlaybackEngine;
  rememberedAt: number;
}

const isPlaybackEngine = (value: unknown): value is PlaybackEngine => (
  value === 'native' ||
  value === 'hls' ||
  value === 'mpegts' ||
  value === 'proxy-copy' ||
  value === 'proxy-hardware'
);

const resolvePlaybackEngineStorage = (
  storage?: PlaybackEnginePreferenceStorage | null
): PlaybackEnginePreferenceStorage | null => {
  if (storage !== undefined) return storage;
  if (typeof globalThis === 'undefined' || !('localStorage' in globalThis)) return null;
  return globalThis.localStorage as PlaybackEnginePreferenceStorage;
};

const playbackEngineUrlHash = (url: string) => sha256Short(String(url));

const readStoredPlaybackEngines = (storage?: PlaybackEnginePreferenceStorage | null): StoredPlaybackEngine[] => {
  const resolvedStorage = resolvePlaybackEngineStorage(storage);
  if (!resolvedStorage) return [];
  try {
    const raw = resolvedStorage.getItem(REMEMBERED_PLAYBACK_ENGINES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry): entry is StoredPlaybackEngine => (
        entry &&
        typeof entry === 'object' &&
        typeof entry.urlHash === 'string' &&
        /^[a-f0-9]{16}$/.test(entry.urlHash) &&
        isPlaybackEngine(entry.engine) &&
        Number.isFinite(entry.rememberedAt)
      ))
      .slice(-MAX_REMEMBERED_PLAYBACK_ENGINES);
  } catch {
    return [];
  }
};

export const getRememberedPlaybackEngine = (
  url: string,
  storage?: PlaybackEnginePreferenceStorage | null
) => {
  const urlHash = playbackEngineUrlHash(url);
  return readStoredPlaybackEngines(storage).find(entry => entry.urlHash === urlHash)?.engine ?? null;
};

export const forgetRememberedPlaybackEngine = (
  url: string,
  storage?: PlaybackEnginePreferenceStorage | null
) => {
  const urlHash = playbackEngineUrlHash(url);
  const stored = readStoredPlaybackEngines(storage);
  const filtered = stored.filter(entry => entry.urlHash !== urlHash);
  if (filtered.length !== stored.length) {
    try {
      resolvePlaybackEngineStorage(storage)?.setItem(REMEMBERED_PLAYBACK_ENGINES_STORAGE_KEY, JSON.stringify(filtered));
    } catch {
      // The legacy cache is an optimisation; playback must not fail if storage is unavailable.
    }
  }
  return filtered.length !== stored.length;
};

interface StoredAdaptiveLevel {
  urlHash: string;
  level: AdaptiveBufferLevel;
  rememberedAt: number;
}

const REMEMBERED_ADAPTIVE_LEVELS_STORAGE_KEY = 'freaky-adaptive-buffer-level-cache-v1';
const MAX_REMEMBERED_ADAPTIVE_LEVELS = 128;
const ADAPTIVE_LEVEL_TTL_MS = 24 * 60 * 60 * 1000;
const rememberedAdaptiveLevelsByUrlHash = new Map<string, StoredAdaptiveLevel>();

const isRecentAdaptiveLevel = (entry: StoredAdaptiveLevel) => {
  const age = Date.now() - entry.rememberedAt;
  return age >= 0 && age < ADAPTIVE_LEVEL_TTL_MS;
};

const isAdaptiveBufferLevel = (value: unknown): value is AdaptiveBufferLevel => value === 0 || value === 1 || value === 2;

const readStoredAdaptiveLevels = (storage?: PlaybackEnginePreferenceStorage | null): StoredAdaptiveLevel[] => {
  const resolvedStorage = resolvePlaybackEngineStorage(storage);
  if (!resolvedStorage) return [];
  try {
    const raw = resolvedStorage.getItem(REMEMBERED_ADAPTIVE_LEVELS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry): entry is StoredAdaptiveLevel => (
        entry &&
        typeof entry === 'object' &&
        typeof entry.urlHash === 'string' &&
        /^[a-f0-9]{16}$/.test(entry.urlHash) &&
        isAdaptiveBufferLevel(entry.level) &&
        Number.isFinite(entry.rememberedAt) && isRecentAdaptiveLevel(entry)
      ))
      .slice(-MAX_REMEMBERED_ADAPTIVE_LEVELS);
  } catch {
    return [];
  }
};

const writeStoredAdaptiveLevels = (
  entries: StoredAdaptiveLevel[],
  storage?: PlaybackEnginePreferenceStorage | null
) => {
  const resolvedStorage = resolvePlaybackEngineStorage(storage);
  if (!resolvedStorage) return;
  try {
    if (entries.length === 0) {
      resolvedStorage.removeItem(REMEMBERED_ADAPTIVE_LEVELS_STORAGE_KEY);
      return;
    }
    resolvedStorage.setItem(
      REMEMBERED_ADAPTIVE_LEVELS_STORAGE_KEY,
      JSON.stringify(entries.slice(-MAX_REMEMBERED_ADAPTIVE_LEVELS))
    );
  } catch {
    // Remembering a buffer level is an optimisation; playback must not fail if storage is unavailable.
  }
};

export const rememberAdaptiveBufferLevel = (
  url: string,
  level: AdaptiveBufferLevel,
  storage?: PlaybackEnginePreferenceStorage | null
) => {
  const urlHash = playbackEngineUrlHash(url);
  if (level === 0) {
    // Level 0 is the default; store nothing so the cache stays small.
    rememberedAdaptiveLevelsByUrlHash.delete(urlHash);
    const stored = readStoredAdaptiveLevels(storage);
    const filtered = stored.filter(entry => entry.urlHash !== urlHash);
    if (filtered.length !== stored.length) writeStoredAdaptiveLevels(filtered, storage);
    return;
  }
  const remembered = { urlHash, level, rememberedAt: Date.now() };
  rememberedAdaptiveLevelsByUrlHash.set(urlHash, remembered);
  const stored = readStoredAdaptiveLevels(storage)
    .filter(entry => entry.urlHash !== urlHash);
  stored.push(remembered);
  writeStoredAdaptiveLevels(stored, storage);
};

export const getRememberedAdaptiveBufferLevel = (
  url: string,
  storage?: PlaybackEnginePreferenceStorage | null
): AdaptiveBufferLevel => {
  const urlHash = playbackEngineUrlHash(url);
  const cached = rememberedAdaptiveLevelsByUrlHash.get(urlHash);
  if (cached && isRecentAdaptiveLevel(cached)) return cached.level;
  if (cached) rememberedAdaptiveLevelsByUrlHash.delete(urlHash);
  const stored = readStoredAdaptiveLevels(storage).find(entry => entry.urlHash === urlHash);
  if (stored) rememberedAdaptiveLevelsByUrlHash.set(urlHash, stored);
  return stored?.level ?? 0;
};

export const forgetRememberedAdaptiveBufferLevel = (
  url: string,
  storage?: PlaybackEnginePreferenceStorage | null
) => {
  const urlHash = playbackEngineUrlHash(url);
  const deleted = rememberedAdaptiveLevelsByUrlHash.delete(urlHash);
  const stored = readStoredAdaptiveLevels(storage);
  const filtered = stored.filter(entry => entry.urlHash !== urlHash);
  if (filtered.length !== stored.length) writeStoredAdaptiveLevels(filtered, storage);
  return deleted || filtered.length !== stored.length;
};

export const clearRememberedAdaptiveBufferLevels = (storage?: PlaybackEnginePreferenceStorage | null) => {
  rememberedAdaptiveLevelsByUrlHash.clear();
  const resolvedStorage = resolvePlaybackEngineStorage(storage);
  if (resolvedStorage) resolvedStorage.removeItem(REMEMBERED_ADAPTIVE_LEVELS_STORAGE_KEY);
};

// Seconds of media the player gathers before starting, and before resuming
// after an interruption, at each adaptive buffer level.
export const STARTUP_RESERVE_SECONDS: Record<AdaptiveBufferLevel, number> = { 0: 2, 1: 3, 2: 4 };
export const REBUFFER_TARGET_SECONDS: Record<AdaptiveBufferLevel, number> = { 0: 4, 1: 5, 2: 7 };

export const reservePercent = (seconds: number, target: number) =>
  seconds >= target ? 100 : Math.min(99, Math.round(seconds / target * 100));
