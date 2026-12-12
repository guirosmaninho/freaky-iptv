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
let databasePath = workerData.databasePath;
let recoveryNotice = null;

function ensureDatabase() {
  if (database) return database;
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });

  try {
    database = new DatabaseSync(databasePath);
    const check = database.prepare('PRAGMA quick_check').get();
    if (!check || check.quick_check !== 'ok') throw new Error('SQLite quick_check failed.');
  } catch (error) {
    try { database?.close(); } catch {}
    database = null;
    const corruptPath = `${databasePath}.corrupt-${Date.now()}`;
    if (fs.existsSync(databasePath)) fs.renameSync(databasePath, corruptPath);
    const backupPath = `${databasePath}.bak`;
    if (fs.existsSync(backupPath)) {
      fs.copyFileSync(backupPath, databasePath);
      database = new DatabaseSync(databasePath);
    } else {
      database = new DatabaseSync(databasePath);
    }
    recoveryNotice = {
      kind: 'sqlite-recovered',
      message: 'The local data database was recovered after a health check failed.',
      quarantinedPath: path.basename(corruptPath)
    };
  }

  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA secure_delete = ON;
    CREATE TABLE IF NOT EXISTS kv_store (
      key TEXT PRIMARY KEY NOT NULL,
      value TEXT NOT NULL,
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
  `);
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

// Keep large provider snapshots off the main thread. Only the main process
// can unwrap the one-use cache key with the OS credential store.
function sealCache({ key, snapshot, protection }) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', protection.key, nonce);
  cipher.setAAD(Buffer.from(key));
  const body = Buffer.concat([cipher.update(JSON.stringify(snapshot)), cipher.final()]);
  return {
    wrappedKey: protection.wrappedKey, nonce: nonce.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'), body: body.toString('base64')
  };
}

function openCache({ key, secret }) {
  const value = getValue(key);
  if (!value?.wrappedKey || !secret) return null;
  try {
    const cipher = crypto.createDecipheriv('aes-256-gcm', secret, Buffer.from(value.nonce, 'base64'));
    cipher.setAAD(Buffer.from(key));
    cipher.setAuthTag(Buffer.from(value.tag, 'base64'));
    return JSON.parse(Buffer.concat([cipher.update(value.body, 'base64'), cipher.final()]).toString());
  } catch {
    // Invalidated, corrupted or concurrently replaced cache. Refresh from source.
    return null;
  }
}

function runInTransaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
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
    } catch {}
  }
  setValue('json-migration-v1-complete', true);
}

function legacyCacheKeys({ legacyCacheFile }) {
  const state = getValue('cache-protection-v2');
  if (state === true) return null;
  if (state === 'checkpoint') return [];
  const keys = ensureDatabase().prepare(`
    SELECT key FROM kv_store WHERE (key = 'cache' OR key GLOB 'cache:*')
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
        db.prepare(`
          INSERT INTO kv_store(key, value, updated_at_utc) VALUES (?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value
        `).run(key, JSON.stringify(sealCache({ key, snapshot, protection })), snapshot.savedAtUtc || new Date().toISOString());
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

function loadHistory() {
  return ensureDatabase().prepare('SELECT payload FROM history ORDER BY started_at_utc ASC').all()
    .flatMap(row => {
      try { return [JSON.parse(row.payload)]; } catch { return []; }
    });
}

function saveHistory(sessions) {
  const db = ensureDatabase();
  const remove = db.prepare('DELETE FROM history');
  const insert = db.prepare('INSERT INTO history(session_id, started_at_utc, payload) VALUES (?, ?, ?)');
  runInTransaction(db, () => {
    remove.run();
    for (let index = 0; index < sessions.length; index += 1) {
      const session = sessions[index];
      const startedAtUtc = typeof session?.startTimeUtc === 'string'
        ? session.startTimeUtc
        : typeof session?.StartTime === 'string' ? session.StartTime : new Date(0).toISOString();
      const sessionId = typeof session?.sessionId === 'string' && session.sessionId
        ? session.sessionId : `${startedAtUtc}:${index}`;
      insert.run(sessionId, startedAtUtc, JSON.stringify(session));
    }
  });
}

function appendHistory(session) {
  const startedAtUtc = typeof session?.startTimeUtc === 'string'
    ? session.startTimeUtc
    : typeof session?.StartTime === 'string' ? session.StartTime : new Date(0).toISOString();
  const sessionId = typeof session?.sessionId === 'string' && session.sessionId
    ? session.sessionId : startedAtUtc;
  ensureDatabase().prepare(`
    INSERT INTO history(session_id, started_at_utc, payload) VALUES (?, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET
      started_at_utc = excluded.started_at_utc,
      payload = excluded.payload
  `).run(sessionId, startedAtUtc, JSON.stringify(session));
}

function saveReminders(reminders) {
  const db = ensureDatabase();
  const remove = db.prepare('DELETE FROM reminders');
  const insert = db.prepare('INSERT INTO reminders(id, starts_at_utc, payload) VALUES (?, ?, ?)');
  runInTransaction(db, () => {
    remove.run();
    for (const reminder of reminders) insert.run(reminder.id, reminder.programmeStartUtc, JSON.stringify(reminder));
  });
}

function handle(action, payload) {
  switch (action) {
    case 'init':
      ensureDatabase();
      migrateJsonIfNeeded(payload.legacyHistoryFile, payload.legacyCacheFile);
      return { recoveryNotice };
    case 'cache-key': return ensureDatabase().prepare(
      "SELECT json_extract(value, '$.wrappedKey') AS wrapped FROM kv_store WHERE key = ?"
    ).get(payload)?.wrapped;
    case 'legacy-cache-keys': return legacyCacheKeys(payload);
    case 'migrate-caches': return migrateCaches(payload);
    case 'get-cache': return openCache(payload);
    case 'set-cache': setValue(payload.key, sealCache(payload)); return true;
    case 'cache-info': return ensureDatabase().prepare(`
      SELECT COALESCE(SUM(octet_length(value)), 0) AS bytes,
        COALESCE(MAX(updated_at_utc), '') AS updatedAtUtc
      FROM kv_store WHERE key = 'cache' OR key GLOB 'cache:*'
    `).get();
    case 'remove-playlist-caches': {
      const db = ensureDatabase();
      const remove = db.prepare('DELETE FROM kv_store WHERE key = ?');
      runInTransaction(db, () => {
        for (const key of payload) remove.run(key);
      });
      return true;
    }
    case 'clear-cache': ensureDatabase().prepare("DELETE FROM kv_store WHERE key = 'cache' OR key GLOB 'cache:*'").run(); return true;
    case 'load-history': return loadHistory();
    case 'save-history': saveHistory(payload); return true;
    case 'append-history': appendHistory(payload); return true;
    case 'clear-history': saveHistory([]); return true;
    case 'load-reminders': return ensureDatabase().prepare('SELECT payload FROM reminders ORDER BY starts_at_utc ASC').all().flatMap(row => { try { return [JSON.parse(row.payload)]; } catch { return []; } });
    case 'save-reminders': saveReminders(payload); return true;
    case 'set-recordings': setValue('recordings-index', payload); return true;
    case 'get-recordings': return getValue('recordings-index', []);
    case 'storage-health': {
      const check = ensureDatabase().prepare('PRAGMA quick_check').get();
      const stats = fs.statSync(databasePath);
      return { healthy: check?.quick_check === 'ok', databaseBytes: stats.size, recoveryNotice };
    }
    default: throw new Error(`Unknown data worker action '${action}'.`);
  }
}

parentPort.on('message', ({ id, action, payload }) => {
  try {
    parentPort.postMessage({ id, ok: true, result: handle(action, payload) });
  } catch (error) {
    parentPort.postMessage({ id, ok: false, error: error instanceof Error ? error.message : 'Data worker operation failed.' });
  }
});
