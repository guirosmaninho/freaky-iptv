const { closeTestApp } = require('./closeTestApp.cjs');
const { test, expect, _electron: electron } = require('playwright/test');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test.describe.configure({ mode: 'serial' });

let app;
let page;
let fixtureRoot;

const settings = {
  playlistUrl: '', epgUrl: '', lastPlayedChannelId: '', favoriteChannelIds: [], recentlyViewedChannelIds: [],
  volume: 50, autoplayLastChannel: false, autoRefreshHours: 24, historyRetentionDays: 30,
  discordRpcEnabled: false, discordShowChannel: false, discordShowProgram: false, discordShowArtwork: false,
  appearance: 'dark', language: 'en'
};

async function seedLargePlaylist() {
  const playlistUrl = 'https://navigation.example.test/channels.m3u';
  const now = Date.now();
  const channels = Array.from({ length: 400 }, (_, index) => ({
    id: `navigation-${index}`, tvgId: `navigation-${index}`, name: index === 399 ? 'RTP Acores' : `Channel ${String(index).padStart(3, '0')}`,
    groupTitle: index % 2 ? 'Sports' : 'General', streamUrl: `https://navigation.example.test/stream?channel=${index}`, logoUrl: '', duration: -1, attributes: {}
  }));
  const programs = channels.flatMap(channel => [0, 1].map(slot => ({
    channelId: channel.id, title: channel.id === 'navigation-399' ? (slot ? 'Próxima emissão' : 'Notícias do Atlântico') : `${slot ? 'Next' : 'Current'} ${channel.name}`, subTitle: '', description: '', category: '', iconUrl: '',
    startUtc: new Date(now + (slot ? channel.id === 'navigation-1' ? 5 : 60 : -60) * 60000).toISOString(),
    stopUtc: new Date(now + (slot ? 120 : channel.id === 'navigation-398' ? 70 : channel.id === 'navigation-1' ? 5 : 60) * 60000).toISOString(), rawStart: '', rawStop: ''
  })));
  const cache = {
    schemaVersion: 1, playlistUrlHash: createHash('sha256').update(playlistUrl).digest('hex').slice(0, 16),
    epgUrlHash: '', parserVersion: 'react-ts-v1', savedAtUtc: new Date().toISOString(), channels, programs,
    epgChannelDisplayNames: {}, epgNormalizedNameMap: {}
  };
  await page.evaluate(async ({ nextSettings, cacheSnapshot }) => {
    sessionStorage.clear();
    localStorage.clear();
    await window.electron.saveSettings(nextSettings);
    await window.electron.saveCache(cacheSnapshot);
  }, { nextSettings: { ...settings, playlistUrl, favoriteChannelIds: [...channels.slice(0, 200), channels[399]].map(channel => channel.id) }, cacheSnapshot: cache });
  await page.reload();
  await expect(page.locator('.home-greeting-hero')).toBeVisible();
}

test.beforeAll(async () => {
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-navigation-'));
  app = await electron.launch({
    args: ['.', '--disable-gpu'], cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, FREAKYIPTV_E2E: '1', FREAKYIPTV_DATA_DIR: fixtureRoot, ELECTRON_DISABLE_SECURITY_WARNINGS: 'true' }
  });
  page = app.windows()[0] || await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.evaluate(async nextSettings => { await window.electron.saveSettings(nextSettings); }, settings);
  await page.reload();
});

