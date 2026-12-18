const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { test } = require('node:test');
const { startNativeProxyInput } = require('../electron/nativeProxyInput.cjs');

async function listen(server) {
  const ready = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await ready;
  return server.address().port;
}

test('rewrites nested native HLS playlists, keys and segments through guarded opaque routes', async t => {
  const rangeHeaders = [];
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/octet-stream');
    if (req.url === '/user/credential/master') return res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1024\nlive.m3u8?token=fixture\n');
    if (req.url.startsWith('/user/credential/live.m3u8?')) return res.end('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXTINF:1.0,\n0.ts\n');
    rangeHeaders.push(req.headers.range);
    return res.writeHead(206, { 'content-range': 'bytes 0-3/8' }).end('data');
  });
  const port = await listen(server);
  t.after(() => { server.close(); server.closeAllConnections(); });
  const origin = `http://127.0.0.1:${port}`;
  let proxiedBytes = 0;
  let checks = 0;
  const controller = new AbortController();
  const local = await startNativeProxyInput(`${origin}/user/credential/master`, {
    listen: async proxy => {
      t.after(() => { controller.abort(); proxy.close(); proxy.closeAllConnections(); });
      return listen(proxy);
    },
    resolveTarget: (host, allowPrivateNetwork, parsed) => {
      assert.equal(allowPrivateNetwork, false);
      assert.equal(host, '127.0.0.1');
      assert.equal(parsed.origin, origin);
      checks++;
      return { address: '127.0.0.1', family: 4 };
    },
    signal: controller.signal,
    onBytes: n => { proxiedBytes += n; }
  });
  const master = await (await fetch(local)).text();
  assert.doesNotMatch(master, /credential|fixture/);
  const variant = await (await fetch(master.split('\n')[2])).text();
  assert.doesNotMatch(variant, /credential|fixture/);
  const key = variant.match(/URI="([^"]+)"/)[1];
  assert.equal(await (await fetch(key)).text(), 'data');
  const media = await fetch(variant.split('\n')[3], { headers: { Range: 'bytes=0-3' } });
  assert.equal(media.status, 206);
  assert.equal(media.headers.get('content-range'), 'bytes 0-3/8');
  assert.equal(await media.text(), 'data');
  assert.deepEqual(rangeHeaders, [undefined, 'bytes=0-3']);
  assert.equal(checks, 4);
  assert.ok(proxiedBytes > 8);
  assert.equal((await fetch(new URL('/unregistered', local))).status, 404);
});

test('refuses DASH and other non-HLS manifests instead of passing remote segment URLs through', async t => {
  const server = http.createServer((req, res) => {
    if (req.url === '/live.mpd') return res.writeHead(200, { 'content-type': 'application/dash+xml' }).end('<MPD><BaseURL>http://cdn.invalid/</BaseURL></MPD>');
    return res.writeHead(200, { 'content-type': 'application/octet-stream' }).end('<?xml version="1.0"?><manifest/>');
  });
  const port = await listen(server);
  t.after(() => { server.close(); server.closeAllConnections(); });
  const controller = new AbortController();
  for (const path of ['/live.mpd', '/opaque']) {
    const local = await startNativeProxyInput(`http://127.0.0.1:${port}${path}`, {
      listen: async proxy => {
        t.after(() => { controller.abort(); proxy.close(); proxy.closeAllConnections(); });
        return listen(proxy);
      },
      resolveTarget: () => ({ address: '127.0.0.1', family: 4 }),
      signal: controller.signal,
      onBytes() {}
    });
    const response = await fetch(local);
    assert.equal(response.status, 415, path);
    assert.doesNotMatch(await response.text(), /cdn\.invalid/);
  }
});
