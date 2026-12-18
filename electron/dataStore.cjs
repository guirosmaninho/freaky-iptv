const { randomBytes } = require('node:crypto');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { LEGACY_PLAYLIST_ID } = require('./playlistProfiles.cjs');

// Worker scripts cannot be loaded from inside an ASAR archive.
function resolveWorkerPath(directory = __dirname, fileName = 'dataWorker.cjs') {
  return path.join(directory.replace(/([/\\])app\.asar(?=[/\\]|$)/, '$1app.asar.unpacked'), fileName);
}

const cacheKey = id => !id || id === LEGACY_PLAYLIST_ID ? 'cache' : `cache:${id}`;
const WRAPPED_KEY_PREFIX = 'v2:safeStorage:';

async function cacheProtection(encrypt) {
  const key = randomBytes(32);
  const wrappedKey = await encrypt?.(key.toString('base64'));
  if (typeof wrappedKey !== 'string' || !wrappedKey.startsWith(WRAPPED_KEY_PREFIX)) throw new Error('Cache protection unavailable.');
  return { key, wrappedKey };
}

// Hand the worker its own copy of the bytes without cloning them twice.
function transferableBytes(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('Cache bytes must be a Uint8Array.');
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && !(bytes.buffer instanceof SharedArrayBuffer)) {
    return bytes;
  }
  return new Uint8Array(bytes);
}