test.afterAll(async () => {
  try {
    await closeTestApp(app);
  } finally {
    if (fixtureRoot) fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
});

test('offers playlist setup before channels have been configured', async () => {
  await expect(page.getByRole('button', { name: 'Add playlist', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add playlist', exact: true }).click();
  await expect(page.locator('.settings-page')).toBeVisible();
  await seedLargePlaylist();
  await expect(page.getByRole('button', { name: 'View all favourites', exact: true })).toBeVisible();
  await expect(page.locator('.home-now-section')).toBeVisible();
});

test('matches channel and programme searches regardless of accents', async () => {
  await seedLargePlaylist();
  await page.getByRole('button', { name: 'Live TV', exact: true }).click();
  const liveSearch = page.getByRole('searchbox', { name: 'Search channels or programmes', exact: true });
  await liveSearch.fill('RTP Açores');
  await expect(page.locator('.channel-card')).toHaveCount(1);
  await expect(page.locator('.channel-card')).toContainText('RTP Acores');
  await liveSearch.fill('no-such-channel');
  await expect(page.locator('.channel-card')).toHaveCount(0);
  await liveSearch.fill('noticias do atlantico');
  await expect(page.locator('.channel-card')).toHaveCount(1);
  await expect(page.locator('.channel-card')).toContainText('RTP Acores');
  await liveSearch.fill('');

  await page.getByRole('button', { name: 'Favourites', exact: true }).click();
  await expect(page.getByRole('heading', { name: /^Favourites/, level: 2 })).toBeVisible();
  const favoritesSearch = page.getByRole('searchbox', { name: 'Search channels or programmes', exact: true });
  await favoritesSearch.fill('RTP Açores');
  await expect(page.locator('.channel-card')).toHaveCount(1);
  await favoritesSearch.fill('');

  await page.getByRole('button', { name: 'TV Guide', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'TV Guide', exact: true, level: 2 })).toBeVisible();
  const guideSearch = page.getByRole('searchbox', { name: 'Search TV guide channels or programmes', exact: true });
  await guideSearch.fill('RTP Açores');
  await expect(page.locator('.tv-guide-row')).toHaveCount(1);
  await expect(page.locator('.tv-guide-row')).toContainText('RTP Acores');
  await guideSearch.fill('no-such-channel');
  await expect(page.locator('.tv-guide-row')).toHaveCount(0);
  await guideSearch.fill('proxima emissao');
  await expect(page.locator('.tv-guide-row')).toHaveCount(1);
  await expect(page.locator('.tv-guide-row')).toContainText('RTP Acores');
  await guideSearch.fill('');
});

test('flags overlapping source times while leaving adjacent schedules unmarked', async () => {
  await page.getByRole('button', { name: 'TV Guide', exact: true }).click();
  const search = page.getByRole('searchbox', { name: 'Search TV guide channels or programmes', exact: true });
  await search.fill('Channel 398');
  await expect(page.locator('.tv-guide-row')).toHaveCount(1);
  await expect(page.locator('.tv-guide-row')).toContainText('Schedule overlap');
  await search.fill('Channel 397');
  await expect(page.locator('.tv-guide-row')).toHaveCount(1);
  await expect(page.locator('.tv-guide-row')).not.toContainText('Schedule overlap');
  await search.fill('');
});

test('restores independent tab filters, position and density with bounded channel DOM', async () => {
  await page.getByRole('button', { name: 'Live TV', exact: true }).click();
  await page.locator('#live-category').selectOption('General');
  await page.getByRole('searchbox', { name: 'Search channels or programmes', exact: true }).fill('Channel');
  await page.getByRole('button', { name: 'Compact', exact: true }).click();
  await page.locator('.navigation-channel-scroll').evaluate(element => { element.scrollTop = 1800; element.dispatchEvent(new Event('scroll')); });
  await expect.poll(() => page.locator('.channel-card').count()).toBeLessThan(100);

  await page.getByRole('button', { name: 'Favourites', exact: true }).click();
  await expect(page.getByRole('searchbox', { name: 'Search channels or programmes', exact: true })).toHaveValue('');
  await page.getByRole('searchbox', { name: 'Search channels or programmes', exact: true }).fill('Channel 00');
  await page.getByRole('button', { name: 'Large', exact: true }).click();

  await page.getByRole('button', { name: 'Live TV', exact: true }).click();
  await expect(page.locator('#live-category')).toHaveValue('General');
  await expect(page.getByRole('searchbox', { name: 'Search channels or programmes', exact: true })).toHaveValue('Channel');
  await expect(page.getByRole('button', { name: 'Compact', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => page.locator('.navigation-channel-scroll').evaluate(element => element.scrollTop)).toBe(1800);

  await page.getByRole('button', { name: 'Favourites', exact: true }).click();
  await expect(page.getByRole('searchbox', { name: 'Search channels or programmes', exact: true })).toHaveValue('Channel 00');
  await expect(page.getByRole('button', { name: 'Large', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('activates reminders with the keyboard without starting playback and retains focus while windowing', async () => {
  await page.getByRole('button', { name: 'TV Guide', exact: true }).click();
  const reminder = page.getByRole('button', { name: 'Set reminder for Next Channel 000', exact: true });
  await reminder.focus();
  await reminder.press('Enter');
  const setReminder = page.getByRole('button', { name: 'Remove reminder for Next Channel 000', exact: true });
  await expect(setReminder).toHaveAttribute('aria-pressed', 'true');
  await setReminder.press('Space');
  await expect(page.locator('.player-shell')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Set reminder for Next Channel 000', exact: true })).toHaveAttribute('aria-pressed', 'false');

  const play = page.getByRole('button', { name: 'Play Channel 000', exact: true });
  await play.focus();
  await page.locator('.tv-guide-scroll').evaluate(element => { element.scrollTop = 20000; element.dispatchEvent(new Event('scroll')); });
  await expect(play).toBeFocused();
  await expect.poll(() => page.locator('.tv-guide-row').count()).toBeLessThan(20);
  // Play → current programme details → next programme details → its reminder, all in the same row.
  await play.press('Tab');
  await expect(page.locator('.tv-guide-current .tv-guide-programme-button').first()).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Set reminder for Current Channel 000', exact: true })).toHaveCount(0);
  await expect(reminder).toBeFocused();
  await expect(page.locator('.player-shell')).toHaveCount(0);
});

test('alerts once for a programme five minutes away with a ten-minute lead', async () => {
  // Avoid posting native system notifications from automated tests.
  await app.evaluate(({ Notification }) => {
    const original = Notification.isSupported;
    Notification.isSupported = () => false;
    globalThis.restoreNotifications = () => { Notification.isSupported = original; };
  });
  try {
    await page.locator('.tv-guide-scroll').evaluate(element => { element.scrollTop = 0; element.dispatchEvent(new Event('scroll')); });
    await page.getByRole('combobox', { name: 'Reminder', exact: true }).selectOption('10');
    await page.getByRole('button', { name: 'Set reminder for Next Channel 001', exact: true }).click();
    const notification = page.locator('.reminder-notification');
    await expect(notification).toContainText('Next Channel 001');
    await expect(notification.getByRole('button', { name: 'Open channel' })).toBeVisible();
    await notification.getByRole('button', { name: 'Close', exact: true }).click();
    const stored = await page.evaluate(() => window.electron.loadReminders());
    expect(stored.find(entry => entry.channelId === 'navigation-1')?.notifiedAtUtc).toBeTruthy();
    await expect(notification).toHaveCount(0);
    await page.getByRole('button', { name: 'Remove reminder for Next Channel 001', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Set reminder for Next Channel 001', exact: true })).toBeVisible();
    await expect(page.locator('.player-shell')).toHaveCount(0);
  } finally {
    await app.evaluate(() => { globalThis.restoreNotifications(); delete globalThis.restoreNotifications; });
  }
});

test('saves Portuguese, checks compact layouts and restores the saved theme', async () => {
  await page.setViewportSize({ width: 1024, height: 600 });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  await page.getByRole('combobox', { name: 'Application language', exact: true }).selectOption('pt-PT');
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Definições', exact: true, level: 2 })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Guardar alterações', exact: true })).toBeDisabled();
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt-PT');
  await page.getByRole('radio', { name: 'Claro', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.screenshot({ animations: 'disabled', path: 'output/playwright/settings-portuguese-light.png' });
  await page.getByRole('button', { name: 'Descartar', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: 'Privacidade', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Definições', level: 1 })).toHaveCount(1);
  await page.getByRole('button', { name: 'Limpar histórico', exact: true }).click();
  const clearHistory = page.getByRole('dialog', { name: 'Limpar todo o histórico de visualização' });
  await expect(clearHistory).toContainText('Esta ação não pode ser desfeita');
  await clearHistory.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(clearHistory).toHaveCount(0);
  const forever = page.getByRole('checkbox', { name: 'Guardar sempre', exact: true });
  await forever.check();
  await expect(page.getByRole('spinbutton', { name: 'Guardar histórico durante (dias)', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Descartar', exact: true }).click();
  await page.getByRole('button', { name: 'TV em direto', exact: true }).click();
  await expect(page.getByRole('heading', { name: /^TV em direto/, level: 2 })).toBeVisible();
  await page.getByRole('searchbox').fill('Channel 000');
  await expect(page.locator('.channel-card')).toHaveCount(1);
  await expect(page.locator('.channel-card')).toContainText('Channel 000');
  await page.screenshot({ animations: 'disabled', path: 'output/playwright/live-portuguese.png' });
  await page.getByRole('button', { name: 'Definições', exact: true }).click();
  await page.getByRole('button', { name: 'Aspeto', exact: true }).click();
  await page.getByRole('combobox').selectOption('en');
  await page.getByRole('button', { name: 'Guardar alterações', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Settings', exact: true, level: 2 })).toBeVisible();
});

test('keeps light-mode guide controls readable and numeric fields editable', async () => {
  await page.setViewportSize({ width: 1024, height: 600 });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Sources', exact: true }).click();
  const refresh = page.getByRole('spinbutton', { name: 'Refresh sources every (hours)', exact: true });
  await refresh.fill('');
  await expect(refresh).toBeEnabled();
  await expect(page.getByRole('checkbox', { name: 'Off', exact: true })).not.toBeChecked();
  await refresh.fill('12');
  await page.getByRole('button', { name: 'Discard', exact: true }).click();
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  await page.getByRole('radio', { name: 'Light', exact: true }).click();
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await page.getByRole('button', { name: 'TV Guide', exact: true }).click();
  await page.locator('.tv-guide-scroll').evaluate(element => { element.scrollTop = 0; });
  await expect(page.getByRole('button', { name: 'Set reminder for Next Channel 000', exact: true })).toBeVisible();
  await page.screenshot({ animations: 'disabled', path: 'output/playwright/guide-light-narrow.png' });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  await page.getByRole('radio', { name: 'Dark', exact: true }).click();
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
});

test('offers a retry when initial statistics loading fails', async () => {
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('load-history');
    ipcMain.handle('load-history', () => { throw new Error('Fixture storage unavailable.'); });
  });
  await page.getByRole('button', { name: 'Statistics', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Unable to load statistics.');
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('load-history');
    ipcMain.handle('load-history', () => []);
  });
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.locator('.stats-page')).toBeVisible();
});

// Both confirmations are in-app dialogs (ConfirmDialog), not native sheets.
test('confirms discarding settings and clearing the cache', async () => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Sources', exact: true }).click();
  await page.getByLabel('Refresh sources every (hours)').fill('6');
  const discardChanges = page.getByRole('dialog', { name: 'Discard unsaved settings changes?' });
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await expect(discardChanges).toBeVisible();
  await discardChanges.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(discardChanges).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Settings', level: 2 })).toBeVisible();

  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await discardChanges.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(discardChanges).toHaveCount(0);
  await expect(page.locator('.home-greeting-hero')).toBeVisible();

  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Privacy', exact: true }).click();
  await page.getByRole('button', { name: 'Clear cache' }).click();
  const clearCache = page.getByRole('dialog', { name: 'Clear the cached channel list and guide' });
  await expect(clearCache).toContainText('cannot be undone');
  await clearCache.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(clearCache).toHaveCount(0);
});

test('a failed guide refresh shows the last valid schedule and retries only XMLTV', async () => {
  const epgUrl = 'https://navigation.example.test/guide.xml';
  const epgUrlHash = createHash('sha256').update(epgUrl).digest('hex').slice(0, 16);
  const now = Date.now();
  const lastSuccess = new Date(now - 30 * 3600000).toISOString();
  const stamp = time => new Date(time).toISOString().slice(0, 19).replace(/\D/g, '') + ' +0000';
  const xml = `<tv><programme channel="navigation-0" start="${stamp(now - 600000)}" stop="${stamp(now + 600000)}"><title>Fresh news</title></programme></tv>`;
  await app.evaluate(({ ipcMain }, { epgUrl, xml }) => {
    let calls = 0;
    process.getBuiltinModule('node:module').createRequire(`${process.cwd()}/package.json`)('./e2e/sourceStub.cjs').installSourceStub(ipcMain, url => {
      if (url !== epgUrl) throw new Error('Unexpected refresh');
      return ++calls === 1 ? '<tv>' : xml;
    });
  }, { epgUrl, xml });
  await page.evaluate(async ({ epgUrl, epgUrlHash, lastSuccess }) => {
    const current = await window.electron.loadSettings();
    const cache = await window.electron.loadCache();
    if (!await window.electron.saveSettings({ ...current, epgUrl, autoRefreshHours: 24 })) throw new Error('Failed to prepare guide');
    if (!await window.electron.saveCache({ ...cache, epgUrlHash, guideUpdatedAtUtc: lastSuccess })) throw new Error('Failed to prepare guide cache');
  }, { epgUrl, epgUrlHash, lastSuccess });
  await page.reload();
  await page.getByRole('button', { name: 'TV Guide', exact: true }).click();
  await expect(page.locator('.guide-refresh-notice')).toContainText('Showing the guide saved on');
  await expect(page.getByText('Current Channel 000', { exact: true })).toBeVisible();
  expect(await page.evaluate(async () => (await window.electron.loadCache()).guideUpdatedAtUtc)).toBe(lastSuccess);
  await page.getByRole('button', { name: 'Retry guide' }).click();
  await expect(page.getByText('Fresh news', { exact: true })).toBeVisible();
  await expect(page.locator('.guide-refresh-notice')).toHaveCount(0);
});

test('a notification opens its original playlist when another source is active', async () => {
  const playlistUrl = 'https://other.invalid/example.m3u';
  const channelId = 'other:navigation-0';
  const snapshot = {
    schemaVersion: 1, parserVersion: 'react-ts-v1', savedAtUtc: new Date().toISOString(),
    playlistUrlHash: createHash('sha256').update(playlistUrl).digest('hex').slice(0, 16),
    epgUrlHash: '', epgChannelDisplayNames: {}, epgNormalizedNameMap: {}, programs: [],
    channels: [{
      id: channelId, tvgId: 'navigation-0', name: 'Other channel', groupTitle: 'General',
      streamUrl: 'http://127.0.0.1:1/unavailable', logoUrl: '', attributes: {}, duration: -1
    }]
  };
  await page.evaluate(async ({ playlistUrl, snapshot }) => {
    const current = await window.electron.loadSettings();
    const next = { ...current, playlists: [...current.playlists, { id: 'other', name: 'Other', playlistUrl, epgUrl: '' }] };
    if (!await window.electron.saveSettings(next)) throw new Error('Failed to prepare playlists');
    if (!await window.electron.saveCache(snapshot, 'other')) throw new Error('Failed to prepare cache');
  }, { playlistUrl, snapshot });
  await page.reload();
  await expect(page.locator('.home-greeting-hero')).toBeVisible();
  expect(await page.evaluate(async () => (await window.electron.loadSettings()).activePlaylistId)).toBe('legacy');
  await app.evaluate(({ BrowserWindow }, id) => {
    BrowserWindow.getAllWindows()[0].webContents.send('reminder-notification', {
      channelId: id, id: 'other-reminder', programmeTitle: 'Other news',
      programmeStartUtc: new Date(Date.now() + 300000).toISOString(), leadMinutes: 10, openChannel: true
    });
  }, channelId);
  await expect.poll(() => page.evaluate(async () => {
    const { activePlaylistId, lastPlayedChannelId } = await window.electron.loadSettings();
    return [activePlaylistId, lastPlayedChannelId];
  })).toEqual(['other', channelId]);
  await expect(page.locator('.player-shell')).toBeVisible();
});
