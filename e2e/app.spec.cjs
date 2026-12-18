const { closeTestApp } = require('./closeTestApp.cjs');
const { revealHud, clickHud } = require('./revealHud.cjs');
const { test, expect, _electron: electron } = require('playwright/test');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const ffmpegPath = require('ffmpeg-static');
const fixtureDurationSeconds = 30;

test.describe.configure({ mode: 'serial' });

let electronApp;
let page;
let fixtureRoot;
let mediaDirectory;
let server;
let baseUrl;
let paceRecordingStream = false;

function startFixtureServer(videoPath) {
  return new Promise((resolve) => {
    const instance = http.createServer((request, response) => {
      const pathname = new URL(request.url, 'http://fixture.local').pathname;
      if (pathname === '/stream.mp4') {
        const stat = fs.statSync(videoPath);
        const range = request.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
        const start = range ? Number(range[1]) : 0;
        const end = range && range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
        response.writeHead(range ? 206 : 200, {
          'Content-Type': 'video/mp4',
          'Content-Length': end - start + 1,
          ...(range ? { 'Content-Range': `bytes ${start}-${end}/${stat.size}` } : {}),
          'Accept-Ranges': 'bytes',
          'Access-Control-Allow-Origin': '*'
        });
        const stream = fs.createReadStream(videoPath, { start, end, highWaterMark: 64 * 1024 });
        response.once('close', () => stream.destroy());
        if (paceRecordingStream) {
          stream.on('data', chunk => {
            stream.pause();
            const chunkDurationMs = fixtureDurationSeconds * 1000 * chunk.length / stat.size;
            response.write(chunk, () => setTimeout(() => stream.resume(), chunkDurationMs));
          });
          stream.on('end', () => response.end());
          stream.on('error', () => response.destroy());
        } else {
          stream.pipe(response);
        }
        return;
      }
      if (pathname === '/unauthorized') {
        response.writeHead(401).end('Unauthorized');
        return;
      }
      if (pathname === '/missing') {
        response.writeHead(404).end('Not found');
        return;
      }
      if (pathname === '/timeout') return;
      response.writeHead(200, { 'Content-Type': 'text/plain' }).end('fixture');
    });
    instance.listen(0, '127.0.0.1', () => resolve(instance));
  });
}

async function seedApplication() {
  const playlistUrl = `${baseUrl}/playlist.m3u`;
  const hash = createHash('sha256').update(playlistUrl).digest('hex').slice(0, 16);
  const channels = ['News One', 'Sport Two', 'Cinema Three'].map((name, index) => ({
    id: `fixture-${index + 1}`,
    tvgId: `fixture-${index + 1}`,
    name,
    logoUrl: '',
    groupTitle: index === 1 ? 'Sports' : 'General',
    streamUrl: `${baseUrl}/stream.mp4?channel=${index + 1}`,
    duration: -1,
    attributes: {}
  }));
  const settings = {
    playlistUrl,
    epgUrl: '',
    lastPlayedChannelId: '',
    favoriteChannelIds: ['fixture-2'],
    recentlyViewedChannelIds: [],
    volume: 55,
    qualityMappings: {},
    autoRefreshHours: 4,
    autoplayLastChannel: false,
    historyRetentionDays: 30,
    discordRpcEnabled: false,
    discordShowChannel: false,
    discordClientId: '',
    appearance: 'dark',
    recordingDirectory: mediaDirectory,
    recordingMode: 'source-mkv'
  };
  const cache = {
    schemaVersion: 1,
    playlistUrlHash: hash,
    epgUrlHash: '',
    parserVersion: 'react-ts-v1',
    savedAtUtc: new Date().toISOString(),
    channels,
    programs: [],
    epgChannelDisplayNames: {},
    epgNormalizedNameMap: {}
  };
  await page.evaluate(async ({ settings: nextSettings, cache: nextCache }) => {
    await window.electron.saveSettings(nextSettings);
    await window.electron.saveCache(nextCache);
  }, { settings, cache });
  await page.reload();
  await expect(page.locator('.home-greeting-hero')).toBeVisible();
}

test.beforeAll(async () => {
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'freakyiptv-e2e-'));
  mediaDirectory = path.join(fixtureRoot, 'recordings');
  fs.mkdirSync(mediaDirectory, { recursive: true });
  const videoPath = path.join(fixtureRoot, 'stream.mp4');
  execFileSync(ffmpegPath, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-t', String(fixtureDurationSeconds), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-movflags', '+faststart', videoPath
  ]);
  server = await startFixtureServer(videoPath);
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  electronApp = await electron.launch({
    args: ['.', '--disable-gpu', '--mute-audio'],
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      FREAKYIPTV_E2E: '1',
      FREAKYIPTV_DATA_DIR: path.join(fixtureRoot, 'data'),
      FREAKYIPTV_RECORDINGS_DIR: mediaDirectory,
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true'
    }
  });
  page = electronApp.windows()[0] || await electronApp.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.clock.install();
  await seedApplication();
});

