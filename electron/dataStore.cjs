const { randomBytes } = require('node:crypto');
const path = require('node:path');

function resolveWorkerPath(directory = __dirname) {
  return path.join(directory.replace(/([/\\])app\.asar(?=[/\\]|$)/, '$1app.asar.unpacked'), 'dataWorker.cjs');
}
const { Worker } = require('node:worker_threads');
const { LEGACY_PLAYLIST_ID } = require('./playlistProfiles.cjs');

const cacheKey = id => !id || id === LEGACY_PLAYLIST_ID ? 'cache' : `cache:${id}`;

function cacheProtection(encrypt) {
  const key = randomBytes(32);
  const wrappedKey = encrypt?.(key.toString('base64'));
  if (!wrappedKey?.startsWith('v2:safeStorage:')) throw new Error('Cache protection unavailable.');
  return { key, wrappedKey };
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

  function request(action, payload) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try { ensureWorker().postMessage({ id, action, payload }); }
      catch (error) { pending.delete(id); reject(error); }
    });
  }

  return {
    init: () => request('init', { legacyHistoryFile, legacyCacheFile }),
    async migrateCaches(getPlaylists, encrypt) {
      const keys = await request('legacy-cache-keys', { legacyCacheFile });
      if (!keys) return;
      // Resolve profiles only when needed. A locked keychain must not cause
      // inactive profiles to be mistaken for removed ones.
      const allowed = new Set(keys.length ? getPlaylists()
        .filter(source => source.type !== 'xtream').map(source => cacheKey(source.id)) : []);
      const entries = keys.map(key => ({ key, protection: allowed.has(key) ? cacheProtection(encrypt) : null }));
      await request('migrate-caches', { entries, legacyCacheFile });
    },
    getCache: async (playlistId, decrypt) => {
      const key = cacheKey(playlistId);
      if (!decrypt) return null;
      const wrapped = await request('cache-key', key);
      if (!wrapped?.startsWith('v2:safeStorage:')) return null;
      return request('get-cache', { key, secret: Buffer.from(decrypt(wrapped), 'base64') });
    },
    setCache: async (snapshot, playlistId, encrypt) => {
      const protection = cacheProtection(encrypt);
      return request('set-cache', { snapshot, key: cacheKey(playlistId), protection });
    },
    removePlaylistCaches: playlistIds => request('remove-playlist-caches', playlistIds.map(cacheKey)),
    clearCache: () => request('clear-cache'),
    cacheInfo: () => request('cache-info'),
    loadHistory: () => request('load-history'),
    saveHistory: sessions => request('save-history', sessions),
    appendHistory: session => request('append-history', session),
    clearHistory: () => request('clear-history'),
    loadReminders: () => request('load-reminders'),
    saveReminders: reminders => request('save-reminders', reminders),
    setRecordings: recordings => request('set-recordings', recordings),
    getRecordings: () => request('get-recordings'),
    storageHealth: () => request('storage-health'),
    async close() {
      if (worker) await worker.terminate();
      worker = null;
    }
  };
}

module.exports = { createDataStore, resolveWorkerPath };
