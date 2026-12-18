const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { afterEach, it } = require('node:test');
const { APP_ENTRY_URL, createAppProtocolHandler, isAppEntryUrl, resolveAppFile } = require('../electron/appProtocol.cjs');
const { createLocalMediaRegistry } = require('../electron/localMedia.cjs');

const roots = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

function distFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-app-protocol-'));
  roots.push(root);
  const dist = path.join(root, 'dist');
  fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>x</title>');
  fs.writeFileSync(path.join(dist, 'assets', 'index-abc.js'), 'export {}');
  fs.writeFileSync(path.join(dist, 'assets', 'playlistParser.worker-1.js'), 'self.onmessage = () => {}');
  fs.writeFileSync(path.join(dist, 'assets', 'style.css'), 'body{}');
  fs.writeFileSync(path.join(root, 'secret.txt'), 'outside');
  return { root, dist };
}

it('serves renderer files from dist with their MIME types and the frame policy', async () => {
  const { dist } = distFixture();
  const handle = createAppProtocolHandler({ rootDirectory: dist });
  const entry = await handle(new Request(APP_ENTRY_URL));
  assert.equal(entry.status, 200);
  assert.equal(entry.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(entry.headers.get('content-security-policy'), "frame-ancestors 'none'");
  assert.match(await entry.text(), /<title>x/);

  const root = await handle(new Request('app://freaky/'));
  assert.equal(root.status, 200);
  const script = await handle(new Request('app://freaky/assets/index-abc.js'));
  assert.equal(script.headers.get('content-type'), 'text/javascript; charset=utf-8');
  const worker = await handle(new Request('app://freaky/assets/playlistParser.worker-1.js'));
  assert.equal(worker.status, 200);
  assert.equal(worker.headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.equal((await handle(new Request('app://freaky/assets/style.css'))).headers.get('content-type'), 'text/css; charset=utf-8');
});

it('refuses traversal, other hosts, directories and missing files', async () => {
  const { dist } = distFixture();
  const handle = createAppProtocolHandler({ rootDirectory: dist });
  for (const url of [
    'app://freaky/../secret.txt',
    'app://freaky/%2e%2e/secret.txt',
    'app://freaky/assets/..%2f..%2fsecret.txt',
    'app://freaky/assets%5c..%5c..%5csecret.txt',
    'app://other/index.html',
    'app://freaky/assets',
    'app://freaky/missing.js'
  ]) {
    assert.equal((await handle(new Request(url))).status, 404, url);
  }
  assert.equal(resolveAppFile(dist, 'file:///etc/passwd'), null);
  assert.equal((await handle(new Request(APP_ENTRY_URL, { method: 'POST', body: 'x' }))).status, 405);
  assert.equal(isAppEntryUrl('app://freaky/index.html#/settings'), true);
  assert.equal(isAppEntryUrl('app://freaky/assets/index-abc.js'), false);
});

it('answers loopback media CORS only for the application origin and requires the token', async () => {
  const media = createLocalMediaRegistry({ getAllowedOrigin: () => 'app://freaky', token: 'a'.repeat(48) });
  const server = http.createServer((request, response) => {
    if (media.rejectUnlessAuthorized(request, response)) return;
    media.writeCorsHeaders(response, { headers: { 'Content-Type': 'video/MP2T' } });
    response.end('ok');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/stream`;
  try {
    const authorized = await fetch(`${base}?token=${'a'.repeat(48)}`);
    assert.equal(authorized.status, 200);
    assert.equal(authorized.headers.get('access-control-allow-origin'), 'app://freaky');
    assert.equal((await fetch(`${base}?token=${'b'.repeat(48)}`)).status, 404);
    assert.equal((await fetch(base)).status, 404);
    const preflight = await fetch(base, { method: 'OPTIONS' });
    assert.equal(preflight.status, 204);
    assert.notEqual(preflight.headers.get('access-control-allow-origin'), '*');
  } finally {
    server.close();
  }
  const url = `${base}?token=x#t=1`;
  assert.equal(media.isTrusted(url), false);
  media.register(url);
  assert.equal(media.isTrusted(`${base}?token=x`), true);
  assert.equal(media.register('https://provider.invalid/stream'), null);
  media.unregister(url);
  assert.equal(media.isTrusted(url), false);
});
