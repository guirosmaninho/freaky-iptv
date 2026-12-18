const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { afterEach, it } = require('node:test');
const { createSettingsStore } = require('../electron/settingsStore.cjs');

const roots = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

function fakeSecrets() {
  const calls = { encrypt: 0, decrypt: 0 };
  let locked = false;
  return {
    calls,
    lock: value => { locked = value; },
    secretStorage: {
      async encrypt(value) {
        if (value === '') return '';
        calls.encrypt += 1;
        return `v2:safeStorage:${Buffer.from(value).toString('base64')}`;
      },
      async decrypt(value) {
        if (value === '') return '';
        if (locked) throw new Error('Could not read protected credentials for this OS account.');
        calls.decrypt += 1;
        return Buffer.from(value.slice('v2:safeStorage:'.length), 'base64').toString();
      },
      async migrateSettings(data) { return data; }
    }
  };
}

function setup({ approvedLocal = new Set() } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-settings-'));
  roots.push(root);
  const secrets = fakeSecrets();
  const settingsFile = path.join(root, 'settings.json');
  const defaultRecordingDirectory = path.join(root, 'Recordings');
  const store = createSettingsStore({
    settingsFile, secretStorage: secrets.secretStorage, defaultRecordingDirectory,
    isApprovedLocalUrl: url => approvedLocal.has(url)
  });
  return { root, store, secrets, settingsFile, defaultRecordingDirectory };
}

it('returns defaults with new fields and caches decrypted settings after the first read', async () => {
  const { store, secrets, settingsFile } = setup();
  const defaults = await store.load();
  assert.equal(defaults.reduceVisualEffects, false);
  assert.deepEqual([defaults.hiddenGroupKeys, defaults.hiddenChannelIds, defaults.groupOrder], [[], [], []]);
  assert.equal(defaults.videoFit, 'contain');
  assert.equal(defaults.parentalLockEnabled, false);
  assert.equal(defaults.discordRpcEnabled, true);
  assert.equal(defaults.discordShowArtwork, true);

  await store.save({ playlistUrl: 'https://provider.invalid/list?token=secret', reduceVisualEffects: true, videoFit: 'cover' });
  const disk = fs.readFileSync(settingsFile, 'utf8');
  assert.doesNotMatch(disk, /provider\.invalid|token=secret/);
  assert.match(disk, /"ReduceVisualEffects": true/);
  const decrypts = secrets.calls.decrypt;
  fs.writeFileSync(settingsFile, '{ not json');
  const loaded = await store.load();
  assert.equal(loaded.playlistUrl, 'https://provider.invalid/list?token=secret');
  assert.equal(loaded.videoFit, 'cover');
  assert.equal(secrets.calls.decrypt, decrypts, 'no disk read or decryption after the first load');
});

it('keeps unspecified values and owns the revision counter', async () => {
  const { store } = setup();
  const first = await store.save({ hiddenGroupKeys: ['legacy\nNews'], groupOrder: ['legacy\nNews'], volume: 40 });
  assert.equal(first.settings.settingsRevision, 1);
  const second = await store.save({ volume: 60 });
  assert.deepEqual(second.settings.hiddenGroupKeys, ['legacy\nNews']);
  assert.equal(second.settings.settingsRevision, 2);
  const third = await store.save({ volume: 10, settingsRevision: 1 });
  assert.equal(third.settings.volume, 10);
  assert.equal(third.settings.settingsRevision, 3, 'a renderer copy of the revision is ignored');
  await assert.rejects(store.save({ parentalLockEnabled: true, hiddenChannelIds: 'x' }), /Hidden channel ids/);
  assert.equal((await store.load()).parentalLockEnabled, false);
});

it('serializes concurrent patches and saves without losing either change', async () => {
  const { store } = setup();
  await Promise.all([
    store.patch({ volume: 25 }),
    store.save({ favoriteChannelIds: ['a'] }),
    store.patch({ hiddenChannelIds: ['legacy:1'] }),
    store.patch({ reduceVisualEffects: true })
  ]);
  const settings = await store.load();
  assert.equal(settings.volume, 25);
  assert.deepEqual(settings.favoriteChannelIds, ['a']);
  assert.deepEqual(settings.hiddenChannelIds, ['legacy:1']);
  assert.equal(settings.reduceVisualEffects, true);
  assert.equal(settings.settingsRevision, 4);
  await assert.rejects(store.patch({ playlistUrl: 'https://other.invalid' }), /Unsupported settings patch/);
});

it('accepts only the default or a picked recording folder and never creates it while validating', async () => {
  const { root, store, defaultRecordingDirectory } = setup();
  const picked = path.join(root, 'Picked');
  await store.save({ recordingDirectory: defaultRecordingDirectory });
  assert.equal(fs.existsSync(defaultRecordingDirectory), false);
  await assert.rejects(store.save({ recordingDirectory: picked }), /folder picker/);
  for (const unsafe of ['\\\\attacker\\share', '//attacker/share', 'relative/folder']) {
    await assert.rejects(store.approveRecordingDirectory(unsafe), /local absolute path/);
    await assert.rejects(store.save({ recordingDirectory: unsafe }), /folder picker/);
  }
  await store.approveRecordingDirectory(picked);
  assert.equal((await store.save({ recordingDirectory: picked })).settings.recordingDirectory, picked);
  assert.equal(fs.existsSync(picked), false);
  assert.equal('approvedRecordingDirectories' in (await store.load()), false);
});

