const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { MAX_PLAYLISTS, validatePlaylistSettings } = require('./playlistProfiles.cjs');

const scrypt = promisify(crypto.scrypt);
const BACKUP_VERSION = 3;
const MAX_BACKUP_BYTES = 64 * 1024 * 1024;
// Envelope versions 1 and 2 used N = 2^14. Version 3 raises the work factor.
const KDF_BY_VERSION = Object.freeze({
  1: Object.freeze({ N: 16384, r: 8, p: 1 }),
  2: Object.freeze({ N: 16384, r: 8, p: 1 }),
  3: Object.freeze({ N: 131072, r: 8, p: 1 })
});
// scrypt needs 128 * N * r bytes; leave headroom for Node's own accounting.
const scryptMaxmem = ({ N, r }) => 128 * N * r * 2;

const STRING_LIST_LIMITS = [
  ['favoriteChannelIds', 100000, 1024],
  ['recentlyViewedChannelIds', 100000, 1024],
  ['openedReviewIds', 128, 64],
  ['dismissedReviewIds', 128, 64],
  ['hiddenGroupKeys', 2000, 600],
  ['hiddenChannelIds', 20000, 1024],
  ['groupOrder', 2000, 600]
];

function validateBackupPassword(password) {
  return typeof password === 'string' && password.length >= 10 && password.length <= 1024;
}

async function encryptBackup(payload, password) {
  if (!validateBackupPassword(password)) throw new TypeError('Backup password must contain at least 10 characters.');
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  if (plaintext.length > MAX_BACKUP_BYTES) throw new RangeError('Backup is too large.');

  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const params = KDF_BY_VERSION[BACKUP_VERSION];
  const key = await scrypt(password, salt, 32, { ...params, maxmem: scryptMaxmem(params) });
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);

  return {
    format: 'FreakyIPTVBackup',
    version: BACKUP_VERSION,
    kdf: { name: 'scrypt', ...params, salt: salt.toString('base64') },
    cipher: { name: 'aes-256-gcm', iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64') },
    ciphertext: ciphertext.toString('base64')
  };
}

function assertBackupEnvelope(envelope) {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) throw new Error('Backup could not be opened.');
  const expected = KDF_BY_VERSION[envelope.version];
  if (envelope.format !== 'FreakyIPTVBackup' || !expected) throw new Error('Backup could not be opened.');
  if (envelope.kdf?.name !== 'scrypt' || envelope.cipher?.name !== 'aes-256-gcm') throw new Error('Backup could not be opened.');
  if (envelope.kdf.N !== expected.N || envelope.kdf.r !== expected.r || envelope.kdf.p !== expected.p) throw new Error('Backup could not be opened.');
  for (const value of [envelope.kdf.salt, envelope.cipher.iv, envelope.cipher.tag, envelope.ciphertext]) {
    if (typeof value !== 'string' || value.length === 0 || value.length > MAX_BACKUP_BYTES * 2) throw new Error('Backup could not be opened.');
  }
}

function isWellFormedFileUrl(value) {
  try {
    return new URL(value).protocol === 'file:';
  } catch {
    return false;
  }
}

/**
 * Local paths in a backup were approved on another device or account. Removes
 * the ones this device has not approved, rebuilds the active selection, and
 * returns the warnings to show. Mutates `settings`.
 */
function removeUnapprovedLocalValues(settings, { isApprovedLocalUrl, isApprovedRecordingDirectory, defaultRecordingDirectory }) {
  const warnings = [];
  if (settings.recordingDirectory && !isApprovedRecordingDirectory(settings.recordingDirectory)) {
    settings.recordingDirectory = defaultRecordingDirectory;
    warnings.push('The recording folder from the backup was not used. The default folder is being used.');
  }
  const isUnapprovedFile = url => typeof url === 'string' && /^file:/i.test(url) && isApprovedLocalUrl(url) !== true;
  let removedLocal = false;
  if (Array.isArray(settings.playlists) && settings.playlists.length > 0) {
    for (const playlist of settings.playlists) {
      for (const key of ['epgUrl', 'epgOverride']) {
        if (isUnapprovedFile(playlist?.[key])) {
          playlist[key] = '';
          removedLocal = true;
        }
      }
    }
    const kept = settings.playlists.filter(playlist => !isUnapprovedFile(playlist?.playlistUrl));
    if (kept.length !== settings.playlists.length) {
      removedLocal = true;
      if (kept.length === 0) {
        // Keep one entry (and its id, which scopes hidden groups and channels)
        // so the file can be chosen again.
        const first = settings.playlists.find(playlist => playlist.id === settings.activePlaylistId) || settings.playlists[0];
        kept.push({ id: first.id, name: first.name, type: 'm3u', playlistUrl: '', epgUrl: first.epgUrl || '' });
      }
      settings.playlists = kept;
    }
    const active = settings.playlists.find(playlist => playlist.id === settings.activePlaylistId) || settings.playlists[0];
    settings.activePlaylistId = active.id;
    settings.playlistUrl = active.playlistUrl;
    settings.epgUrl = active.epgUrl;
  }
  for (const key of ['playlistUrl', 'epgUrl']) {
    if (isUnapprovedFile(settings[key])) {
      settings[key] = '';
      removedLocal = true;
    }
  }
  if (removedLocal) warnings.push('Local playlist or guide files from the backup must be chosen again on this device.');
  return warnings;
}