test.afterAll(async () => {
  try {
    await closeTestApp(electronApp);
  } finally {
    server?.closeAllConnections();
    if (server) await new Promise(resolve => server.close(resolve));
    if (fixtureRoot) fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
});

test('renders the main screens at supported window sizes', async () => {
  expect(
    await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())
  ).toBe(process.env.FREAKYIPTV_E2E_VISIBLE === '1');
  const greetingHero = page.locator('.home-greeting-hero');
  await expect(greetingHero).toBeVisible();
  await expect(greetingHero.getByRole('heading')).toBeVisible();
  await expect(greetingHero.getByRole('button')).toBeVisible();
  await expect(greetingHero.locator('.home-greeting-detail, .home-greeting-eyebrow')).toHaveCount(0);
  const greetingId = await greetingHero.getAttribute('data-greeting-id');
  expect(greetingId).toBeTruthy();

  for (const [width, height] of [[1024, 600], [1280, 720], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    await page.screenshot({ animations: 'disabled', path: `output/playwright/home-${width}x${height}.png` });
  }

  for (const [width, height] of [[760, 420], [900, 500], [1365, 520], [2560, 640]]) {
    await page.setViewportSize({ width, height });
    const layout = await greetingHero.evaluate((hero) => {
      const heroRect = hero.getBoundingClientRect();
      const content = Array.from(hero.querySelectorAll('[data-greeting-content]'));
      return {
        horizontalOverflow: hero.scrollWidth > hero.clientWidth + 1,
        verticalOverflow: hero.scrollHeight > hero.clientHeight + 1,
        contentOutside: content.some((element) => {
          const rect = element.getBoundingClientRect();
          return rect.left < heroRect.left - 1 || rect.right > heroRect.right + 1 ||
            rect.top < heroRect.top - 1 || rect.bottom > heroRect.bottom + 1;
        })
      };
    });
    expect(layout, `Greeting layout at ${width}x${height}`).toEqual({
      horizontalOverflow: false,
      verticalOverflow: false,
      contentOutside: false
    });
  }

  await page.getByRole('button', { name: 'Live TV', exact: true }).click();
  await expect(page.getByRole('heading', { name: /^Live TV/, level: 2 })).toBeVisible();

  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await expect(page.locator('.home-greeting-hero')).toHaveAttribute('data-greeting-id', greetingId);

  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { name: 'Settings', level: 2 })).toBeVisible();
  const playlistField = page.getByLabel('M3U playlist URL');
  const epgField = page.getByLabel('XMLTV EPG URL (optional)');
  await expect(playlistField).toHaveAttribute('type', 'password');
  await expect(epgField).toHaveAttribute('type', 'password');
  await page.locator('.settings-secret-field').first().getByRole('button', { name: 'Show' }).click();
  await expect(playlistField).toHaveAttribute('type', 'url');
  await playlistField.focus();
  await playlistField.blur();
  await expect(playlistField).toHaveAttribute('type', 'password');
  await page.screenshot({ animations: 'disabled', path: 'output/playwright/settings-desktop.png' });
});

