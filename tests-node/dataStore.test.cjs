const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { afterEach, describe, it } = require('node:test');

const { createDataStore, resolveWorkerPath } = require('../electron/dataStore.cjs');

const roots = [];
const stores = [];

function createStore() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-data-store-'));
  const store = createDataStore({ dataDir: root });
  roots.push(root);
  stores.push(store);
  return { root, store };
}

afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('SQLite data store', () => {
  it('saves and loads watch history with the native node:sqlite API', async () => {
    const { store } = createStore();
    await store.init();
    const session = {
      sessionId: 'session-1',
      channelId: 'channel-1',
      channelName: 'Channel 1',
      channelGroup: 'News',
      startTimeUtc: '2026-07-14T19:00:00.000Z',
      endTimeUtc: '2026-07-14T19:05:00.000Z',
      bytesConsumed: 1024
    };

    await store.saveHistory([session]);

    assert.deepEqual(await store.loadHistory(), [session]);
  });

  it('saves and loads reminders with the native node:sqlite API', async () => {
    const { store } = createStore();
    await store.init();
    const reminder = {
      id: 'channel-1\u00002026-07-14T20:00:00.000Z',
      channelId: 'channel-1',
      programmeStartUtc: '2026-07-14T20:00:00.000Z',
      programmeTitle: 'Evening News',
      leadMinutes: 10
    };

    await store.saveReminders([reminder]);

    assert.deepEqual(await store.loadReminders(), [reminder]);
  });

  it('orders history by the current startTimeUtc field', async () => {
    const { root, store } = createStore();
    await store.init();
    const session = (sessionId, startTimeUtc) => ({
      sessionId,
      channelId: sessionId,
      channelName: sessionId,
      channelGroup: 'News',
      startTimeUtc,
      endTimeUtc: startTimeUtc,
      bytesConsumed: 0
    });

    await store.saveHistory([
      session('a-later', '2026-07-14T20:00:00.000Z'),
      session('z-earlier', '2026-07-14T19:00:00.000Z')
    ]);

    const database = new DatabaseSync(path.join(root, 'freaky-iptv.sqlite'), { readOnly: true });
    const storedTimes = database.prepare('SELECT session_id, started_at_utc FROM history ORDER BY session_id').all()
      .map(row => ({ ...row }));
    database.close();

    assert.deepEqual(storedTimes, [
      { session_id: 'a-later', started_at_utc: '2026-07-14T20:00:00.000Z' },
      { session_id: 'z-earlier', started_at_utc: '2026-07-14T19:00:00.000Z' }
    ]);
  });

  it('appends one history session without rewriting existing rows', async () => {
    const { root, store } = createStore();
    await store.init();
    const session = (sessionId, startTimeUtc) => ({
      sessionId,
      channelId: sessionId,
      channelName: sessionId,
      channelGroup: 'News',
      startTimeUtc,
      endTimeUtc: startTimeUtc,
      bytesConsumed: 0
    });
    const first = session('first', '2026-07-14T19:00:00.000Z');
    const second = session('second', '2026-07-14T20:00:00.000Z');
    await store.saveHistory([first]);
    const database = new DatabaseSync(path.join(root, 'freaky-iptv.sqlite'));
    database.exec(`
      CREATE TRIGGER reject_history_rewrite
      BEFORE DELETE ON history
      BEGIN
        SELECT RAISE(ABORT, 'history rows must not be rewritten while appending');
      END;
    `);
    database.close();

    assert.equal(typeof store.appendHistory, 'function');
    await store.appendHistory(second);

    assert.deepEqual(await store.loadHistory(), [first, second]);
  });
});

it('resolves the SQLite worker outside ASAR without changing ordinary development paths', () => {
  const resources = path.join(os.tmpdir(), 'Freaky IPTV', 'resources');
  assert.equal(resolveWorkerPath(path.join(resources, 'app.asar', 'electron')),
    path.join(resources, 'app.asar.unpacked', 'electron', 'dataWorker.cjs'));
  const developmentDirectory = path.join(os.tmpdir(), 'freaky-development', 'electron');
  assert.equal(resolveWorkerPath(developmentDirectory), path.join(developmentDirectory, 'dataWorker.cjs'));
});

