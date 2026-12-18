const { test, expect, _electron: electron } = require('playwright/test');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ffmpeg = require('ffmpeg-static');
const { closeTestApp } = require('./closeTestApp.cjs');

test('customizes Home, manages reminders and resumes a recording across reloads', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-home-'));
  let app;
  try {
    const recordingDirectory = path.join(root, 'recordings');
    fs.mkdirSync(recordingDirectory);
    execFileSync(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=128x72:rate=10',
      '-t', '24', '-c:v', 'libvpx', '-deadline', 'realtime', '-g', '10', path.join(recordingDirectory, 'Example.mkv')
    ]);
    const playlistUrl = 'https://home.example.test/channels.m3u';
    const channels = ['News', 'Sports'].map(id => ({
      id, name: id, tvgId: id, streamUrl: 'https://home.example.test/' + id, groupTitle: '', logoUrl: '', duration: -1, attributes: {}
    }));
    const at = minutes => new Date(Date.now() + minutes * 60000).toISOString();
    const programs = channels.map(channel => ({
      channelId: channel.id, title: channel.name + ' programme', subTitle: '', description: '', category: '', iconUrl: '',
      startUtc: at(20), stopUtc: at(60), rawStart: '', rawStop: ''
    }));
    const cache = {
      schemaVersion: 1, parserVersion: 'react-ts-v1', playlistUrlHash: createHash('sha256').update(playlistUrl).digest('hex').slice(0, 16),
      epgUrlHash: '', savedAtUtc: at(0), channels, programs, epgChannelDisplayNames: {}, epgNormalizedNameMap: {}
    };
    app = await electron.launch({
      args: ['.', '--disable-gpu', '--mute-audio'], cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, FREAKYIPTV_E2E: '1', FREAKYIPTV_DATA_DIR: root, FREAKYIPTV_RECORDINGS_DIR: recordingDirectory }
    });
    const page = await app.firstWindow();
    await page.evaluate(async ({ playlistUrl, recordingDirectory, cache }) => {
      const settings = await window.electron.loadSettings();
      await window.electron.saveSettings({ ...settings, playlistUrl, recordingDirectory, language: 'en',
        favoriteChannelIds: ['News'], autoplayLastChannel: false, discordRpcEnabled: false });
      await window.electron.saveCache(cache);
    }, { playlistUrl, recordingDirectory, cache });
    await page.reload();
    const button = name => page.getByRole('button', { name, exact: true });
    const headings = page.locator('.home-page .section-heading h3');
    await expect(headings).toHaveText(['Starting soon', 'Favourites', 'Up next in favourites', 'Recently viewed']);
    await button('Set reminder for Sports programme').click();
    await expect(button('Remove reminder for Sports programme')).toBeVisible();
    await page.locator('.home-customizer summary').click();
    await button('Move Favourites up').click();
    await page.getByRole('checkbox', { name: 'Recently viewed' }).uncheck();
    await page.reload();
    await expect(headings).toHaveText(['Favourites', 'Starting soon', 'Up next in favourites']);
    await button('Remove reminder for Sports programme').click();
    await expect(button('Set reminder for Sports programme')).toBeVisible();
    await button('Recordings').click();
    await button('Play Example').click();
    const video = page.locator('.recording-player-video');
    await expect.poll(() => video.evaluate(element => element.currentTime)).toBeGreaterThan(2);
    await video.evaluate(element => element.pause());
    await button('Home').click();
    await page.reload();
    await page.locator('.home-resume-button').click();
    await expect.poll(() => video.evaluate(element => element.currentTime)).toBeGreaterThanOrEqual(2);
  } finally {
    await closeTestApp(app);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
