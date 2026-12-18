/*
 * The built-in node:sqlite API is synchronous.  This worker is the only
 * process allowed to open the application database, so imports and aggregate
 * queries cannot stall Electron's main process.
 */
const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

let database = null;
const databasePath = workerData.databasePath;
const backupPath = `${databasePath}.bak`;
// Written when a background integrity check fails; the next launch runs the
// full check (and recovery) before the database is used again.
const checkMarkerPath = `${databasePath}.needs-check`;
const BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const JOURNAL_SIZE_LIMIT_BYTES = 64 * 1024 * 1024;
const VACUUM_SIZE_LIMIT_BYTES = 512 * 1024 * 1024;
const BACKUP_TABLES = ['history', 'reminders', 'recordings', 'source_revisions'];
let recoveryNotice = null;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS kv_store (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL,
    updated_at_utc TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS cache_store (
    key TEXT PRIMARY KEY NOT NULL,
    wrapped_key TEXT NOT NULL,
    nonce BLOB NOT NULL,
    tag BLOB NOT NULL,
    body BLOB NOT NULL,
    updated_at_utc TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS history (
    session_id TEXT PRIMARY KEY NOT NULL,
    started_at_utc TEXT NOT NULL,
    payload TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS history_started_at_idx ON history(started_at_utc DESC);
  CREATE TABLE IF NOT EXISTS reminders (
    id TEXT PRIMARY KEY NOT NULL,
    starts_at_utc TEXT NOT NULL,
    payload TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS reminders_starts_at_idx ON reminders(starts_at_utc);
  CREATE TABLE IF NOT EXISTS recordings (
    id TEXT PRIMARY KEY NOT NULL,
    updated_at_utc TEXT NOT NULL,
    payload TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS source_revisions (
    kind TEXT PRIMARY KEY NOT NULL,
    revision INTEGER NOT NULL,
    payload TEXT NOT NULL,
    updated_at_utc TEXT NOT NULL
  );
`;

function quickCheck(db) {
  const check = db.prepare('PRAGMA quick_check').get();
  return check?.quick_check === 'ok';
}

// Closes the handle when setup fails: Windows cannot rename or replace a
// database file that is still open, which recovery needs to do.
function openDatabase(file) {
  const db = new DatabaseSync(file);
  try {
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA secure_delete = ON;
      PRAGMA journal_size_limit = ${JOURNAL_SIZE_LIMIT_BYTES};
    `);
    db.exec(SCHEMA);
    return db;
  } catch (error) {
    try { db.close(); } catch { /* The handle is already unusable. */ }
    throw error;
  }
}

function checkCopy(file, options = {}) {
  const copy = new DatabaseSync(file, options);
  try { return quickCheck(copy); } finally { copy.close(); }
}

function restoreFromBackup(db) {
  if (!fs.existsSync(backupPath)) return false;
  try {
    if (!checkCopy(backupPath, { readOnly: true })) return false;
    db.prepare('ATTACH DATABASE ? AS backup').run(backupPath);
    try {
      runInTransaction(db, () => {
        for (const table of BACKUP_TABLES) {
          const exists = db.prepare("SELECT 1 FROM backup.sqlite_master WHERE type = 'table' AND name = ?").get(table);
          if (exists) db.exec(`INSERT OR IGNORE INTO main.${table} SELECT * FROM backup.${table}`);
        }
        const kv = db.prepare("SELECT 1 FROM backup.sqlite_master WHERE type = 'table' AND name = 'kv_store'").get();
        if (kv) db.exec('INSERT OR IGNORE INTO main.kv_store SELECT * FROM backup.kv_store');
      });
    } finally {
      db.exec('DETACH DATABASE backup');
    }
    return true;
  } catch {
    return false;
  }
}

function ensureDatabase() {
  if (database) return database;
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });

  try {
    database = openDatabase(databasePath);
    // A cheap open check reads the header and schema. The full quick_check
    // runs in the background, or here when a previous check failed.
    database.prepare('PRAGMA schema_version').get();
    if (fs.existsSync(checkMarkerPath)) {
      if (!quickCheck(database)) throw new Error('SQLite quick_check failed.');
      fs.rmSync(checkMarkerPath, { force: true });
    }
  } catch {
    try { database?.close(); } catch { /* The handle is already unusable. */ }
    database = null;
    const corruptPath = `${databasePath}.corrupt-${Date.now()}`;
    if (fs.existsSync(databasePath)) fs.renameSync(databasePath, corruptPath);
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(databasePath + suffix)) fs.renameSync(databasePath + suffix, corruptPath + suffix);
    }
    database = openDatabase(databasePath);
    const restoredFromBackup = restoreFromBackup(database);
    fs.rmSync(checkMarkerPath, { force: true });
    recoveryNotice = {
      kind: 'sqlite-recovered',
      message: restoredFromBackup
        ? 'The local data database was recovered from its last verified backup after a health check failed.'
        : 'The local data database was recovered after a health check failed.',
      quarantinedPath: path.basename(corruptPath)
    };
  }
  return database;
}

