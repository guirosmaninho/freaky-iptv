const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { applyLegacyPlaylistEdit, decodePlaylistSettings, encodePlaylistSettings, isSourceUrl, validatePlaylistSettings } = require('./playlistProfiles.cjs');
const { DISCORD_CLIENT_ID, LIMITS, isReviewId } = require('./hostConstants.cjs');
const { pinState } = require('./parentalLock.cjs');

const SETTINGS_PAYLOAD_BYTES = 4 * 1024 * 1024;
const APPEARANCES = ['system', 'light', 'dark'];
const LANGUAGES = ['system', 'pt-PT', 'en'];
const CONSENTS = ['undecided', 'accepted', 'declined'];
const VIDEO_FITS = ['contain', 'cover', 'fill'];
const BOOLEAN_KEYS = ['autoQuality', 'smartEngine', 'autoReconnect', 'normalizeVolume', 'liveTimeshiftEnabled', 'autoplayLastChannel',
  'discordRpcEnabled', 'discordShowChannel', 'discordShowProgram', 'discordShowArtwork', 'telemetryEnabled', 'crashReportsEnabled',
  'reduceVisualEffects'];
// Keys a renderer may change through patch-settings.
const PATCHABLE_KEYS = new Set([
  'volume', 'appearance', 'language', 'liveTimeshiftEnabled', 'discordRpcEnabled',
  'discordShowChannel', 'discordShowProgram', 'discordShowArtwork',
  'telemetryConsent', 'telemetryEnabled', 'crashReportsEnabled',
  'reduceVisualEffects', 'videoFit', 'hiddenGroupKeys', 'hiddenChannelIds', 'groupOrder'
]);
// Derived or host-owned values that renderer payloads cannot set.
const READ_ONLY_KEYS = ['parentalLockEnabled', 'parentalLockDamaged', 'settingsRevision'];
// Stands in for a PIN record in a settings file that cannot be parsed, so the
// parental lock stays on rather than looking unset.
const UNREADABLE_PIN = Object.freeze({ unreadable: true });
const MAX_APPROVED_RECORDING_DIRECTORIES = 16;

function assertPlainObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${label} must be an object.`);
}

function assertBoundedString(value, label, maxLength, optional = false) {
  if (optional && (value === undefined || value === null || value === '')) return;
  if (typeof value !== 'string' || value.length > maxLength) {
    throw new TypeError(`${label} must be a string no longer than ${maxLength} characters.`);
  }
}

function assertStringArray(value, label, maxItems, maxLength = 1024) {
  if (!Array.isArray(value) || value.length > maxItems) throw new TypeError(`${label} must be an array with at most ${maxItems} items.`);
  for (const item of value) assertBoundedString(item, `${label} item`, maxLength);
}

function normalizeReviewIds(values) {
  if (!Array.isArray(values)) return [];
  const result = [];
  const seen = new Set();
  for (let index = values.length - 1; index >= 0 && result.length < 128; index -= 1) {
    const value = values[index];
    if (!isReviewId(value) || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result.reverse();
}

function stringList(value, maxItems, maxLength) {
  return Array.isArray(value)
    ? value.filter(item => typeof item === 'string' && item.length <= maxLength).slice(0, maxItems)
    : [];
}

/** Rejects UNC/device paths and relative paths. Network shares are only
 *  reachable through a mapped drive the user picked in the folder dialog. */
function isSafeDirectoryPath(directory) {
  return typeof directory === 'string' && directory.length > 0 && directory.length <= 4096 &&
    !directory.includes('\0') && !/^[\\/]{2}/.test(directory) && path.isAbsolute(directory);
}

function writeFileAtomic(filePath, text) {
  const tempPath = `${filePath}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tempPath, text, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.renameSync(tempPath, filePath);
  } finally {
    fs.rmSync(tempPath, { force: true });
  }
}

/**
 * Owns settings.json: decrypted settings are cached in memory after the first
 * read, and every write is serialized so concurrent saves and patches cannot
 * overwrite each other. Host-only values (approved local files, approved
 * recording folders and the parental PIN hash) stay plain on disk and are
 * never returned to the renderer.
 */
