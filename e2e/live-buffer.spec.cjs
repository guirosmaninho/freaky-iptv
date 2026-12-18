const { test, expect, _electron: electron } = require('playwright/test');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { closeTestApp } = require('./closeTestApp.cjs');
const { clickHud } = require('./revealHud.cjs');

test('paced live MPEG-TS starts with a reserve and refills after a single outage', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-live-buffer-'));
  const bitrate = 2_500_000;
  let app;
  let blocked = false;
  let connections = 0;
  const stream = execFileSync(require('ffmpeg-static'), [
    '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25',
    '-t', '32', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25', '-bf', '0',
    '-muxrate', String(bitrate), '-f', 'mpegts', 'pipe:1'
  ], { maxBuffer: 16 * 1024 * 1024 });
  const server = http.createServer((request, response) => {
    if (request.url !== '/live.ts') return response.writeHead(404).end();
    connections++;
    response.writeHead(200, { 'Content-Type': 'video/mp2t', 'Access-Control-Allow-Origin': '*' });
    let offset = 0;
    const timer = setInterval(() => {
      if (blocked) return;
      const end = offset + bitrate / 8 / 25;
      response.write(stream.subarray(offset, end));
      offset = end;
    }, 40);
    response.once('close', () => clearInterval(timer));
  });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const playlistUrl = `${origin}/list.m3u`;
    const channel = { id: 'paced', name: 'Paced fixture', streamUrl: `${origin}/live.ts`, duration: -1,
      tvgId: '', logoUrl: '', groupTitle: '', attributes: {} };
    const snapshot = { schemaVersion: 1, parserVersion: 'react-ts-v1', channels: [channel], programs: [],
      playlistUrlHash: createHash('sha256').update(playlistUrl).digest('hex').slice(0, 16),
      savedAtUtc: new Date().toISOString(), epgUrlHash: '', epgChannelDisplayNames: {}, epgNormalizedNameMap: {} };
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ Language: 'en', DiscordRpcEnabled: false }));
    app = await electron.launch({ args: ['.', '--disable-gpu', '--mute-audio'], cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, FREAKYIPTV_E2E: '1', FREAKYIPTV_DATA_DIR: root, FREAKYIPTV_E2E_STREAM_ORIGIN: origin } });
    const page = await app.firstWindow();
    await page.evaluate(async ({ playlistUrl, snapshot }) => {
      await window.electron.saveSettings({ ...await window.electron.loadSettings(), playlistUrl });
      await window.electron.saveCache(snapshot);
    }, { playlistUrl, snapshot });
    await page.reload();
    await page.getByRole('button', { name: 'Live TV', exact: true }).click();
    await page.evaluate(() => {
      window.reserves = [];
      document.addEventListener('playing', event => {
        const video = event.target;
        if (video.matches('.player-video')) window.reserves.push(video.buffered.end(0) - video.currentTime);
      }, true);
    });
    await page.getByRole('button', { name: 'Play Paced fixture', exact: true }).click();
    const reserves = () => page.evaluate(() => window.reserves);
    await expect.poll(reserves).toHaveLength(1);
    expect((await reserves())[0]).toBeGreaterThanOrEqual(1.8);
    const video = page.locator('.player-video');
    blocked = true;
    await expect.poll(() => video.evaluate(element => element.paused)).toBe(true);
    blocked = false;
    await expect.poll(reserves).toHaveLength(2);
    expect((await reserves())[1]).toBeGreaterThanOrEqual(3.8);
    expect(connections).toBe(1);
    expect(await page.evaluate(() => localStorage.getItem('freaky-adaptive-buffer-level-cache-v1'))).toBeNull();
    await page.getByRole('button', { name: 'Expand Paced fixture player', exact: true }).click();
    blocked = true;
    await expect(page.locator('.player-loading')).toBeVisible();
    await clickHud(page.getByRole('button', { name: 'Pause', exact: true }));
    blocked = false;
    await expect(page.locator('.player-loading')).toHaveCount(0);
    await expect.poll(() => video.evaluate(element => element.buffered.end(0) - element.currentTime)).toBeGreaterThan(4.5);
    expect(await video.evaluate(element => element.paused)).toBe(true);
    expect(await reserves()).toHaveLength(2);
  } finally {
    await closeTestApp(app);
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
