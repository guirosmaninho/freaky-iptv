const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { setTimeout: delay } = require('node:timers/promises');
const { afterEach, it } = require('node:test');
const { createRecordingService, isPlaylistUrl } = require('../electron/recordingService.cjs');
const { createPlaybackRelayService } = require('../electron/playbackRelay.cjs');
const { createLocalMediaRegistry } = require('../electron/localMedia.cjs');
const { assertAllowedNetworkTarget } = require('../electron/networkGuard.cjs');

const cleanups = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

function fakeChild() {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stderr = new PassThrough();
  child.killed = false;
  child.stdin.on('data', data => { if (String(data).includes('q')) setImmediate(() => child.emit('exit', 0)); });
  child.kill = () => { child.killed = true; setImmediate(() => child.emit('exit', null)); };
  return child;
}

function setup({ contentType = 'video/MP2T', free = 50 * 1024 ** 3, options = {} } = {}) {
  const upstreams = [];
  let clock = 1_000_000;
  const media = createLocalMediaRegistry({ getAllowedOrigin: () => 'app://freaky' });
  const relays = createPlaybackRelayService({
    media,
    logger: { warn() {} },
    now: () => clock,
    options: { idleMs: 50 },
    openUpstream: async () => {
      const upstream = new PassThrough();
      upstream.statusCode = 200;
      upstream.headers = { 'content-type': contentType };
      upstreams.push(upstream);
      setImmediate(() => upstream.write(contentType.includes('mpegurl') ? '#EXTM3U\n' : Buffer.alloc(188, 0x47)));
      return upstream;
    }
  });
  cleanups.push(() => relays.closeAll());
  const spawned = [];
  const states = [];
  const nativeInputs = [];
  const service = createRecordingService({
    relays,
    startNativeInput: async (url, { onBytes }) => {
      const input = { sourceUrl: url, url: 'http://127.0.0.1:9/native?x', closed: false, onBytes };
      input.close = () => { input.closed = true; };
      nativeInputs.push(input);
      return input;
    },
    assertSourceAllowed: parsed => assertAllowedNetworkTarget(parsed.hostname, false),
    resolveFfmpegPath: () => 'ffmpeg',
    getDirectory: () => '/recordings',
    prepareDirectory: directory => directory,
    createOutputPath: (directory, name) => `${directory}/${name}.mkv`,
    onState: state => states.push(state),
    spawn: (command, args) => {
      const child = fakeChild();
      spawned.push({ command, args, child });
      return child;
    },
    statfs: async () => ({ bavail: free / 4096, bsize: 4096 }),
    stat: async () => ({ size: 4242 }),
    now: () => clock,
    options: { relayInspectTimeoutMs: 1000, ...options }
  });
  return { service, relays, upstreams, spawned, states, nativeInputs, advance: ms => { clock += ms; } };
}

const SOURCE = 'https://provider.invalid/live/user/secret-password/77.ts';

it('records from a host relay with a protocol whitelist and never passes the provider URL to FFmpeg', async () => {
  const { service, relays, spawned } = setup();
  const result = await service.start({ sourceUrl: SOURCE, channelName: 'News' });
  assert.equal(result.ok, true);
  assert.equal(result.state.status, 'recording');
  assert.equal('path' in result.state, false);
  const { args } = spawned[0];
  const joined = args.join(' ');
  assert.doesNotMatch(joined, /provider\.invalid|secret-password/);
  assert.equal(args[args.indexOf('-protocol_whitelist') + 1], 'http,tcp,crypto');
  assert.ok(args.indexOf('-protocol_whitelist') < args.indexOf('-i'));
  assert.match(args[args.indexOf('-i') + 1], /^http:\/\/127\.0\.0\.1:\d+\/source\?token=[a-f0-9]+&consumer=recording$/);
  assert.equal(relays.size(), 1);
  const stopped = await service.stop();
  assert.equal(stopped.status, 'completed');
  assert.equal(relays.size(), 0, 'a relay created for the recording closes with it');
});

