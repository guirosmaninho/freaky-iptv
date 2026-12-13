const { test, expect, _electron: electron } = require('playwright/test');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const ffmpeg = require('ffmpeg-static');
const { closeTestApp } = require('./closeTestApp.cjs');
const { revealHud } = require('./revealHud.cjs');

const xmlTime = timestamp => new Date(timestamp).toISOString().slice(0, 19).replace(/\D/g, '') + ' +0000';
const archiveTime = timestamp => new Date(timestamp).toISOString().slice(0, 16).replace(':', '-').replace('T', ':');

// Never capture the account form or authenticated media requests in test artifacts.
test.use({ actionTimeout: 8000, trace: 'off', screenshot: 'off', video: 'off' });

test('adds an Xtream source, restores its guide offline and plays, pauses and seeks an archived programme', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-xtream-'));
  const username = randomUUID();
  const password = randomUUID();
  const minute = 60_000;
  const start = Math.floor(Date.now() / minute) * minute - 5 * minute;
  const stop = start + 2 * minute;
  const guide = `<tv><channel id="bulletin"><display-name>Fixture News</display-name></channel>
    <programme channel="bulletin" start="${xmlTime(start)}" stop="${xmlTime(stop)}"><title>Earlier edition</title></programme>
    <programme channel="bulletin" start="${xmlTime(stop)}" stop="${xmlTime(stop + 60 * minute)}"><title>Current edition</title></programme></tv>`;
  let app, server;
  let offline = false;
  let leaked = false;
  const archiveRequests = [];
  try {
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({
      Language: 'en', DiscordRpcEnabled: false, TelemetryConsent: 'declined', AutoplayLastChannel: false
    }));
    // A short clip forces seeking beyond the buffer to reopen the provider's timeshift endpoint.
    const clip = execFileSync(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=15',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-c:a', 'aac',
      '-t', '24', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '15', '-bf', '0', '-f', 'mpegts', 'pipe:1'
    ], { maxBuffer: 8 * 1024 * 1024 });
    server = http.createServer((request, response) => {
      const { pathname, searchParams } = new URL(request.url, 'http://fixture.invalid');
      response.setHeader('Access-Control-Allow-Origin', '*');
      response.setHeader('Cache-Control', 'no-store');
      for (const offset of [0, 1]) {
        if (pathname === `/timeshift/${username}/${password}/${2 - offset}/${archiveTime(start + offset * minute)}/42.ts`) {
          archiveRequests.push(offset);
          return response.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': clip.length }).end(clip);
        }
      }
      if (offline) return response.writeHead(503).end();
      if (searchParams.get('username') !== username || searchParams.get('password') !== password) return response.writeHead(401).end();
      if (pathname === '/xmltv.php') return response.writeHead(200, { 'Content-Type': 'application/xml' }).end(guide);
      if (pathname !== '/player_api.php') return response.writeHead(404).end();
      const json = body => response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
      switch (searchParams.get('action')) {
        case null: return json({
          user_info: { auth: 1, status: 'Active', exp_date: String(Math.floor(start / 1000) + 86400), active_cons: '0', max_connections: '1' },
          server_info: { timezone: 'UTC' }
        });
        case 'get_live_categories': return json([{ category_id: '9', category_name: 'News' }]);
        case 'get_live_streams': return json([{
          stream_id: 42, name: 'Fixture News', stream_type: 'live', category_id: '9', epg_channel_id: 'bulletin',
          tv_archive: 1, tv_archive_duration: 3
        }]);
        default: return response.writeHead(400).end();
      }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    app = await electron.launch({
      args: ['.', '--disable-gpu', '--mute-audio'], cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, FREAKYIPTV_E2E: '1', FREAKYIPTV_DATA_DIR: root, FREAKYIPTV_E2E_STREAM_ORIGIN: origin }
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(7500);
    const sensitive = value => [username, password, origin].some(part => value.includes(part));
    const inspect = message => { leaked ||= sensitive(message.text()); };
    app.on('console', inspect);
    page.on('console', inspect);
    await page.setViewportSize({ width: 1440, height: 900 });
    const button = name => page.getByRole('button', { name, exact: true });
    const field = name => page.getByLabel(name, { exact: true });
    await button('Add playlist').click();
    await page.getByRole('combobox', { name: 'Source type', exact: true }).selectOption('xtream');
    await field('Playlist name').fill('Fixture account');
    for (const [label, value] of [['Server URL', origin], ['Username', username], ['Password', password]]) {
      await expect(field(label)).toHaveAttribute('type', 'password');
      await field(label).fill(value);
    }
    await page.getByRole('combobox', { name: 'Stream container', exact: true }).selectOption('ts');
    await button('Test connection').click();
    const account = page.locator('.settings-status-grid[role="status"]');
    await expect(account.locator('strong')).toHaveText(['Active', /\d{4}/, '1', '0']);
    await button('Playback').click();
    for (const name of ['Automatic quality', 'Automatic reconnection', 'Smart engine selection']) {
      await expect(field(name)).toBeChecked();
      await field(name).uncheck();
    }
    await field('Volume normalization').check();
    await button('Sources').click();
    await button('Synchronize now').click();
    await expect(button('Play Fixture News')).toBeVisible();

    // Restoring cached metadata must not require a second successful API call.
    offline = true;
    await page.reload();
    const options = await page.evaluate(async () => {
      const { autoQuality, autoReconnect, smartEngine, normalizeVolume } = await window.electron.loadSettings();
      const original = AudioContext.prototype.createDynamicsCompressor;
      window.compressorCount = 0;
      AudioContext.prototype.createDynamicsCompressor = function () {
        window.compressorCount++;
        return original.call(this);
      };
      return { autoQuality, autoReconnect, smartEngine, normalizeVolume };
    });
    expect(options).toEqual({ autoQuality: false, autoReconnect: false, smartEngine: false, normalizeVolume: true });
    await button('TV Guide').click();
    await expect(page.getByText('Current edition', { exact: true })).toBeVisible();
    await button('Catch-up').click();
    await button('Play archive: Earlier edition').click();
    const video = page.locator('.player-video');
    await expect.poll(() => video.evaluate(v => v.videoWidth > 0 && v.currentTime > 0.25), { timeout: 15_000 }).toBe(true);
    expect(archiveRequests).toContain(0);
    await expect.poll(() => page.evaluate(() => window.compressorCount)).toBe(1);
    await button('Expand Fixture News player').click();
    const hud = page.locator('.hud-controls-shell');
    await expect(hud.getByText('Archive', { exact: true })).toBeVisible();
    const seek = hud.getByRole('slider', { name: 'Archive position' });
    await expect(seek).toHaveAttribute('max', '120');
    await revealHud(page);
    await hud.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect.poll(() => video.evaluate(v => v.paused)).toBe(true);
    await seek.fill('8');
    await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThan(6);
    await revealHud(page);
    await hud.getByRole('button', { name: 'Play', exact: true }).click();
    await expect.poll(() => video.evaluate(v => v.paused)).toBe(false);
    await seek.fill('65');
    await expect.poll(() => archiveRequests.includes(1)).toBe(true);
    await expect.poll(async () => Number(await seek.inputValue())).toBeGreaterThan(65);
    await revealHud(page);
    await hud.getByRole('button', { name: 'Stop playback' }).click();
    await expect(page.locator('.player-shell')).toHaveCount(0);

    const previousRequests = archiveRequests.length;
    await button('Home').click();
    await page.getByRole('button', { name: /^Resume Earlier edition at / }).click();
    await expect.poll(() => archiveRequests.slice(previousRequests)).toContain(1);
    await expect.poll(() => video.evaluate(v => v.videoWidth > 0 && v.currentTime >= 5)).toBe(true);

    const files = fs.readdirSync(root).filter(name => /^freaky-iptv\.sqlite|^settings\.json/.test(name));
    expect(files).toEqual(expect.arrayContaining(['settings.json', 'freaky-iptv.sqlite']));
    for (const file of files) {
      expect(sensitive(fs.readFileSync(path.join(root, file))), `Unexpected plaintext in ${file}`).toBe(false);
    }
    expect(leaked, 'Unexpected source information in Electron diagnostics').toBe(false);
  } finally {
    await closeTestApp(app);
    server?.closeAllConnections();
    if (server) await new Promise(resolve => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
