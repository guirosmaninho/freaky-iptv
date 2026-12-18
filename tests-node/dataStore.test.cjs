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
    database.exec("UPDATE cache_store SET key = 'cache:second' WHERE key = 'cache:first'");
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

it('stores cache bytes as an encrypted BLOB and returns the same bytes', async () => {
  const { root, store } = createStore();
  await store.init();
  const { encrypt, decrypt } = mockOsStorage();
  const json = JSON.stringify({ channels: [{ name: 'Ação', streamUrl: 'https://provider.invalid/?token=synthetic-private-token' }] });
  const bytes = new TextEncoder().encode(json);
  assert.equal(await store.setCacheBytes(bytes, 'news', encrypt), true);
  const loaded = await store.getCacheBytes('news', decrypt);
  assert.ok(loaded instanceof Uint8Array);
  assert.equal(Buffer.from(loaded).toString('utf8'), json);
  assert.deepEqual(await store.getCache('news', decrypt), JSON.parse(json));
  assert.equal(await store.getCacheBytes('other', decrypt), null);
  assertCacheProtected(root);
  const database = new DatabaseSync(path.join(root, 'freaky-iptv.sqlite'), { readOnly: true });
  try {
    const row = database.prepare("SELECT typeof(body) AS kind, length(body) AS size FROM cache_store WHERE key = 'cache:news'").get();
    assert.equal(row.kind, 'blob');
    assert.equal(row.size, Buffer.byteLength(json));
    assert.equal(bytes.byteLength, 0, "the bytes were transferred, not copied");
    assert.equal(database.prepare("SELECT count(*) AS count FROM kv_store WHERE key = 'cache' OR key GLOB 'cache:*'").get().count, 0);
  } finally { database.close(); }
});

it('refuses stream ids for non-Xtream cache bytes without parsing the snapshot', async () => {
  const { store } = createStore();
  await store.init();
  const { encrypt, decrypt } = mockOsStorage();
  // The bytes are transferred to the worker, so each call gets its own array.
  const xtream = () => new TextEncoder().encode('{"channels":[{"streamId":"42"}]}');
  assert.equal(await store.setCacheBytes(xtream(), 'm3u', encrypt, { rejectStreamIds: true }), false);
  assert.equal(await store.getCacheBytes('m3u', decrypt), null);
  const named = new TextEncoder().encode(JSON.stringify({ channels: [{ name: '"streamId": in a title' }] }));
  assert.equal(await store.setCacheBytes(named, 'm3u', encrypt, { rejectStreamIds: true }), true);
  assert.equal(await store.setCacheBytes(xtream(), 'xtream', encrypt), true);
});

it('converts a sealed JSON cache row from older versions when it is read', async () => {
  const { root, store } = createStore();
  await store.init();
  const crypto = require('node:crypto');
  const { encrypt, decrypt } = mockOsStorage();
  const secret = crypto.randomBytes(32);
  const wrappedKey = encrypt(secret.toString('base64'));
  const snapshot = { channels: [{ id: 'one' }], savedAtUtc: '2026-01-01T00:00:00.000Z' };
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', secret, nonce);
  cipher.setAAD(Buffer.from('cache:old'));
  const body = Buffer.concat([cipher.update(JSON.stringify(snapshot)), cipher.final()]);
  const legacy = { wrappedKey, nonce: nonce.toString('base64'), tag: cipher.getAuthTag().toString('base64'), body: body.toString('base64') };
  const database = new DatabaseSync(path.join(root, 'freaky-iptv.sqlite'));
  database.prepare("INSERT INTO kv_store VALUES ('cache:old', ?, '2026-01-01T00:00:00.000Z')").run(JSON.stringify(legacy));
  database.close();

  assert.ok((await store.cacheInfo()).bytes > 0);
  assert.deepEqual(JSON.parse(Buffer.from(await store.getCacheBytes('old', decrypt)).toString()), snapshot);
  const check = new DatabaseSync(path.join(root, 'freaky-iptv.sqlite'), { readOnly: true });
  try {
    assert.equal(check.prepare("SELECT count(*) AS count FROM kv_store WHERE key = 'cache:old'").get().count, 0);
    assert.equal(check.prepare("SELECT count(*) AS count FROM cache_store WHERE key = 'cache:old'").get().count, 1);
  } finally { check.close(); }
  assert.deepEqual(await store.getCache('old', decrypt), snapshot);
  await store.removePlaylistCaches(['old']);
  assert.equal(await store.getCacheBytes('old', decrypt), null);
});