test('offers a manual update check in About on a development build', async () => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole('button', { name: 'About', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Updates' })).toBeVisible();
  const versionRow = page.locator('.about-info-row').filter({ hasText: 'App version' });
  const updateButton = versionRow.getByRole('button', { name: 'Check for updates', exact: true });
  await expect(page.locator('.about-updates').getByRole('button', { name: 'Check for updates', exact: true })).toHaveCount(0);
  const versionControlLayout = await versionRow.evaluate((row) => {
    const versionBadge = row.querySelector('.version-badge')?.getBoundingClientRect();
    const button = row.querySelector('button')?.getBoundingClientRect();
    return { versionBottom: versionBadge?.bottom, buttonTop: button?.top, buttonHeight: button?.height };
  });
  expect(versionControlLayout.buttonTop).toBeGreaterThanOrEqual(versionControlLayout.versionBottom - 1);
  expect(versionControlLayout.buttonHeight).toBeLessThanOrEqual(28);
  await expect(updateButton).toBeEnabled();
  await updateButton.click();
  await expect(page.getByRole('status').filter({ hasText: 'packaged application' })).toBeVisible();
  await expect(updateButton).toHaveAccessibleName('Check for updates');
});
test('zaps with arrow keys, wraps channels, and preserves full app mode', async () => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.getByRole('button', { name: 'Live TV', exact: true }).click();
  await page.locator('.live-page').getByRole('button', { name: 'Play News One', exact: true }).click();
  await expect(page.locator('#player-container')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start recording' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Take screenshot' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Playback statistics' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /last channel/i })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^play$/i })).toHaveCount(0);

  const compactGlass = await page.locator('#player-container.player-shell--compact').evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      isGlassHost: element.hasAttribute('data-glass-host'),
      hasGlassCanvas: Boolean(element.querySelector(':scope > canvas[aria-hidden="true"]')),
      backdropFilter: style.backdropFilter,
      isPlain: element.classList.contains('player-shell--reduced-effects'),
      reducedTransparency: window.matchMedia('(prefers-reduced-transparency: reduce)').matches
    };
  });
  // The compact bar sits over the app, not the video: plain CSS glass, no WebGL canvas.
  // Reduced transparency in the system (as on some CI hosts) makes it a solid surface.
  expect(compactGlass.isGlassHost).toBe(false);
  expect(compactGlass.hasGlassCanvas).toBe(false);
  expect(compactGlass.isPlain).toBe(compactGlass.reducedTransparency);
  if (compactGlass.reducedTransparency) expect(compactGlass.backdropFilter).toBe('none');
  else expect(compactGlass.backdropFilter).not.toBe('none');

  await page.getByRole('button', { name: /Expand News One player/ }).click();
  await expect(page.locator('.player-shell')).toHaveClass(/player-shell--expanded/);

  const hudGlass = await page.locator('.hud-controls-shell').evaluate((element) => {
    const fallback = element.querySelector('.hud-glass-layer');
    return {
      isGlassHost: element.hasAttribute('data-glass-host'),
      hasGlassCanvas: Boolean(element.querySelector(':scope > canvas[aria-hidden="true"]')),
      hasFallback: Boolean(fallback?.hasAttribute('data-glass-fallback')),
      fallbackBackdropFilter: fallback ? getComputedStyle(fallback).backdropFilter : 'none'
    };
  });
  expect(hudGlass.isGlassHost).toBe(true);
  expect(hudGlass.hasGlassCanvas).toBe(true);
  expect(hudGlass.hasFallback).toBe(true);
  expect(hudGlass.fallbackBackdropFilter).toBe('none');

  for (const viewportWidth of [1920, 1500, 1366, 1280, 1200, 1024]) {
    await page.setViewportSize({ width: viewportWidth, height: 720 });
    await revealHud(page);

    const layoutErrors = await page.locator('.hud-controls-inner').evaluate((hud) => {
      const isVisible = (element) => {
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
      };
      const intersects = (a, b) => (
        Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1
        && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1
      );
      const describe = (element) => element.getAttribute('title') || element.getAttribute('aria-label') || element.className || element.tagName;
      const errors = [];
      const groups = [...hud.querySelectorAll('.hud-channel, .hud-transport, .hud-utilities')].filter(isVisible);
      const controls = [...hud.querySelectorAll('button, input')].filter(isVisible);

      const groupCenters = groups.map((group) => {
        const rect = group.getBoundingClientRect();
        return rect.top + rect.height / 2;
      });
      if (Math.max(...groupCenters) - Math.min(...groupCenters) > 1) {
        errors.push('HUD groups are split across multiple rows');
      }
      if (hud.getBoundingClientRect().height > 120) {
        errors.push('HUD is taller than a single control row');
      }

      for (let left = 0; left < groups.length; left += 1) {
        for (let right = left + 1; right < groups.length; right += 1) {
          if (intersects(groups[left].getBoundingClientRect(), groups[right].getBoundingClientRect())) {
            errors.push(`${describe(groups[left])} overlaps ${describe(groups[right])}`);
          }
        }
      }
      for (let left = 0; left < controls.length; left += 1) {
        for (let right = left + 1; right < controls.length; right += 1) {
          if (intersects(controls[left].getBoundingClientRect(), controls[right].getBoundingClientRect())) {
            errors.push(`${describe(controls[left])} overlaps ${describe(controls[right])}`);
          }
        }
      }
      return errors;
    });
    expect(layoutErrors, `HUD layout at ${viewportWidth}px`).toEqual([]);
  }

  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.mouse.move(960, 540);

  const stopAlignment = await page.locator('.hud-controls-inner').evaluate((hud) => {
    const primary = hud.querySelector('.player-stop-button');
    const hudRect = hud.getBoundingClientRect();
    const primaryRect = primary.getBoundingClientRect();
    return Math.abs((primaryRect.left + primaryRect.width / 2) - (hudRect.left + hudRect.width / 2));
  });
  expect(stopAlignment).toBeLessThanOrEqual(1);

  await page.keyboard.press('Shift+ArrowRight');
  await expect(page.locator('.zap-overlay')).toContainText('Sport Two');
  await expect(page.locator('.hud-title')).toHaveText('Sport Two');
  await expect(page.locator('.player-shell')).toHaveClass(/player-shell--expanded/);

  await page.keyboard.press('PageDown');
  await expect(page.locator('.zap-overlay')).toContainText('News One');
  await expect(page.locator('.hud-title')).toHaveText('News One');
  await page.keyboard.press('PageUp');
  await expect(page.locator('.zap-overlay')).toContainText('Sport Two');
  await expect(page.locator('.hud-title')).toHaveText('Sport Two');

  const slider = page.getByRole('slider', { name: 'Playback volume' });
  const before = Number(await slider.inputValue());
  await page.keyboard.press('ArrowUp');
  await expect(slider).toHaveValue(String(Math.min(100, before + 5)));
  await page.mouse.move(10, 10);
  await expect(page.locator('.player-shell')).toHaveClass(/player-shell--controls-hidden/, { timeout: 5000 });
  await page.mouse.move(960, 540);
});

