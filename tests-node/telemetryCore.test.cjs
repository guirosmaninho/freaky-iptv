const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, it } = require('node:test');

const {
  createTelemetryController,
  normalizeAudioCodec,
  normalizeQualityTier,
  normalizeVideoCodec,
  sanitizeCrashText,
  toAutoRefreshBucket,
  toDisplayResolutionBucket,
  toFavoritesBucket,
  toFpsBucket,
  toHistoryRetentionBucket,
  toPlaylistCountBucket,
  toPlaylistSizeBucket,
  toResolutionTier
} = require('../electron/telemetryCore.cjs');

describe('telemetryCore privacy and sanitization', () => {
  it('redacts URLs, credentials, user home paths, emails and IPs from crash text', () => {
    const raw = [
      'Error loading https://alice:s3cr3t@iptv.example.com:8080/live/playlist.m3u?token=abc123',
      'at load (C:\\Users\\ExampleUser\\AppData\\Local\\FreakyIPTV\\app.js:12:4)',
      'at parse (/Users/exampleuser/Documents/secret/main.cjs:99:1)',
      'contact dev@example.org from 192.168.1.42:5544 password=topsecret'
    ].join('\n');

    const cleaned = sanitizeCrashText(raw);
    assert.doesNotMatch(sanitizeCrashText(
      'GET /live/testAccount/testPass/42.ts username=testAccount&password=testPass {"password":"test Pass"} Authorization: Bearer testKey'
    ), /testAccount|testPass|test Pass|testKey/);

    assert.doesNotMatch(cleaned, /alice|s3cr3t|iptv\.example\.com|abc123|ExampleUser|exampleuser|dev@example\.org|192\.168\.1\.42|topsecret/);
    assert.match(cleaned, /<redacted-url>/);
    assert.match(cleaned, /<user-home>/);
    assert.match(cleaned, /<redacted-email>/);
    assert.match(cleaned, /<redacted-ip>/);
    assert.match(cleaned, /password=<redacted>/);
  });

  it('maps exact counts, resolutions, FPS, quality labels and codecs to coarse non-identifying buckets', () => {
    assert.equal(toPlaylistSizeBucket(0), '0');
    assert.equal(toPlaylistSizeBucket(42), '1-99');
    assert.equal(toPlaylistSizeBucket(500), '100-999');
    assert.equal(toPlaylistSizeBucket(4200), '1k-10k');
    assert.equal(toPlaylistSizeBucket(25000), '10k+');

    assert.equal(toPlaylistCountBucket(0), '0');
    assert.equal(toPlaylistCountBucket(1), '1');
    assert.equal(toPlaylistCountBucket(2), '2');
    assert.equal(toPlaylistCountBucket(4), '3-5');
    assert.equal(toPlaylistCountBucket(9), '6+');

    assert.equal(toFavoritesBucket(0), '0');
    assert.equal(toFavoritesBucket(3), '1-5');
    assert.equal(toFavoritesBucket(14), '6-20');
    assert.equal(toFavoritesBucket(35), '21-50');
    assert.equal(toFavoritesBucket(120), '50+');

    assert.equal(toAutoRefreshBucket(0), 'off');
    assert.equal(toAutoRefreshBucket(2), '1-4h');
    assert.equal(toAutoRefreshBucket(12), '5-12h');
    assert.equal(toAutoRefreshBucket(24), '24h+');

    assert.equal(toHistoryRetentionBucket(0), 'forever');
    assert.equal(toHistoryRetentionBucket(30), '1-30d');
    assert.equal(toHistoryRetentionBucket(180), '31-365d');
    assert.equal(toHistoryRetentionBucket(730), '365d+');

    assert.equal(toDisplayResolutionBucket(1280, 720), '<=720p');
    assert.equal(toDisplayResolutionBucket(1920, 1080), '1080p');
    assert.equal(toDisplayResolutionBucket(2560, 1440), '1440p');
    assert.equal(toDisplayResolutionBucket(3840, 2160), '4k+');
    assert.equal(toDisplayResolutionBucket(0, 0), 'unknown');

    assert.equal(toResolutionTier(480), '<=480p');
    assert.equal(toResolutionTier(720), '720p');
    assert.equal(toResolutionTier(1080), '1080p');
    assert.equal(toResolutionTier(1440), '1440p');
    assert.equal(toResolutionTier(2160), '4k+');
    assert.equal(toResolutionTier(0), 'unknown');

    assert.equal(toFpsBucket(25), '<=25');
    assert.equal(toFpsBucket(30), '30');
    assert.equal(toFpsBucket(50), '50');
    assert.equal(toFpsBucket(60), '60+');
    assert.equal(toFpsBucket(0), 'unknown');

    assert.equal(normalizeQualityTier('UHD'), '4K');
    assert.equal(normalizeQualityTier('FHD'), 'FHD');
    assert.equal(normalizeQualityTier('Source'), 'Source');
    assert.equal(normalizeQualityTier('Secret Custom Label'), 'unknown');

    assert.equal(normalizeVideoCodec('avc1.640028'), 'h264');
    assert.equal(normalizeVideoCodec('hvc1.1.6.L120'), 'hevc');
    assert.equal(normalizeVideoCodec('av01.0.08M.08'), 'av1');
    assert.equal(normalizeVideoCodec('vp09.00.10.08'), 'vp9');
    assert.equal(normalizeVideoCodec('unknown'), 'unknown');

    assert.equal(normalizeAudioCodec('mp4a.40.2'), 'aac');
    assert.equal(normalizeAudioCodec('mp4a.40.34'), 'mp3');
    assert.equal(normalizeAudioCodec('ec-3'), 'eac3');
    assert.equal(normalizeAudioCodec('ac-3'), 'ac3');
    assert.equal(normalizeAudioCodec('opus'), 'opus');
    assert.equal(normalizeAudioCodec(''), 'unknown');
  });

  it('includes expanded context, playback quality metrics and new feature events without PII', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-telemetry-expanded-'));
    try {
      const requests = [];
      const controller = createTelemetryController({
        dataDir,
        appVersion: '1.3.0',
        platform: 'darwin',
        arch: 'arm64',
        distribution: 'dmg',
        endpointBase: 'https://telemetry.test',
        heartbeatIntervalMs: 60000,
        now: () => new Date('2026-12-10T20:00:00.000Z'),
        postJson: async (url, body) => {
          requests.push({ url, body });
          return { ok: true, status: 202 };
        }
      });

      controller.updateContext({
        locale: 'pt-PT',
        theme: 'dark',
        hasEpg: true,
        channelCount: 650,
        playlistCount: 3,
        favoritesCount: 18,
        discordRpcEnabled: true,
        liveTimeshiftEnabled: true,
        autoplayLastChannel: true,
        autoRefreshHours: 12,
        historyRetentionDays: 90,
        displayWidth: 3024,
        displayHeight: 1964,
        sidebarCollapsed: true
      });
      controller.setPreferences({ telemetryEnabled: true, crashReportsEnabled: false });
      await new Promise(resolve => setImmediate(resolve));

      assert.equal(requests.length, 1);
      const hb = requests[0].body;
      assert.equal(hb.playlistSizeBucket, '100-999');
      assert.equal(hb.playlistCountBucket, '3-5');
      assert.equal(hb.favoritesBucket, '6-20');
      assert.equal(hb.liveTimeshiftEnabled, true);
      assert.equal(hb.autoplayLastChannel, true);
      assert.equal(hb.autoRefreshBucket, '5-12h');
      assert.equal(hb.historyRetentionBucket, '31-365d');
      assert.equal(hb.displayResolution, '1440p');
      assert.equal(hb.sidebarCollapsed, true);

      const sessionSent = await controller.recordPlaybackSession({
        playingDurationMs: 420_000,
        startupLatencyMs: 950,
        bufferingDurationMs: 1800,
        stallCount: 2,
        streamMode: 'mpegts-relay',
        bytesSource: 'network',
        qualityTier: 'FHD',
        videoHeight: 1080,
        videoCodec: 'avc1.640028',
        audioCodec: 'mp4a.40.2',
        fps: 50,
        droppedFrames: 12,
        totalVideoFrames: 21000,
        adaptiveBufferLevel: 1,
        fallbackCount: 1,
        timeshiftUsed: true,
        splitViewUsed: true,
        fullscreenUsed: true,
        pipUsed: false
      });
      assert.equal(sessionSent, true);
      const sess = requests[1].body;
      assert.equal(sess.streamMode, 'mpegts-relay');
      assert.equal(sess.qualityTier, 'FHD');
      assert.equal(sess.resolutionTier, '1080p');
      assert.equal(sess.videoCodec, 'h264');
      assert.equal(sess.audioCodec, 'aac');
      assert.equal(sess.fpsBucket, '50');
      assert.equal(sess.droppedFrames, 12);
      assert.equal(sess.totalVideoFrames, 21000);
      assert.equal(sess.adaptiveBufferLevel, 1);
      assert.equal(sess.fallbackCount, 1);
      assert.equal(sess.timeshiftUsed, true);
      assert.equal(sess.splitViewUsed, true);
      assert.equal(sess.fullscreenUsed, true);
      assert.equal(sess.pipUsed, false);

      assert.equal(await controller.recordFeatureEvent('timeshift-rewind'), true);
      assert.equal(await controller.recordFeatureEvent('split-view-opened'), true);
      assert.equal(await controller.recordFeatureEvent('search-used'), true);
      assert.equal(await controller.recordFeatureEvent('not-an-allowed-feature'), false);
      assert.equal(requests.length, 5);
      controller.stopTimer();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('stays completely silent while opted out and tracks DAU/MAU without sending persistent IDs when opted in', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-telemetry-core-'));
    try {
      let currentTime = new Date('2026-11-10T20:15:00.000Z');
      const requests = [];
      let nextOk = false;

      const controller = createTelemetryController({
        dataDir,
        appVersion: '1.2.3',
        platform: 'darwin',
        arch: 'arm64',
        distribution: 'dmg',
        endpointBase: 'https://telemetry.test',
        heartbeatIntervalMs: 60000,
        now: () => currentTime,
        postJson: async (url, body) => {
          requests.push({ url, body });
          return { ok: nextOk, status: nextOk ? 202 : 503 };
        }
      });

      // Off by default: playback & crashes do nothing
      controller.setPlaybackState({ playing: true, bytesSource: 'network' });
      controller.recordPlaybackBytes('sess-1', 5_000_000, 'network');
      await controller.recordFeatureEvent('pip');
      await controller.recordCrash({ kind: 'main-uncaught', name: 'TypeError', message: 'boom' });
      assert.equal(requests.length, 0);

      // Opt in, first attempt fails -> local day/install flags must NOT commit yet
      controller.setPreferences({ telemetryEnabled: true, crashReportsEnabled: true });
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(requests.length, 1);
      assert.equal(requests[0].body.newInstall, true);
      assert.equal(requests[0].body.newDay, true);
      assert.equal(requests[0].body.newMonth, true);
      assert.equal('installId' in requests[0].body, false);
      assert.equal('playlistUrl' in requests[0].body, false);

      // Retry succeeds -> flags commit locally
      nextOk = true;
      currentTime = new Date('2026-11-10T20:17:00.000Z');
      controller.recordPlaybackBytes('sess-1', 12_000_000, 'network');
      const delivered = await controller.sendHeartbeat();
      assert.equal(delivered, true);
      assert.equal(requests[1].body.newInstall, true);
      assert.equal(requests[1].body.newDay, true);
      assert.equal(requests[1].body.deltaWatchSeconds, 120);
      assert.equal(requests[1].body.deltaBytes, 12_000_000);

      // Same day: newInstall and newDay are false, monotonic byte delta works
      currentTime = new Date('2026-11-10T20:18:00.000Z');
      controller.recordPlaybackBytes('sess-1', 15_000_000, 'network');
      await controller.sendHeartbeat();
      assert.equal(requests[2].body.newInstall, false);
      assert.equal(requests[2].body.newDay, false);
      assert.equal(requests[2].body.newMonth, false);
      assert.equal(requests[2].body.deltaWatchSeconds, 60);
      assert.equal(requests[2].body.deltaBytes, 3_000_000);

      // Next month: newDay and newMonth flip true again, newInstall remains false
      currentTime = new Date('2026-12-01T21:00:00.000Z');
      await controller.sendHeartbeat();
      assert.equal(requests[3].body.newInstall, false);
      assert.equal(requests[3].body.newDay, true);
      assert.equal(requests[3].body.newMonth, true);

      // Turning off sends closing presence and stops sending
      controller.setPreferences({ telemetryEnabled: false, crashReportsEnabled: false });
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(requests[4].body.state, 'closing');

      const countAfterDisable = requests.length;
      await controller.sendHeartbeat();
      assert.equal(requests.length, countAfterDisable);
      controller.stopTimer();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
