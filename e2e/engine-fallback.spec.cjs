const { test, expect, _electron: electron } = require('playwright/test');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const ffmpeg = require('ffmpeg-static');
const { closeTestApp } = require('./closeTestApp.cjs');

test('falls back from direct playback to FFmpeg and reuses it on subsequent playback', () => checkPlayback(false));
test('keeps the previous FFmpeg hardware conversion after an upgrade and reload', () => checkPlayback(true));

async function checkPlayback(upgrade) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-engine-fallback-'));
  let app;
  let server;
  try {
    // Chromium cannot demux NUT. The FFmpeg copy engine can remux its H.264 frames into MPEG-TS.
    const media = execFileSync(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=15',
      '-t', '24', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '15', '-bf', '0', '-f', 'nut', 'pipe:1'
    ], { maxBuffer: 8 * 1024 * 1024 });
    server = http.createServer((request, response) => {
      if (request.url !== '/channel.mp4') return response.writeHead(404).end();
      response.writeHead(200, {
        'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store', 'Content-Type': 'video/mp4', 'Content-Length': media.length
      });
      response.end(media);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const sourceUrl = `${origin}/channels.m3u`;
    const streamUrl = `${origin}/channel.mp4`;
    const channel = { id: 'fallback-fixture', name: 'Fallback fixture', tvgId: '', streamUrl, groupTitle: '', logoUrl: '', duration: -1, attributes: {} };
    const snapshot = {
      schemaVersion: 1, parserVersion: 'react-ts-v1', playlistUrlHash: createHash('sha256').update(sourceUrl).digest('hex').slice(0, 16),
      epgUrlHash: '', savedAtUtc: new Date().toISOString(), channels: [channel], programs: [], epgChannelDisplayNames: {}, epgNormalizedNameMap: {}
    };
    app = await electron.launch({
      args: ['.', '--disable-gpu', '--mute-audio'], cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, FREAKYIPTV_E2E: '1', FREAKYIPTV_DATA_DIR: root, FREAKYIPTV_E2E_STREAM_ORIGIN: origin }
    });
    let conversionStarts = 0;
    app.on('console', message => {
      if (/Spawning FFmpeg mode: h264_(videotoolbox|mf)/.test(message.text())) conversionStarts++;
    });
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1500, height: 900 });
    await page.evaluate(async ({ sourceUrl, snapshot }) => {
      const settings = await window.electron.loadSettings();
      await window.electron.saveSettings({ ...settings, playlistUrl: sourceUrl, language: 'en', autoplayLastChannel: false, discordRpcEnabled: false });
      await window.electron.saveCache(snapshot);
    }, { sourceUrl, snapshot });
    if (upgrade) {
      const urlHash = createHash('sha256').update(streamUrl).digest('hex').slice(0, 16);
      await page.evaluate(hash => localStorage.setItem('freaky-playback-engine-cache-v1',
        JSON.stringify([{ urlHash: hash, engine: 'proxy-hardware', rememberedAt: Date.now() }])), urlHash);
    }
    await page.reload();

    let directRequests = 0;
    page.on('request', request => { if (request.url() === streamUrl) directRequests++; });
    const play = async () => {
      await page.getByRole('button', { name: 'Live TV', exact: true }).click();
      await page.getByRole('button', { name: 'Play Fallback fixture', exact: true }).click();
      await page.getByRole('button', { name: 'Expand Fallback fixture player', exact: true }).click();
      const engine = page.locator('select[aria-label="Channel playback engine"] option:checked');
      await expect(engine).toHaveText('FFmpeg (auto)', { timeout: 20_000 });
      await expect.poll(() => page.locator('.player-video').evaluate(video => video.videoWidth > 0 && video.currentTime > 0.25),
        { timeout: 15_000 }).toBe(true);
    };
    await play();
    if (upgrade) expect(directRequests).toBe(0);
    else expect(directRequests).toBeGreaterThan(0);
    await page.mouse.move(750, 450);
    await page.locator('button[title="Stop playback"]').click();
    await expect(page.locator('.player-shell')).toHaveCount(0);
    await page.reload();
    directRequests = 0;
    await play();
    expect(directRequests).toBe(0);
    if (upgrade) expect(conversionStarts).toBeGreaterThanOrEqual(2);
  } finally {
    await closeTestApp(app);
    server?.closeAllConnections();
    if (server) await new Promise(resolve => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