test('enters native fullscreen and returns without losing playback', async () => {
  test.skip(process.env.FREAKYIPTV_E2E_VISIBLE !== '1', 'Native fullscreen tests require FREAKYIPTV_E2E_VISIBLE=1.');
  await page.setViewportSize({ width: 1280, height: 720 });
  await clickHud(page.locator('button[title="Fullscreen"]'));
  await expect.poll(() => electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen())).toBe(true);
  // The macOS window flag changes before the renderer receives enter-full-screen.
  // Wait for that event to restart the HUD timer, then move away from the menu bar.
  await expect(page.locator('.player-shell')).toHaveClass(/player-shell--fullscreen/);
  await page.mouse.move(320, 240);
  // Advance past the 3500 ms idle deadline before desktop input can restart it.
  await page.clock.fastForward(3600);
  await expect(page.locator('.player-shell')).toHaveClass(/player-shell--controls-hidden/, { timeout: 5000 });
  await expect(page.locator('.player-video--immersive')).toHaveCSS('cursor', 'none');
  await page.mouse.move(640, 360);
  await expect(page.locator('.player-shell')).not.toHaveClass(/player-shell--controls-hidden/);
  await expect(page.locator('.player-video--immersive')).toHaveCSS('cursor', 'default');
  await clickHud(page.locator('button[title="Exit fullscreen"]'));
  await expect.poll(() => electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen())).toBe(false);
  await expect(page.locator('.player-shell')).toBeVisible();
});

test('stopping playback exits native fullscreen before removing the player', async () => {
  test.skip(process.env.FREAKYIPTV_E2E_VISIBLE !== '1', 'Native fullscreen tests require FREAKYIPTV_E2E_VISIBLE=1.');
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole('button', { name: 'Live TV', exact: true }).click();
  await page.locator('.live-page').getByRole('button', { name: 'Play News One', exact: true }).click();
  await expect(page.locator('.player-shell')).toBeVisible();
  await page.getByRole('button', { name: /Expand News One player/ }).click();
  await expect(page.locator('.player-shell')).toHaveClass(/player-shell--expanded/);

  await clickHud(page.locator('button[title="Fullscreen"]'));
  await expect(page.locator('.player-shell')).toHaveClass(/player-shell--fullscreen/);
  await expect.poll(() => electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen())).toBe(true);

  await clickHud(page.locator('button[title="Stop playback"]'));

  await expect.poll(() => electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen())).toBe(false);
  await expect(page.locator('.player-shell')).toHaveCount(0);
});

test('collapses native fullscreen straight to the playback bar from either entry point', async () => {
  test.skip(process.env.FREAKYIPTV_E2E_VISIBLE !== '1', 'Native fullscreen tests require FREAKYIPTV_E2E_VISIBLE=1.');
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole('button', { name: 'Live TV', exact: true }).click();
  await page.locator('.live-page').getByRole('button', { name: 'Play News One', exact: true }).click();
  const shell = page.locator('.player-shell');
  const video = await page.locator('.player-video').elementHandle();
  const nativeFullscreen = () => electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen());
  await expect.poll(() => video.evaluate(element => element.currentTime)).toBeGreaterThan(0.1);
  for (const expanded of [false, true]) {
    if (expanded) await page.getByRole('button', { name: 'Expand News One player' }).click();
    await clickHud(page.locator('button[title="Fullscreen"]'));
    await expect(shell).toHaveClass(/player-shell--fullscreen/);
    await expect.poll(nativeFullscreen).toBe(true);
    const position = await video.evaluate(element => element.currentTime);
    await clickHud(page.locator('button[title="Collapse player"]'));
    await expect.poll(nativeFullscreen).toBe(false);
    await expect(shell).toHaveClass(/player-shell--compact/);
    await expect(page.locator('.compact-details')).toBeVisible();
    await expect.poll(() => video.evaluate(element =>
      element.isConnected && !element.paused ? element.currentTime : 0)).toBeGreaterThan(position);
  }
  await page.locator('button[title="Stop playback"]').click();
  await expect(shell).toHaveCount(0);
});