it('keeps a recording folder saved before approvals existed', async () => {
  const { root, settingsFile } = setup();
  const legacyFolder = path.join(root, 'Old recordings');
  fs.writeFileSync(settingsFile, JSON.stringify({ RecordingDirectory: legacyFolder, Volume: 30 }));
  const { secretStorage } = fakeSecrets();
  const store = createSettingsStore({ settingsFile, secretStorage, defaultRecordingDirectory: path.join(root, 'Default') });
  assert.equal((await store.load()).recordingDirectory, legacyFolder);
  assert.equal((await store.save({ volume: 31 })).settings.recordingDirectory, legacyFolder);
  assert.deepEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).ApprovedRecordingDirectories, [legacyFolder]);
});

it('accepts local file sources only when approved', async () => {
  const approvedLocal = new Set();
  const { store } = setup({ approvedLocal });
  const local = 'file:///Users/viewer/list.m3u';
  await assert.rejects(store.save({ playlistUrl: local }), /approved local file/);
  approvedLocal.add(local);
  assert.equal((await store.save({ playlistUrl: local })).settings.playlists[0].playlistUrl, local);
});

it('stores host-owned values outside the renderer settings, also while credentials are locked', async () => {
  const { store, secrets, settingsFile } = setup();
  await store.save({ playlistUrl: 'https://provider.invalid/list' });
  secrets.lock(true);
  const locked = createSettingsStore({ settingsFile, secretStorage: secrets.secretStorage, defaultRecordingDirectory: '/tmp/default' });
  await assert.rejects(locked.load(), /could not be opened/);
  await locked.updateInternal({ approvedLocalSources: ['/Users/viewer/list.m3u'], parentalPin: { hash: 'aGFzaA==', salt: 'c2FsdA==', N: 32768, r: 8, p: 1 } });
  const disk = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  assert.ok(disk.PlaylistUrl.startsWith('v2:safeStorage:'), 'ciphertext is preserved');
  assert.deepEqual(locked.internal().approvedLocalSources, ['/Users/viewer/list.m3u']);
  secrets.lock(false);
  const reopened = createSettingsStore({ settingsFile, secretStorage: secrets.secretStorage, defaultRecordingDirectory: '/tmp/default' });
  const settings = await reopened.load();
  assert.equal(settings.parentalLockEnabled, true);
  assert.equal('parentalPin' in settings || 'ParentalPin' in settings || 'approvedLocalSources' in settings, false);
  await reopened.save({ volume: 12 });
  assert.ok(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).ParentalPin, 'a renderer save keeps the PIN hash');
});

it('reuses ciphertext for unchanged URLs instead of calling the OS keychain on every save', async () => {
  const { store, secrets } = setup();
  await store.save({ playlistUrl: 'https://provider.invalid/list', epgUrl: 'https://provider.invalid/guide' });
  const encrypts = secrets.calls.encrypt;
  for (let index = 0; index < 5; index += 1) await store.save({ lastPlayedChannelId: `channel-${index}` });
  assert.equal(secrets.calls.encrypt, encrypts);
});

it('reports a damaged PIN record as locked and keeps it and the lockout across ordinary saves', async () => {
  const { store, settingsFile } = setup();
  await store.save({ hiddenChannelIds: ['playlist\nchannel'] });
  await store.updateInternal({ parentalPin: { hash: 'not base64!', salt: 1 }, parentalLockout: { failures: 3, lockCount: 0, lockedUntil: 0 } });
  let settings = await store.load();
  assert.equal(settings.parentalLockEnabled, true);
  assert.equal(settings.parentalLockDamaged, true);
  await store.save({ volume: 20, parentalLockEnabled: false, parentalLockDamaged: false });
  const disk = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  assert.deepEqual(disk.ParentalPin, { hash: 'not base64!', salt: 1 }, 'a save must not drop the damaged record');
  assert.deepEqual(disk.ParentalLockout, { failures: 3, lockCount: 0, lockedUntil: 0 });
  assert.deepEqual(store.internal().parentalLockout, { failures: 3, lockCount: 0, lockedUntil: 0 });
  settings = await store.load();
  assert.equal(settings.parentalLockDamaged, true);
  assert.deepEqual(settings.hiddenChannelIds, ['playlist\nchannel']);
  await store.updateInternal({ parentalPin: null });
  settings = await store.load();
  assert.deepEqual([settings.parentalLockEnabled, settings.parentalLockDamaged], [false, false]);
});

it('treats an unparseable settings file that held a PIN as a damaged lock', async () => {
  const { settingsFile, secrets } = setup();
  fs.writeFileSync(settingsFile, '{"ParentalPin": {"hash": "trunc');
  const store = createSettingsStore({ settingsFile, secretStorage: secrets.secretStorage, defaultRecordingDirectory: '/tmp/default' });
  assert.equal(store.internal().parentalPin === null, false);
  assert.equal((await store.loadForRecovery()).parentalLockEnabled, true);
  fs.writeFileSync(settingsFile, '{"Volume": 4');
  const other = createSettingsStore({ settingsFile, secretStorage: secrets.secretStorage, defaultRecordingDirectory: '/tmp/default' });
  assert.equal(other.internal().parentalPin, null);
});
