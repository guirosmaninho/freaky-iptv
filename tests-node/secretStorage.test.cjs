const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { it } = require('node:test');
const { createSecretStorage } = require('../electron/secretStorage.cjs');
const { decodePlaylistSettings, encodePlaylistSettings } = require('../electron/playlistProfiles.cjs');
const { decryptBackup, encryptBackup, mergeImportedData } = require('../electron/backupCore.cjs');

const playlist = 'https://provider.invalid/live?token=fixture-only';
const guide = 'https://provider.invalid/guide?token=fixture-only';
const versionPrefix = /^v2:safeStorage:[A-Za-z0-9+/]+=*$/;
const dpapiBlob = Buffer.from('01000000d08c9ddf0115d1118c7a00c04fc297eb', 'hex').toString('base64');
const fallbackBlob = 'fallback:000102030405060708090a0b0c0d0e0f:AAECAwQFBgcICQoLDA0ODw==';

// Independent stores model OS-bound keys; even the same cleartext gets a fresh opaque value.
function mockSafeStorage() {
  const values = new Map();
  return {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const token = randomBytes(24);
      values.set(token.toString('hex'), value);
      return token;
    },
    decryptString(token) {
      const key = token.toString('hex');
      if (!values.has(key)) throw new Error('Unknown machine key');
      return values.get(key);
    }
  };
}

for (const platform of ['darwin', 'win32']) {
  it(`round-trips versioned credentials through safeStorage on ${platform}`, () => {
    const storage = createSecretStorage({ platform, safeStorage: mockSafeStorage() });
    const cipher = storage.encrypt(playlist);
    assert.match(cipher, versionPrefix);
    assert.equal(storage.decrypt(cipher), playlist);
    assert.equal(storage.encrypt(''), '');
    assert.equal(storage.decrypt(''), '');
    const disk = { PlaylistUrl: cipher, EpgUrl: '' };
    assert.equal(storage.migrateSettings(disk), disk);
  });
}

it('migrates active and inactive legacy values while preserving unrelated settings and the input', () => {
  const safeStorage = mockSafeStorage();
  const oldSafeStorage = 'safeStorage:' + safeStorage.encryptString(guide).toString('base64');
  const storage = createSecretStorage({
    platform: 'win32',
    safeStorage,
    unprotectDpapi(value) {
      assert.equal(value, dpapiBlob);
      return playlist;
    },
    decryptLegacyAes(value) {
      assert.equal(value, fallbackBlob);
      return guide;
    }
  });
  const old = {
    Theme: 'dark', ActivePlaylistId: 'news', PlaylistUrl: dpapiBlob, EpgUrl: oldSafeStorage,
    Playlists: [
      { Id: 'news', Name: 'News', PlaylistUrl: dpapiBlob, EpgUrl: oldSafeStorage },
      { Id: 'sports', Name: 'Sports', PlaylistUrl: playlist, EpgUrl: fallbackBlob }
    ]
  };
  const oldCopy = structuredClone(old);
  const next = storage.migrateSettings(old);
  assert.deepEqual(old, oldCopy);
  assert.equal(next.Theme, 'dark');
  assert.equal(next.ActivePlaylistId, 'news');
  assert.deepEqual(next.Playlists.map(entry => entry.Name), ['News', 'Sports']);
  for (const entry of [next, ...next.Playlists]) {
    assert.match(entry.PlaylistUrl, versionPrefix);
    assert.match(entry.EpgUrl, versionPrefix);
    assert.equal(storage.decrypt(entry.PlaylistUrl), playlist);
    assert.equal(storage.decrypt(entry.EpgUrl), guide);
  }
  assert.equal(storage.migrateSettings(next), next);
});

