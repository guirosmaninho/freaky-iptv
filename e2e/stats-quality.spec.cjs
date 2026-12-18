const { test, expect, _electron: electron } = require('playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { closeTestApp } = require('./closeTestApp.cjs');

test('filters playback quality by source, channel and local date and clears failed starts with history', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-stats-quality-'));
  fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ DiscordRpcEnabled: false, Language: 'en' }));
  let app;
  try {
    app = await electron.launch({
      args: ['.', '--disable-gpu'], cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, FREAKYIPTV_E2E: '1', FREAKYIPTV_DATA_DIR: root }
    });
    const page = await app.firstWindow();
    const button = name => page.getByRole('button', { name, exact: true });
    await button('Statistics').waitFor();
    const day = await page.evaluate(async () => {
      const start = new Date();
      start.setHours(12, 0, 0, 0);
      start.setDate(start.getDate() - 2);
      const session = {
        channelId: '0123456789abcdef', channelName: 'News HD', channelGroup: 'National',
        startTimeUtc: start.toISOString(), endTimeUtc: new Date(start.getTime() + 60000).toISOString(),
        playingDurationMs: 60000, startupLatencyMs: 1200, bufferingDurationMs: 2100,
        qualityLabel: 'HD', streamMode: 'hardware', bytesConsumed: 2048, bytesSource: 'proxy'
      };
      await window.electron.saveHistory([session, { ...session, channelId: 'another:0123456789abcdef', channelName: 'Film HD' }]);
      localStorage.setItem('freaky-short-failures-v1', JSON.stringify([{ key: session.channelId, name: 'News', at: Date.now() }]));
      return [start.getFullYear(), String(start.getMonth() + 1).padStart(2, '0'), String(start.getDate()).padStart(2, '0')].join('-');
    });
    await button('Statistics').click();
    const quality = page.getByRole('region', { name: 'Playback quality' });
    await expect(quality).toContainText('3 playback attempts');
    await expect(quality).toContainText('FFmpeg');
    await page.getByRole('combobox', { name: 'Channel', exact: true }).selectOption('another:0123456789abcdef');
    await expect(quality).toContainText('100%');
    await page.getByRole('combobox', { name: 'Playlist', exact: true }).selectOption('legacy');
    await expect(quality).toContainText('50%');
    await page.getByLabel('To date', { exact: true }).fill(day);
    await expect(quality).toContainText('100%');
    await button('Reset filters').click();
    await expect(quality).toContainText('3 playback attempts');

    await button('Settings').click();
    await button('Privacy').click();
    await button('Clear history').click();
    await page.getByRole('dialog', { name: 'Clear all viewing history' }).getByRole('button', { name: 'Clear history', exact: true }).click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('freaky-short-failures-v1'))).toBeNull();
    await button('Statistics').click();
    await expect(quality).toContainText('No playback attempts in this period.');
  } finally {
    await closeTestApp(app);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
