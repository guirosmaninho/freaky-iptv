const { closeTestApp } = require('./closeTestApp.cjs');
const { test, expect, _electron: electron } = require('playwright/test');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const ffmpegPath = require('ffmpeg-static');

async function revealHud(page) {
  const viewport = page.viewportSize() || { width: 1280, height: 720 };
  const x = Math.round(viewport.width / 2);
  const y = Math.round(viewport.height / 2);
  await page.mouse.move(Math.max(16, x - 16), y);
  await page.mouse.move(x, y);
  await expect(page.locator('.hud-controls-shell')).toHaveClass(/hud-controls-shell--visible/);
}

test('pauses, rewinds and returns to a live HLS stream', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-timeshift-'));
  let electronApp;
  let server;
  try {
    execFileSync(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=15',
      '-t', '90', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '15', '-sc_threshold', '0',
      '-hls_time', '1', '-hls_list_size', '0', '-hls_segment_filename', path.join(directory, 'segment%d.ts'),
      path.join(directory, 'complete.m3u8')
    ]);
    let firstManifestAt;
    server = http.createServer((request, response) => {
      const { pathname } = new URL(request.url, 'http://fixture.local');
      response.setHeader('Access-Control-Allow-Origin', '*');
      if (pathname === '/live.m3u8') {
        firstManifestAt ??= Date.now();
        const segments = Math.min(90, 12 + Math.floor((Date.now() - firstManifestAt) / 1000));
        response.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        response.end('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:0\n' +
          Array.from({ length: segments }, (_, index) => `#EXTINF:1.0,\nsegment${index}.ts\n`).join(''));
      } else if (/^\/segment\d+\.ts$/.test(pathname)) {
        response.setHeader('Content-Type', 'video/mp2t');
        response.end(fs.readFileSync(path.join(directory, pathname.slice(1))));
      } else {
        response.writeHead(404).end();
      }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

    const origin = `http://127.0.0.1:${server.address().port}`;
    const playlistUrl = `${origin}/playlist.m3u`;
    const dataDirectory = path.join(directory, 'data');
    fs.mkdirSync(dataDirectory);
    fs.writeFileSync(path.join(dataDirectory, 'settings.json'), JSON.stringify({ Language: 'en', DiscordRpcEnabled: false }));
    electronApp = await electron.launch({
      args: ['.', '--disable-gpu', '--mute-audio'], cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, FREAKYIPTV_E2E: '1', FREAKYIPTV_DATA_DIR: dataDirectory }
    });
    const page = await electronApp.firstWindow();
    await page.setViewportSize({ width: 1280, height: 720 });
    const channels = [{
      id: 'fixture-live', tvgId: '', name: 'Live fixture', streamUrl: `${origin}/live.m3u8`, logoUrl: '',
      groupTitle: '', duration: -1, attributes: {}
    }];
    const cache = {
      schemaVersion: 1, parserVersion: 'react-ts-v1', playlistUrlHash: createHash('sha256').update(playlistUrl).digest('hex').slice(0, 16),
      epgUrlHash: '', savedAtUtc: new Date().toISOString(), channels, programs: [], epgChannelDisplayNames: {}, epgNormalizedNameMap: {}
    };
    await page.evaluate(async ({ sourceUrl, snapshot }) => {
      const settings = await window.electron.loadSettings();
      await window.electron.saveSettings({ ...settings, playlistUrl: sourceUrl, discordRpcEnabled: false });
      await window.electron.saveCache(snapshot);
    }, { sourceUrl: playlistUrl, snapshot: cache });
    await page.reload();

    await page.getByRole('button', { name: 'Live TV', exact: true }).click();
    await page.getByRole('button', { name: 'Play Live fixture', exact: true }).click();

    const video = page.locator('.player-video');
    const hud = page.locator('.hud-controls-shell');
    const tray = hud.locator('.live-timeshift-tray');
    const controls = hud.getByRole('group', { name: 'Live playback controls' });
    const rewind = hud.getByRole('button', { name: 'Rewind 10 seconds' });
    const pause = hud.getByRole('button', { name: 'Pause', exact: true });
    const timeline = controls.getByRole('slider', { name: 'Live playback position' });
    const goLiveButton = controls.getByRole('button', { name: 'Go live', exact: true });
    const readTime = () => video.evaluate(element => element.currentTime);
    const hideBufferedRanges = () => video.evaluate(element => {
      Object.defineProperty(element, 'buffered', { value: { length: 0 }, configurable: true });
    });
    const restoreBufferedRanges = () => video.evaluate(element => { delete element.buffered; });
    const readControlPositions = () => hud.evaluate(element => {
      const positions = ['.hud-transport', '.hud-utilities', '.live-timeshift-range'];
      return positions.map(selector => {
        const bounds = element.querySelector(selector)?.getBoundingClientRect();
        return bounds && [bounds.x, bounds.y, bounds.width, bounds.height].map(Math.round);
      });
    });

    await expect.poll(readTime).toBeGreaterThan(0.1);
    await hideBufferedRanges();
    await page.getByRole('button', { name: 'Expand Live fixture player', exact: true }).click();
    await expect(pause).toBeEnabled();
    await expect(rewind).toBeDisabled();
    await expect(controls).toBeHidden();
    const initialButtons = (await readControlPositions()).slice(0, 2);
    const initialHud = await hud.boundingBox();

    // Becoming seekable while watching live enables Rewind 10s without expanding the timeshift tray.
    await restoreBufferedRanges();
    await expect(rewind).toBeEnabled({ timeout: 15_000 });
    await revealHud(page);
    await expect(controls).toBeHidden();
    await expect(hud).not.toHaveClass(/hud-controls-shell--timeshift/);
    await expect.poll(async () => Math.round((await tray.boundingBox()).height)).toBe(0);
    expect((await readControlPositions()).slice(0, 2)).toEqual(initialButtons);
    const liveHud = await hud.boundingBox();
    expect(Math.round(liveHud.height)).toBe(Math.round(initialHud.height));
    expect(Math.round(liveHud.y)).toBe(Math.round(initialHud.y));

    // Rewinding 10s expands the HUD upward with CSS animations while keeping transport controls anchored.
    await revealHud(page);
    const liveTimeBeforeRewind = await readTime();
    await rewind.click();
    await expect.poll(readTime).toBeLessThan(liveTimeBeforeRewind - 0.5);
    await expect(hud).toHaveClass(/hud-controls-shell--timeshift/);
    await expect(controls).toBeVisible();
    await expect(timeline).toHaveAttribute('aria-valuetext', /behind live/);
    const expandAnimation = await tray.evaluate(element => {
      const style = getComputedStyle(element);
      const hudStyle = getComputedStyle(element.closest('.hud-controls-shell'));
      return {
        trayProps: style.transitionProperty,
        trayDuration: style.transitionDuration,
        hudProps: hudStyle.transitionProperty
      };
    });
    expect(expandAnimation.trayProps).toContain('grid-template-rows');
    expect(expandAnimation.trayProps).toContain('opacity');
    expect(expandAnimation.hudProps).toContain('--liquid-radius');
    await expect.poll(async () => {
      const box = await hud.boundingBox();
      return box ? Math.round(box.height) : 0;
    }).toBeGreaterThan(Math.round(liveHud.height) + 20);
    // Wait for expand transition to settle before checking exact positions.
    await expect.poll(async () => tray.evaluate(element => element.getAnimations().length)).toBe(0);
    const expandedHud = await hud.boundingBox();
    const expandedPositions = await readControlPositions();
    expect(expandedPositions.slice(0, 2)).toEqual(initialButtons);
    expect(expandedHud.y).toBeLessThan(liveHud.y);
    expect(Math.round(expandedHud.y + expandedHud.height)).toBe(Math.round(liveHud.y + liveHud.height));

    // The engine can briefly report an empty buffer during a seek without collapsing the bar.
    await hideBufferedRanges();
    await expect(timeline).toBeDisabled();
    await expect(controls).toBeVisible();
    expect(await readControlPositions()).toEqual(expandedPositions);
    await restoreBufferedRanges();
    await expect(timeline).toBeEnabled();

    // Clicking Go live returns to live playback and collapses the timeshift bar back to the compact pill.
    await revealHud(page);
    const rewoundAt = await readTime();
    await goLiveButton.click();
    await expect(hud).not.toHaveClass(/hud-controls-shell--timeshift/);
    await expect.poll(() => video.evaluate(element => element.paused)).toBe(false);
    await expect.poll(readTime).toBeGreaterThan(rewoundAt + 1);
    await expect(controls).toBeHidden();
    await expect.poll(async () => {
      const box = await hud.boundingBox();
      return box ? Math.round(box.height) : 0;
    }).toBe(Math.round(liveHud.height));
    const collapsedHud = await hud.boundingBox();
    expect(Math.round(collapsedHud.y + collapsedHud.height)).toBe(Math.round(liveHud.y + liveHud.height));
    expect((await readControlPositions()).slice(0, 2)).toEqual(initialButtons);

    // Pausing a live stream expands the timeshift bar; rewinding while paused keeps playback paused.
    await revealHud(page);
    await pause.click();
    await expect.poll(() => video.evaluate(element => element.paused)).toBe(true);
    await expect(hud).toHaveClass(/hud-controls-shell--timeshift/);
    await expect(controls).toBeVisible();
    await expect.poll(async () => tray.evaluate(element => element.getAnimations().length)).toBe(0);
    await expect(rewind).toBeEnabled({ timeout: 15_000 });
    await revealHud(page);
    const pausedAt = await readTime();
    await rewind.click();
    await expect.poll(readTime).toBeLessThan(pausedAt - 0.5);
    expect(await video.evaluate(element => element.paused)).toBe(true);
    await expect(timeline).toHaveAttribute('aria-valuetext', /behind live/);

    // Dragging the slider all the way to the live edge keeps the bar open until pointer release, then collapses.
    await revealHud(page);
    const sliderBox = await timeline.boundingBox();
    await page.mouse.move(sliderBox.x + sliderBox.width * 0.25, sliderBox.y + sliderBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(sliderBox.x + sliderBox.width + 12, sliderBox.y + sliderBox.height / 2, { steps: 6 });
    await expect(controls).toBeVisible();
    await page.mouse.up();
    await expect(hud).not.toHaveClass(/hud-controls-shell--timeshift/);
    await expect.poll(() => video.evaluate(element => element.paused)).toBe(false);
    await expect(controls).toBeHidden();
    await expect.poll(async () => {
      const box = await hud.boundingBox();
      return box ? Math.round(box.height) : 0;
    }).toBe(Math.round(liveHud.height));

    // Keyboard arrows: ArrowRight while live does nothing; ArrowLeft rewinds 10s and expands; ArrowRight advances back to live.
    await page.keyboard.press('ArrowRight');
    await expect(controls).toBeHidden();
    await expect(hud).not.toHaveClass(/hud-controls-shell--timeshift/);

    await expect(rewind).toBeEnabled({ timeout: 15_000 });
    await expect.poll(
      () => video.evaluate(element => (element.buffered.length > 0 ? element.currentTime - element.buffered.start(0) : 0)),
      { timeout: 15_000 }
    ).toBeGreaterThanOrEqual(2);
    const beforeArrowRewind = await readTime();
    await page.keyboard.press('ArrowLeft');
    await expect.poll(readTime).toBeLessThan(beforeArrowRewind - 0.5);
    await expect(hud).toHaveClass(/hud-controls-shell--timeshift/);
    await expect(controls).toBeVisible();
    await expect(timeline).toBeEnabled();
    await expect(timeline).toHaveAttribute('aria-valuetext', /behind live/);
    await expect.poll(async () => tray.evaluate(element => element.getAnimations().length)).toBe(0);

    const rewoundByArrowAt = await readTime();
    await page.keyboard.press('ArrowRight');
    await expect.poll(readTime).toBeGreaterThan(rewoundByArrowAt + 0.5);
    if (await hud.evaluate(element => element.classList.contains('hud-controls-shell--timeshift'))) {
      await expect(timeline).toBeEnabled();
      await page.keyboard.press('ArrowRight');
    }
    await expect(hud).not.toHaveClass(/hud-controls-shell--timeshift/);
    await expect(controls).toBeHidden();
    await expect.poll(async () => {
      const box = await hud.boundingBox();
      return box ? Math.round(box.height) : 0;
    }).toBe(Math.round(liveHud.height));

    // Narrow viewport check with expanded timeshift controls in Portuguese and light appearance.
    await page.evaluate(() => window.electron.patchSettings({ language: 'pt-PT', appearance: 'light' }));
    await page.setViewportSize({ width: 680, height: 600 });
    await page.reload();
    await page.getByRole('button', { name: 'TV em direto', exact: true }).click();
    await page.getByRole('button', { name: 'Reproduzir Live fixture', exact: true }).click();
    await expect.poll(readTime).toBeGreaterThan(0.1);
    const compact = page.locator('.player-shell--compact');
    await expect(compact.getByRole('button', { name: 'Recuar 10 segundos' })).toHaveCount(0);
    await expect(compact.getByRole('button', { name: 'Pausar', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Expandir leitor de Live fixture', exact: true }).click();
    const rewindPt = hud.getByRole('button', { name: 'Recuar 10 segundos' });
    await expect(rewindPt).toBeEnabled({ timeout: 15_000 });
    await revealHud(page);
    await rewindPt.click();
    const goLivePt = hud.getByRole('button', { name: 'Voltar ao direto', exact: true });
    await expect(goLivePt).toBeVisible();
    await expect.poll(async () => tray.evaluate(element => element.getAnimations().length)).toBe(0);
    await expect(hud.getByRole('button', { name: 'Pausar', exact: true })).toBeInViewport();
    const bounds = await hud.evaluate((element) => {
      const { left, right, top, bottom } = element.getBoundingClientRect();
      return [...element.querySelectorAll('button, input')].filter(control => control.getClientRects().length > 0)
        .every(control => {
          const box = control.getBoundingClientRect();
          return box.left >= left - 1 && box.right <= right + 1 && box.top >= top - 1 && box.bottom <= bottom + 1;
        });
    });
    expect(bounds).toBe(true);

    // Turning off live rewind in Settings persists across reload and removes rewind controls and shortcuts.
    await revealHud(page);
    await hud.getByRole('button', { name: 'Parar reprodução' }).click();
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.getByRole('button', { name: 'Definições', exact: true }).click();
    await page.getByRole('button', { name: 'Reprodução', exact: true }).click();
    const timeshiftCheckbox = page.getByRole('checkbox', { name: 'Manter buffer para recuar em direto', exact: true });
    await expect(timeshiftCheckbox).toBeChecked();
    await timeshiftCheckbox.uncheck();
    await page.getByRole('button', { name: 'Guardar alterações', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Guardar alterações', exact: true })).toBeDisabled();

    await page.reload();
    await page.getByRole('button', { name: 'Definições', exact: true }).click();
    await page.getByRole('button', { name: 'Reprodução', exact: true }).click();
    await expect(page.getByRole('checkbox', { name: 'Manter buffer para recuar em direto', exact: true })).not.toBeChecked();

    await page.getByRole('button', { name: 'TV em direto', exact: true }).click();
    await page.getByRole('button', { name: 'Reproduzir Live fixture', exact: true }).click();
    await expect.poll(readTime).toBeGreaterThan(0.5);
    await expect(compact.getByRole('button', { name: 'Recuar 10 segundos' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Expandir leitor de Live fixture', exact: true }).click();
    await revealHud(page);
    await expect(hud.getByRole('button', { name: 'Recuar 10 segundos' })).toHaveCount(0);
    await expect(hud.getByRole('group', { name: 'Controlos da emissão em direto' })).toHaveCount(0);

    const beforeDisabledArrow = await readTime();
    await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(300);
    expect(await readTime()).toBeGreaterThanOrEqual(beforeDisabledArrow - 0.1);
    await expect(hud).not.toHaveClass(/hud-controls-shell--timeshift/);

    await revealHud(page);
    await hud.getByRole('button', { name: 'Pausar', exact: true }).click();
    await expect.poll(() => video.evaluate(element => element.paused)).toBe(true);
    await expect(hud).not.toHaveClass(/hud-controls-shell--timeshift/);
    await revealHud(page);
    await hud.getByRole('button', { name: 'Reproduzir', exact: true }).click();
    await expect.poll(() => video.evaluate(element => element.paused)).toBe(false);
  } finally {
    await closeTestApp(electronApp);
    server?.closeAllConnections();
    if (server) await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
