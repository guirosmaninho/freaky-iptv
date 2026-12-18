const { closeTestApp } = require('./closeTestApp.cjs');
const { test, expect, _electron: electron } = require('playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const xmlTime = timestamp => new Date(timestamp).toISOString().slice(0, 19).replace(/\D/g, '') + ' +0000';

test.use({ actionTimeout: 8000 });

test('switches saved playlists with independent guides, caches and favorites', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-playlists-'));
  fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ DiscordRpcEnabled: false, Language: 'en' }));
  let app;
  try {
    const base = 'https://freaky-playlists.invalid';
    const now = Date.now();
    const texts = {};
    for (const source of ['Alpha', 'Beta']) {
      const key = source.toLowerCase();
      texts[`${base}/${key}.m3u`] = `#EXTM3U\n#EXTINF:-1 tvg-id="shared",${source} News\n${base}/${key}.mp4\n`;
      texts[`${base}/${key}.xml`] = `<tv><channel id="shared"><display-name>${source} News</display-name></channel><programme channel="shared" start="${xmlTime(now - 3600000)}" stop="${xmlTime(now + 3600000)}"><title>${source} programme</title></programme></tv>`;
    }
    app = await electron.launch({
      args: ['.', '--disable-gpu'], cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, FREAKYIPTV_E2E: '1', FREAKYIPTV_DATA_DIR: root }
    });
    const page = await app.firstWindow();
    await page.getByRole('button', { name: 'Add playlist' }).waitFor();
    await app.evaluate(({ ipcMain }, responseTexts) => {
      process.getBuiltinModule('node:module').createRequire(`${process.cwd()}/package.json`)('./e2e/sourceStub.cjs').installSourceStub(ipcMain, url => {
        if (Object.hasOwn(responseTexts, url)) return responseTexts[url];
        throw new Error('Unknown fixture source.');
      });
    }, texts);
    const savedLegacySettings = await page.evaluate(async ({ playlistUrl, epgUrl }) => {
      const settings = await window.electron.loadSettings();
      return window.electron.saveSettings({ ...settings, playlistUrl, epgUrl, autoplayLastChannel: false });
    }, { playlistUrl: `${base}/alpha.m3u`, epgUrl: `${base}/alpha.xml` });
    expect(savedLegacySettings).toBe(true);
    await page.reload();

    await page.getByRole('button', { name: 'Live TV', exact: true }).click();
    await page.getByRole('button', { name: 'Add Alpha News to favourites', exact: true }).click({ timeout: 8000 });
    await page.getByRole('button', { name: 'TV Guide', exact: true }).click();
    const programme = page.locator('.tv-guide-program-title--current');
    await expect(programme).toHaveText('Alpha programme');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const savedPlaylists = page.getByRole('combobox', { name: 'Saved playlists' });
    await expect(savedPlaylists).toHaveValue('legacy');
    await page.getByLabel('Playlist name', { exact: true }).fill('Alpha');
    await page.getByRole('button', { name: 'New playlist', exact: true }).click();
    await page.getByLabel('Playlist name', { exact: true }).fill('Beta');
    await page.getByLabel('M3U playlist URL').fill(`${base}/beta.m3u`);
    await page.getByLabel('XMLTV EPG URL (optional)', { exact: true }).fill(`${base}/beta.xml`);
    await expect(page.getByLabel('M3U playlist URL', { exact: true })).toHaveAttribute('type', 'password');
    await page.getByRole('button', { name: 'Synchronise now', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Add Beta News to favourites', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'TV Guide', exact: true }).click();
    await expect(programme).toHaveText('Beta programme');
    await expect(page.getByText('Alpha programme', { exact: true })).toHaveCount(0);

    const file = fs.readFileSync(path.join(root, 'settings.json'), 'utf8');
    const stored = JSON.parse(file);
    expect(stored.Playlists.map(source => source.Name)).toEqual(['Alpha', 'Beta']);
    expect(stored.ActivePlaylistId).toBe(stored.Playlists[1].Id);
    expect(file).not.toContain(base);

    await app.evaluate(({ ipcMain }) => {
      process.getBuiltinModule('node:module').createRequire(`${process.cwd()}/package.json`)('./e2e/sourceStub.cjs').installSourceStub(ipcMain, () => { throw new Error('Fixture is offline.'); });
    });
    await page.reload();
    await page.getByRole('button', { name: 'TV Guide', exact: true }).click();
    await expect(programme).toHaveText('Beta programme');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await savedPlaylists.selectOption({ label: 'Alpha' });
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.locator('.settings-save-bar')).toContainText('Settings saved.');
    await page.getByRole('button', { name: 'Favourites', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Remove Alpha News from favourites', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'TV Guide', exact: true }).click();
    await expect(programme).toHaveText('Alpha programme');
  } finally {
    await closeTestApp(app);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
