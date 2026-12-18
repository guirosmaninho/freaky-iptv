const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { afterEach, it } = require('node:test');
const { readLocalStorageOrigin, snappyDecompress } = require('../electron/chromiumLocalStorage.cjs');
const {
  LEGACY_STORAGE_KEYS, createLegacyStorageMigration, filterLegacyEntries, isMigratableKey, readLegacyLocalStorage
} = require('../electron/legacyStorageMigration.cjs');

const roots = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

// Written by Electron 45 at file:// (as versions up to 1.3.x did): a table
// flushed with Snappy blocks plus a newer log that overwrites one value and
// deletes another. Expected values were read back through Chromium itself.
function legacyProfile() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-legacy-storage-'));
  roots.push(root);
  const directory = path.join(root, 'Local Storage', 'leveldb');
  fs.mkdirSync(directory, { recursive: true });
  const fixtures = path.join(__dirname, 'fixtures', 'legacy-local-storage');
  for (const name of fs.readdirSync(fixtures)) fs.copyFileSync(path.join(fixtures, name), path.join(directory, name.replace(/\.fixture$/, '')));
  return { root, directory };
}

const sorted = entries => [...entries].sort(([left], [right]) => left.localeCompare(right));

it('reads the file:// origin from Chromium Local Storage tables and logs, newest value first', () => {
  const { directory } = legacyProfile();
  assert.deepEqual(sorted(readLocalStorageOrigin(directory, 'file://')), [
    ['freaky-global-engine', 'html5'],
    ['freaky-quality:k1', '{"mode":"auto"}'],
    ['freaky-resume:v1', '[{"key":"日本語 Ação"}]'],
    ['unrelated-secret', 'x']
  ]);
  assert.deepEqual(readLocalStorageOrigin(directory, 'app://freaky'), []);
  assert.deepEqual(readLocalStorageOrigin(path.join(directory, 'missing'), 'file://'), []);
});

it('skips damaged blocks and records instead of failing the whole read', () => {
  const { directory } = legacyProfile();
  const table = path.join(directory, '000003.ldb');
  const bytes = fs.readFileSync(table);
  bytes[20] ^= 0xff; // Inside the first data block: its checksum no longer matches.
  fs.writeFileSync(table, bytes);
  const log = path.join(directory, '000004.log');
  fs.appendFileSync(log, Buffer.from('truncated record'));
  const entries = new Map(readLocalStorageOrigin(directory, 'file://'));
  assert.equal(entries.get('freaky-global-engine'), 'html5', 'the log still applies');
  assert.equal(entries.has('freaky-short-failures-v1'), false);
});

it('decompresses Snappy literals and overlapping copies', () => {
  assert.equal(snappyDecompress(Buffer.from([12, 0x08, 0x61, 0x62, 0x63, 0x15, 0x03])).toString(), 'abcabcabcabc');
  assert.throws(() => snappyDecompress(Buffer.from([12, 0x08, 0x61, 0x62, 0x63, 0x15, 0x09])), /Copy out of range/);
});

