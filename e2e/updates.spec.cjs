const { closeTestApp } = require('./closeTestApp.cjs');
const { test, expect, _electron: electron } = require('playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { version: installedVersion } = require('../package.json');

const projectRoot = path.resolve(__dirname, '..');

test.skip(!['darwin', 'win32'].includes(process.platform), 'The updater supports macOS and Windows.');

for (const releaseVersion of [installedVersion, '99.0.0']) {
  test(`shows a sidebar update only for a newer release (${releaseVersion})`, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-updates-'));
    const entry = path.join(root, 'entry.cjs');
    let app;
    try {
      fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ DiscordRpcEnabled: false, Language: 'en', Appearance: 'dark' }));
      fs.writeFileSync(path.join(root, 'release-notes.json'), JSON.stringify({ version: installedVersion }));
      fs.writeFileSync(entry, `
        const { app, shell } = require('electron');
        const { EventEmitter } = require('node:events');
        const { Readable } = require('node:stream');
        const https = require('node:https');
        const { autoUpdater } = require(${JSON.stringify(require.resolve('electron-updater'))});
        const releaseVersion = ${JSON.stringify(releaseVersion)};
        Object.defineProperty(app, 'isPackaged', { value: true });
        app.getVersion = () => ${JSON.stringify(installedVersion)};
        app.updateTestActions = [];
        shell.openExternal = async () => { app.updateTestActions.push('browser'); };
        https.get = (url, _options, callback) => {
          if (url !== 'https://api.github.com/repos/guirosmaninho/freaky-iptv/releases/latest') {
            throw new Error('Unexpected release lookup');
          }
          app.updateTestActions.push('check');
          const response = Readable.from([JSON.stringify({ tag_name: 'v' + releaseVersion, body: 'Fixture release notes' })]);
          response.statusCode = 200;
          queueMicrotask(() => callback(response));
          return new EventEmitter();
        };
        autoUpdater.checkForUpdates = async () => {
          app.updateTestActions.push('check');
          return {
            isUpdateAvailable: releaseVersion !== app.getVersion(),
            updateInfo: { version: releaseVersion, releaseNotes: 'Fixture release notes' }
          };
        };
        autoUpdater.downloadUpdate = async () => { app.updateTestActions.push('download'); };
        require(${JSON.stringify(path.join(projectRoot, 'main.cjs'))});
      `);
      const { PORTABLE_EXECUTABLE_FILE: _portable, ...env } = process.env;
      app = await electron.launch({
        args: [entry, '--disable-gpu'], cwd: projectRoot,
        env: { ...env, FREAKYIPTV_E2E: '1', FREAKYIPTV_DATA_DIR: root }
      });
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1280, height: 720 });
      const actions = () => app.evaluate(({ app: electronApp }) => electronApp.updateTestActions);
      await expect.poll(actions).toEqual(['check']);
      await page.reload();

      const footer = page.locator('.sidebar-footer-nav');
      const notice = footer.getByRole('button', { name: `New version ${releaseVersion}`, exact: true });
      const settings = footer.getByRole('button', { name: 'Settings', exact: true });
      await expect(settings).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      if (releaseVersion === installedVersion) {
        await page.getByRole('button', { name: 'About', exact: true }).click();
        await expect(page.locator('.about-update-status')).toContainText('You already have the latest version.');
        await expect(footer.getByRole('button', { name: /^New version/ })).toHaveCount(0);
        return;
      }

      await expect(notice).toBeVisible();
      await expect(notice).toHaveText(`New version ${releaseVersion}`);
      await expect(footer.getByRole('button').first()).toHaveAccessibleName(`New version ${releaseVersion}`);
      await expect(page.locator('.app-main-surface')).toHaveAccessibleName('Home');
      await expect.poll(actions).toEqual(['check']);
      await notice.focus();
      await notice.press('Enter');
      await expect(page.getByRole('heading', { name: 'Updates', exact: true })).toBeVisible();
      await expect(page.locator('.about-update-status')).toContainText(`Update available: ${releaseVersion}`);
      await expect.poll(actions).toEqual(['check']);
      const isMac = process.platform === 'darwin';
      await page.getByRole('button', { name: isMac ? 'Open GitHub Releases' : `Download update ${releaseVersion}` }).click();
      await expect.poll(actions).toEqual(['check', isMac ? 'browser' : 'download']);

      await page.evaluate(() => window.electron.patchSettings({ language: 'pt-PT', appearance: 'light' }));
      await page.reload();
      const localizedNotice = footer.getByRole('button', { name: `Nova versão ${releaseVersion}`, exact: true });
      await expect(localizedNotice).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      await page.setViewportSize({ width: 680, height: 600 });
      await expect(localizedNotice).toBeInViewport();
      await expect(footer.getByRole('button', { name: 'Definições', exact: true })).toBeInViewport();
    } finally {
      await closeTestApp(app);
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
}
