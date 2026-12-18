const { closeTestApp } = require('./closeTestApp.cjs');
const { test, expect, _electron: electron } = require('playwright/test');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Hidden channels are enforced at the playback boundary: startup autoplay and
// reminders cannot start them without the parental PIN.
const playlistUrl = 'https://parental.example.test/channels.m3u';
const channels = [
  { id: 'kids-0', tvgId: 'kids-0', name: 'Kids One', groupTitle: 'Kids' },
  { id: 'late-0', tvgId: 'late-0', name: 'Late Show', groupTitle: 'Late' }
].map(channel => ({ ...channel, streamUrl: `http://127.0.0.1:1/${channel.id}`, logoUrl: '', duration: -1, attributes: {} }));
const snapshot = {
  schemaVersion: 1, parserVersion: 'react-ts-v1', savedAtUtc: new Date().toISOString(),
  playlistUrlHash: createHash('sha256').update(playlistUrl).digest('hex').slice(0, 16),
  epgUrlHash: '', epgChannelDisplayNames: {}, epgNormalizedNameMap: {}, programs: [], channels
};

async function launch(root) {
  const app = await electron.launch({
    args: ['.', '--disable-gpu', '--mute-audio'], cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, FREAKYIPTV_E2E: '1', FREAKYIPTV_DATA_DIR: root }
  });
  const page = app.windows()[0] || await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  return { app, page };
}

async function seed(page, { pin } = {}) {
  await page.evaluate(async ({ playlistUrl, snapshot, pin }) => {
    const current = await window.electron.loadSettings();
    const saved = await window.electron.saveSettings({
      ...current, playlistUrl, epgUrl: '', language: 'en', appearance: 'dark', discordRpcEnabled: false,
      autoplayLastChannel: true, lastPlayedChannelId: 'late-0', recentlyViewedChannelIds: ['late-0'],
      hiddenGroupKeys: ['legacy\nLate']
    });
    if (!saved || !await window.electron.saveCache(snapshot)) throw new Error('Failed to prepare the fixture.');
    if (pin && !(await window.electron.setParentalPin({ newPin: pin })).ok) throw new Error('Failed to set the PIN.');
  }, { playlistUrl, snapshot, pin });
}

const sendReminder = (app, id) => app.evaluate(({ BrowserWindow }, reminder) => {
  BrowserWindow.getAllWindows()[0].webContents.send('reminder-notification', {
    ...reminder, programmeTitle: 'Late programme', programmeStartUtc: new Date(Date.now() + 300000).toISOString(),
    leadMinutes: 10, openChannel: true
  });
}, { id, channelId: 'late-0' });

test('a hidden last channel does not autoplay and a reminder for it asks for the PIN', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-parental-'));
  let app;
  try {
    let page;
    ({ app, page } = await launch(root));
    await seed(page, { pin: '2468' });
    await page.reload();
    await expect(page.locator('.home-greeting-hero')).toBeVisible();
    // Autoplay runs 600 ms after startup; the hidden channel must not start.
    await page.waitForTimeout(1500);
    await expect(page.locator('.player-shell')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await sendReminder(app, 'late-1');
    const dialog = page.getByRole('dialog', { name: 'Enter parental PIN' });
    await expect(dialog).toBeVisible();
    await expect(page.locator('.player-shell')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await page.waitForTimeout(300);
    await expect(page.locator('.player-shell')).toHaveCount(0);

    await sendReminder(app, 'late-2');
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('PIN', { exact: true }).fill('1111');
    await dialog.getByRole('button', { name: 'Unlock', exact: true }).click();
    await expect(dialog.getByRole('alert')).toHaveText('Incorrect PIN.');
    await expect(page.locator('.player-shell')).toHaveCount(0);
    await dialog.getByLabel('PIN', { exact: true }).fill('2468');
    await dialog.getByRole('button', { name: 'Unlock', exact: true }).click();
    await expect(page.locator('.player-shell')).toBeVisible();
    await expect.poll(() => page.evaluate(async () => (await window.electron.loadSettings()).lastPlayedChannelId)).toBe('late-0');
    // The one-time unlock does not reveal hidden groups in the lists.
    await page.getByRole('button', { name: 'Live TV', exact: true }).click();
    await expect(page.locator('.channel-card')).toHaveCount(1);
  } finally {
    await closeTestApp(app);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('a damaged parental PIN keeps the lock on and offers a new PIN without the current one', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-parental-damaged-'));
  let app;
  try {
    let page;
    ({ app, page } = await launch(root));
    await seed(page);
    await closeTestApp(app);
    // Damage the stored PIN record, then start again so the host reads it from disk.
    const settingsPath = path.join(root, 'settings.json');
    const stored = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    fs.writeFileSync(settingsPath, JSON.stringify({ ...stored, ParentalPin: { hash: 'damaged', salt: '', N: 3 } }));
    ({ app, page } = await launch(root));
    await expect(page.locator('.home-greeting-hero')).toBeVisible();
    expect(await page.evaluate(async () => {
      const settings = await window.electron.loadSettings();
      return [settings.parentalLockEnabled, settings.parentalLockDamaged];
    })).toEqual([true, true]);
    await page.waitForTimeout(1500);
    await expect(page.locator('.player-shell')).toHaveCount(0);

    const message = 'The parental PIN could not be read. Set a new PIN to keep the lock.';
    await sendReminder(app, 'late-3');
    const dialog = page.getByRole('dialog', { name: 'Set a new parental PIN' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(message)).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.locator('.player-shell')).toHaveCount(0);

    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('button', { name: 'Privacy', exact: true }).click();
    const section = page.getByRole('region', { name: 'Parental lock' });
    await expect(section.getByRole('alert').filter({ hasText: message })).toBeVisible();
    await expect(section.getByLabel('Current PIN', { exact: true })).toHaveCount(0);
    await expect(section.getByRole('button', { name: 'Remove PIN', exact: true })).toHaveCount(0);
    await section.getByLabel('New PIN', { exact: true }).fill('1357');
    await section.getByLabel('Confirm new PIN', { exact: true }).fill('1357');
    await section.getByRole('button', { name: 'Set PIN', exact: true }).click();
    await expect(section.getByText('Parental PIN set.')).toBeVisible();
    await expect(section.getByText(message)).toHaveCount(0);
    await expect(section.getByLabel('Current PIN', { exact: true })).toBeVisible();
    // The recovery keeps the hidden lists and the lock.
    expect(await page.evaluate(async () => {
      const settings = await window.electron.loadSettings();
      return [settings.parentalLockEnabled, settings.parentalLockDamaged ?? false, settings.hiddenGroupKeys];
    })).toEqual([true, false, ['legacy\nLate']]);
    expect((await page.evaluate(() => window.electron.verifyParentalPin('1357'))).ok).toBe(true);
  } finally {
    await closeTestApp(app);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
