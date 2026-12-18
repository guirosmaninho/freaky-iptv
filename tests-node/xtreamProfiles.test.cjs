const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { it } = require('node:test');
const { isDeepStrictEqual } = require('node:util');
const { createSecretStorage } = require('../electron/secretStorage.cjs');
const { decodePlaylistSettings, encodePlaylistSettings, validatePlaylistSettings } = require('../electron/playlistProfiles.cjs');
const { decryptBackup, encryptBackup, mergeImportedData } = require('../electron/backupCore.cjs');
const { xmltvUrl } = require('../electron/xtreamClient.cjs');

const legacy = { id: 'legacy', name: 'Main', playlistUrl: 'https://legacy.invalid/list', epgUrl: '' };
const source = {
  id: 'sports', name: 'Sports', type: 'xtream', container: 'm3u8',
  serverUrl: 'https://fixture.invalid:8443/tv', username: 'test-viewer', password: 'test&pass/+',
  playlistUrl: 'https://xtream.invalid/d91bfdaaa26e232b', epgOverride: '',
  account: { status: 'Active', expDate: null, maxConnections: 1, activeCons: 0, timezone: 'Europe/Prague' }
};
source.epgUrl = xmltvUrl(source);
const selection = { activePlaylistId: source.id, playlists: [legacy, source], playlistUrl: source.playlistUrl, epgUrl: source.epgUrl };

function device(platform) {
  const values = new Map();
  return createSecretStorage({
    platform,
    safeStorage: {
      isAsyncEncryptionAvailable: async () => true,
      async encryptStringAsync(value) {
        const key = randomBytes(24);
        values.set(key.toString('hex'), value);
        return key;
      },
      async decryptStringAsync(key) {
        const value = values.get(key.toString('hex'));
        if (!value) throw new Error('Different account.');
        return { result: value, shouldReEncrypt: false };
      }
    }
  });
}

function assertProtected(data) {
  const serialized = JSON.stringify(data);
  assert.equal(/\.invalid|test-viewer|test&pass|manual-token|echoed-secret|test%26pass/.test(serialized), false);
}

it('protects active Xtream credentials and drops fields echoed by a provider', async () => {
  const storage = device('darwin');
  const account = { ...source.account, password: 'echoed-secret' };
  const entry = { ...source, account, token: 'echoed-secret' };
  const settings = { ...selection, playlists: [legacy, entry] };
  validatePlaylistSettings(settings);
  const disk = await encodePlaylistSettings(settings, storage.encrypt);
  assertProtected(disk);
  for (const key of ['ServerUrl', 'Username', 'Password', 'PlaylistUrl', 'EpgUrl']) {
    assert.ok(disk.Playlists[1][key].startsWith('v2:safeStorage:'));
  }
  assert.ok(isDeepStrictEqual(await decodePlaylistSettings(disk, storage.decrypt), selection));
});

it('preserves inactive Xtream profiles and protects their XMLTV overrides during legacy URL migration', async () => {
  const storage = device('win32');
  const epgOverride = 'https://guide.invalid/guide?token=manual-token';
  const manual = { ...source, container: 'ts', epgOverride, epgUrl: epgOverride };
  const settings = { playlists: [legacy, manual], activePlaylistId: legacy.id, playlistUrl: legacy.playlistUrl, epgUrl: '' };
  const disk = await encodePlaylistSettings(settings, storage.encrypt);
  disk.PlaylistUrl = disk.Playlists[0].PlaylistUrl = legacy.playlistUrl;
  const migrated = await storage.migrateSettings(disk);
  assertProtected(migrated);
  assert.ok(migrated.Playlists[1].EpgOverride.startsWith('v2:safeStorage:'));
  assert.ok(isDeepStrictEqual(await decodePlaylistSettings(migrated, storage.decrypt), settings));
});

it('rejects malformed profiles and account metadata without disclosing their values', () => {
  for (const invalid of [
    { type: 'other' }, { serverUrl: 'file:///private' }, { username: '' }, { password: '' },
    { epgOverride: 'data:text/plain,private' }, { container: 'mp4' },
    { account: { ...source.account, status: source.password } },
    { account: { ...source.account, timezone: source.password } },
    { account: { ...source.account, maxConnections: -1 } }
  ]) {
    assert.throws(() => validatePlaylistSettings({ ...selection, playlists: [{ ...source, ...invalid }] }),
      error => error instanceof TypeError && !error.message.includes(source.password));
  }
});

it('restores a mixed password backup with the destination OS key and rejects tampered data', async () => {
  const origin = device('win32');
  const destination = device('darwin');
  const disk = await encodePlaylistSettings(selection, origin.encrypt);
  const settings = await decodePlaylistSettings(disk, origin.decrypt);
  const password = 'backup fixture password';
  const envelope = await encryptBackup({ schemaVersion: 2, settings, history: [], reminders: [] }, password);
  assertProtected(envelope);
  const imported = await decryptBackup(envelope, password);
  const merged = mergeImportedData({ settings: {}, history: [] }, imported);
  validatePlaylistSettings(merged.settings);
  const restored = await encodePlaylistSettings(merged.settings, destination.encrypt);
  assertProtected(restored);
  await assert.rejects(origin.decrypt(restored.Playlists[1].Password), /protected credentials/);
  assert.ok(isDeepStrictEqual(await decodePlaylistSettings(restored, destination.decrypt), selection));
  const bytes = Buffer.from(envelope.ciphertext, 'base64');
  bytes[0] ^= 1;
  await assert.rejects(decryptBackup({ ...envelope, ciphertext: bytes.toString('base64') }, password), /could not be opened/);
});

it('accepts an approved local XMLTV override for an Xtream account, and only an approved one', () => {
  const local = 'file:///Users/viewer/guide.xml';
  const withOverride = { ...selection, playlists: [legacy, { ...source, epgOverride: local }] };
  assert.throws(() => validatePlaylistSettings(withOverride), /Invalid Xtream source/);
  validatePlaylistSettings(withOverride, { isApprovedLocalUrl: url => url === local });
});

it('saves and reloads an Xtream account with an approved local XMLTV override', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { createSettingsStore } = require('../electron/settingsStore.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-xtream-override-'));
  try {
    const local = 'file:///Users/viewer/guide.xml';
    const secretStorage = {
      encrypt: async value => value === '' ? '' : `v2:safeStorage:${Buffer.from(value).toString('base64')}`,
      decrypt: async value => value === '' ? '' : Buffer.from(value.slice('v2:safeStorage:'.length), 'base64').toString(),
      migrateSettings: async data => data
    };
    const options = { settingsFile: path.join(root, 'settings.json'), secretStorage, defaultRecordingDirectory: path.join(root, 'Recordings'), isApprovedLocalUrl: url => url === local };
    await createSettingsStore(options).save({ ...selection, playlists: [legacy, { ...source, epgOverride: local }] });
    const reloaded = await createSettingsStore(options).load();
    assert.equal(reloaded.playlists.find(item => item.id === source.id).epgOverride, local);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