it('prunes history by start time and reports its size from SQLite', async () => {
  const { root, store } = createStore();
  await store.init();
  const session = (sessionId, startTimeUtc) => ({ sessionId, channelId: 'c', channelName: 'C', channelGroup: '', startTimeUtc, endTimeUtc: startTimeUtc, bytesConsumed: 0 });
  for (const [id, time] of [['old', '2025-01-01T00:00:00.000Z'], ['edge', '2026-01-01T00:00:00.000Z'], ['new', '2026-06-01T00:00:00.000Z']]) {
    await store.appendHistory(session(id, time));
  }
  const database = new DatabaseSync(path.join(root, 'freaky-iptv.sqlite'));
  database.exec(`CREATE TRIGGER reject_history_insert BEFORE INSERT ON history BEGIN SELECT RAISE(ABORT, 'prune must not rewrite'); END;`);
  database.close();
  assert.equal(await store.pruneHistory('2026-01-01T00:00:00.000Z'), 1);
  assert.deepEqual((await store.loadHistory()).map(item => item.sessionId), ['edge', 'new']);
  await assert.rejects(store.pruneHistory('not a date'), /Invalid history cutoff/);
  const info = await store.historyInfo();
  assert.ok(info.bytes > 0);
  assert.equal(info.updatedAtUtc, '2026-06-01T00:00:00.000Z');
});

it('checks integrity on demand, keeps a verified backup and recovers history from it', async () => {
  const { root, store } = createStore();
  await store.init();
  await store.appendHistory({ sessionId: 'kept', channelId: 'c', channelName: 'C', channelGroup: '', startTimeUtc: '2026-01-01T00:00:00.000Z', endTimeUtc: '2026-01-01T00:00:00.000Z', bytesConsumed: 0 });
  const { encrypt } = mockOsStorage();
  await store.setCacheBytes(new TextEncoder().encode('{"channels":[]}'), 'news', encrypt);
  const result = await store.maintenance();
  assert.equal(result.healthy, true);
  assert.equal(result.backedUp, true);
  const databasePath = path.join(root, 'freaky-iptv.sqlite');
  assert.ok(fs.existsSync(`${databasePath}.bak`));
  const backup = new DatabaseSync(`${databasePath}.bak`, { readOnly: true });
  try {
    assert.equal(backup.prepare("SELECT count(*) AS count FROM sqlite_master WHERE name = 'cache_store'").get().count, 0);
  } finally { backup.close(); }
  assert.equal((await store.maintenance()).backedUp, false, 'backups are rotated at most daily');
  const health = await store.storageHealth();
  assert.equal(health.healthy, true);
  assert.ok(health.databaseBytes > 0);
  await store.close();

  for (const suffix of ['-wal', '-shm']) fs.rmSync(databasePath + suffix, { force: true });
  fs.writeFileSync(databasePath, 'not a database '.repeat(512));
  const init = await store.init();
  assert.equal(init.recoveryNotice.kind, 'sqlite-recovered');
  assert.match(init.recoveryNotice.message, /verified backup/);
  assert.deepEqual((await store.loadHistory()).map(item => item.sessionId), ['kept']);
});