function getValue(key, fallback = null) {
  const row = ensureDatabase().prepare('SELECT value FROM kv_store WHERE key = ?').get(key);
  if (!row) return fallback;
  try { return JSON.parse(row.value); } catch { return fallback; }
}

function setValue(key, value) {
  ensureDatabase().prepare(`
    INSERT INTO kv_store(key, value, updated_at_utc) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at_utc = excluded.updated_at_utc
  `).run(key, JSON.stringify(value), new Date().toISOString());
}

function runInTransaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* The original error is more useful. */ }
    throw error;
  }
}

// --- Playlist caches -------------------------------------------------------
// Keep large provider snapshots off the main thread. Only the main process
// can unwrap the one-use cache key with the OS credential store.

const STREAM_ID_FIELD = /(?<!\\)"streamId"\s*:/;

function toBuffer(bytes) {
  if (Buffer.isBuffer(bytes)) return bytes;
  if (bytes instanceof Uint8Array) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes instanceof ArrayBuffer) return Buffer.from(bytes);
  throw new TypeError('Cache bytes must be binary.');
}

function sealBytes(key, plaintext, protection) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', toBuffer(protection.key), nonce);
  cipher.setAAD(Buffer.from(key));
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { wrappedKey: protection.wrappedKey, nonce, tag: cipher.getAuthTag(), body };
}

function openSealed(key, secret, { nonce, tag, body }) {
  const cipher = crypto.createDecipheriv('aes-256-gcm', toBuffer(secret), toBuffer(nonce));
  cipher.setAAD(Buffer.from(key));
  cipher.setAuthTag(toBuffer(tag));
  return Buffer.concat([cipher.update(toBuffer(body)), cipher.final()]);
}

function storeSealed(db, key, sealed, updatedAtUtc = new Date().toISOString()) {
  db.prepare(`
    INSERT INTO cache_store(key, wrapped_key, nonce, tag, body, updated_at_utc) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET wrapped_key = excluded.wrapped_key, nonce = excluded.nonce,
      tag = excluded.tag, body = excluded.body, updated_at_utc = excluded.updated_at_utc
  `).run(key, sealed.wrappedKey, sealed.nonce, sealed.tag, sealed.body, updatedAtUtc);
  db.prepare('DELETE FROM kv_store WHERE key = ?').run(key);
}

function setCacheBytes({ key, bytes, protection, rejectStreamIds }) {
  const plaintext = toBuffer(bytes);
  // Only Xtream sources may store stream ids (credentials are rebuilt from them).
  if (rejectStreamIds && STREAM_ID_FIELD.test(plaintext.toString('latin1'))) return false;
  const db = ensureDatabase();
  runInTransaction(db, () => storeSealed(db, key, sealBytes(key, plaintext, protection)));
  return true;
}

function wrappedCacheKey(key) {
  const db = ensureDatabase();
  const row = db.prepare('SELECT wrapped_key FROM cache_store WHERE key = ?').get(key);
  if (row) return row.wrapped_key;
  return db.prepare("SELECT json_extract(value, '$.wrappedKey') AS wrapped FROM kv_store WHERE key = ? AND json_valid(value)")
    .get(key)?.wrapped;
}