it('reads tagged v1 DPAPI on Windows and never calls its reader on macOS', () => {
  const legacy = { PlaylistUrl: 'v1:dpapi:' + dpapiBlob };
  let reads = 0;
  const unprotectDpapi = value => {
    reads += 1;
    assert.equal(value, dpapiBlob);
    return playlist;
  };
  const windows = createSecretStorage({ platform: 'win32', safeStorage: mockSafeStorage(), unprotectDpapi });
  const mac = createSecretStorage({ platform: 'darwin', safeStorage: mockSafeStorage(), unprotectDpapi });
  const migrated = windows.migrateSettings(legacy);
  assert.match(migrated.PlaylistUrl, versionPrefix);
  assert.equal(windows.decrypt(migrated.PlaylistUrl), playlist);
  assert.throws(() => mac.migrateSettings(legacy));
  assert.equal(reads, 1);
});

it('migrates lower-case URLs written before playlist profiles existed', () => {
  const storage = createSecretStorage({ platform: 'darwin', safeStorage: mockSafeStorage() });
  const next = storage.migrateSettings({ playlistUrl: playlist, epgUrl: guide });
  const decoded = decodePlaylistSettings(next, storage.decrypt);
  assert.equal(decoded.playlistUrl, playlist);
  assert.equal(decoded.epgUrl, guide);
  assert.doesNotMatch(JSON.stringify(next), /provider\.invalid|fixture-only/);
});

it('preserves every original value and redacts native errors when any profile migration fails', () => {
  const storage = createSecretStorage({
    platform: 'win32',
    safeStorage: mockSafeStorage(),
    unprotectDpapi() { throw new Error(playlist); }
  });
  const disk = { Playlists: [
    { Id: 'first', Name: 'First', PlaylistUrl: playlist, EpgUrl: '' },
    { Id: 'last', Name: 'Last', PlaylistUrl: dpapiBlob, EpgUrl: '' }
  ] };
  const before = structuredClone(disk);
  assert.throws(() => storage.migrateSettings(disk), error => {
    assert.doesNotMatch(String(error.stack), /provider\.invalid|fixture-only/);
    assert.ok(!String(error.message).includes(dpapiBlob));
    return true;
  });
  assert.deepEqual(disk, before);
});

it('rejects unknown ciphertext versions without passing them to a legacy helper', () => {
  let calls = 0;
  const storage = createSecretStorage({
    platform: 'win32', safeStorage: mockSafeStorage(),
    unprotectDpapi() { calls += 1; return playlist; }
  });
  assert.throws(() => storage.decrypt('v99:unsupported:fixture-only'), error => {
    assert.doesNotMatch(String(error), /fixture-only/);
    return true;
  });
  assert.equal(calls, 0);
});

it('keeps new secrets off disk when OS encryption is unavailable', () => {
  const safeStorage = mockSafeStorage();
  safeStorage.isEncryptionAvailable = () => false;
  const storage = createSecretStorage({ platform: 'darwin', safeStorage });
  assert.throws(() => storage.encrypt(playlist), error => {
    assert.doesNotMatch(String(error), /provider\.invalid|fixture-only/);
    return true;
  });
});

it('restores a password-encrypted backup under an independent machine key after legacy migration', async () => {
  const origin = createSecretStorage({
    platform: 'win32', safeStorage: mockSafeStorage(), unprotectDpapi: () => playlist
  });
  const target = createSecretStorage({ platform: 'darwin', safeStorage: mockSafeStorage() });
  const migrated = origin.migrateSettings({ PlaylistUrl: dpapiBlob, EpgUrl: guide });
  assert.throws(() => target.decrypt(migrated.PlaylistUrl));
  const recovered = decodePlaylistSettings(migrated, origin.decrypt);
  const payload = { schemaVersion: 2, settings: recovered, history: [], reminders: [] };
  const envelope = await encryptBackup(payload, 'portable fixture password');
  assert.doesNotMatch(JSON.stringify(envelope), /provider\.invalid|fixture-only|safeStorage/);
  const imported = await decryptBackup(envelope, 'portable fixture password');
  const { settings } = mergeImportedData({ settings: {}, history: [] }, imported);
  const targetDisk = encodePlaylistSettings(settings, target.encrypt);
  assert.match(targetDisk.PlaylistUrl, versionPrefix);
  assert.throws(() => origin.decrypt(targetDisk.PlaylistUrl));
  assert.deepEqual(decodePlaylistSettings(targetDisk, target.decrypt), recovered);
});
