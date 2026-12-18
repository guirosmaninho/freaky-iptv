const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const { afterEach, it } = require('node:test');
const { createUpdateService, parseSha256Digest } = require('../electron/updateService.cjs');

const originalGet = https.get;
const roots = [];
afterEach(() => {
  https.get = originalGet;
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function service(overrides = {}) {
  const sent = [];
  const autoUpdater = new EventEmitter();
  const updates = createUpdateService({
    app: { getVersion: () => '1.0.0', quit() {} },
    autoUpdater,
    shell: { openExternal: async () => {} },
    telemetry: { recordFeatureEvent: async () => {} },
    sendToRenderer: (channel, state) => sent.push({ channel, state }),
    releaseNotesStateFile: '/nonexistent/release-notes.json',
    settingsFile: '/nonexistent/settings.json',
    bundledNotesFile: '/nonexistent/RELEASE_NOTES.md',
    bundledVersion: '1.0.0',
    writeJsonAtomic() {},
    isUpdateCapable: () => true,
    logger: { warn() {} },
    ...overrides
  });
  return { updates, autoUpdater, sent };
}

function serveAsset(body) {
  https.get = (_url, _options, callback) => {
    const response = Readable.from([body]);
    response.statusCode = 200;
    response.headers = { 'content-length': String(body.length) };
    queueMicrotask(() => callback(response));
    const request = new EventEmitter();
    request.destroy = () => {};
    return request;
  };
}

function tempFile() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-update-'));
  roots.push(root);
  return path.join(root, '.FreakyIPTV.exe.download');
}

const ASSET_URL = 'https://github.com/guirosmaninho/freaky-iptv/releases/download/v2.0.0/FreakyIPTV.exe';

it('refuses portable assets without a published SHA-256 digest', async () => {
  const body = Buffer.from('new executable');
  serveAsset(body);
  const { updates } = service();
  const destination = tempFile();
  await assert.rejects(updates.downloadPortableAsset({ url: ASSET_URL, size: body.length, digest: '' }, destination, () => {}), /Invalid portable update asset/);
  assert.equal(fs.existsSync(destination), false);
  assert.equal(parseSha256Digest('sha1:abc'), null);
});

it('accepts a matching digest and removes a download with a different one', async () => {
  const body = Buffer.from('new executable');
  const digest = `sha256:${crypto.createHash('sha256').update(body).digest('hex').toUpperCase()}`;
  serveAsset(body);
  const { updates } = service();
  const good = tempFile();
  assert.equal(await updates.downloadPortableAsset({ url: ASSET_URL, size: body.length, digest }, good, () => {}), good);
  assert.deepEqual(fs.readFileSync(good), body);

  serveAsset(body);
  const bad = tempFile();
  await assert.rejects(
    updates.downloadPortableAsset({ url: ASSET_URL, size: body.length, digest: `sha256:${'0'.repeat(64)}` }, bad, () => {}),
    /checksum/
  );
  assert.equal(fs.existsSync(bad), false);
});

it('reports unsupported updates outside packaged builds without contacting GitHub', async () => {
  https.get = () => { throw new Error('unexpected request'); };
  const { updates, sent } = service({ isUpdateCapable: () => false });
  const state = await updates.check();
  assert.equal(state.status, 'unsupported');
  assert.equal(state.message, 'Updates are only available in a packaged application.');
  assert.equal(sent.at(-1).channel, 'app-update-status');
  assert.equal('asset' in state, false);
});