it('copies only the renderer keys found in src/ and nothing else', () => {
  const kept = filterLegacyEntries([
    ['freaky-global-engine', 'vlc'], ['freaky-engine-v2:abc', '{}'], ['freaky-quality:def', '{}'],
    ['freaky-channel-density:v1:live', 'compact'], ['unrelated-secret', 'x'], ['debugVideo', '1'],
    ['freaky-navigation:v1:live', '{}'], ['freaky-engine-v2:', 'prefix only'], ['freaky-resume:v1', 7], 'bad'
  ]);
  assert.deepEqual(kept.map(([key]) => key), ['freaky-global-engine', 'freaky-engine-v2:abc', 'freaky-quality:def', 'freaky-channel-density:v1:live']);
  assert.equal(filterLegacyEntries([['freaky-resume:v1', 'x'.repeat(1024 * 1024 + 1)]]).length, 0);

  // Every persistent key literal in the renderer is covered (session storage excluded).
  const sessionOrFileNames = new Set(['freaky-import-notice', 'freaky-navigation:v1:', 'freaky-iptv-stats.png']);
  const literals = new Set();
  const walk = directory => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (/\.tsx?$/.test(entry.name) && entry.name !== 'i18nCatalogue.ts') {
        for (const match of fs.readFileSync(file, 'utf8').matchAll(/['"`](freaky-[\w:.-]*)/g)) literals.add(match[1]);
      }
    }
  };
  walk(path.join(__dirname, '..', 'src'));
  for (const literal of literals) {
    if (sessionOrFileNames.has(literal)) continue;
    const covered = isMigratableKey(literal) || isMigratableKey(`${literal}x`) || LEGACY_STORAGE_KEYS.some(key => key.startsWith(literal));
    assert.ok(covered, `${literal} is not migrated from file://`);
  }
});

it('reads the profile once, hands entries to the preload and records completion', async () => {
  const { root } = legacyProfile();
  let state = null;
  let reads = 0;
  const create = () => createLegacyStorageMigration({
    readState: () => state,
    writeState: next => { state = next; },
    readLegacyEntries: () => { reads += 1; return readLegacyLocalStorage({ userDataDirectory: root }); },
    logger: { warn() {} }
  });
  const migration = create();
  await migration.prepare();
  assert.deepEqual(sorted(migration.takeEntries()), [
    ['freaky-global-engine', 'html5'], ['freaky-quality:k1', '{"mode":"auto"}'], ['freaky-resume:v1', '[{"key":"日本語 Ação"}]']
  ]);
  assert.equal(state, null, 'not done until the preload wrote the values');
  await migration.complete();
  assert.deepEqual(state, { done: true });
  assert.equal(migration.takeEntries(), null);
  await create().prepare();
  assert.equal(reads, 1, 'a completed migration never reads again');
});

it('does not create settings for a fresh profile and gives up after repeated read failures', async () => {
  let state = null;
  let writes = 0;
  const options = {
    readState: () => state,
    writeState: next => { state = next; writes += 1; },
    logger: { warn() {} }
  };
  await createLegacyStorageMigration({ ...options, readLegacyEntries: () => [], canRecordState: () => false }).prepare();
  assert.equal(writes, 0);
  const failing = { ...options, readLegacyEntries: () => { throw new Error('busy'); } };
  for (let attempt = 1; attempt <= 3; attempt += 1) await createLegacyStorageMigration(failing).prepare();
  assert.deepEqual(state, { done: true });
});

function runPreload(entries, existing) {
  const storage = new Map(Object.entries(existing));
  const sent = [];
  const electron = {
    contextBridge: { exposeInMainWorld() {} },
    webUtils: { getPathForFile: () => '' },
    ipcRenderer: {
      sendSync: channel => { assert.equal(channel, 'legacy-storage-entries'); return entries; },
      send: channel => sent.push(channel),
      invoke: async () => {}, on() {}, removeListener() {}
    }
  };
  const window = {
    localStorage: {
      getItem: key => storage.has(key) ? storage.get(key) : null,
      setItem: (key, value) => storage.set(key, String(value))
    }
  };
  const source = fs.readFileSync(path.join(__dirname, '..', 'preload.cjs'), 'utf8');
  vm.runInNewContext(source, { require: name => { assert.equal(name, 'electron'); return electron; }, window, process: { platform: 'test' } });
  return { storage: Object.fromEntries(storage), sent };
}

it('preload writes only keys missing at app://freaky before page scripts run', () => {
  const result = runPreload([['freaky-global-engine', 'vlc'], ['freaky-home-sections:v1', 'old']], { 'freaky-home-sections:v1': 'new' });
  assert.deepEqual(result.storage, { 'freaky-home-sections:v1': 'new', 'freaky-global-engine': 'vlc' });
  assert.deepEqual(result.sent, ['legacy-storage-migrated']);
  assert.deepEqual(runPreload(null, {}), { storage: {}, sent: [] }, 'nothing pending, nothing sent');
});
