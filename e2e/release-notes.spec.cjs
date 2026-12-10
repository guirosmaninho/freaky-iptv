const { closeTestApp } = require('./closeTestApp.cjs');
const { test, expect, _electron: electron } = require('playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..');

test.skip(!['darwin', 'win32'].includes(process.platform), 'The release notes support the packaged macOS and Windows apps.');

test('opens the installed release notes once after an upgrade', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-release-notes-'));
  const entry = path.join(root, 'entry.cjs');
  const marker = path.join(root, 'release-notes.json');
  let app;
  try {
    fs.writeFileSync(marker, JSON.stringify({ version: '99.0.0' }));
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({
      DiscordRpcEnabled: false, Language: 'pt-PT', Appearance: 'light'
    }));
    fs.writeFileSync(entry, `
      const { app, shell } = require('electron');
      const { EventEmitter } = require('node:events');
      const { Readable } = require('node:stream');
      const https = require('node:https');
      const { autoUpdater } = require(${JSON.stringify(require.resolve('electron-updater'))});
      let noteRequests = 0;
      const releaseApi = 'https://api.github.com/repos/guirosmaninho/freaky-iptv/releases/';
      Object.defineProperty(app, 'isPackaged', { value: true });
      app.getVersion = () => '99.1.0';
      app.openedReleaseUrls = [];
      shell.openExternal = async (url) => { app.openedReleaseUrls.push(url); };
      https.get = (url, _options, callback) => {
        let payload;
        let statusCode = 200;
        if (url === releaseApi + 'latest') {
          payload = { tag_name: 'v99.2.0', body: 'Notes for the next release' };
        } else if (url === releaseApi + 'tags/v99.1.0') {
          noteRequests++;
          statusCode = noteRequests === 1 ? 503 : 200;
          payload = { tag_name: 'v99.1.0', body: '- **Guia TV**: [edição do guia](https://example.test)' };
        } else {
          throw new Error('Unexpected release lookup');
        }
        const response = Readable.from([JSON.stringify(payload)]);
        response.statusCode = statusCode;
        queueMicrotask(() => callback(response));
        return new EventEmitter();
      };
      autoUpdater.checkForUpdates = async () => ({
        isUpdateAvailable: true, updateInfo: { version: '99.2.0', releaseNotes: 'Notes for the next release' }
      });
      require(${JSON.stringify(path.join(projectRoot, 'main.cjs'))});
    `);
    const { PORTABLE_EXECUTABLE_FILE: _portable, ...env } = process.env;
    const launch = () => electron.launch({
      args: [entry, '--disable-gpu'], cwd: projectRoot,
      env: { ...env, FREAKYIPTV_E2E: '1', FREAKYIPTV_DATA_DIR: root }
    });
    app = await launch();
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 680, height: 600 });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    const notes = page.getByRole('dialog', { name: 'Novidades da versão 99.1.0' });
    await expect(notes).toBeInViewport();
    await expect(notes.getByRole('button', { name: 'Continuar' })).toBeFocused();
    await expect(notes.getByRole('status')).toHaveText('As notas da versão estão temporariamente indisponíveis.');
    await notes.getByRole('button', { name: 'Tentar novamente' }).click();
    await expect(notes.getByRole('listitem')).toHaveText('Guia TV: edição do guia');
    await expect(notes.getByRole('link')).toHaveCount(0);
    await notes.getByRole('button', { name: 'Ver notas completas' }).click();
    await expect.poll(() => app.evaluate(({ app: electronApp }) => electronApp.openedReleaseUrls))
      .toEqual(['https://github.com/guirosmaninho/freaky-iptv/releases/tag/v99.1.0']);
    await expect.poll(() => JSON.parse(fs.readFileSync(marker, 'utf8')).version).toBe('99.1.0');
    await page.keyboard.press('Escape');
    await expect(notes).toHaveCount(0);

    await closeTestApp(app);
    app = await launch();
    const reopenedPage = await app.firstWindow();
    await expect(reopenedPage.getByRole('button', { name: 'Nova versão 99.2.0', exact: true })).toBeVisible();
    await expect(reopenedPage.getByRole('dialog')).toHaveCount(0);
    expect(await reopenedPage.evaluate(() => window.electron.getPendingInstalledRelease())).toBeNull();
  } finally {
    await closeTestApp(app);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