// Thrown when the cache was replaced between unwrapping its key and reading
// it. The main process retries with the new key.
const CACHE_KEY_CHANGED = 'Cache key changed.';

/**
 * Returns the snapshot bytes, or null when no cache exists. With `strict`,
 * a cache that exists but cannot be opened throws instead of looking absent.
 */
function getCacheBytes({ key, secret, wrappedKey, strict = false }) {
  if (!secret) return null;
  const db = ensureDatabase();
  const row = db.prepare('SELECT wrapped_key, nonce, tag, body FROM cache_store WHERE key = ?').get(key);
  try {
    if (row) {
      if (strict && typeof wrappedKey === 'string' && row.wrapped_key !== wrappedKey) throw new Error(CACHE_KEY_CHANGED);
      return openSealed(key, secret, row);
    }
    // Caches written before version 1.4 kept base64 fields inside a JSON row.
    const legacy = getValue(key);
    if (!legacy?.wrappedKey) return null;
    if (strict && typeof wrappedKey === 'string' && legacy.wrappedKey !== wrappedKey) throw new Error(CACHE_KEY_CHANGED);
    const plaintext = openSealed(key, secret, {
      nonce: Buffer.from(legacy.nonce, 'base64'),
      tag: Buffer.from(legacy.tag, 'base64'),
      body: Buffer.from(legacy.body, 'base64')
    });
    const updatedAtUtc = db.prepare('SELECT updated_at_utc FROM kv_store WHERE key = ?').get(key)?.updated_at_utc;
    runInTransaction(db, () => storeSealed(db, key, sealBytes(key, plaintext, { key: secret, wrappedKey: legacy.wrappedKey }), updatedAtUtc));
    return plaintext;
  } catch (error) {
    if (strict) throw error instanceof Error && error.message === CACHE_KEY_CHANGED ? error : new Error('Cache could not be read.');
    // Invalidated, corrupted or concurrently replaced cache. Refresh from source.
    return null;
  }
}

function cacheKeyFilter(column = 'key') {
  return `(${column} = 'cache' OR ${column} GLOB 'cache:*')`;
}

function legacyCacheKeys({ legacyCacheFile }) {
  const state = getValue('cache-protection-v2');
  if (state === true) return null;
  if (state === 'checkpoint') return [];
  const keys = ensureDatabase().prepare(`
    SELECT key FROM kv_store WHERE ${cacheKeyFilter()}
      AND CASE WHEN json_valid(value) THEN json_type(value, '$.wrappedKey') IS NULL ELSE 1 END
  `).all().map(row => row.key);
  if (legacyCacheFile && getValue('import-json-cache') && !keys.includes('cache') && !getValue('cache')) {
    keys.push('cache');
  }
  return keys;
}

function migrateCaches({ entries, legacyCacheFile }) {
  const db = ensureDatabase();
  runInTransaction(db, () => {
    for (const { key, protection } of entries) {
      let snapshot = getValue(key);
      if (snapshot?.wrappedKey) continue;
      if (!snapshot && key === 'cache' && getValue('import-json-cache') && fs.existsSync(legacyCacheFile)) {
        const raw = fs.readFileSync(legacyCacheFile, 'utf8');
        try { snapshot = JSON.parse(raw); } catch { /* Discard an invalid cache. */ }
      }
      // Only known M3U profiles had plaintext caches. Never authenticate
      // unexpected plaintext for Xtream or reintroduce a deleted profile.
      if (protection && Array.isArray(snapshot?.channels) && !snapshot.channels.some(channel => channel?.streamId)) {
        // Changing how a cache is stored does not refresh its source.
        storeSealed(db, key, sealBytes(key, Buffer.from(JSON.stringify(snapshot)), protection),
          typeof snapshot.savedAtUtc === 'string' ? snapshot.savedAtUtc : new Date().toISOString());
      } else {
        db.prepare('DELETE FROM kv_store WHERE key = ?').run(key);
      }
    }
    setValue('import-json-cache', false);
    setValue('cache-protection-v2', 'checkpoint');
  });
  // secure_delete clears replaced pages. Also drop old WAL frames before
  // declaring success, retrying after interrupted upgrades or busy readers.
  if (db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy) throw new Error('Cache checkpoint busy.');
  if (legacyCacheFile && fs.existsSync(legacyCacheFile)) fs.unlinkSync(legacyCacheFile);
  setValue('cache-protection-v2', true);
}