it('reuses the player relay and leaves it open for the player after the recording', async () => {
  const { service, relays } = setup();
  const relay = await relays.start(SOURCE);
  assert.equal((await service.start({ sourceUrl: SOURCE, channelName: 'News', relayId: relay.id })).ok, true);
  relays.release(relay.id, 'playback');
  assert.equal(relays.get(relay.id), relay, 'the recording keeps the relay after the player stops');
  await service.stop();
  assert.equal(relays.get(relay.id), null);

  const other = await relays.start(SOURCE);
  await service.start({ sourceUrl: SOURCE, channelName: 'News', relayId: other.id });
  await service.stop();
  assert.equal(relays.get(other.id), other, 'the player still holds its relay');
  assert.deepEqual(await service.start({ sourceUrl: 'https://provider.invalid/other.ts', channelName: 'x', relayId: other.id }),
    { ok: false, error: 'Recording could not start.' });
});

it('uses a native proxy input for playlists, by URL or by content', async () => {
  const byUrl = setup();
  await byUrl.service.start({ sourceUrl: 'https://provider.invalid/live/index.m3u8?token=x', channelName: 'HLS' });
  assert.equal(byUrl.nativeInputs.length, 1);
  assert.equal(byUrl.spawned[0].args[byUrl.spawned[0].args.indexOf('-i') + 1], 'http://127.0.0.1:9/native?x');
  await byUrl.service.stop();
  assert.equal(byUrl.nativeInputs[0].closed, true);

  const byContent = setup({ contentType: 'application/vnd.apple.mpegurl' });
  await byContent.service.start({ sourceUrl: 'https://provider.invalid/live/77', channelName: 'HLS' });
  assert.equal(byContent.nativeInputs.length, 1);
  assert.equal(byContent.relays.size(), 0, 'the playlist relay is released');
  await byContent.service.stop();
  assert.equal(isPlaylistUrl('https://a.invalid/x.M3U'), true);
});

it('refuses private targets and low disk space before starting FFmpeg', async () => {
  const { service, spawned } = setup({ free: 512 * 1024 * 1024 });
  await assert.rejects(service.start({ sourceUrl: 'http://192.168.1.10/live.ts', channelName: 'LAN' }));
  const result = await service.start({ sourceUrl: SOURCE, channelName: 'News' });
  assert.deepEqual(result, { ok: false, error: 'Not enough free disk space to record. Free at least 1 GB.' });
  assert.equal(spawned.length, 0);
  assert.equal(service.isActive(), false);
});

it('reads state without broadcasting and reports reconnecting, then failure after a bound', async () => {
  const { service, states, advance } = setup({ options: { watchdogMs: 5, reconnectingAfterMs: 1000, failAfterMs: 5000 } });
  await service.start({ sourceUrl: SOURCE, channelName: 'News' });
  const before = states.length;
  const read = await service.getState();
  assert.equal(read.bytes, 4242);
  assert.equal(states.length, before, 'getState does not emit');

  advance(2000);
  await delay(30);
  assert.equal(states.at(-1).reconnecting, true);
  assert.equal(states.at(-1).status, 'recording');
  advance(10_000);
  await delay(30);
  assert.equal(states.at(-1).status, 'failed');
  assert.match(states.at(-1).error, /stopped sending data/);
  assert.equal(service.isActive(), false);
});

it('pushes the growing file size while recording and stops pushing after the recording ends', async () => {
  const { service, states } = setup({ options: { progressMs: 5 } });
  await service.start({ sourceUrl: SOURCE, channelName: 'News' });
  await delay(40);
  const progress = states.filter(state => state.status === 'recording' && state.bytes === 4242);
  assert.equal(progress.length, 1, 'an unchanged size is not re-sent');
  assert.equal('path' in progress[0], false);
  await service.stop();
  const count = states.length;
  await delay(30);
  assert.equal(states.length, count);
});
