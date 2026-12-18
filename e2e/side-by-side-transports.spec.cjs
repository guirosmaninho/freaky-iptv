const { closeTestApp } = require('./closeTestApp.cjs');
const { test, expect, _electron: electron } = require('playwright/test');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const ffmpegPath = require('ffmpeg-static');

test('keeps HLS playing when the second channel switches from MPEG-TS to HLS', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-split-transports-'));
  let application;
  let server;
  try {
    const stream = path.join(directory, 'direct.ts');
    execFileSync(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=15',
      '-t', '24', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '15', '-sc_threshold', '0',
      '-f', 'mpegts', stream
    ]);
    execFileSync(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-i', stream, '-c', 'copy', '-f', 'hls',
      '-hls_time', '1', '-hls_list_size', '0', '-hls_segment_filename', path.join(directory, 'segment%d.ts'),
      path.join(directory, 'fixture.m3u8')
    ]);
    const mediaFiles = new Set(fs.readdirSync(directory));
    server = http.createServer((request, response) => {
      const { pathname } = new URL(request.url, 'http://fixture.local');
      const name = pathname.slice(1);
      if (!mediaFiles.has(name)) return response.writeHead(404).end();
      const file = path.join(directory, name);
      response.writeHead(200, {
        'Access-Control-Allow-Origin': '*',
        'Content-Type': name.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t',
        'Content-Length': fs.statSync(file).size
      });
      fs.createReadStream(file).pipe(response);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

    const origin = `http://127.0.0.1:${server.address().port}`;
    const playlistUrl = `${origin}/playlist.m3u`;
    const dataDirectory = path.join(directory, 'data');
    fs.mkdirSync(dataDirectory);
    fs.writeFileSync(path.join(dataDirectory, 'settings.json'), JSON.stringify({ Language: 'en', DiscordRpcEnabled: false }));
    application = await electron.launch({
      args: ['.', '--disable-gpu', '--mute-audio'], cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, FREAKYIPTV_E2E: '1', FREAKYIPTV_DATA_DIR: dataDirectory }
    });
    const page = await application.firstWindow();
    await page.setViewportSize({ width: 1024, height: 640 });
    const channels = [
      ['HLS One', 'fixture.m3u8'], ['Transport Two', 'direct.ts'], ['HLS Three', 'fixture.m3u8?channel=3']
    ].map(([name, file], index) => ({
      id: `dual-${index}`, tvgId: '', name, streamUrl: `${origin}/${file}`, logoUrl: '', groupTitle: '', duration: -1, attributes: {}
    }));
    const snapshot = {
      schemaVersion: 1, parserVersion: 'react-ts-v1', playlistUrlHash: createHash('sha256').update(playlistUrl).digest('hex').slice(0, 16),
      epgUrlHash: '', savedAtUtc: new Date().toISOString(), channels, programs: [], epgChannelDisplayNames: {}, epgNormalizedNameMap: {}
    };
    await page.evaluate(async ({ playlistUrl, snapshot }) => {
      await window.electron.saveSettings({ playlistUrl, epgUrl: '', volume: 60, language: 'en', discordRpcEnabled: false });
      await window.electron.saveCache(snapshot);
    }, { playlistUrl, snapshot });
    await page.reload();

    await page.getByRole('button', { name: 'Live TV', exact: true }).click();
    await page.getByRole('button', { name: 'Play HLS One', exact: true }).click();
    const primary = page.getByLabel('HLS One live video', { exact: true });
    await expect.poll(() => primary.evaluate(video => video.currentTime)).toBeGreaterThan(0.25);
    const elapsed = await primary.evaluate(video => video.currentTime);

    await page.getByRole('button', { name: 'More options', exact: true }).click();
    await page.getByRole('button', { name: 'Watch two channels', exact: true }).click();
    const picker = page.getByRole('combobox', { name: 'Second channel', exact: true });
    const transportFetched = page.waitForResponse(response => response.url() === `${origin}/direct.ts` && response.ok());
    await picker.fill('Transport Two');
    await page.getByRole('option', { name: 'Transport Two', exact: true }).click();
    await transportFetched;
    const transport = page.getByLabel('Transport Two live video', { exact: true });
    await expect.poll(() => transport.evaluate(video => video.currentTime)).toBeGreaterThan(0.25);
    const transportSource = await transport.evaluate(video => video.currentSrc);

    const hlsFetched = page.waitForResponse(response => response.url() === `${origin}/fixture.m3u8?channel=3` && response.ok());
    await picker.fill('HLS Three');
    await page.getByRole('option', { name: 'HLS Three', exact: true }).click();
    await hlsFetched;
    const secondHls = page.getByLabel('HLS Three live video', { exact: true });
    await expect.poll(() => secondHls.evaluate(video => video.currentSrc)).not.toBe(transportSource);
    await expect.poll(() => secondHls.evaluate(video => video.currentTime)).toBeGreaterThan(0.25);
    await expect.poll(() => primary.evaluate(video => video.currentTime)).toBeGreaterThan(elapsed);
  } finally {
    await closeTestApp(application);
    server?.closeAllConnections();
    if (server) await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
