const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, it } = require('node:test');

const {
  createTelemetryController,
  sanitizeCrashText,
  toPlaylistSizeBucket
} = require('../electron/telemetryCore.cjs');

describe('telemetryCore privacy and sanitization', () => {
  it('redacts URLs, credentials, user home paths, emails and IPs from crash text', () => {
    const raw = [
      'Error loading https://alice:s3cr3t@iptv.example.com:8080/live/playlist.m3u?token=abc123',
      'at load (C:\\Users\\Guilherme\\AppData\\Local\\FreakyIPTV\\app.js:12:4)',
      'at parse (/Users/guirosmaninho/Documents/secret/main.cjs:99:1)',
      'contact dev@example.org from 192.168.1.42:5544 password=topsecret'
    ].join('\n');

    const cleaned = sanitizeCrashText(raw);

    assert.doesNotMatch(cleaned, /alice|s3cr3t|iptv\.example\.com|abc123|Guilherme|guirosmaninho|dev@example\.org|192\.168\.1\.42|topsecret/);
    assert.match(cleaned, /<redacted-url>/);
    assert.match(cleaned, /<user-home>/);
    assert.match(cleaned, /<redacted-email>/);
    assert.match(cleaned, /<redacted-ip>/);
    assert.match(cleaned, /password=<redacted>/);
  });

  it('maps exact channel counts to coarse non-identifying buckets', () => {
    assert.equal(toPlaylistSizeBucket(0), '0');
    assert.equal(toPlaylistSizeBucket(42), '1-99');
    assert.equal(toPlaylistSizeBucket(500), '100-999');
    assert.equal(toPlaylistSizeBucket(4200), '1k-10k');
    assert.equal(toPlaylistSizeBucket(25000), '10k+');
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