function removeCaches(keys) {
  const db = ensureDatabase();
  const removeBlob = db.prepare('DELETE FROM cache_store WHERE key = ?');
  const removeLegacy = db.prepare('DELETE FROM kv_store WHERE key = ?');
  runInTransaction(db, () => {
    for (const key of keys) {
      removeBlob.run(key);
      removeLegacy.run(key);
    }
  });
  reclaimSpace(db);
  return true;
}

function clearCaches() {
  const db = ensureDatabase();
  runInTransaction(db, () => {
    db.exec(`DELETE FROM cache_store; DELETE FROM kv_store WHERE ${cacheKeyFilter()};`);
  });
  reclaimSpace(db);
  return true;
}

function cacheInfo() {
  const db = ensureDatabase();
  const current = db.prepare(`
    SELECT COALESCE(SUM(length(body)), 0) AS bytes, COALESCE(MAX(updated_at_utc), '') AS updatedAtUtc FROM cache_store
  `).get();
  const legacy = db.prepare(`
    SELECT COALESCE(SUM(octet_length(value)), 0) AS bytes, COALESCE(MAX(updated_at_utc), '') AS updatedAtUtc
    FROM kv_store WHERE ${cacheKeyFilter()}
  `).get();
  return {
    bytes: Number(current.bytes) + Number(legacy.bytes),
    updatedAtUtc: [current.updatedAtUtc, legacy.updatedAtUtc].sort().at(-1) || ''
  };
}

// --- History, reminders and recordings -------------------------------------

function sessionStart(session) {
  return typeof session?.startTimeUtc === 'string'
    ? session.startTimeUtc
    : typeof session?.StartTime === 'string' ? session.StartTime : new Date(0).toISOString();
}

function loadHistory() {
  return ensureDatabase().prepare('SELECT payload FROM history ORDER BY started_at_utc ASC').all()
    .flatMap(row => {
      try { return [JSON.parse(row.payload)]; } catch { return []; }
    });
}

function replaceHistoryRows(db, sessions) {
  const insert = db.prepare('INSERT OR REPLACE INTO history(session_id, started_at_utc, payload) VALUES (?, ?, ?)');
  db.prepare('DELETE FROM history').run();
  for (let index = 0; index < sessions.length; index += 1) {
    const session = sessions[index];
    const startedAtUtc = sessionStart(session);
    const sessionId = typeof session?.sessionId === 'string' && session.sessionId
      ? session.sessionId : `${startedAtUtc}:${index}`;
    insert.run(sessionId, startedAtUtc, JSON.stringify(session));
  }
}

function replaceReminderRows(db, reminders) {
  const insert = db.prepare('INSERT INTO reminders(id, starts_at_utc, payload) VALUES (?, ?, ?)');
  db.prepare('DELETE FROM reminders').run();
  for (const reminder of reminders) insert.run(reminder.id, reminder.programmeStartUtc, JSON.stringify(reminder));
}

// Replaces every row. Only backup import and legacy normalization use this.
function saveHistory(sessions) {
  const db = ensureDatabase();
  runInTransaction(db, () => replaceHistoryRows(db, sessions));
}

// Backup import: all or nothing.
function importData({ history, reminders }) {
  if (!Array.isArray(history) || !Array.isArray(reminders)) throw new TypeError('Invalid import.');
  const db = ensureDatabase();
  runInTransaction(db, () => {
    replaceHistoryRows(db, history);
    replaceReminderRows(db, reminders);
    db.exec(`DELETE FROM cache_store; DELETE FROM kv_store WHERE ${cacheKeyFilter()};`);
  });
  reclaimSpace(db);
  return true;
}

function appendHistory(session) {
  const startedAtUtc = sessionStart(session);
  const sessionId = typeof session?.sessionId === 'string' && session.sessionId
    ? session.sessionId : startedAtUtc;
  ensureDatabase().prepare(`
    INSERT INTO history(session_id, started_at_utc, payload) VALUES (?, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET
      started_at_utc = excluded.started_at_utc,
      payload = excluded.payload
  `).run(sessionId, startedAtUtc, JSON.stringify(session));
}

