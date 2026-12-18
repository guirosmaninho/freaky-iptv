const { closeTestApp } = require('./closeTestApp.cjs');
const { clickHud } = require('./revealHud.cjs');
const { test, expect, _electron: electron } = require('playwright/test');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

async function expectFullName(name) {
  await expect(name).toBeVisible();
  await expect.poll(() => name.evaluate(node =>
    node.scrollWidth <= node.clientWidth + 1 && node.scrollHeight <= node.clientHeight + 1
  )).toBe(true);
}

test('shows the channel name in the player while keeping the selected quality', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-player-name-'));
  const { ELECTRON_RUN_AS_NODE: _runAsNode, ...appEnv } = process.env;
  const app = await electron.launch({
    args: ['.', '--disable-gpu'], cwd: path.resolve(__dirname, '..'),
    env: { ...appEnv, FREAKYIPTV_E2E: '1', FREAKYIPTV_DATA_DIR: root }
  });
  try {
    const page = app.windows()[0] || await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    const playlistUrl = 'https://player-name.example.test/playlist.m3u';
    const channels = ['PT: Sport TV 1 Full HD', 'PT: Sport TV 1 HD'].map((name, index) => ({
      id: `channel-${index}`, tvgId: 'sport1', name, groupTitle: 'Portugal',
      streamUrl: `https://player-name.example.test/${index}.mp4`, logoUrl: '', duration: -1, attributes: {}
    }));
    const settings = {
      // The offline fixture must keep the manually selected quality while resizing.
      autoQuality: false,
      playlistUrl, epgUrl: '', lastPlayedChannelId: '', favoriteChannelIds: [], recentlyViewedChannelIds: [],
      volume: 50, autoplayLastChannel: false, autoRefreshHours: 24, historyRetentionDays: 30,
      discordRpcEnabled: false, appearance: 'dark', language: 'en'
    };
    const title = 'Gil Vicente FC x Sporting - Primeira Liga - Jornada 15';
    const programs = [{
      channelId: 'sport1', title, subTitle: '', description: '', category: '', iconUrl: '',
      startUtc: new Date(Date.now() - 60000).toISOString(),
      stopUtc: new Date(Date.now() + 3600000).toISOString(), rawStart: '', rawStop: ''
    }];
    const cache = {
      schemaVersion: 1, playlistUrlHash: createHash('sha256').update(playlistUrl).digest('hex').slice(0, 16),
      epgUrlHash: '', parserVersion: 'react-ts-v1', savedAtUtc: new Date().toISOString(), channels, programs,
      epgChannelDisplayNames: {}, epgNormalizedNameMap: {}
    };
    await page.evaluate(async ({ settings, cache }) => {
      await window.electron.saveSettings(settings);
      await window.electron.saveCache(cache);
    }, { settings, cache });
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.reload();
    await page.getByRole('button', { name: 'Live TV', exact: true }).click();
    await expect(page.locator('.channel-card')).toHaveCount(1);
    await expect(page.locator('.channel-card')).toContainText('Sport TV 1');
    await page.locator('.channel-card > button').first().click();
    await expect(page.locator('.compact-channel')).toHaveText('Sport TV 1');
    await expect(page.locator('.compact-program')).toHaveText(title);
    for (const width of [1280, 1151, 1024, 1321, 1440]) {
      await page.setViewportSize({ width, height: 720 });
      await expectFullName(page.locator('.compact-channel'));
      await expect(page.locator('.compact-details .player-quality-button')).toBeVisible();
      if (width === 1151) await expect(page.locator('.compact-program')).toBeHidden();
    }
    await expect(page.locator('.compact-program')).toBeVisible();
    await expect(page.locator('video')).toHaveAttribute('aria-label', 'Sport TV 1 live video');
    await expect(page.getByRole('button', { name: 'Choose stream quality. Current quality: FHD' })).toBeVisible();
    await page.getByRole('button', { name: 'Choose stream quality. Current quality: FHD' }).click();
    await expect(page.getByRole('menuitemradio', { name: 'HD', exact: true })).toBeVisible();
    await page.getByRole('menuitemradio', { name: 'HD', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Choose stream quality. Current quality: HD' })).toBeVisible();
    await expect(page.locator('.compact-channel')).toHaveText('Sport TV 1');
    await page.getByRole('button', { name: 'Expand player', exact: true }).click();
    await expect(page.locator('.hud-title')).toHaveText('Sport TV 1');
    await clickHud(page.getByRole('button', { name: 'Choose stream quality. Current quality: HD' }));
    await expect(page.getByRole('combobox', { name: 'Channel playback engine' })).toBeHidden();
    await page.getByRole('button', { name: 'Advanced', exact: true }).click();
    await expect(page.getByRole('combobox', { name: 'Channel playback engine' })).toBeVisible();
    await page.getByRole('menuitemradio', { name: 'FHD', exact: true }).click();
    await expect(page.locator('.hud-channel .player-quality-current')).toHaveText('FHD');
    await page.setViewportSize({ width: 1280, height: 720 });
    await expectFullName(page.locator('.hud-title'));
    await expect(page.locator('.hud-title')).toHaveText('Sport TV 1');
    await page.getByRole('button', { name: 'TV Guide', exact: true }).click();
    await expect(page.locator('.tv-guide-row')).toHaveCount(1);
    await expect(page.locator('.tv-guide-channel-name')).toHaveText('Sport TV 1');
  } finally {
    await closeTestApp(app);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
