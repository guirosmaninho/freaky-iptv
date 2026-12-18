const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { afterEach, it } = require('node:test');
const { createBackupImporter } = require('../electron/backupImport.cjs');
const { createDataStore } = require('../electron/dataStore.cjs');
const { createSettingsStore } = require('../electron/settingsStore.cjs');
const { createFileSnapshot, restoreFileSnapshot } = require('../electron/storageCore.cjs');

const cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const secretStorage = {
  encrypt: async value => value === '' ? '' : `v2:safeStorage:${Buffer.from(value).toString('base64')}`,
  decrypt: async value => value === '' ? '' : Buffer.from(value.slice('v2:safeStorage:'.length), 'base64').toString(),
  migrateSettings: async data => data
};

const session = sessionId => ({ sessionId, channelId: 'c', channelName: 'C', channelGroup: '', startTimeUtc: '2026-01-01T00:00:00.000Z', endTimeUtc: '2026-01-01T00:01:00.000Z', bytesConsumed: 0 });

async function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-backup-import-'));
  const settingsFile = path.join(root, 'settings.json');
  const databaseFile = path.join(root, 'freaky-iptv.sqlite');
  const dataStore = createDataStore({ dataDir: root });
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  cleanups.push(() => dataStore.close());
  await dataStore.init();
  const settingsStore = createSettingsStore({ settingsFile, secretStorage, defaultRecordingDirectory: path.join(root, 'Recordings') });
  let snapshots = 0;
  const importer = createBackupImporter({
    settingsStore,
    dataStore,
    createSnapshot: () => createFileSnapshot([settingsFile, databaseFile], path.join(root, 'backups', `pre-import-${snapshots++}`)),
    restoreSnapshot: restoreFileSnapshot
  });
  return { root, settingsFile, databaseFile, dataStore, settingsStore, importer };
}

it('rolls back settings and SQLite together and forgets the imported settings in memory', async () => {
  const { settingsFile, dataStore, settingsStore, importer } = await setup();
  await settingsStore.save({ volume: 10, hiddenGroupKeys: ['legacy\nKids'] });
  await dataStore.appendHistory(session('original'));
  const current = await settingsStore.load();

  await assert.rejects(importer.apply({
    settings: { ...current, volume: 90, hiddenGroupKeys: ['legacy\nImported'] },
    history: [session('imported')],
    // An unbindable reminder makes the SQLite part fail after settings were replaced.
    reminders: [{ id: undefined, programmeStartUtc: '2027-01-01T00:00:00.000Z' }]
  }));

  const restored = await settingsStore.load();
  assert.equal(restored.volume, 10);
  assert.deepEqual(restored.hiddenGroupKeys, ['legacy\nKids']);
  assert.deepEqual((await dataStore.loadHistory()).map(item => item.sessionId), ['original']);
  // A later preference patch must start from the restored settings.
  await settingsStore.patch({ volume: 33 });
  const disk = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  assert.equal(disk.Volume, 33);
  assert.deepEqual(disk.HiddenGroupKeys, ['legacy\nKids']);
});

it('imports settings, history and reminders and clears provider caches', async () => {
  const { dataStore, settingsStore, importer } = await setup();
  await settingsStore.save({ volume: 10 });
  await dataStore.appendHistory(session('original'));
  const encrypt = key => `v2:safeStorage:${key}`;
  await dataStore.setCacheBytes(new TextEncoder().encode('{"channels":[]}'), 'legacy', encrypt);
  const reminder = { id: 'r1', channelId: 'c', programmeStartUtc: '2099-01-01T00:00:00.000Z', programmeTitle: 'Show', leadMinutes: 5 };
  const saved = await importer.apply({ settings: { ...(await settingsStore.load()), volume: 70 }, history: [session('imported')], reminders: [reminder] });
  assert.equal(saved.volume, 70);
  assert.equal((await settingsStore.load()).volume, 70);
  assert.deepEqual((await dataStore.loadHistory()).map(item => item.sessionId), ['imported']);
  assert.deepEqual(await dataStore.loadReminders(), [reminder]);
  assert.equal((await dataStore.cacheInfo()).bytes, 0);
});

it('keeps requests waiting while database files are replaced', async () => {
  const { root, databaseFile, dataStore } = await setup();
  await dataStore.appendHistory(session('before'));
  const replacement = path.join(root, 'replacement.sqlite');
  const other = new DatabaseSync(replacement);
  other.exec('CREATE TABLE history (session_id TEXT PRIMARY KEY NOT NULL, started_at_utc TEXT NOT NULL, payload TEXT NOT NULL)');
  other.prepare('INSERT INTO history VALUES (?, ?, ?)').run('after', '2026-01-01T00:00:00.000Z', JSON.stringify(session('after')));
  other.close();
  let pending;
  await dataStore.withDatabaseClosed(() => {
    pending = dataStore.loadHistory();
    const wal = `${databaseFile}-wal`;
    assert.equal(fs.existsSync(wal) ? fs.statSync(wal).size : 0, 0, 'SQLite was checkpointed and closed');
    fs.copyFileSync(replacement, databaseFile);
  });
  assert.deepEqual((await pending).map(item => item.sessionId), ['after']);
});
