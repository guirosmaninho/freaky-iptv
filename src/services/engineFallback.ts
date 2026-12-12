import { sha256Short } from './utils';
import { forgetRememberedPlaybackEngine, getRememberedPlaybackEngine } from './playbackStartupPolicy';

export const ENGINES = ['direct', 'ffmpeg', 'libvlc'] as const;
export type Engine = typeof ENGINES[number];
export type EngineMode = Engine | 'auto';
export const FRAME_TIMEOUT_MS = 8000;

export function frameTimedOut(elapsedMs: number, hasFrame: boolean) {
  return !hasFrame && elapsedMs >= FRAME_TIMEOUT_MS;
}
const GLOBAL_KEY = 'freaky-global-engine';
const preferenceKey = (key: string) => 'freaky-engine-v2:' + key;

type Preference = {
  engine: Engine;
  ffmpegMode?: 'copy' | 'hardware';
  videoCodec?: string;
  audioCodec?: string;
  mode: 'auto' | 'manual';
  updatedAt: number;
  consecutiveFailures: number;
};
export type PreferenceStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const temporaryParameter = /^(?:auth(?:orization)?|auth[_-]?token|access[_-]?token|token|key|api[_-]?key|user(?:name)?|pass(?:word)?|sig(?:nature)?|expires?|exp|timestamp|ts|session(?:id)?|jwt|hdnea?|policy|key-pair-id|x-(?:amz|goog)-.+)$/i;

export function channelEngineKey(sourceId: string, stream: string, legacy = false) {
  let identity = stream.trim();
  try {
    const url = new URL(identity);
    url.hash = '';
    if (!legacy) {
      url.username = '';
      url.password = '';
      url.pathname = url.pathname.replace(/\/live\/[^/]+\/[^/]+\/([^/]+)$/i, '/live/$1');
      for (const name of [...url.searchParams.keys()]) {
        if (temporaryParameter.test(name)) url.searchParams.delete(name);
      }
      url.searchParams.sort();
    }
    identity = url.href;
  } catch {
    // Providers can supply a stable stream identifier instead of a URL.
  }
  return sha256Short(JSON.stringify([sourceId.trim(), identity]));
}

export function globalEngineMode(): EngineMode {
  try {
    const value = localStorage.getItem(GLOBAL_KEY) as Engine;
    if (ENGINES.includes(value)) return value;
  } catch { /* Storage may be disabled. */ }
  return 'auto';
}

export function saveGlobalEngine(mode: EngineMode) {
  try { localStorage.setItem(GLOBAL_KEY, mode); } catch { /* Keep the in-session setting. */ }
}

export function enginePreference(key: string, store: PreferenceStore = localStorage): Preference | null {
  try {
    const entry = JSON.parse(store.getItem(preferenceKey(key)) ?? 'null');
    if (entry && ENGINES.includes(entry.engine) && ['manual', 'auto'].includes(entry.mode) &&
      Number.isFinite(entry.updatedAt) && [0, 1].includes(entry.consecutiveFailures)) return entry;
  } catch { /* Invalid cache entries are ignored. */ }
  return null;
}

function persist(key: string, entry: Preference | null, store: PreferenceStore) {
  try {
    if (entry) store.setItem(preferenceKey(key), JSON.stringify(entry));
    else store.removeItem(preferenceKey(key));
  } catch { /* A storage error must not interrupt playback. */ }
}

export function pinEngine(key: string, mode: EngineMode, store: PreferenceStore = localStorage) {
  persist(key, mode === 'auto' ? null : {
    ...(mode === 'ffmpeg' && enginePreference(key, store)?.ffmpegMode === 'hardware' ? { ffmpegMode: 'hardware' } : {}),
    engine: mode, mode: 'manual', consecutiveFailures: 0, updatedAt: Date.now()
  }, store);
}

export function migrateEnginePreference(key: string, oldKey: string, store: PreferenceStore = localStorage) {
  if (oldKey === key || enginePreference(key, store)) return;
  const entry = enginePreference(oldKey, store);
  if (!entry) return;
  persist(key, entry, store);
  if (enginePreference(key, store)) persist(oldKey, null, store);
}

// Only retain standard codec identifiers, never arbitrary manifest metadata.
function codecName(codec?: string) {
  return /^(?:avc[13]|he[v1]1|hvc1|h26[45]|vp0?[89]|av01|mp4a|aac|ac-?3|ec-?3|eac3|opus|mp3)(?:\.[\da-f]+)*$/i.test(codec ?? '')
    ? codec?.slice(0, 40) : undefined;
}

export function createEngineAttempt(
  key: string, available: readonly Engine[], globalMode: EngineMode, store: PreferenceStore = localStorage, legacyUrl?: string,
  smartEngine = true
) {
  let preference = enginePreference(key, store);
  if (!smartEngine && preference?.mode === 'auto') preference = null;
  // The old URL-hash cache distinguished a successful transcode from a remux.
  // Consume the hint once so two failures can still invalidate it.
  if (smartEngine && !preference && legacyUrl && available.includes('ffmpeg') && globalMode === 'auto' &&
      getRememberedPlaybackEngine(legacyUrl, store) === 'proxy-hardware') {
    preference = { engine: 'ffmpeg', ffmpegMode: 'hardware', mode: 'auto', updatedAt: Date.now(), consecutiveFailures: 0 };
    persist(key, preference, store);
    forgetRememberedPlaybackEngine(legacyUrl, store);
  }
  let ffmpegMode: 'copy' | 'hardware' = preference?.ffmpegMode === 'hardware' ? 'hardware' : 'copy';
  const pin = preference?.mode === 'manual' ? preference.engine : globalMode;
  const order = ENGINES.filter(engine => available.includes(engine) && (pin === 'auto' || engine === pin));
  if (preference && order.includes(preference.engine)) {
    order.splice(order.indexOf(preference.engine), 1);
    order.unshift(preference.engine);
  }
  let current = order.shift() ?? null;
  function fail(reason?: 'video') {
    if (current === 'direct' && reason === 'video') ffmpegMode = 'hardware';
    const saved = enginePreference(key, store);
    if (smartEngine && pin === 'auto' && saved?.mode === 'auto' && saved.engine === current) {
      persist(key, saved.consecutiveFailures === 1 ? null :
        { ...saved, consecutiveFailures: 1, updatedAt: Date.now() }, store);
    }
    current = order.shift() ?? null;
    return current;
  }
  function success(codecs?: { videoCodec: string; audioCodec: string }) {
    if (!smartEngine || !current || pin !== 'auto') return;
    const saved = enginePreference(key, store);
    if (saved?.mode === 'manual' || (saved && saved.engine !== current && saved.consecutiveFailures === 1)) return;
    persist(key, {
      engine: current, mode: 'auto', updatedAt: Date.now(), consecutiveFailures: 0,
      videoCodec: codecName(codecs?.videoCodec),
      audioCodec: codecName(codecs?.audioCodec),
      ...(current === 'ffmpeg' ? { ffmpegMode } : {})
    }, store);
  }
  return { get engine() { return current; }, get ffmpegMode() { return ffmpegMode; }, fail, success };
}
