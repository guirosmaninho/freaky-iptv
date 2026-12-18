const { test, expect, _electron: electron } = require('playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { closeTestApp } = require('./closeTestApp.cjs');

for (const [language, theme, label, action] of [
  ['pt-PT', 'light', 'A sintonizar…', 'Adicionar lista'],
  ['en', 'dark', 'Tuning in…', 'Add playlist']
]) {
  test(`startup follows pending reads and releases the home screen (${language})`, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-startup-'));
    let app;
    try {
      fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({
        Language: language, Appearance: theme, DiscordRpcEnabled: false, TelemetryConsent: 'declined'
      }));
      app = await electron.launch({
        args: ['.', '--disable-gpu'], cwd: path.resolve(__dirname, '..'),
        env: { ...process.env, FREAKYIPTV_E2E: '1', FREAKYIPTV_DATA_DIR: root }
      });
      const page = app.windows()[0] || await app.firstWindow();
      const home = page.getByRole('button', { name: action });
      await expect(home).toBeVisible();
      if (theme === 'light') {
        await page.setViewportSize({ width: 680, height: 480 });
        await page.emulateMedia({ reducedMotion: 'reduce' });
      }
      await app.evaluate(({ ipcMain }) => {
        for (const name of ['load-history', 'load-cache-bytes']) {
          ipcMain.removeHandler(name);
          ipcMain.handle(name, () => new Promise(resolve => ipcMain.once(`resume-${name}`, resolve)));
        }
      });
      await page.reload();
      const bar = page.getByRole('progressbar', { name: label });
      await expect(bar).toHaveAttribute('aria-valuenow', '50');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(page.getByRole('navigation')).toHaveCount(0);
      await expect(home).toHaveCount(0);
      if (theme === 'light') {
        expect(await page.locator('.startup-screen').evaluate(element => element.getAnimations({ subtree: true })
          .some(animation => animation.effect.getTiming().iterations === Infinity))).toBe(false);
      }
      await app.evaluate(({ ipcMain }) => ipcMain.emit('resume-load-history', []));
      await expect(bar).toHaveAttribute('aria-valuenow', '67');
      await app.evaluate(({ ipcMain }) => ipcMain.emit('resume-load-cache-bytes', null));
      await expect(page.locator('.startup-screen')).toHaveCount(0);
      await expect(home).toBeVisible();
      await expect(page.getByRole('navigation').first()).toBeVisible();
    } finally {
      await closeTestApp(app);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}

test('an unreadable saved channel list is reported at startup instead of treated as missing', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-startup-cache-'));
  let app;
  try {
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({
      Language: 'en', Appearance: 'dark', DiscordRpcEnabled: false, TelemetryConsent: 'declined'
    }));
    app = await electron.launch({
      args: ['.', '--disable-gpu'], cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, FREAKYIPTV_E2E: '1', FREAKYIPTV_DATA_DIR: root }
    });
    const page = app.windows()[0] || await app.firstWindow();
    await expect(page.getByRole('button', { name: 'Add playlist' })).toBeVisible();
    // Production path: the bytes are stored through the bridge and read back by the real handler.
    const saved = await page.evaluate(async () => {
      const settings = await window.electron.loadSettings();
      await window.electron.saveSettings({ ...settings, playlistUrl: 'https://startup-cache.invalid/list.m3u', autoplayLastChannel: false });
      return window.electron.saveCacheBytes(new TextEncoder().encode('{"not":"a snapshot"'));
    });
    expect(saved).toBe(true);
    // Keep the automatic refresh pending so its result cannot replace the startup notice.
    await app.evaluate(({ ipcMain }) => {
      process.getBuiltinModule('node:module').createRequire(`${process.cwd()}/package.json`)('./e2e/sourceStub.cjs')
        .installSourceStub(ipcMain, () => new Promise(() => {}));
    });
    await page.reload();
    await expect(page.locator('.startup-screen')).toHaveCount(0);
    await expect(page.getByRole('alert').filter({ hasText: 'The saved channel list could not be read.' })).toBeVisible();
    await expect(page.getByRole('navigation').first()).toBeVisible();
  } finally {
    await closeTestApp(app);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
