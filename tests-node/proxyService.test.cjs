const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { PassThrough } = require('node:stream');
const { afterEach, it } = require('node:test');
const { createProxyService, ffmpegProxyArgs } = require('../electron/proxyService.cjs');
const { createPlaybackRelayService } = require('../electron/playbackRelay.cjs');
const { createLocalMediaRegistry } = require('../electron/localMedia.cjs');

const FAKE_HELPER = path.join(__dirname, 'fixtures', 'fakeLibVlcHelper.cjs');
const services = [];
afterEach(() => {
  for (const { service, relays } of services.splice(0)) {
    service.stop();
    relays.closeAll();
  }
});

function setup({ legacy = false, contentType = 'video/MP2T' } = {}) {
  const media = createLocalMediaRegistry({ getAllowedOrigin: () => 'app://freaky' });
  const relays = createPlaybackRelayService({
    media,
    logger: { warn() {} },
    openUpstream: async () => {
      const upstream = new PassThrough();
      upstream.statusCode = 200;
      upstream.headers = { 'content-type': contentType };
      setImmediate(() => upstream.write(contentType.includes('mpegurl') ? '#EXTM3U\n' : Buffer.alloc(188, 0x47)));
      return upstream;
    }
  });
  const nativeInputs = [];
  const helperRuns = [];
  const service = createProxyService({
    media,
    relays,
    startNativeProxyInput: async url => {
      nativeInputs.push(url);
      return 'http://127.0.0.1:9/native-input';
    },
    resolveTarget: async () => ({ address: '203.0.113.1', family: 4 }),
    resolveFfmpegPath: () => 'ffmpeg',
    getPreferredAacEncoder: async () => 'aac',
    findLibVlcHelper: () => FAKE_HELPER,
    env: { ...process.env, FAKE_HELPER_LEGACY: legacy ? '1' : '0' },
    spawn: (command, args, options) => {
      helperRuns.push({ args, env: options.env });
      return spawn(process.execPath, [command, ...args], options);
    },
    logger: { log() {}, warn() {} }
  });
  services.push({ service, relays });
  return { service, relays, media, nativeInputs, helperRuns };
}

async function readSome(url, minimum = 188 * 10) {
  const response = await fetch(url);
  const reader = response.body.getReader();
  let bytes = Buffer.alloc(0);
  while (bytes.length < minimum) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes = Buffer.concat([bytes, value]);
  }
  await reader.cancel().catch(() => {});
  return { response, bytes };
}

it('serves LibVLC standard output from a listener bound by the host', async () => {
  const { service, media, helperRuns } = setup();
  const relaysFixture = await services.at(-1).relays.start('https://provider.invalid/live/1.ts');
  const result = await service.start('https://provider.invalid/live/1.ts', { mode: 'libvlc', relayId: relaysFixture.id });
  assert.equal(result.ok, true);
  assert.equal(media.isTrusted(result.url), true);
  assert.deepEqual(helperRuns[0].args, ['--stdout']);
  assert.equal(helperRuns[0].env.IPTV_PROXY_PORT, undefined, 'no port is reserved for the helper');
  assert.equal(helperRuns[0].env.IPTV_PROXY_SOURCE_URL, relaysFixture.url);
  const { response, bytes } = await readSome(result.url);
  assert.equal(response.headers.get('access-control-allow-origin'), 'app://freaky');
  assert.equal(bytes[0], 0x47);
  assert.equal((await fetch(result.url.replace(/token=[^&]+/, 'token=nope'))).status, 404);
});

it('falls back to the port protocol for helpers built before --stdout', async () => {
  const { service, helperRuns, nativeInputs } = setup({ legacy: true });
  const result = await service.start('https://provider.invalid/live/2.ts', { mode: 'libvlc' });
  assert.equal(result.ok, true);
  assert.equal(nativeInputs.length, 1, 'without a relay the native proxy input is used');
  assert.equal(helperRuns.length, 2);
  assert.match(helperRuns[1].env.IPTV_PROXY_PORT, /^\d+$/);
  const { bytes } = await readSome(result.url);
  assert.equal(bytes[0], 0x47);
});

it('does not give a playlist relay to native engines', async () => {
  const { service, relays, nativeInputs, helperRuns } = setup({ contentType: 'application/vnd.apple.mpegurl' });
  const relay = await relays.start('https://provider.invalid/live/3');
  const result = await service.start('https://provider.invalid/live/3', { mode: 'libvlc', relayId: relay.id });
  assert.equal(result.ok, true);
  assert.deepEqual(nativeInputs, ['https://provider.invalid/live/3']);
  assert.equal(helperRuns[0].env.IPTV_PROXY_SOURCE_URL, 'http://127.0.0.1:9/native-input');
});

it('restricts FFmpeg compatibility input to loopback HTTP protocols', () => {
  const { args } = ffmpegProxyArgs({ platform: 'win32', audioEncoder: 'aac', mode: 'copy', inputUrl: 'http://127.0.0.1:1/source?token=x' });
  assert.equal(args[args.indexOf('-protocol_whitelist') + 1], 'http,tcp,crypto');
  assert.ok(args.indexOf('-protocol_whitelist') < args.indexOf('-i'));
});