function createDataStore({ dataDir, legacyHistoryFile, legacyCacheFile }) {
  let worker = null;
  let sequence = 0;
  const pending = new Map();

  function rejectPending(error) {
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  }

  function ensureWorker() {
    if (worker) return worker;
    const currentWorker = new Worker(resolveWorkerPath(), {
      workerData: { databasePath: path.join(dataDir, 'freaky-iptv.sqlite') }
    });
    worker = currentWorker;
    currentWorker.on('message', message => {
      if (worker !== currentWorker) return;
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      if (message.ok) request.resolve(message.result);
      else request.reject(new Error(message.error));
    });
    currentWorker.on('error', error => {
      if (worker !== currentWorker) return;
      worker = null;
      rejectPending(error);
    });
    currentWorker.on('exit', code => {
      if (worker !== currentWorker) return;
      // Reject pending requests on a clean exit too: otherwise callers hang
      // forever if the worker exits with code 0 while requests are in flight.
      rejectPending(new Error(`Data worker exited with code ${code}.`));
      worker = null;
    });
    return worker;
  }

  function send(action, payload, transfer = []) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try { ensureWorker().postMessage({ id, action, payload }, transfer); }
      catch (error) { pending.delete(id); reject(error); }
    });
  }

  // While database files are copied or replaced, new requests wait here
  // instead of reopening SQLite underneath the file operation.
  let gate = null;

  async function request(action, payload, transfer = []) {
    while (gate) await gate;
    return send(action, payload, transfer);
  }

  async function stopWorker() {
    const current = worker;
    if (!current) return;
    // Checkpoint the WAL and close SQLite before the thread goes away.
    // Requests already sent are answered first: the worker handles them in order.
    try { await send('close'); } catch { /* Terminate regardless. */ }
    if (worker === current) worker = null;
    await current.terminate();
  }

  /** Closes SQLite, runs `work` (for example copying or restoring the database
   *  files) and only then lets requests reopen it. */
  async function withDatabaseClosed(work) {
    while (gate) await gate;
    let release;
    gate = new Promise(resolve => { release = resolve; });
    try {
      await stopWorker();
      return await work();
    } finally {
      gate = null;
      release();
    }
  }

  async function unwrapCacheKey(key, decrypt) {
    if (!decrypt) return null;
    const wrapped = await request('cache-key', key);
    if (typeof wrapped !== 'string' || !wrapped.startsWith(WRAPPED_KEY_PREFIX)) return null;
    try {
      return Buffer.from(await decrypt(wrapped), 'base64');
    } catch {
      return null;
    }
  }

  // Missing caches resolve to null; a cache that exists but cannot be
  // unwrapped or opened rejects, so callers can report it as unreadable.
  async function readCacheBytesStrict(key, decrypt) {
    for (let attempt = 0; ; attempt += 1) {
      const wrapped = await request('cache-key', key);
      if (wrapped === null || wrapped === undefined) return null;
      if (!decrypt || typeof wrapped !== 'string' || !wrapped.startsWith(WRAPPED_KEY_PREFIX)) throw new Error('Cache could not be read.');
      let secret;
      try {
        secret = Buffer.from(String(await decrypt(wrapped)), 'base64');
      } catch {
        throw new Error('Cache could not be read.');
      }
      try {
        return await request('get-cache-bytes', { key, secret, wrappedKey: wrapped, strict: true });
      } catch (error) {
        // A save replaced the cache between the two requests: read the new one.
        if (attempt < 2 && error instanceof Error && error.message === 'Cache key changed.') continue;
        throw new Error('Cache could not be read.', { cause: error });
      }
    }
  }

  return {
    init: () => request('init', { legacyHistoryFile, legacyCacheFile }),
    async migrateCaches(getPlaylists, encrypt) {
      const keys = await request('legacy-cache-keys', { legacyCacheFile });
      if (!keys) return;
      // Resolve profiles only when needed. A locked keychain must not cause
      // inactive profiles to be mistaken for removed ones.
      const allowed = new Set(keys.length ? (await getPlaylists())
        .filter(source => source.type !== 'xtream').map(source => cacheKey(source.id)) : []);
      const entries = [];
      for (const key of keys) entries.push({ key, protection: allowed.has(key) ? await cacheProtection(encrypt) : null });
      await request('migrate-caches', { entries, legacyCacheFile });
    },
    /** UTF-8 JSON bytes of the snapshot, or null when no cache exists.
     *  Rejects when a saved cache cannot be read. */
    getCacheBytes: (playlistId, decrypt) => readCacheBytesStrict(cacheKey(playlistId), decrypt),
    setCacheBytes: async (bytes, playlistId, encrypt, { rejectStreamIds = false } = {}) => {
      const view = transferableBytes(bytes);
      const protection = await cacheProtection(encrypt);
      return request('set-cache-bytes', { bytes: view, key: cacheKey(playlistId), protection, rejectStreamIds }, [view.buffer]);
    },
    // Object snapshots: kept until every renderer caller sends bytes.
    getCache: async (playlistId, decrypt) => {
      const key = cacheKey(playlistId);
      const secret = await unwrapCacheKey(key, decrypt);
      return secret ? request('get-cache', { key, secret }) : null;
    },
    setCache: async (snapshot, playlistId, encrypt, { rejectStreamIds = false, maxBytes = 0 } = {}) => {
      const protection = await cacheProtection(encrypt);
      return request('set-cache', { snapshot, key: cacheKey(playlistId), protection, rejectStreamIds, maxBytes });
    },
    removePlaylistCaches: playlistIds => request('remove-playlist-caches', playlistIds.map(cacheKey)),
    clearCache: () => request('clear-cache'),
    cacheInfo: () => request('cache-info'),
    loadHistory: () => request('load-history'),
    saveHistory: sessions => request('save-history', sessions),
    appendHistory: session => request('append-history', session),
    pruneHistory: beforeUtcIso => request('prune-history', beforeUtcIso),
    historyInfo: () => request('history-info'),
    clearHistory: () => request('clear-history'),
    loadReminders: () => request('load-reminders'),
    saveReminders: reminders => request('save-reminders', reminders),
    setRecordings: recordings => request('set-recordings', recordings),
    getRecordings: () => request('get-recordings'),
    storageHealth: () => request('storage-health'),
    maintenance: () => request('maintenance', {}),
    /** Replaces history and reminders and clears provider caches in one SQLite transaction. */
    importData: ({ history, reminders }) => request('import-data', { history, reminders }),
    withDatabaseClosed,
    async close() {
      while (gate) await gate;
      await stopWorker();
    }
  };
}

module.exports = { createDataStore, resolveWorkerPath };
