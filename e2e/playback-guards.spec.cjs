const { closeTestApp } = require('./closeTestApp.cjs');
const { clickHud } = require('./revealHud.cjs');
const { test, expect, _electron: electron } = require('playwright/test');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test.describe.configure({ mode: 'serial' });

// Streams point at a closed local port: playback fails quickly and nothing leaves the machine.
const playlistUrl = 'https://guards.example.test/channels.m3u';
const otherPlaylistUrl = 'https://guards.example.test/other.m3u';
const channel = (id, name) => ({
  id, tvgId: id, name, groupTitle: 'General', streamUrl: `http://127.0.0.1:1/${id}`, logoUrl: '', duration: -1, attributes: {}
});
const snapshotFor = (url, channels) => ({
  schemaVersion: 1, parserVersion: 'react-ts-v1', savedAtUtc: new Date().toISOString(),
  playlistUrlHash: createHash('sha256').update(url).digest('hex').slice(0, 16),
  epgUrlHash: '', epgChannelDisplayNames: {}, epgNormalizedNameMap: {}, programs: [], channels
});

let app;
let page;
let root;

test.beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-playback-guards-'));
  app = await electron.launch({
    args: ['.', '--disable-gpu', '--mute-audio'], cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, FREAKYIPTV_E2E: '1', FREAKYIPTV_DATA_DIR: root }
  });
  page = app.windows()[0] || await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.evaluate(async ({ playlistUrl, otherPlaylistUrl, main, other }) => {
    localStorage.setItem('freaky-global-engine', 'direct');
    const current = await window.electron.loadSettings();
    const saved = await window.electron.saveSettings({
      ...current, language: 'en', appearance: 'dark', discordRpcEnabled: false, autoplayLastChannel: false, autoReconnect: false,
      playlistUrl, epgUrl: '', activePlaylistId: 'legacy',
      playlists: [
        { id: 'legacy', name: 'Main', playlistUrl, epgUrl: '' },
        { id: 'other', name: 'Other', playlistUrl: otherPlaylistUrl, epgUrl: '' }
      ]
    });
    if (!saved || !await window.electron.saveCache(main) || !await window.electron.saveCache(other, 'other')) {
      throw new Error('Failed to prepare the fixture.');
    }
  }, {
    playlistUrl, otherPlaylistUrl,
    main: snapshotFor(playlistUrl, [channel('one', 'Channel One'), channel('two', 'Channel Two'), channel('three', 'Channel Three')]),
    other: snapshotFor(otherPlaylistUrl, [channel('other-one', 'Other One')])
  });
  await page.reload();
  await expect(page.locator('.home-greeting-hero')).toBeVisible();
});

test.afterAll(async () => {
  try {
    await closeTestApp(app);
  } finally {
    if (root) fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

async function playFirstChannel() {
  await page.getByRole('button', { name: 'Live TV', exact: true }).click();
  await expect(page.locator('.channel-card')).toHaveCount(3);
  await page.locator('.channel-card > button').first().click();
  await expect(page.locator('.player-shell')).toBeVisible();
}

test('stopping playback cancels a typed channel number', async () => {
  await playFirstChannel();
  await page.locator('.channel-card > button').first().focus();
  await page.keyboard.press('2');
  await expect(page.locator('.zap-overlay--number')).toContainText('Channel Two');
  // Stop before the number is tuned (1.2 s).
  await page.getByRole('button', { name: 'Stop playback', exact: true }).click();
  await expect(page.locator('.player-shell')).toHaveCount(0);
  await expect(page.locator('.zap-overlay--number')).toHaveCount(0);
  await page.waitForTimeout(1800);
  await expect(page.locator('.player-shell')).toHaveCount(0);
});

test('the mini player keeps its exit reachable when playback fails at 480×270', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await playFirstChannel();
  await clickHud(page.getByRole('button', { name: 'More options', exact: true }));
  await page.getByRole('button', { name: 'Mini player', exact: true }).click();
  await expect(page.locator('.player-shell--mini')).toBeVisible();
  await page.setViewportSize({ width: 480, height: 270 });
  const panel = page.locator('.player-shell--mini .player-error-panel');
  await expect(panel).toBeVisible({ timeout: 30_000 });
  await expect(panel).toBeInViewport({ ratio: 1 });
  const exit = panel.getByRole('button', { name: 'Exit mini player', exact: true });
  await expect(exit).toBeInViewport({ ratio: 1 });
  // The panel stays clear of the control row, so the HUD exit is not covered either.
  const panelBox = await panel.boundingBox();
  const controls = await page.locator('.player-shell--mini .hud-controls-shell').boundingBox();
  if (controls) expect(panelBox.y + panelBox.height).toBeLessThanOrEqual(controls.y + 1);
  await exit.click();
  await expect(page.locator('.player-shell--mini')).toHaveCount(0);
  await expect(page.locator('.player-shell')).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole('button', { name: 'Stop playback', exact: true }).first().click().catch(() => {});
});

test('switching playlists during a recording asks first and keeps everything when cancelled', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  // Simulate a running recording in the host; count stop requests.
  await app.evaluate(({ ipcMain }) => {
    globalThis.__recordingStops = 0;
    ipcMain.removeHandler('get-recording-state');
    ipcMain.handle('get-recording-state', () => ({ status: 'recording' }));
    ipcMain.removeHandler('stop-source-recording');
    ipcMain.handle('stop-source-recording', () => { globalThis.__recordingStops += 1; return { ok: true }; });
  });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const savedPlaylists = page.getByRole('combobox', { name: 'Saved playlists' });
  await expect(savedPlaylists).toHaveValue('legacy');
  await savedPlaylists.selectOption({ label: 'Other' });
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  const confirmation = page.getByRole('alertdialog', { name: 'Stop recording and change playlist?' })
    .or(page.getByRole('dialog', { name: 'Stop recording and change playlist?' }));
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole('button', { name: 'Keep recording', exact: true }).click();
  await expect(confirmation).toHaveCount(0);
  expect(await app.evaluate(() => globalThis.__recordingStops)).toBe(0);
  expect(await page.evaluate(async () => (await window.electron.loadSettings()).activePlaylistId)).toBe('legacy');
  await expect(savedPlaylists).toHaveValue('other');
  await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toBeEnabled();

  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole('button', { name: 'Stop recording', exact: true }).click();
  await expect(page.locator('.settings-save-bar')).toContainText('Settings saved.');
  expect(await page.evaluate(async () => (await window.electron.loadSettings()).activePlaylistId)).toBe('other');
});