it('checkpoints the WAL and closes SQLite before stopping the worker', async () => {
  const { root, store } = createStore();
  await store.init();
  await store.appendHistory({ sessionId: 'wal', startTimeUtc: '2026-01-01T00:00:00.000Z' });
  await store.close();
  const wal = path.join(root, 'freaky-iptv.sqlite-wal');
  assert.equal(fs.existsSync(wal) ? fs.statSync(wal).size : 0, 0);
  const database = new DatabaseSync(path.join(root, 'freaky-iptv.sqlite'), { readOnly: true });
  try {
    assert.equal(database.prepare('SELECT count(*) AS count FROM history').get().count, 1);
  } finally { database.close(); }
});

it('returns null for a missing cache but rejects a saved cache that cannot be read', async () => {
  const { root, store } = createStore();
  await store.init();
  const { encrypt, decrypt } = mockOsStorage();
  assert.equal(await store.getCacheBytes('news', decrypt), null, 'no cache');
  await store.setCacheBytes(new TextEncoder().encode('{"channels":[]}'), 'news', encrypt);
  await assert.rejects(store.getCacheBytes('news', () => { throw new Error('Locked'); }), /could not be read/);
  await assert.rejects(store.getCacheBytes('news', () => Buffer.alloc(32).toString('base64')), /could not be read/);
  const database = new DatabaseSync(path.join(root, 'freaky-iptv.sqlite'));
  try {
    database.exec("UPDATE cache_store SET body = zeroblob(16) WHERE key = 'cache:news'");
  } finally { database.close(); }
  await assert.rejects(store.getCacheBytes('news', decrypt), /could not be read/);
  assert.equal(await store.getCache('news', decrypt), null, 'the object path still refreshes from the source');
});

it('reads the new cache when it is replaced while its key is being unwrapped', async () => {
  const { store } = createStore();
  await store.init();
  const { encrypt, decrypt } = mockOsStorage();
  await store.setCacheBytes(new TextEncoder().encode('{"channels":[1]}'), 'news', encrypt);
  let replaced = false;
  const slowDecrypt = async wrapped => {
    if (!replaced) {
      replaced = true;
      await store.setCacheBytes(new TextEncoder().encode('{"channels":[2]}'), 'news', encrypt);
    }
    return decrypt(wrapped);
  };
  assert.equal(Buffer.from(await store.getCacheBytes('news', slowDecrypt)).toString(), '{"channels":[2]}');
});

for (const [label, remove] of [
  ['clearing history', store => store.clearHistory()],
  ['retention pruning', store => store.pruneHistory('2026-06-01T00:00:00.000Z')]
]) {
  it(`does not bring back sessions removed by ${label} when the database is recovered`, async () => {
    const { root, store } = createStore();
    await store.init();
    const session = (sessionId, startTimeUtc) => ({ sessionId, channelId: 'c', channelName: 'C', channelGroup: '', startTimeUtc, endTimeUtc: startTimeUtc, bytesConsumed: 0 });
    await store.appendHistory(session('removed', '2026-01-01T00:00:00.000Z'));
    await store.saveReminders([{ id: 'kept-reminder', channelId: 'c', programmeStartUtc: '2099-01-01T00:00:00.000Z', programmeTitle: 'Show', leadMinutes: 5 }]);
    assert.equal((await store.maintenance()).backedUp, true);
    await remove(store);
    assert.deepEqual(await store.loadHistory(), []);
    await store.close();

    const databasePath = path.join(root, 'freaky-iptv.sqlite');
    for (const suffix of ['-wal', '-shm']) fs.rmSync(databasePath + suffix, { force: true });
    fs.writeFileSync(databasePath, 'not a database '.repeat(512));
    const init = await store.init();
    assert.equal(init.recoveryNotice.kind, 'sqlite-recovered');
    assert.deepEqual(await store.loadHistory(), [], 'the removed session stays removed');
    assert.deepEqual((await store.loadReminders()).map(item => item.id), ['kept-reminder'], 'other data is still recovered');
  });
}