function createSettingsStore({ settingsFile, secretStorage, defaultRecordingDirectory, isApprovedLocalUrl = () => false }) {
  let raw;               // Last parsed settings.json object (ciphertext).
  let cached = null;     // Promise<{ settings }> for the decrypted public settings.
  let writeQueue = Promise.resolve();
  let needsReEncrypt = false;
  // Reuse ciphertext for unchanged values: a channel change must not trigger
  // one OS keychain operation per saved URL.
  let ciphertextByPlaintext = new Map();

  function readRaw() {
    if (raw !== undefined) return raw;
    if (!fs.existsSync(settingsFile)) {
      raw = null;
      return raw;
    }
    const parsed = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    assertPlainObject(parsed, 'Settings');
    raw = parsed;
    return raw;
  }

  // Settings that cannot be parsed may still have held a PIN record.
  function unreadableFileMentionsPin() {
    try {
      return fs.readFileSync(settingsFile, 'latin1').includes('ParentalPin');
    } catch (error) {
      return error?.code !== 'ENOENT';
    }
  }

  function internal() {
    let data;
    let unreadablePin = false;
    try { data = readRaw(); } catch { data = null; unreadablePin = unreadableFileMentionsPin(); }
    const recordingDirectories = stringList(data?.ApprovedRecordingDirectories, MAX_APPROVED_RECORDING_DIRECTORIES, 4096).filter(isSafeDirectoryPath);
    // Folders saved before approvals existed were chosen in the folder dialog.
    if (!Array.isArray(data?.ApprovedRecordingDirectories) && isSafeDirectoryPath(data?.RecordingDirectory)) {
      recordingDirectories.push(data.RecordingDirectory);
    }
    return {
      approvedLocalSources: stringList(data?.ApprovedLocalSources, 64, 4096),
      approvedRecordingDirectories: recordingDirectories,
      // The stored record as found: parentalLock tells absent, valid and
      // damaged records apart. Damaged records are kept on disk.
      parentalPin: unreadablePin ? UNREADABLE_PIN : (data?.ParentalPin ?? null),
      parentalLockout: data?.ParentalLockout && typeof data.ParentalLockout === 'object' ? data.ParentalLockout : null,
      legacyStorageMigration: data?.LegacyStorageMigration && typeof data.LegacyStorageMigration === 'object' ? data.LegacyStorageMigration : null
    };
  }

  async function encrypt(value) {
    if (value === '' || typeof value !== 'string') return secretStorage.encrypt(value);
    const known = ciphertextByPlaintext.get(value);
    if (known) return known;
    const ciphertext = await secretStorage.encrypt(value);
    ciphertextByPlaintext.set(value, ciphertext);
    return ciphertext;
  }

  async function decrypt(value) {
    const plaintext = await secretStorage.decrypt(value);
    if (typeof value === 'string' && value.startsWith('v2:safeStorage:') && plaintext) ciphertextByPlaintext.set(plaintext, value);
    return plaintext;
  }

  async function defaults() {
    return {
      ...(await decodePlaylistSettings({}, decrypt)),
      lastPlayedChannelId: '',
      favoriteChannelIds: [],
      recentlyViewedChannelIds: [],
      volume: 80,
      qualityMappings: null,
      autoRefreshHours: 4,
      autoplayLastChannel: true,
      liveTimeshiftEnabled: true,
      historyRetentionDays: 365,
      discordRpcEnabled: true,
      discordShowChannel: true,
      discordShowProgram: true,
      discordShowArtwork: true,
      discordClientId: DISCORD_CLIENT_ID,
      appearance: 'system',
      language: 'system',
      recordingDirectory: defaultRecordingDirectory,
      recordingMode: 'source-mkv',
      openedReviewIds: [],
      dismissedReviewIds: [],
      telemetryConsent: 'undecided',
      telemetryEnabled: false,
      crashReportsEnabled: false,
      reduceVisualEffects: false,
      hiddenGroupKeys: [],
      hiddenChannelIds: [],
      groupOrder: [],
      videoFit: 'contain',
      settingsRevision: 0
    };
  }

  async function deserialize(data) {
    const selection = await decodePlaylistSettings(data, decrypt);
    const hasDiscordArtworkPreference = data.DiscordArtworkPreferenceVersion === 1;
    const storedDiscordShowArtwork = data.DiscordShowArtwork;
    const pick = (upper, lower) => data[upper] ?? data[lower];
    return {
      settingsRevision: Number.isSafeInteger(data.SettingsRevision) ? data.SettingsRevision : 0,
      ...selection,
      lastPlayedChannelId: data.LastPlayedChannelId || data.lastPlayedChannelId || '',
      favoriteChannelIds: data.FavoriteChannelIds || data.favoriteChannelIds || [],
      recentlyViewedChannelIds: data.RecentlyViewedChannelIds || data.recentlyViewedChannelIds || [],
      volume: data.Volume !== undefined ? data.Volume : (data.volume !== undefined ? data.volume : 80),
      qualityMappings: data.QualityMappings || data.qualityMappings || null,
      autoRefreshHours: data.AutoRefreshHours !== undefined ? data.AutoRefreshHours : 4,
      autoplayLastChannel: data.AutoplayLastChannel !== undefined ? data.AutoplayLastChannel : true,
      autoQuality: pick('AutoQuality', 'autoQuality') !== false,
      smartEngine: pick('SmartEngine', 'smartEngine') !== false,
      autoReconnect: pick('AutoReconnect', 'autoReconnect') !== false,
      normalizeVolume: pick('NormalizeVolume', 'normalizeVolume') === true,
      liveTimeshiftEnabled: pick('LiveTimeshiftEnabled', 'liveTimeshiftEnabled') !== false,
      historyRetentionDays: data.HistoryRetentionDays !== undefined ? data.HistoryRetentionDays : 365,
      discordRpcEnabled: data.DiscordRpcEnabled !== undefined ? data.DiscordRpcEnabled : true,
      discordShowChannel: data.DiscordShowChannel !== undefined ? data.DiscordShowChannel : true,
      discordShowProgram: data.DiscordShowProgram !== undefined ? data.DiscordShowProgram : true,
      // Legacy builds did not expose the artwork switch. Restore the previous
      // behaviour for those settings, while preserving an explicit choice
      // after the preference version has been written.
      discordShowArtwork: hasDiscordArtworkPreference
        ? storedDiscordShowArtwork === true
        : storedDiscordShowArtwork !== false,
      discordClientId: data.DiscordClientId || DISCORD_CLIENT_ID,
      appearance: APPEARANCES.includes(data.Appearance) ? data.Appearance : 'system',
      language: LANGUAGES.includes(data.Language) ? data.Language : 'system',
      recordingDirectory: isSafeDirectoryPath(data.RecordingDirectory) ? data.RecordingDirectory : defaultRecordingDirectory,
      recordingMode: 'source-mkv',
      openedReviewIds: normalizeReviewIds(data.OpenedReviewIds || data.openedReviewIds),
      dismissedReviewIds: normalizeReviewIds(data.DismissedReviewIds || data.dismissedReviewIds),
      telemetryConsent: CONSENTS.includes(pick('TelemetryConsent', 'telemetryConsent')) ? pick('TelemetryConsent', 'telemetryConsent') : 'undecided',
      telemetryEnabled: pick('TelemetryEnabled', 'telemetryEnabled') === true,
      crashReportsEnabled: pick('CrashReportsEnabled', 'crashReportsEnabled') === true,
      reduceVisualEffects: data.ReduceVisualEffects === true,
      hiddenGroupKeys: stringList(data.HiddenGroupKeys, 2000, 600),
      hiddenChannelIds: stringList(data.HiddenChannelIds, 20000, 1024),
      groupOrder: stringList(data.GroupOrder, 2000, 600),
      videoFit: VIDEO_FITS.includes(data.VideoFit) ? data.VideoFit : 'contain'
    };
  }

  async function serialize(settings, hostOwned) {
    return {
      SettingsRevision: Number.isSafeInteger(settings.settingsRevision) ? settings.settingsRevision : 0,
      ...(await encodePlaylistSettings(settings, encrypt)),
      LastPlayedChannelId: settings.lastPlayedChannelId || '',
      FavoriteChannelIds: settings.favoriteChannelIds || [],
      RecentlyViewedChannelIds: settings.recentlyViewedChannelIds || [],
      Volume: settings.volume,
      QualityMappings: settings.qualityMappings || null,
      AutoRefreshHours: settings.autoRefreshHours,
      AutoplayLastChannel: settings.autoplayLastChannel,
      AutoQuality: settings.autoQuality !== false,
      SmartEngine: settings.smartEngine !== false,
      AutoReconnect: settings.autoReconnect !== false,
      NormalizeVolume: settings.normalizeVolume === true,
      LiveTimeshiftEnabled: settings.liveTimeshiftEnabled !== false,
      HistoryRetentionDays: settings.historyRetentionDays,
      DiscordRpcEnabled: settings.discordRpcEnabled !== undefined ? settings.discordRpcEnabled : true,
      DiscordShowChannel: settings.discordShowChannel !== undefined ? settings.discordShowChannel : true,
      DiscordShowProgram: settings.discordShowProgram !== undefined ? settings.discordShowProgram : true,
      DiscordShowArtwork: settings.discordShowArtwork !== undefined ? settings.discordShowArtwork : true,
      DiscordArtworkPreferenceVersion: 1,
      DiscordClientId: settings.discordClientId || DISCORD_CLIENT_ID,
      Appearance: settings.appearance || 'system',
      Language: LANGUAGES.includes(settings.language) ? settings.language : 'system',
      RecordingDirectory: settings.recordingDirectory || defaultRecordingDirectory,
      RecordingMode: 'source-mkv',
      OpenedReviewIds: normalizeReviewIds(settings.openedReviewIds),
      DismissedReviewIds: normalizeReviewIds(settings.dismissedReviewIds),
      TelemetryConsent: CONSENTS.includes(settings.telemetryConsent) ? settings.telemetryConsent : 'undecided',
      TelemetryEnabled: settings.telemetryEnabled === true,
      CrashReportsEnabled: settings.crashReportsEnabled === true,
      ReduceVisualEffects: settings.reduceVisualEffects === true,
      HiddenGroupKeys: settings.hiddenGroupKeys || [],
      HiddenChannelIds: settings.hiddenChannelIds || [],
      GroupOrder: settings.groupOrder || [],
      VideoFit: VIDEO_FITS.includes(settings.videoFit) ? settings.videoFit : 'contain',
      ApprovedLocalSources: hostOwned.approvedLocalSources,
      ApprovedRecordingDirectories: hostOwned.approvedRecordingDirectories,
      ...(hostOwned.parentalPin !== null ? { ParentalPin: hostOwned.parentalPin } : {}),
      ...(hostOwned.parentalLockout ? { ParentalLockout: hostOwned.parentalLockout } : {}),
      ...(hostOwned.legacyStorageMigration ? { LegacyStorageMigration: hostOwned.legacyStorageMigration } : {})
    };
  }

  function isApprovedRecordingDirectory(directory) {
    if (!isSafeDirectoryPath(directory)) return false;
    const resolved = path.resolve(directory);
    return resolved === path.resolve(defaultRecordingDirectory) ||
      internal().approvedRecordingDirectories.some(item => path.resolve(item) === resolved);
  }

  function validate(settings, { previous } = {}) {
    assertPlainObject(settings, 'Settings');
    const serialized = JSON.stringify(settings);
    if (typeof serialized !== 'string' || Buffer.byteLength(serialized) > SETTINGS_PAYLOAD_BYTES) throw new RangeError('Settings are too large.');
    for (const key of ['playlistUrl', 'epgUrl']) {
      assertBoundedString(settings[key], key, LIMITS.urlLength, true);
      if (settings[key] && !isSourceUrl(settings[key], isApprovedLocalUrl)) throw new TypeError(`${key} must use HTTP, HTTPS or an approved local file.`);
    }
    validatePlaylistSettings(settings, { isApprovedLocalUrl });
    assertBoundedString(settings.lastPlayedChannelId, 'Last played channel id', 1024, true);
    assertStringArray(settings.favoriteChannelIds || [], 'Favorite channel ids', 100000);
    assertStringArray(settings.recentlyViewedChannelIds || [], 'Recently viewed channel ids', 100000);
    for (const key of ['openedReviewIds', 'dismissedReviewIds']) {
      const values = settings[key] || [];
      assertStringArray(values, key, 128, 64);
      if (values.some(value => !isReviewId(value))) throw new TypeError('Review id has an invalid format.');
    }
    assertStringArray(settings.hiddenGroupKeys || [], 'Hidden group keys', 2000, 600);
    assertStringArray(settings.hiddenChannelIds || [], 'Hidden channel ids', 20000, 1024);
    assertStringArray(settings.groupOrder || [], 'Group order', 2000, 600);
    if (settings.qualityMappings !== undefined && settings.qualityMappings !== null) {
      assertPlainObject(settings.qualityMappings, 'Quality mappings');
      for (const [key, value] of Object.entries(settings.qualityMappings)) {
        assertBoundedString(key, 'Quality mapping key', 64);
        assertBoundedString(value, 'Quality mapping value', 2048);
      }
    }
    if (settings.discordClientId) {
      assertBoundedString(settings.discordClientId, 'Discord client id', 32);
      if (!/^\d+$/.test(settings.discordClientId)) throw new TypeError('Discord client id must contain only digits.');
    }
    if (settings.appearance !== undefined && !APPEARANCES.includes(settings.appearance)) throw new TypeError('Appearance must be system, light, or dark.');
    if (settings.language !== undefined && !LANGUAGES.includes(settings.language)) throw new TypeError('Language must be system, pt-PT, or en.');
    if (settings.videoFit !== undefined && !VIDEO_FITS.includes(settings.videoFit)) throw new TypeError('Video fit must be contain, cover or fill.');
    if (settings.volume !== undefined && (!Number.isFinite(settings.volume) || settings.volume < 0 || settings.volume > 100)) {
      throw new TypeError('Volume must be between 0 and 100.');
    }
    for (const key of BOOLEAN_KEYS) {
      if (settings[key] !== undefined && typeof settings[key] !== 'boolean') throw new TypeError(`${key} must be a boolean.`);
    }
    if (settings.telemetryConsent !== undefined && !CONSENTS.includes(settings.telemetryConsent)) {
      throw new TypeError('Telemetry consent must be undecided, accepted, or declined.');
    }
    // Only the default folder or one picked in the folder dialog. No folder
    // is created here; recordings create it when they start.
    assertBoundedString(settings.recordingDirectory, 'Recording directory', 4096, true);
    // A folder that is already saved stays valid, for example after the
    // platform Videos folder moved.
    const unchanged = previous && isSafeDirectoryPath(settings.recordingDirectory) && settings.recordingDirectory === previous.recordingDirectory;
    if (settings.recordingDirectory && !unchanged && !isApprovedRecordingDirectory(settings.recordingDirectory)) {
      throw new TypeError('Choose the recording folder with the folder picker.');
    }
    if (settings.recordingMode !== undefined && settings.recordingMode !== 'source-mkv') throw new TypeError('Recording mode must be source-mkv.');
  }

  function publicCopy(settings) {
    const pin = pinState(internal().parentalPin);
    return { ...structuredClone(settings), parentalLockEnabled: pin !== 'absent', parentalLockDamaged: pin === 'damaged' };
  }

  function loadCached() {
    if (!cached) {
      cached = (async () => {
        const original = readRaw();
        if (!original) return { settings: await defaults() };
        const data = await secretStorage.migrateSettings(original);
        if (data !== original) {
          writeFileAtomic(settingsFile, JSON.stringify(data, null, 2));
          raw = data;
        }
        return { settings: await deserialize(data) };
      })();
      cached.catch(() => { cached = null; });
    }
    return cached;
  }

  async function load() {
    try {
      const { settings } = await loadCached();
      if (needsReEncrypt) {
        needsReEncrypt = false;
        ciphertextByPlaintext = new Map();
        void update(current => current).catch(() => {});
      }
      return publicCopy(settings);
    } catch {
      // All ordinary saves first read the existing settings. Refusing this read
      // preserves the original ciphertext when the OS key or migration is unavailable.
      throw new Error('Saved settings could not be opened. Unlock the OS credential store or import a password-protected backup.');
    }
  }

  // Background services can start without credentials. A user-initiated backup
  // import can also recover unreadable settings after saving its safety snapshot.
  async function loadForRecovery() {
    try {
      return await load();
    } catch {
      return publicCopy(await defaults());
    }
  }

  function serialized(action) {
    const result = writeQueue.then(action);
    writeQueue = result.catch(() => {});
    return result;
  }

  async function write(next, previous) {
    validate(next, { previous });
    const data = await serialize(next, internal());
    writeFileAtomic(settingsFile, JSON.stringify(data, null, 2));
    raw = data;
    cached = Promise.resolve({ settings: structuredClone(next) });
    // Drop ciphertexts of values that are no longer saved.
    const current = new Set(Object.values(data).concat(...(data.Playlists || []).map(Object.values)).filter(value => typeof value === 'string'));
    for (const [plaintext, ciphertext] of ciphertextByPlaintext) {
      if (!current.has(ciphertext)) ciphertextByPlaintext.delete(plaintext);
    }
  }

  function stripReadOnly(settings) {
    const copy = { ...settings };
    for (const key of READ_ONLY_KEYS) delete copy[key];
    return copy;
  }

  /** Applies mutator(current) and writes the result with a new revision. */
  function update(mutator, { recovering = false } = {}) {
    return serialized(async () => {
      const current = recovering ? await loadForRecovery() : await load();
      const previous = stripReadOnly(current);
      const next = { ...stripReadOnly(await mutator(structuredClone(previous), current)), settingsRevision: (current.settingsRevision || 0) + 1 };
      await write(next, previous);
      return { settings: publicCopy(next), previous };
    });
  }

  /** Renderer saves: unspecified values keep their saved value. The revision
   *  is host-owned: renderer copies are ignored rather than compared, because
   *  full saves carry the revision read at startup while patches advance it. */
  async function save(request, { preservePlaylists = false } = {}) {
    assertPlainObject(request, 'Settings');
    return update(previous => {
      const provided = Object.fromEntries(Object.entries(stripReadOnly(request)).filter(([, value]) => value !== undefined));
      const merged = { ...previous, ...provided };
      if (preservePlaylists) {
        return { ...merged, playlists: previous.playlists, activePlaylistId: previous.activePlaylistId, playlistUrl: previous.playlistUrl, epgUrl: previous.epgUrl };
      }
      return applyLegacyPlaylistEdit(merged, previous);
    });
  }

  async function patch(changes) {
    assertPlainObject(changes, 'Settings patch');
    for (const key of Object.keys(changes)) {
      if (!PATCHABLE_KEYS.has(key)) throw new TypeError('Unsupported settings patch.');
    }
    return update(current => ({ ...current, ...changes }));
  }

  /** Replaces every public setting (backup import). */
  async function replace(settings) {
    assertPlainObject(settings, 'Settings');
    return update(() => stripReadOnly(settings), { recovering: true });
  }

  /** Host-owned values are written without touching encrypted fields, so they
   *  work while the OS credential store is locked. */
  function updateInternal(changes) {
    return serialized(async () => {
      const current = readRaw() || {};
      const next = { ...current };
      if (changes.approvedLocalSources !== undefined) next.ApprovedLocalSources = changes.approvedLocalSources;
      if (changes.approvedRecordingDirectories !== undefined) next.ApprovedRecordingDirectories = changes.approvedRecordingDirectories;
      if (changes.parentalPin !== undefined) {
        if (changes.parentalPin) next.ParentalPin = changes.parentalPin;
        else delete next.ParentalPin;
      }
      if (changes.legacyStorageMigration !== undefined) next.LegacyStorageMigration = changes.legacyStorageMigration;
      if (changes.parentalLockout !== undefined) {
        if (changes.parentalLockout) next.ParentalLockout = changes.parentalLockout;
        else delete next.ParentalLockout;
      }
      if (!Array.isArray(next.ApprovedRecordingDirectories)) next.ApprovedRecordingDirectories = internal().approvedRecordingDirectories;
      writeFileAtomic(settingsFile, JSON.stringify(next, null, 2));
      raw = next;
    });
  }

  /** Runs `work` (which replaces settings.json, for example a rollback) between
   *  queued writes, then drops every in-memory copy so the next read uses the file. */
  function withFileReplaced(work) {
    return serialized(async () => {
      try {
        return await work();
      } finally {
        raw = undefined;
        cached = null;
        ciphertextByPlaintext = new Map();
      }
    });
  }

  async function approveRecordingDirectory(directory) {
    if (!isSafeDirectoryPath(directory)) throw new TypeError('Recording directory must be a local absolute path.');
    const resolved = path.resolve(directory);
    const list = internal().approvedRecordingDirectories.filter(item => path.resolve(item) !== resolved);
    list.push(resolved);
    await updateInternal({ approvedRecordingDirectories: list.slice(-MAX_APPROVED_RECORDING_DIRECTORIES) });
    return resolved;
  }

  return {
    approveRecordingDirectory,
    exists: () => fs.existsSync(settingsFile),
    internal,
    isApprovedRecordingDirectory,
    load,
    loadForRecovery,
    markReEncrypt: () => { needsReEncrypt = true; },
    patch,
    replace,
    save,
    update,
    updateInternal,
    validate,
    withFileReplaced
  };
}

module.exports = { PATCHABLE_KEYS, createSettingsStore, isSafeDirectoryPath, normalizeReviewIds };