function pruneHistory(beforeUtcIso) {
  if (typeof beforeUtcIso !== 'string' || !Number.isFinite(Date.parse(beforeUtcIso))) throw new TypeError('Invalid history cutoff.');
  // started_at_utc holds ISO-8601 UTC text, so ordering is lexical.
  const cutoff = new Date(beforeUtcIso).toISOString();
  const db = ensureDatabase();
  const removed = Number(db.prepare('DELETE FROM history WHERE started_at_utc < ?').run(cutoff).changes);
  if (removed > 0) refreshRecoveryBackup(db);
  return removed;
}

function clearHistory() {
  const db = ensureDatabase();
  saveHistory([]);
  refreshRecoveryBackup(db);
  return true;
}

function historyInfo() {
  const row = ensureDatabase().prepare(`
    SELECT COALESCE(SUM(octet_length(payload)), 0) AS bytes, COALESCE(MAX(started_at_utc), '') AS updatedAtUtc FROM history
  `).get();
  return { bytes: Number(row.bytes), updatedAtUtc: row.updatedAtUtc };
}

function saveReminders(reminders) {
  const db = ensureDatabase();
  runInTransaction(db, () => replaceReminderRows(db, reminders));
}

// --- Health and maintenance -------------------------------------------------

function databaseBytes() {
  let bytes = 0;
  for (const suffix of ['', '-wal']) {
    try { bytes += fs.statSync(databasePath + suffix).size; } catch { /* Missing WAL is normal. */ }
  }
  return bytes;
}

function storageHealth() {
  const healthy = quickCheck(ensureDatabase());
  if (!healthy) fs.writeFileSync(checkMarkerPath, new Date().toISOString());
  return { healthy, databaseBytes: databaseBytes(), recoveryNotice };
}

function reclaimSpace(db) {
  if (db.prepare('PRAGMA auto_vacuum').get()?.auto_vacuum === 2) db.exec('PRAGMA incremental_vacuum');
}

function createVerifiedBackup(db, now) {
  const temporary = `${backupPath}.tmp`;
  fs.rmSync(temporary, { force: true });
  db.prepare('ATTACH DATABASE ? AS backup').run(temporary);
  try {
    for (const table of BACKUP_TABLES) db.exec(`CREATE TABLE backup.${table} AS SELECT * FROM main.${table}`);
    // Provider caches are large and can be downloaded again.
    db.exec(`CREATE TABLE backup.kv_store AS SELECT * FROM main.kv_store WHERE NOT ${cacheKeyFilter()}`);
  } finally {
    db.exec('DETACH DATABASE backup');
  }
  let healthy;
  try { healthy = checkCopy(temporary); } catch { healthy = false; }
  if (!healthy) {
    fs.rmSync(temporary, { force: true });
    return false;
  }
  fs.renameSync(temporary, backupPath);
  setValue('backup-created-at-utc', new Date(now).toISOString());
  return true;
}

// Deleted history must not come back from the recovery backup: rebuild it
// now, or remove it when that fails.
function refreshRecoveryBackup(db) {
  if (!fs.existsSync(backupPath)) return;
  let refreshed;
  try { refreshed = createVerifiedBackup(db, Date.now()); } catch { refreshed = false; }
  if (!refreshed) fs.rmSync(backupPath, { force: true });
}

// Runs after startup: integrity check, verified backup, space reclamation.
function maintenance({ now = Date.now() } = {}) {
  const db = ensureDatabase();
  const health = storageHealth();
  if (!health.healthy) return { ...health, backedUp: false };
  if (db.prepare('PRAGMA auto_vacuum').get()?.auto_vacuum !== 2 && databaseBytes() <= VACUUM_SIZE_LIMIT_BYTES) {
    db.exec('PRAGMA auto_vacuum = INCREMENTAL');
    db.exec('VACUUM');
  }
  reclaimSpace(db);
  let backedUp = false;
  const lastBackup = Date.parse(getValue('backup-created-at-utc', '') || '');
  if (!fs.existsSync(backupPath) || !Number.isFinite(lastBackup) || now - lastBackup >= BACKUP_INTERVAL_MS) {
    backedUp = createVerifiedBackup(db, now);
  }
  db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
  return { ...health, backedUp };
}

