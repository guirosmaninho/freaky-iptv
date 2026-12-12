const CURRENT_PREFIX = 'v2:safeStorage:';
const PREVIOUS_PREFIX = 'safeStorage:';
const LEGACY_URL_FIELDS = ['PlaylistUrl', 'EpgUrl', 'playlistUrl', 'epgUrl'];

function decodeBase64(value) {
  const bytes = Buffer.from(value, 'base64');
  if (!bytes.length || bytes.toString('base64') !== value) throw new Error('Invalid protected value.');
  return bytes;
}

function createSecretStorage({ safeStorage, platform, unprotectDpapi, decryptLegacyAes }) {
  function requireOsStorage() {
    if (!['darwin', 'win32'].includes(platform) || !safeStorage.isEncryptionAvailable()) {
      throw new Error('OS credential storage is unavailable.');
    }
  }

  function encrypt(value) {
    if (value === '') return '';
    try {
      requireOsStorage();
      if (typeof value !== 'string') throw new TypeError();
      return CURRENT_PREFIX + safeStorage.encryptString(value).toString('base64');
    } catch {
      throw new Error('Could not protect credentials using OS credential storage.');
    }
  }

  function decrypt(value) {
    if (value === '') return '';
    try {
      if (value.startsWith(CURRENT_PREFIX) || value.startsWith(PREVIOUS_PREFIX)) {
        const prefix = value.startsWith(CURRENT_PREFIX) ? CURRENT_PREFIX : PREVIOUS_PREFIX;
        requireOsStorage();
        return safeStorage.decryptString(decodeBase64(value.slice(prefix.length)));
      }
      // Early settings files stored source URLs as plain text.
      if (/^https?:\/\//i.test(value)) return value;
      if (platform !== 'win32') throw new Error();
      if (value.startsWith('fallback:')) return decryptLegacyAes(value);
      const blob = value.startsWith('v1:dpapi:') ? value.slice('v1:dpapi:'.length) : value;
      decodeBase64(blob);
      return unprotectDpapi(blob);
    } catch {
      // Exceptions from OS providers and subprocesses can include their inputs.
      throw new Error('Could not read protected credentials for this OS account.');
    }
  }

  function migrateSettings(data) {
    // Migrate only known secret fields, including old aliases and inactive profiles.
    // Keep unknown settings and the settings revision intact across an upgrade.
    const records = [data, ...(Array.isArray(data.Playlists) ? data.Playlists : [])]
      .filter(record => record && typeof record === 'object');
    const values = new Set(records.flatMap(record => LEGACY_URL_FIELDS.map(key => record[key]))
      .filter(value => typeof value === 'string' && value !== ''));
    if (![...values].some(value => !value.startsWith(CURRENT_PREFIX))) return data;

    const replacements = new Map();
    for (const value of values) {
      const plaintext = decrypt(value);
      if (!plaintext) throw new Error('Could not migrate protected credentials.');
      if (!value.startsWith(CURRENT_PREFIX)) replacements.set(value, encrypt(plaintext));
    }
    function migrateRecord(record) {
      if (!record || typeof record !== 'object') return record;
      const migrated = { ...record };
      for (const key of LEGACY_URL_FIELDS) {
        if (replacements.has(record[key])) migrated[key] = replacements.get(record[key]);
      }
      return migrated;
    }
    const migrated = migrateRecord(data);
    if (Array.isArray(data.Playlists)) migrated.Playlists = data.Playlists.map(migrateRecord);
    return migrated;
  }

  return { encrypt, decrypt, migrateSettings };
}

module.exports = { createSecretStorage };