function validateBackupPayload(payload) {
  try {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) || ![1, 2].includes(payload.schemaVersion)) throw new Error();
    if (!payload.settings || typeof payload.settings !== 'object' || Array.isArray(payload.settings)) throw new Error();
    // Structure only: local file references are checked against this device's
    // approvals later, when unapproved ones are removed before the import.
    validatePlaylistSettings(payload.settings, { isApprovedLocalUrl: isWellFormedFileUrl });
    if (!Array.isArray(payload.history) || payload.history.length > 100000) throw new Error();
    if (payload.history.some(item => !item || typeof item !== 'object' || Array.isArray(item))) throw new Error();
    if (payload.schemaVersion === 2 && payload.reminders !== undefined && (!Array.isArray(payload.reminders) || payload.reminders.length > 10000)) throw new Error();
    for (const key of ['playlistUrl', 'epgUrl', 'recordingDirectory']) {
      const value = payload.settings[key];
      if (value !== undefined && (typeof value !== 'string' || value.length > 16384)) throw new Error();
    }
    for (const [key, limit, maxLength] of STRING_LIST_LIMITS) {
      const values = payload.settings[key];
      if (values !== undefined && (!Array.isArray(values) || values.length > limit || values.some(value => typeof value !== 'string' || value.length > maxLength))) throw new Error();
    }
    return payload;
  } catch {
    throw new Error('Backup could not be opened. Check the password and file.');
  }
}

async function decryptBackup(envelope, password) {
  try {
    if (!validateBackupPassword(password)) throw new Error('invalid password');
    assertBackupEnvelope(envelope);
    const salt = Buffer.from(envelope.kdf.salt, 'base64');
    const iv = Buffer.from(envelope.cipher.iv, 'base64');
    const tag = Buffer.from(envelope.cipher.tag, 'base64');
    const ciphertext = Buffer.from(envelope.ciphertext, 'base64');
    if (salt.length !== 16 || iv.length !== 12 || tag.length !== 16 || ciphertext.length > MAX_BACKUP_BYTES) throw new Error('invalid envelope');
    const params = KDF_BY_VERSION[envelope.version];
    const key = await scrypt(password, salt, 32, { ...params, maxmem: scryptMaxmem(params) });
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const payload = JSON.parse(plaintext.toString('utf8'));
    return validateBackupPayload(payload);
  } catch {
    throw new Error('Backup could not be opened. Check the password and file.');
  }
}

function dedupeStrings(primary = [], secondary = [], limit = 100000) {
  const result = [];
  const seen = new Set();
  for (const value of [...primary, ...secondary]) {
    if (typeof value !== 'string' || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
    if (result.length >= limit) break;
  }
  return result;
}

function historyKey(item) {
  if (item && typeof item.sessionId === 'string' && item.sessionId) return `id:${item.sessionId}`;
  return `fallback:${item?.channelId || ''}|${item?.startTimeUtc || ''}|${item?.endTimeUtc || ''}`;
}

function mergeImportedData(current, imported) {
  const importedSettings = imported?.settings || {};
  const currentSettings = current?.settings || {};
  const settings = {
    ...importedSettings,
    favoriteChannelIds: dedupeStrings(importedSettings.favoriteChannelIds, currentSettings.favoriteChannelIds),
    recentlyViewedChannelIds: dedupeStrings(importedSettings.recentlyViewedChannelIds, currentSettings.recentlyViewedChannelIds, 24 * MAX_PLAYLISTS),
    openedReviewIds: dedupeStrings(importedSettings.openedReviewIds, currentSettings.openedReviewIds, 128),
    dismissedReviewIds: dedupeStrings(importedSettings.dismissedReviewIds, currentSettings.dismissedReviewIds, 128)
  };

  const history = [];
  const seenHistory = new Set();
  for (const item of [...(current?.history || []), ...(imported?.history || [])]) {
    const key = historyKey(item);
    if (seenHistory.has(key)) continue;
    seenHistory.add(key);
    history.push(item);
  }
  const reminders = Array.isArray(imported?.reminders) ? imported.reminders : [];
  return { settings, history, reminders };
}

module.exports = {
  BACKUP_VERSION,
  KDF_BY_VERSION,
  MAX_BACKUP_BYTES,
  decryptBackup,
  encryptBackup,
  mergeImportedData,
  removeUnapprovedLocalValues,
  validateBackupPayload,
  validateBackupPassword
};
