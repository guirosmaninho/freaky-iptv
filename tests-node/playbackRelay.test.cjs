const assert = require('node:assert/strict');
const net = require('node:net');
const { PassThrough } = require('node:stream');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { afterEach, it } = require('node:test');
const { createPlaybackRelayService, isPlaylistResponse } = require('../electron/playbackRelay.cjs');
const { createLocalMediaRegistry } = require('../electron/localMedia.cjs');

const services = [];
afterEach(() => { for (const service of services.splice(0)) service.closeAll(); });

function setup({ contentType = 'video/MP2T', options = {} } = {}) {
  const upstreams = [];
  const media = createLocalMediaRegistry({ getAllowedOrigin: () => 'app://freaky' });
  const service = createPlaybackRelayService({
    media,
    logger: { warn() {} },
    options: { idleMs: 50, reconnectDelayMs: 10, ...options },
    openUpstream: async () => {
      const upstream = new PassThrough({ highWaterMark: 1024 });
      upstream.statusCode = 200;
      upstream.headers = { 'content-type': contentType };
      upstreams.push(upstream);
      return upstream;
    }
  });
  services.push(service);
  return { service, media, upstreams };
}

/** Opens a raw HTTP client that never reads its socket. */
async function stalledClient(url) {
  const parsed = new URL(url);
  const socket = net.connect(Number(parsed.port), '127.0.0.1');
  await once(socket, 'connect');
  socket.write(`GET ${parsed.pathname}${parsed.search} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`);
  socket.pause();
  return socket;
}

async function readingClient(url) {
  const response = await fetch(url);
  const reader = response.body.getReader();
  let bytes = 0;
  let stopped = false;
  const done = (async () => {
    while (!stopped) {
      const { value, done: finished } = await reader.read();
      if (finished) break;
      bytes += value.length;
    }
  })().catch(() => {});
  return { response, bytes: () => bytes, cancel: async () => { stopped = true; await reader.cancel().catch(() => {}); await done; } };
}

async function pump(upstream, until, chunk = Buffer.alloc(256 * 1024, 0x47)) {
  for (let index = 0; index < 400 && !until(); index += 1) {
    upstream.write(chunk);
    await delay(2);
  }
}

async function waitFor(condition, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition.');
    await delay(5);
  }
}

it('pauses the source for a slow player and resumes when that player disconnects', async () => {
  const { service, upstreams } = setup();
  const relay = await service.start('https://provider.invalid/live/1.ts');
  const socket = await stalledClient(relay.url);
  await waitFor(() => upstreams.length === 1);
  await pump(upstreams[0], () => upstreams[0].isPaused());
  assert.equal(upstreams[0].isPaused(), true, 'a slow player applies backpressure');
  socket.destroy();
  await waitFor(() => !upstreams[0].isPaused());
});

it('never pauses the source while a recorder is attached', async () => {
  const { service, upstreams } = setup();
  const relay = await service.start('https://provider.invalid/live/2.ts');
  assert.ok(service.acquire(relay.id, 'recording'));
  const recorder = await readingClient(service.recorderUrl(relay));
  const socket = await stalledClient(relay.url);
  await waitFor(() => upstreams.length === 1);
  let written = 0;
  const chunk = Buffer.alloc(256 * 1024, 0x47);
  for (let index = 0; index < 80; index += 1) {
    upstreams[0].write(chunk);
    written += chunk.length;
    await delay(2);
    assert.equal(upstreams[0].isPaused(), false);
  }
  await waitFor(() => recorder.bytes() >= written);
  assert.ok(relay.droppedPlayerBytes > 0, 'the slow player loses data instead of the recorder');
  socket.destroy();
  await recorder.cancel();
});

it('keeps a relay open while any holder remains and closes it after the last release', async () => {
  const { service, media } = setup();
  const relay = await service.start('https://provider.invalid/live/3.ts');
  assert.equal(media.isTrusted(relay.url), true);
  service.acquire(relay.id, 'recording');
  service.release(relay.id, 'playback');
  assert.equal(service.get(relay.id), relay, 'recording keeps the relay');
  const again = await service.start('https://provider.invalid/live/3.ts');
  assert.equal(again, relay, 'the player reuses the recording relay');
  service.release(relay.id, 'recording');
  assert.equal(service.get(relay.id), relay, 'the player still holds it');
  service.release(relay.id, 'playback');
  assert.equal(service.get(relay.id), null);
  assert.equal(media.isTrusted(relay.url), false);
  assert.equal(relay.closed, true);
});

it('detects playlist sources for native consumers and requires the media token', async () => {
  const playlist = setup({ contentType: 'application/octet-stream' });
  const relay = await playlist.service.start('https://provider.invalid/live/4');
  const inspection = playlist.service.inspectInput(relay, 2000);
  await waitFor(() => playlist.upstreams.length === 1);
  playlist.upstreams[0].write('#EXTM3U\n#EXT-X-VERSION:3\n');
  assert.deepEqual(await inspection, { isPlaylist: true, statusCode: 200 });
  const tokenless = await fetch(relay.url.replace(/token=[^&]+/, 'token=wrong'));
  assert.equal(tokenless.status, 404);

  const transport = setup();
  const tsRelay = await transport.service.start('https://provider.invalid/live/5.ts');
  const tsInspection = transport.service.inspectInput(tsRelay, 2000);
  await waitFor(() => transport.upstreams.length === 1);
  transport.upstreams[0].write(Buffer.from([0x47, 0x40, 0x00, 0x10]));
  assert.equal((await tsInspection).isPlaylist, false);

  assert.equal(isPlaylistResponse('application/vnd.apple.mpegurl', null), true);
  assert.equal(isPlaylistResponse('video/MP2T', Buffer.from('\uFEFF#EXTM3U')), true);
});

it('reconnects for a recording after the player has released the relay', async () => {
  const { service, upstreams } = setup();
  const relay = await service.start('https://provider.invalid/live/6.ts', { autoReconnect: false });
  service.acquire(relay.id, 'recording');
  service.release(relay.id, 'playback');
  const recorder = await readingClient(service.recorderUrl(relay));
  await waitFor(() => upstreams.length === 1);
  upstreams[0].end();
  await waitFor(() => upstreams.length === 2);
  upstreams[1].write(Buffer.alloc(188, 0x47));
  await waitFor(() => recorder.bytes() >= 188);
  await recorder.cancel();
});