test('keeps the red stop button centered and the expanded utilities in the compact player', async () => {
  await page.setViewportSize({ width: 1354, height: 720 });
  await page.getByRole('button', { name: 'Live TV', exact: true }).click();
  await page.locator('.live-page').getByRole('button', { name: 'Play News One', exact: true }).click();
  const bar = page.locator('.compact-bar-inner');
  const more = bar.getByRole('button', { name: 'More options' });
  await expect(more).toBeVisible();
  await expect(bar.getByRole('button', { name: 'Watch two channels' })).toBeHidden();
  await expect(bar.getByRole('button', { name: 'Pause', exact: true })).toHaveCount(1);
  await expect(bar.getByRole('button', { name: 'Rewind 10 seconds', exact: true })).toHaveCount(0);
  const titles = (root, selector) => root.locator(selector)
    .evaluateAll(buttons => buttons.map(button => button.title));
  const compactTransport = await titles(bar, '.hud-transport > button');
  const compactUtilities = await titles(bar, '.hud-utilities > button, .player-volume > button');
  expect(compactTransport).toEqual(['Previous channel', 'Stop playback', 'Pause', 'Next channel']);
  const stopCentered = root => root.evaluate(node => {
    const shell = node.closest('.player-shell--compact') || node.closest('.hud-controls-shell');
    const bounds = shell.getBoundingClientRect();
    const primary = node.querySelector('.player-stop-button').getBoundingClientRect();
    const buttonsFit = [...node.querySelectorAll('.hud-transport button[title], .hud-utilities button[title]')]
      .filter(button => !button.closest('[popover]'))
      .every(button => {
        const box = button.getBoundingClientRect();
        return box.width > 0 && box.left >= bounds.left && box.right <= bounds.right &&
          box.top >= bounds.top && box.bottom <= bounds.bottom;
      });
    const primaryCenter = primary.left + primary.width / 2;
    const barCenter = bounds.left + bounds.width / 2;
    return { buttonsFit, centerDelta: Math.abs(primaryCenter - barCenter) };
  });
  for (const width of [1440, 1354, 1280, 1151, 1024, 680]) {
    await page.setViewportSize({ width, height: 720 });
    await expect(more).toBeInViewport();
    await expect.poll(() => stopCentered(bar)).toEqual({ buttonsFit: true, centerDelta: expect.any(Number) });
    const metrics = await stopCentered(bar);
    expect(metrics.buttonsFit).toBe(true);
    expect(metrics.centerDelta).toBeLessThanOrEqual(1.5);
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await more.click();
  const menu = bar.getByRole('group', { name: 'More options' });
  await expect(menu).toBeInViewport();
  const actions = await menu.getByRole('button').allTextContents();
  await menu.getByRole('button', { name: 'Playback statistics' }).click();
  await expect(page.locator('.player-stats-panel')).toBeInViewport();
  await page.getByRole('button', { name: 'Close playback statistics' }).click();
  await bar.getByRole('button', { name: 'Expand player', exact: true }).click();
  const hud = page.locator('.hud-controls-shell');
  await expect(hud).toBeVisible();
  for (const width of [1440, 1280, 1024, 680]) {
    await page.setViewportSize({ width, height: 720 });
    await revealHud(page);
    const metrics = await stopCentered(hud);
    expect(metrics.buttonsFit).toBe(true);
    expect(metrics.centerDelta).toBeLessThanOrEqual(1.5);
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await revealHud(page);
  expect(await titles(hud, '.hud-utilities > button, .player-volume > button'))
    .toEqual([...compactUtilities.slice(0, -1), 'Collapse player']);
  await expect(hud.getByRole('button', { name: 'Pause', exact: true })).toBeEnabled();
  await page.clock.fastForward(3600);
  await expect(hud).toHaveClass(/hud-controls-shell--hidden/);
  await clickHud(hud.getByRole('button', { name: 'More options' }));
  await expect(hud.getByRole('group', { name: 'More options' }).getByRole('button')).toHaveText(actions);
  await page.keyboard.press('Escape');
  await clickHud(hud.locator('button[title="Stop playback"]'));
});

test('captures the video frame to disk and clipboard', async () => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.getByRole('button', { name: 'Live TV', exact: true }).click();
  await page.locator('.live-page').getByRole('button', { name: 'Play News One', exact: true }).click();
  await expect(page.locator('.player-shell')).toBeVisible();
  await page.getByRole('button', { name: /Expand News One player/ }).click();
  await expect(page.locator('.player-shell')).toHaveClass(/player-shell--expanded/);

  await expect.poll(() => page.locator('video').evaluate(video => video.videoWidth > 0 && video.currentTime > 0)).toBe(true);
  await clickHud(page.getByRole('button', { name: 'More options' }));
  await page.getByRole('button', { name: 'Take screenshot' }).click();
  await expect(page.locator('.player-media-notice')).toContainText('Screenshot');
  await expect.poll(() => fs.readdirSync(mediaDirectory).filter((name) => name.endsWith('.png')).length).toBe(1);
  const clipboardSize = await electronApp.evaluate(async ({ clipboard, nativeImage }) => {
    const [item] = await clipboard.read();
    const png = await item.getType('image/png');
    return nativeImage.createFromBuffer(Buffer.from(await png.arrayBuffer())).getSize();
  });
  expect(clipboardSize).toEqual({ width: 640, height: 360 });
});

test('does not pause live playback when the video is clicked or activated from the keyboard', async () => {
  const video = page.locator('video');
  const beforeClick = await video.evaluate(element => element.currentTime);
  await video.click({ position: { x: 80, y: 80 } });
  await page.waitForTimeout(500);
  const afterClick = await video.evaluate(element => element.currentTime);
  expect(afterClick).toBeGreaterThan(beforeClick);

  await video.focus();
  await page.keyboard.press('Space');
  await page.waitForTimeout(500);
  const afterKeyboard = await video.evaluate(element => element.currentTime);
  expect(afterKeyboard).toBeGreaterThan(afterClick);
});

test('builds a reserve after separate playback interruptions', async () => {
  if (await page.locator('.player-shell').count()) {
    await clickHud(page.getByRole('button', { name: 'Stop playback', exact: true }));
    await expect(page.locator('.player-shell')).toHaveCount(0);
  }
  await page.getByRole('button', { name: 'Live TV', exact: true }).click();
  await page.locator('.live-page').getByRole('button', { name: 'Play Cinema Three', exact: true }).click();
  await page.getByRole('button', { name: 'Expand Cinema Three player', exact: true }).click();
  const video = page.getByLabel('Cinema Three live video', { exact: true });
  await expect.poll(() => video.evaluate(element => !element.paused && element.currentTime > 0.1 &&
    element.buffered.length > 0 && element.buffered.end(0) - element.currentTime >= 4)).toBe(true);

  for (const progress of [25, 20]) {
    if (progress === 20) await page.clock.fastForward(3500);
    await video.evaluate(element => {
      Object.defineProperty(element, 'buffered', {
        configurable: true,
        get: () => ({ length: 1, start: () => 0, end: () => element.currentTime + 1 })
      });
      element.dispatchEvent(new Event('waiting'));
      element.dispatchEvent(new Event('stalled'));
    });
    try {
      expect(await video.evaluate(element => element.paused)).toBe(true);
      await expect(page.locator('.player-loading')).toContainText(`Buffering ${progress}%`);
    } finally {
      await video.evaluate(element => { delete element.buffered; });
    }
    await expect.poll(() => video.evaluate(element => ({
      paused: element.paused, ready: element.readyState, currentTime: element.currentTime,
      end: element.buffered.length ? element.buffered.end(0) : 0
    })), { timeout: 3000, message: `Resume after ${progress}%` }).toMatchObject({ paused: false });
    await expect(page.locator('.player-loading')).toHaveCount(0);
  }
});

test('records and gracefully finalizes a source MKV', async () => {
  const more = page.getByRole('button', { name: 'More options' });
  await clickHud(more);
  paceRecordingStream = true;
  try {
    await page.getByRole('button', { name: 'Start recording' }).click();
    await expect(more.locator('.player-record-dot')).toBeVisible();
    await expect.poll(() => page.evaluate(async () => (await window.electron.getRecordingState()).bytes), {
      timeout: 15_000
    }).toBeGreaterThan(1024);
  } finally {
    paceRecordingStream = false;
  }
  await clickHud(more);
  await page.getByRole('button', { name: 'Stop recording' }).click();
  await expect(more.locator('.player-record-dot')).toBeHidden({ timeout: 8000 });
  await expect.poll(() => fs.readdirSync(mediaDirectory).filter((name) => name.endsWith('.mkv')).length).toBe(1);
  await expect(page.locator('.player-media-notice')).toHaveText('MKV recording saved.');
  const file = fs.readdirSync(mediaDirectory).find((name) => name.endsWith('.mkv'));
  const output = path.join(mediaDirectory, file);
  expect(fs.statSync(output).size).toBeGreaterThan(1024);
  execFileSync(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-xerror', '-i', output, '-map', '0:v:0', '-map', '0:a:0', '-f', 'null', '-']);
});

test('creates a fixed-size statistics card and copies it to the clipboard', async () => {
  await page.getByRole('button', { name: 'Statistics', exact: true }).click();
  await page.getByRole('button', { name: 'Share statistics' }).click();
  await expect(page.getByRole('dialog', { name: 'Share viewing statistics' })).toBeVisible();
  await page.getByRole('button', { name: 'Copy image' }).click();
  await expect.poll(() => electronApp.evaluate(async ({ clipboard, nativeImage }) => {
    const [item] = await clipboard.read();
    if (!item?.types.includes('image/png')) return null;
    const png = await item.getType('image/png');
    return nativeImage.createFromBuffer(Buffer.from(await png.arrayBuffer())).getSize();
  })).toEqual({ width: 1200, height: 736 });
});

test('presents overlapping seasonal reviews in priority order', async () => {
  await page.clock.setSystemTime(new Date('2023-01-01T09:00:00.000Z'));
  const reviewHistory = [
    {
      sessionId: 'annual-session',
      channelId: 'fixture-1',
      canonicalChannelId: 'fixture-1',
      channelName: 'News One Full HD',
      baseChannelName: 'News One',
      channelGroup: 'General',
      startTimeUtc: '2022-12-10T20:00:00.000Z',
      endTimeUtc: '2022-12-10T22:00:00.000Z',
      playingDurationMs: 7_200_000,
      bytesConsumed: 536_870_912,
      bytesSource: 'network',
      qualityLabel: 'FHD',
      streamMode: 'copy'
    },
    {
      sessionId: 'monthly-session',
      channelId: 'fixture-2',
      canonicalChannelId: 'fixture-2',
      channelName: 'Sport Two HD',
      baseChannelName: 'Sport Two',
      channelGroup: 'Sports',
      startTimeUtc: '2022-12-15T19:00:00.000Z',
      endTimeUtc: '2022-12-15T20:00:00.000Z',
      playingDurationMs: 3_600_000,
      bytesConsumed: 0,
      qualityLabel: 'HD',
      streamMode: 'hardware'
    },
    {
      sessionId: 'weekly-session',
      channelId: 'fixture-1',
      canonicalChannelId: 'fixture-1',
      channelName: 'News One Full HD',
      baseChannelName: 'News One',
      channelGroup: 'General',
      startTimeUtc: '2022-12-19T20:00:00.000Z',
      endTimeUtc: '2022-12-19T21:00:00.000Z',
      playingDurationMs: 3_600_000,
      bytesConsumed: 0,
      qualityLabel: 'FHD',
      streamMode: 'copy'
    }
  ];

  await page.evaluate(async (history) => {
    const settings = await window.electron.loadSettings();
    await window.electron.saveSettings({ ...settings, historyRetentionDays: 3650, openedReviewIds: [], dismissedReviewIds: [] });
    await window.electron.saveHistory(history);
  }, reviewHistory);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Home', level: 2 })).toBeVisible();

  await page.setViewportSize({ width: 1920, height: 1080 });

  await expect(page.getByRole('button', { name: 'Year Review', exact: true })).toHaveClass(/sidebar-year-review--highlighted/);
  await page.getByRole('button', { name: 'Live TV', exact: true }).click();
  await page.locator('.live-page').getByRole('button', { name: 'Play News One', exact: true }).click();
  await expect(page.locator('.player-shell--compact')).toBeVisible();
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await page.getByRole('button', { name: /Open Year Review/ }).click();
  await expect(page.locator('.annual-review')).toHaveAttribute('aria-label', '2022 Year Review');
  await expect(page.getByRole('button', { name: 'Year Review', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Year Review', exact: true })).toHaveClass(/sidebar-year-review--highlighted/);
  const layout = await page.locator('.annual-review-footer, .player-shell--compact').evaluateAll((elements) =>
    elements.map(element => {
      const { top, bottom } = element.getBoundingClientRect();
      return { top, bottom };
    })
  );
  expect(layout).toHaveLength(2);
  expect(layout[0].bottom).toBeLessThanOrEqual(layout[1].top);
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.annual-review-progress')).toHaveAttribute('aria-label', /Chapter 2/);

  const savedSettings = await page.evaluate(() => window.electron.loadSettings());
  expect(savedSettings.openedReviewIds).toContain('annual:2022');

  await page.getByRole('button', { name: 'Exit Year Review' }).click();
  await expect(page.locator('.review-banner')).toHaveClass(/review-banner--opened/);
  await expect(page.locator('.review-banner')).not.toHaveClass(/review-banner--pending/);
  await page.getByRole('button', { name: /Dismiss Year Review/ }).click();
  await page.getByRole('button', { name: /Open Monthly Review/ }).click();
  await expect(page.getByRole('heading', { name: 'Statistics', level: 2 })).toBeVisible();

  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await expect(page.locator('.review-banner')).toHaveClass(/review-banner--opened/);
  await page.getByRole('button', { name: /Dismiss Monthly Review/ }).click();
  await page.getByRole('button', { name: /Open Weekly Review/ }).click();
  await expect(page.getByRole('heading', { name: 'Statistics', level: 2 })).toBeVisible();

  const dismissedSettings = await page.evaluate(() => window.electron.loadSettings());
  expect(dismissedSettings.dismissedReviewIds).toEqual(expect.arrayContaining(['annual:2022', 'monthly:2022-12']));
});

test('plays two channels independently and lets the viewer choose the audio', async () => {
  await page.setViewportSize({ width: 1024, height: 640 });
  await page.getByRole('button', { name: 'Live TV', exact: true }).click();
  await page.getByRole('button', { name: 'Play News One', exact: true }).click();
  const primary = page.getByLabel('News One live video', { exact: true });
  await expect.poll(() => primary.evaluate(video => video.currentTime)).toBeGreaterThan(0.1);

  await page.getByRole('button', { name: 'More options', exact: true }).click();
  await page.getByRole('button', { name: 'Watch two channels', exact: true }).click();
  const secondChannel = page.getByRole('combobox', { name: 'Second channel', exact: true });
  await secondChannel.fill('sport');
  await page.getByRole('option', { name: 'Sport Two', exact: true }).click();
  const secondary = page.getByLabel('Sport Two live video', { exact: true });
  await expect.poll(() => secondary.evaluate(video => video.currentTime)).toBeGreaterThan(0.1);
  const primaryBox = await primary.boundingBox();
  const secondaryBox = await secondary.boundingBox();
  expect(primaryBox.x + primaryBox.width).toBeLessThan(secondaryBox.x);
  expect(secondaryBox.x + secondaryBox.width).toBeLessThanOrEqual(1024);
  await expect(primary).toHaveJSProperty('muted', false);
  await expect(secondary).toHaveJSProperty('muted', true);

  await page.getByRole('button', { name: 'Second channel audio' }).click();
  await expect(primary).toHaveJSProperty('muted', true);
  await expect(secondary).toHaveJSProperty('muted', false);
  await secondChannel.fill('cinema');
  await secondChannel.press('Enter');
  const replacement = page.getByLabel('Cinema Three live video', { exact: true });
  await expect.poll(() => replacement.evaluate(video => video.currentTime)).toBeGreaterThan(0.1);
  await expect(replacement).toHaveJSProperty('muted', false);

  const elapsed = await primary.evaluate(video => video.currentTime);
  await page.getByRole('button', { name: 'Close side-by-side' }).click();
  await expect(replacement).toHaveCount(0);
  await expect(primary).toHaveJSProperty('muted', false);
  await expect.poll(() => primary.evaluate(video => video.currentTime)).toBeGreaterThan(elapsed);

  await page.evaluate(() => window.electron.patchSettings({ language: 'pt-PT', appearance: 'light' }));
  await page.setViewportSize({ width: 680, height: 600 });
  await page.reload();
  await page.getByRole('button', { name: 'TV em direto', exact: true }).click();
  await page.locator('.live-page').getByRole('button', { name: 'Reproduzir News One', exact: true }).click();
  await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
  await page.getByRole('button', { name: 'Ver dois canais lado a lado', exact: true }).click();
  await page.getByRole('combobox', { name: 'Segundo canal', exact: true }).fill('Sport');
  await page.getByRole('option', { name: 'Sport Two', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Fechar vista lado a lado' })).toBeInViewport();
  const fit = await page.locator('.player-shell--split').evaluate(element => ({
    width: element.clientWidth, contentWidth: element.scrollWidth
  }));
  expect(fit.contentWidth).toBeLessThanOrEqual(fit.width + 1);
});
