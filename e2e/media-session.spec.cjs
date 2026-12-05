const { closeTestApp } = require('./closeTestApp.cjs');
const { test, expect, _electron: electron } = require('playwright/test');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('publishes channel logo, name, and current programme to system Media Session and clears on stop', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-media-session-'));
  const { ELECTRON_RUN_AS_NODE: _runAsNode, ...appEnv } = process.env;
  const app = await electron.launch({
    args: ['.', '--disable-gpu'],
    cwd: path.resolve(__dirname, '..'),
    env: { ...appEnv, FREAKYIPTV_E2E: '1', FREAKYIPTV_DATA_DIR: root }
  });
  try {
    const page = app.windows()[0] || await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');

    const playlistUrl = 'https://media-session.example.test/playlist.m3u';
    const epgUrl = 'https://media-session.example.test/guide.xml';
    const svgLogo = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="100" viewBox="0 0 400 100"><rect width="400" height="100" fill="#ffffff"/><text x="32" y="68" font-size="52" font-family="sans-serif" fill="#111111">RTP 1</text></svg>`;
    const svgLogoDataUrl = `data:image/svg+xml;base64,${Buffer.from(svgLogo).toString('base64')}`;
    const now = Date.now();
    const channels = [
      {
        id: 'channel-rtp1',
        tvgId: 'rtp1.pt',
        name: 'PT: RTP 1 Full HD',
        groupTitle: 'Portugal',
        streamUrl: 'https://media-session.example.test/rtp1.mp4',
        logoUrl: svgLogoDataUrl,
        duration: -1,
        attributes: {}
      },
      {
        id: 'channel-sic',
        tvgId: 'sic.pt',
        name: 'PT: SIC HD',
        groupTitle: 'Portugal',
        streamUrl: 'https://media-session.example.test/sic.mp4',
        logoUrl: '',
        duration: -1,
        attributes: {}
      }
    ];
    const programs = [
      {
        channelId: 'rtp1.pt',
        title: 'Telejornal',
        subTitle: '',
        description: '',
        category: 'News',
        iconUrl: '',
        startUtc: new Date(now - 10 * 60 * 1000).toISOString(),
        stopUtc: new Date(now + 50 * 60 * 1000).toISOString(),
        rawStart: '',
        rawStop: ''
      }
    ];
    const settings = {
      playlistUrl,
      epgUrl,
      lastPlayedChannelId: '',
      favoriteChannelIds: [],
      recentlyViewedChannelIds: [],
      volume: 50,
      autoplayLastChannel: false,
      autoRefreshHours: 24,
      historyRetentionDays: 30,
      discordRpcEnabled: false,
      appearance: 'dark',
      language: 'en'
    };
    const cache = {
      schemaVersion: 1,
      playlistUrlHash: createHash('sha256').update(playlistUrl).digest('hex').slice(0, 16),
      epgUrlHash: createHash('sha256').update(epgUrl).digest('hex').slice(0, 16),
      parserVersion: 'react-ts-v1',
      savedAtUtc: new Date(now).toISOString(),
      channels,
      programs,
      epgChannelDisplayNames: { 'rtp1.pt': 'RTP 1' },
      epgNormalizedNameMap: { 'rtp 1': 'rtp1.pt' }
    };

    await page.evaluate(async ({ settings, cache }) => {
      await window.electron.saveSettings(settings);
      await window.electron.saveCache(cache);
    }, { settings, cache });
    await page.reload();

    await page.getByRole('button', { name: 'Live TV', exact: true }).click();
    await page.getByRole('button', { name: 'Play RTP 1', exact: true }).click();

    await expect.poll(async () => page.evaluate(() => {
      const metadata = navigator.mediaSession?.metadata;
      if (!metadata) return null;
      const artwork = metadata.artwork[0];
      const type = artwork?.type || '';
      const src = artwork?.src || '';
      return {
        title: metadata.title,
        artist: metadata.artist,
        album: metadata.album,
        artworkCount: metadata.artwork.length,
        artworkSizes: artwork?.sizes || '',
        artworkIsRaster: type === 'image/png' || type === 'image/jpeg',
        artworkMatchesType: Boolean(type) && src.startsWith(`data:${type};base64,`)
      };
    })).toEqual({
      title: 'RTP 1',
      artist: 'Telejornal',
      album: '',
      artworkCount: 1,
      artworkSizes: '512x512',
      artworkIsRaster: true,
      artworkMatchesType: true
    });

    const rtpArtworkSrc = await page.evaluate(() => navigator.mediaSession.metadata?.artwork[0]?.src || '');
    expect(rtpArtworkSrc.length).toBeGreaterThan(200);

    await page.locator('button[title="Next channel"]').click();

    await expect.poll(async () => page.evaluate(() => {
      const metadata = navigator.mediaSession?.metadata;
      if (!metadata) return null;
      const artwork = metadata.artwork[0];
      const type = artwork?.type || '';
      const src = artwork?.src || '';
      return {
        title: metadata.title,
        artist: metadata.artist,
        album: metadata.album,
        artworkSizes: artwork?.sizes || '',
        artworkIsRaster: type === 'image/png' || type === 'image/jpeg',
        artworkMatchesType: Boolean(type) && src.startsWith(`data:${type};base64,`)
      };
    })).toEqual({
      title: 'SIC',
      artist: 'Live TV',
      album: '',
      artworkSizes: '512x512',
      artworkIsRaster: true,
      artworkMatchesType: true
    });

    const sicArtworkSrc = await page.evaluate(() => navigator.mediaSession.metadata?.artwork[0]?.src || '');
    expect(sicArtworkSrc).not.toBe(rtpArtworkSrc);

    await page.locator('button[title="Stop playback"]').click();

    await expect.poll(async () => page.evaluate(() => ({
      hasMetadata: navigator.mediaSession?.metadata !== null,
      playbackState: navigator.mediaSession?.playbackState || ''
    }))).toEqual({
      hasMetadata: false,
      playbackState: 'none'
    });
  } finally {
    await closeTestApp(app);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
