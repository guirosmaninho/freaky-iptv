const { test, expect, _electron: electron } = require('playwright/test');
const { closeTestApp } = require('./closeTestApp.cjs');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTelemetryServer } = require('../website/telemetry-server/server.cjs');

test.describe('Anonymous opt-in telemetry', () => {
  test('shows first-launch opt-in dialog, respects decline, sends anonymous telemetry on opt-in and supports disabling in Settings', async () => {
    const telemetrySrv = createTelemetryServer({ dbPath: ':memory:', devBypassAccess: true, publicStatsCacheMs: 0 });
    await new Promise(resolve => telemetrySrv.server.listen(0, '127.0.0.1', resolve));
    const port = telemetrySrv.server.address().port;
    const endpoint = `http://127.0.0.1:${port}`;

    const declineDir = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-telemetry-decline-'));
    const acceptDir = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-telemetry-accept-'));

    try {
      // 1. Decline flow: dialog appears, zero requests sent before or after decline, does not reappear on reload
      const app1 = await electron.launch({
        args: ['.', '--disable-gpu'],
        cwd: path.resolve(__dirname, '..'),
        env: {
          ...process.env,
          FREAKYIPTV_E2E: '1',
          FREAKYIPTV_TELEMETRY_PROMPT: '1',
          FREAKYIPTV_TELEMETRY_ENDPOINT: endpoint,
          FREAKYIPTV_DATA_DIR: declineDir
        }
      });
      try {
        const page = await app1.firstWindow();
        await page.waitForLoadState('domcontentloaded');
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();

        // Still zero users before choice
        const beforeStats = await (await fetch(`${endpoint}/api/v1/public/stats`)).json();
        expect(beforeStats.totalUsers).toBe(0);
        expect(beforeStats.onlineNow).toBe(0);

        await page.getByRole('button', { name: "Don't share" }).click();
        await expect(dialog).toBeHidden();

        await page.reload();
        await expect(page.locator('.home-greeting-hero')).toBeVisible();
        await expect(page.getByRole('dialog')).toHaveCount(0);

        const afterDeclineStats = await (await fetch(`${endpoint}/api/v1/public/stats`)).json();
        expect(afterDeclineStats.totalUsers).toBe(0);
        expect(afterDeclineStats.onlineNow).toBe(0);
      } finally {
        await closeTestApp(app1);
      }

      // 2. Accept flow: dialog appears -> opt in -> sends anonymous heartbeat -> inspect & disable in Settings -> Privacy
      const app2 = await electron.launch({
        args: ['.', '--disable-gpu'],
        cwd: path.resolve(__dirname, '..'),
        env: {
          ...process.env,
          FREAKYIPTV_E2E: '1',
          FREAKYIPTV_TELEMETRY_PROMPT: '1',
          FREAKYIPTV_TELEMETRY_ENDPOINT: endpoint,
          FREAKYIPTV_DATA_DIR: acceptDir
        }
      });
      try {
        const page = await app2.firstWindow();
        await page.waitForLoadState('domcontentloaded');
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();

        await page.getByRole('button', { name: 'Share anonymous statistics' }).click();
        await expect(dialog).toBeHidden();

        await expect.poll(async () => {
          const stats = await (await fetch(`${endpoint}/api/v1/public/stats`)).json();
          return { users: stats.totalUsers, online: stats.onlineNow };
        }, { timeout: 5000 }).toEqual({ users: 1, online: 1 });

        // Open Settings -> Privacy -> Inspect sample payload -> Turn off telemetry
        await page.getByRole('button', { name: 'Settings', exact: true }).click();
        await page.getByRole('button', { name: 'Privacy', exact: true }).click();
        await page.getByRole('button', { name: 'Inspect sample payload' }).click();
        const preview = page.getByLabel('Anonymous telemetry payload preview');
        await expect(preview).toBeVisible();
        const previewText = await preview.textContent();
        expect(previewText).toContain('"persistentUserId": false');
        expect(previewText).toContain('"playlistOrEpgUrlsIncluded": false');
        expect(previewText).toContain('"liveTimeshiftEnabled": true');
        expect(previewText).toContain('"playlistCountBucket"');
        expect(previewText).toContain('"displayResolution"');

        await page.getByLabel('Share anonymous usage statistics').uncheck();
        await page.getByRole('button', { name: 'Save changes' }).click();

        await expect.poll(async () => {
          const stats = await (await fetch(`${endpoint}/api/v1/public/stats`)).json();
          return stats.onlineNow;
        }, { timeout: 5000 }).toBe(0);
      } finally {
        await closeTestApp(app2);
      }
    } finally {
      await telemetrySrv.close();
      fs.rmSync(declineDir, { recursive: true, force: true });
      fs.rmSync(acceptDir, { recursive: true, force: true });
    }
  });
});
