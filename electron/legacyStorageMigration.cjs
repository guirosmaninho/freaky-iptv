const path = require('node:path');
const { readLocalStorageOrigin } = require('./chromiumLocalStorage.cjs');

const LEGACY_ORIGIN = 'file://';

/*
 * Versions up to 1.3.x loaded the renderer from file://, so its localStorage
 * belongs to the file:// origin. The renderer now runs at app://freaky and
 * cannot see those values. This copies the renderer's own keys once.
 *
 * The keys come from src/: every localStorage key the renderer reads. Session
 * storage (navigation state, import notices) and debug flags are not copied.
 */
const LEGACY_STORAGE_KEYS = Object.freeze([
  'freaky-global-engine',                       // services/engineFallback.ts
  'freaky-home-greeting-history:v1',            // services/homeGreeting.ts
  'freaky-home-sections:v1',                    // services/homeSections.ts
  'freaky-short-failures-v1',                   // services/playbackQuality.ts
  'freaky-playback-engine-cache-v1',            // services/playbackStartupPolicy.ts
  'freaky-adaptive-buffer-level-cache-v1',      // services/playbackStartupPolicy.ts
  'freaky-resume:v1',                           // services/resume.ts
  'freaky-channel-density:v1:live',             // services/navigationState.ts
  'freaky-channel-density:v1:favorites',
  'freaky-channel-density:v1:guide'
]);
// Per-channel entries with opaque (hashed or source-scoped) suffixes.
const LEGACY_STORAGE_PREFIXES = Object.freeze([
  'freaky-engine-v2:',                          // services/engineFallback.ts
  'freaky-quality:'                             // services/playbackRecovery.ts
]);

const MAX_ENTRIES = 5000;
const MAX_KEY_LENGTH = 2048;
const MAX_VALUE_LENGTH = 1024 * 1024;
const MAX_TOTAL_LENGTH = 5 * 1024 * 1024;
const MAX_ATTEMPTS = 3;

function isMigratableKey(key) {
  return typeof key === 'string' && key.length <= MAX_KEY_LENGTH &&
    (LEGACY_STORAGE_KEYS.includes(key) || LEGACY_STORAGE_PREFIXES.some(prefix => key.startsWith(prefix) && key.length > prefix.length));
}

/** Keeps allowlisted string pairs within size limits. */
function filterLegacyEntries(entries) {
  if (!Array.isArray(entries)) return [];
  const result = [];
  const seen = new Set();
  let total = 0;
  for (const entry of entries) {
    if (result.length >= MAX_ENTRIES) break;
    if (!Array.isArray(entry) || entry.length !== 2) continue;
    const [key, value] = entry;
    if (!isMigratableKey(key) || seen.has(key) || typeof value !== 'string' || value.length > MAX_VALUE_LENGTH) continue;
    if (total + key.length + value.length > MAX_TOTAL_LENGTH) continue;
    seen.add(key);
    total += key.length + value.length;
    result.push([key, value]);
  }
  return result;
}

/**
 * Reads the file:// origin's values straight from Chromium's Local Storage
 * leveldb. A page at file:// cannot do it: the packaged app disables the
 * grantFileProtocolExtraPrivileges fuse, which denies file:// pages storage.
 */
function readLegacyLocalStorage({ userDataDirectory }) {
  return readLocalStorageOrigin(path.join(userDataDirectory, 'Local Storage', 'leveldb'), LEGACY_ORIGIN);
}

/**
 * Once per profile: read the legacy values before the main window loads, hand
 * them to the preload (which writes only keys missing at app://freaky before
 * any page script runs), then record completion in host-owned settings.
 */
function createLegacyStorageMigration({ readState, writeState, readLegacyEntries, canRecordState = () => true, logger = console }) {
  let pending = null;

  async function prepare() {
    const state = readState() || {};
    if (state.done === true) return;
    const attempts = Number.isSafeInteger(state.attempts) && state.attempts > 0 ? state.attempts : 0;
    let entries;
    try {
      entries = filterLegacyEntries(await readLegacyEntries());
    } catch {
      logger.warn('Could not read renderer preferences from the previous version.');
      // Retry on the next launches, but not forever.
      if (canRecordState()) await writeState(attempts + 1 >= MAX_ATTEMPTS ? { done: true } : { attempts: attempts + 1 });
      return;
    }
    if (entries.length === 0) {
      // A fresh profile has nothing to copy; do not create settings just for this.
      if (canRecordState()) await writeState({ done: true });
      return;
    }
    pending = entries;
  }

  /** Entries for the preload, or null when nothing is pending. */
  function takeEntries() {
    return pending;
  }

  /** The preload wrote the entries. */
  async function complete() {
    if (!pending) return;
    pending = null;
    await writeState({ done: true });
  }

  return { complete, prepare, takeEntries };
}

module.exports = {
  LEGACY_ORIGIN,
  LEGACY_STORAGE_KEYS,
  LEGACY_STORAGE_PREFIXES,
  createLegacyStorageMigration,
  filterLegacyEntries,
  isMigratableKey,
  readLegacyLocalStorage
};
