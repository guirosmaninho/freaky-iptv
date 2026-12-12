const { test, expect, _electron: electron } = require('playwright/test');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const ffmpeg = require('ffmpeg-static');
const { closeTestApp } = require('./closeTestApp.cjs');

function makeClip(directory, size, seconds, extension) {
  const file = path.join(directory, `${size}.${extension}`);
  const options = extension === 'mp4'
    ? ['-c:v', 'libx264', '-preset', 'ultrafast', '-movflags', '+faststart']
    : ['-c:v', 'libvpx', '-deadline', 'realtime', '-cluster_time_limit', '500', '-live', '1'];
  execFileSync(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=15`,
    '-t', String(seconds), '-g', '15', ...options, file
  ]);
  return fs.readFileSync(file);
}

async function checkRecovery(fault) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-stream-recovery-'));
  const extension = fault === 'ended' ? 'mp4' : 'webm';
  const variants = fault === 'no-frame';
  const firstPath = `/first.${extension}`;
  const backupPath = `/backup.${extension}`;
  const requests = [];
  let app;
  let server;
  try {
    // Distinct dimensions let the test prove the replacement actually decoded.
    const first = makeClip(root, '160x90', 3, extension);
    const recovered = makeClip(root, '320x180', 20, extension);
    const firstCluster = first.indexOf(Buffer.from([0x1f, 0x43, 0xb6, 0x75]));
    if (variants) expect(firstCluster).toBeGreaterThan(0);
    server = http.createServer((request, response) => {
      if (request.url !== firstPath && request.url !== backupPath) return response.writeHead(404).end();
      const initial = variants ? request.url === firstPath : requests.length === 0;
      requests.push(request.url);
      response.setHeader('Access-Control-Allow-Origin', '*');
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('Content-Type', `video/${extension}`);
      // Keep the HTTP response open with either metadata only or three seconds
      // of playable VP8. Neither case generates a network error or EOF.
      if (initial && fault === 'no-frame') return response.write(first.subarray(0, firstCluster));
      if (initial && fault === 'stalled') return response.write(first);
      response.end(initial ? first : recovered);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const playlistUrl = `${origin}/channels.m3u`;
    const channels = (variants ? [firstPath, backupPath] : [firstPath]).map((route, index) => ({
      id: `recovery-${index}`, name: index ? 'Fixture HD' : 'Fixture FHD', tvgId: 'fixture',
      streamUrl: origin + route, groupTitle: '', logoUrl: '', duration: -1, attributes: {}
    }));
    const snapshot = {
      schemaVersion: 1, parserVersion: 'react-ts-v1',
      playlistUrlHash: createHash('sha256').update(playlistUrl).digest('hex').slice(0, 16),
      epgUrlHash: '', savedAtUtc: new Date().toISOString(), channels, programs: [],
      epgChannelDisplayNames: {}, epgNormalizedNameMap: {}
    };
    app = await electron.launch({
      args: ['.', '--disable-gpu', '--mute-audio'], cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, FREAKYIPTV_E2E: '1', FREAKYIPTV_DATA_DIR: root, FREAKYIPTV_E2E_STREAM_ORIGIN: origin }
    });
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.evaluate(async ({ playlistUrl, snapshot }) => {
      // Isolate quality/reconnection logic from the engine fallback chain.
      localStorage.setItem('freaky-global-engine', 'direct');
      const settings = await window.electron.loadSettings();
      await window.electron.saveSettings({ ...settings, playlistUrl, language: 'en', autoplayLastChannel: false, discordRpcEnabled: false });
      await window.electron.saveCache(snapshot);
    }, { playlistUrl, snapshot });
    const open = async () => {
      await page.reload();
      await page.getByRole('button', { name: 'Live TV', exact: true }).click();
      await expect(page.locator('.channel-card')).toHaveCount(1);
      await page.locator('.channel-card > button').first().click();
    };
    const playingWidth = () => page.locator('.player-video').evaluate(video =>
      !video.paused && video.currentTime > 0.2 && video.getVideoPlaybackQuality().totalVideoFrames > 0 ? video.videoWidth : 0);
    await open();
    if (!variants) await expect.poll(playingWidth).toBe(160);
    await expect.poll(playingWidth, { timeout: 23_000 }).toBe(320);
    expect(requests[0]).toBe(firstPath);
    expect(requests.length).toBeGreaterThan(1);
    if (variants) {
      expect(requests.at(-1)).toBe(backupPath);
      await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('freaky-short-failures-v1') || '[]').length)).toBe(1);
      await expect(page.locator('.player-quality-current').first()).toHaveText('HD');
      requests.length = 0;
      await open();
      await expect.poll(playingWidth).toBe(320);
      expect(requests).not.toContain(firstPath);
    }
  } finally {
    await closeTestApp(app);
    server?.closeAllConnections();
    if (server) await new Promise(resolve => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test('switches FHD to HD on bytes without a first frame and reuses HD after reload', () => checkRecovery('no-frame'));
test('reconnects a live H.264 channel after an unexpected end', () => checkRecovery('ended'));
test('reopens a VP8 stream when the connection stays open but playback stalls', () => checkRecovery('stalled'));