it('keeps Xtream credentials out of SQLite and rejects unreadable or swapped snapshots', async () => {
  const { root, store } = createStore();
  await store.init();
  const snapshot = { channels: [{ streamUrl: 'https://provider.invalid/live/testaccount/testpassword/5.ts' }] };
  let key;
  const wrap = input => { key = input; return 'v2:safeStorage:mock'; };
  await store.setCache(snapshot, 'first', wrap);
  assert.deepEqual(await store.getCache('first', () => key), snapshot);
  assert.equal(await store.getCache('first'), null);
  assert.equal(await store.getCache('first', () => Buffer.alloc(32).toString('base64')), null);
  for (const file of fs.readdirSync(root)) {
    assert.equal(fs.readFileSync(path.join(root, file)).includes('testpassword'), false);
  }
  const database = new DatabaseSync(path.join(root, 'freaky-iptv.sqlite'));
  try {
    database.exec("UPDATE kv_store SET key = 'cache:second' WHERE key = 'cache:first'");
    assert.equal(await store.getCache('second', () => key), null);
  } finally { database.close(); }
});

function mockOsStorage() {
  const keys = new Map();
  return {
    encrypt(key) {
      const wrapped = 'v2:safeStorage:' + keys.size;
      keys.set(wrapped, key);
      return wrapped;
    },
    decrypt: wrapped => keys.get(wrapped)
  };
}

function assertCacheProtected(root) {
  for (const file of fs.readdirSync(root)) {
    assert.equal(fs.readFileSync(path.join(root, file)).includes('synthetic-private-token'), false, file);
  }
}

it('never saves M3U snapshots in plaintext when credential storage fails', async () => {
  const { root, store } = createStore();
  const { encrypt, decrypt } = mockOsStorage();
  await store.init();
  const value = { channels: [{ streamUrl: 'https://provider.invalid/?token=synthetic-private-token' }] };
  await store.setCache(value, 'legacy', encrypt);
  await assert.rejects(store.setCache(value, 'legacy'), /Cache protection/);
  await assert.rejects(store.setCache(value, 'legacy', key => key), /Cache protection/);
  assert.deepEqual(await store.getCache('legacy', decrypt), value);
  assertCacheProtected(root);
  const info = await store.cacheInfo();
  assert.ok(info.bytes > 0 && Date.parse(info.updatedAtUtc) > 0);
  await store.clearCache();
  assert.deepEqual(await store.cacheInfo(), { bytes: 0, updatedAtUtc: '' });
});

it('migrates active and inactive legacy M3U caches and scrubs SQLite and its WAL, rejecting plaintext Xtream', async () => {
  const { root, store } = createStore();
  await store.init();
  const { encrypt, decrypt } = mockOsStorage();
  const profiles = () => [{ id: 'legacy' }, { id: 'news', type: 'm3u' }, { id: 'other', type: 'xtream' }];
  const cache = { channels: [{ streamUrl: 'synthetic-private-token'.repeat(2048) }] };
  const db = new DatabaseSync(path.join(root, 'freaky-iptv.sqlite'));
  const insert = db.prepare("INSERT INTO kv_store VALUES (?, ?, 'now')");
  for (const name of ['cache', 'cache:news', 'cache:other']) insert.run(name, JSON.stringify(cache));
  db.exec('PRAGMA wal_checkpoint(PASSIVE)');
  db.close();
  assert.equal(await store.getCache('legacy', decrypt), null);
  await assert.rejects(store.migrateCaches(profiles, () => { throw new Error('Locked'); }), /Locked/);
  await store.migrateCaches(profiles, encrypt);
  assert.deepEqual(await store.getCache('legacy', decrypt), cache);
  assert.deepEqual(await store.getCache('news', decrypt), cache);
  assert.equal(await store.getCache('other', decrypt), null);
  await store.migrateCaches(() => assert.fail('migration must be idempotent'), encrypt);
  assertCacheProtected(root);
});

it('imports snapshot.json directly into encrypted storage and retries after a locked keychain', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-cache-import-'));
  roots.push(root);
  const legacyCacheFile = path.join(root, 'snapshot.json');
  const snapshot = { channels: [{ streamUrl: 'synthetic-private-token' }] };
  fs.writeFileSync(legacyCacheFile, JSON.stringify(snapshot));
  const store = createDataStore({ dataDir: root, legacyCacheFile });
  stores.push(store);
  await store.init();
  const { encrypt, decrypt } = mockOsStorage();
  const profiles = () => [{ id: 'legacy' }];
  await assert.rejects(store.migrateCaches(profiles), /Cache protection/);
  assert.ok(fs.existsSync(legacyCacheFile));
  await store.close();
  await store.init();
  await store.migrateCaches(profiles, encrypt);
  assert.deepEqual(await store.getCache('legacy', decrypt), snapshot);
  assert.equal(fs.existsSync(legacyCacheFile), false);
  assertCacheProtected(root);
});