function closeDatabase() {
  if (!database) return true;
  try {
    database.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
  } finally {
    database.close();
    database = null;
  }
  return true;
}

function migrateJsonIfNeeded(legacyHistoryFile, legacyCacheFile) {
  if (getValue('json-migration-v1-complete', false)) return;
  // Defer reading snapshot.json until a protected key is available. Preserve
  // the old migration marker so cleared caches cannot reappear on upgrade.
  if (legacyCacheFile && fs.existsSync(legacyCacheFile)) setValue('import-json-cache', true);
  if (legacyHistoryFile && fs.existsSync(legacyHistoryFile)) {
    try {
      const history = JSON.parse(fs.readFileSync(legacyHistoryFile, 'utf8'));
      if (Array.isArray(history)) saveHistory(history);
    } catch { /* An unreadable legacy history file is left in place. */ }
  }
  setValue('json-migration-v1-complete', true);
}

function transferable(buffer) {
  if (!buffer) return { value: null };
  const copy = new Uint8Array(buffer.byteLength);
  copy.set(buffer);
  return { value: copy, transfer: [copy.buffer] };
}

function handle(action, payload) {
  switch (action) {
    case 'init':
      ensureDatabase();
      migrateJsonIfNeeded(payload.legacyHistoryFile, payload.legacyCacheFile);
      return { recoveryNotice };
    case 'cache-key': return wrappedCacheKey(payload);
    case 'legacy-cache-keys': return legacyCacheKeys(payload);
    case 'migrate-caches': return migrateCaches(payload);
    case 'get-cache-bytes': return transferable(getCacheBytes(payload));
    case 'get-cache': {
      const bytes = getCacheBytes(payload);
      if (!bytes) return null;
      try { return JSON.parse(bytes.toString('utf8')); } catch { return null; }
    }
    case 'set-cache-bytes': return setCacheBytes(payload);
    case 'set-cache': {
      const json = JSON.stringify(payload.snapshot);
      if (typeof json !== 'string') throw new TypeError('Cache snapshot is not serializable.');
      if (payload.maxBytes && Buffer.byteLength(json) > payload.maxBytes) throw new RangeError('Cache snapshot is too large.');
      return setCacheBytes({ ...payload, bytes: Buffer.from(json) });
    }
    case 'cache-info': return cacheInfo();
    case 'remove-playlist-caches': return removeCaches(payload);
    case 'clear-cache': return clearCaches();
    case 'load-history': return loadHistory();
    case 'save-history': saveHistory(payload); return true;
    case 'import-data': return importData(payload);
    case 'append-history': appendHistory(payload); return true;
    case 'prune-history': return pruneHistory(payload);
    case 'history-info': return historyInfo();
    case 'clear-history': return clearHistory();
    case 'load-reminders': return ensureDatabase().prepare('SELECT payload FROM reminders ORDER BY starts_at_utc ASC').all().flatMap(row => { try { return [JSON.parse(row.payload)]; } catch { return []; } });
    case 'save-reminders': saveReminders(payload); return true;
    case 'set-recordings': setValue('recordings-index', payload); return true;
    case 'get-recordings': return getValue('recordings-index', []);
    case 'storage-health': return storageHealth();
    case 'maintenance': return maintenance(payload);
    case 'close': return closeDatabase();
    default: throw new Error(`Unknown data worker action '${action}'.`);
  }
}

const RESULT_WITH_TRANSFER = new Set(['get-cache-bytes']);

parentPort.on('message', ({ id, action, payload }) => {
  try {
    const result = handle(action, payload);
    if (RESULT_WITH_TRANSFER.has(action)) {
      parentPort.postMessage({ id, ok: true, result: result.value }, result.transfer || []);
    } else {
      parentPort.postMessage({ id, ok: true, result });
    }
  } catch (error) {
    parentPort.postMessage({ id, ok: false, error: error instanceof Error ? error.message : 'Data worker operation failed.' });
  }
});
