const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { describe, it } = require('node:test');

const { createCloudflareAccessVerifier } = require('../website/telemetry-server/cloudflareAccess.cjs');
const { createTelemetryServer } = require('../website/telemetry-server/server.cjs');
const { createTelemetryStore } = require('../website/telemetry-server/store.cjs');

function base64Url(input) {
  return Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function signRs256Jwt(header, payload, privateKey) {
  const encodedHeader = base64Url(JSON.stringify(header));
  const encodedPayload = base64Url(JSON.stringify(payload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const sig = crypto.sign('RSA-SHA256', Buffer.from(signingInput, 'utf8'), privateKey);
  return `${signingInput}.${base64Url(sig)}`;
}

async function startServer(options) {
  const instance = createTelemetryServer(options);
  await new Promise(resolve => instance.server.listen(0, '127.0.0.1', resolve));
  const addr = instance.server.address();
  return {
    ...instance,
    baseUrl: `http://127.0.0.1:${addr.port}`
  };
}

describe('Cloudflare Access verification and telemetry server', () => {
  it('fails closed on admin routes when Cloudflare Access is unconfigured', async () => {
    const srv = await startServer({ dbPath: ':memory:' });
    try {
      const res = await fetch(`${srv.baseUrl}/api/v1/admin/overview`);
      assert.equal(res.status, 503);
      const htmlRes = await fetch(`${srv.baseUrl}/admin`);
      assert.equal(htmlRes.status, 503);
    } finally {
      await srv.close();
    }
  });

  it('verifies RS256 Cloudflare Access JWTs and enforces audience, issuer, expiry and allowed emails', async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-kid-1', alg: 'RS256', use: 'sig' };
    let nowSec = 1_800_000_000;

    const verifier = createCloudflareAccessVerifier({
      teamDomain: 'myteam.cloudflareaccess.com',
      audience: 'aud-freaky-admin-123',
      allowedEmails: 'owner@example.com',
      nowSeconds: () => nowSec,
      fetchJwks: async () => ({ keys: [jwk] })
    });

    const validToken = signRs256Jwt(
      { alg: 'RS256', kid: 'test-kid-1', typ: 'JWT' },
      {
        iss: 'https://myteam.cloudflareaccess.com',
        aud: ['aud-freaky-admin-123'],
        email: 'owner@example.com',
        sub: 'user-1',
        nbf: nowSec - 10,
        exp: nowSec + 300
      },
      privateKey
    );

    const okResult = await verifier.verifyToken(validToken);
    assert.equal(okResult.ok, true);
    assert.equal(okResult.email, 'owner@example.com');

    const wrongEmailToken = signRs256Jwt(
      { alg: 'RS256', kid: 'test-kid-1', typ: 'JWT' },
      {
        iss: 'https://myteam.cloudflareaccess.com',
        aud: ['aud-freaky-admin-123'],
        email: 'stranger@example.com',
        exp: nowSec + 300
      },
      privateKey
    );
    const emailFail = await verifier.verifyToken(wrongEmailToken);
    assert.equal(emailFail.ok, false);
    assert.equal(emailFail.status, 403);

    const wrongAudToken = signRs256Jwt(
      { alg: 'RS256', kid: 'test-kid-1', typ: 'JWT' },
      {
        iss: 'https://myteam.cloudflareaccess.com',
        aud: ['other-aud'],
        email: 'owner@example.com',
        exp: nowSec + 300
      },
      privateKey
    );
    assert.equal((await verifier.verifyToken(wrongAudToken)).status, 403);

    nowSec += 600;
    assert.equal((await verifier.verifyToken(validToken)).status, 401);
  });

  it('aggregates anonymous heartbeats, sessions, features, crashes, public stats and admin overview', async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'kid-live', alg: 'RS256', use: 'sig' };
    const fixedNow = new Date('2026-12-06T21:15:00.000Z');
    const nowSec = Math.floor(fixedNow.getTime() / 1000);

    const accessVerifier = createCloudflareAccessVerifier({
      teamDomain: 'team.cloudflareaccess.com',
      audience: 'aud-123',
      allowedEmails: 'admin@guirosmaninho.com',
      nowSeconds: () => nowSec,
      fetchJwks: async () => ({ keys: [jwk] })
    });

    const adminToken = signRs256Jwt(
      { alg: 'RS256', kid: 'kid-live', typ: 'JWT' },
      {
        iss: 'https://team.cloudflareaccess.com',
        aud: ['aud-123'],
        email: 'admin@guirosmaninho.com',
        exp: nowSec + 600
      },
      privateKey
    );

    const srv = await startServer({
      dbPath: ':memory:',
      now: () => fixedNow,
      accessVerifier
    });

    try {
      // Send heartbeat (clamps absurd watch seconds to 600, deduplicates duplicate eventId)
      const hb = {
        eventId: 'evt-hb-0001',
        ephemeralSessionId: '0123456789abcdef0123456789abcdef',
        state: 'playing',
        deltaWatchSeconds: 99999,
        deltaBytes: 500_000_000,
        bytesSource: 'network',
        localHour: 21,
        localWeekday: 0,
        newDay: true,
        newWeek: true,
        newMonth: true,
        newInstall: true,
        appVersion: '1.2.3',
        platform: 'darwin',
        arch: 'arm64',
        distribution: 'dmg',
        locale: 'pt-PT',
        theme: 'dark',
        hasEpg: true,
        playlistSizeBucket: '100-999',
        playlistCountBucket: '2',
        favoritesBucket: '6-20',
        autoRefreshBucket: '24h+',
        historyRetentionBucket: '1-30d',
        displayResolution: '4k+',
        discordRpcEnabled: true,
        liveTimeshiftEnabled: true,
        autoplayLastChannel: true,
        sidebarCollapsed: true
      };

      const r1 = await fetch(`${srv.baseUrl}/api/v1/telemetry/heartbeat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-IPCountry': 'PT' },
        body: JSON.stringify(hb)
      });
      assert.equal(r1.status, 202);
      const r1Dup = await fetch(`${srv.baseUrl}/api/v1/telemetry/heartbeat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(hb)
      });
      assert.equal((await r1Dup.json()).duplicate, true);

      // Session + feature + crash (with PII to verify server-side defense-in-depth redaction)
      await fetch(`${srv.baseUrl}/api/v1/telemetry/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          eventId: 'evt-sess-0001',
          durationSeconds: 600,
          startupLatencyMs: 820,
          bufferingDurationMs: 1200,
          stallCount: 1,
          streamMode: 'hls',
          bytesSource: 'network',
          failed: false,
          qualityTier: 'FHD',
          resolutionTier: '1080p',
          videoCodec: 'h264',
          audioCodec: 'aac',
          fpsBucket: '50',
          droppedFrames: 50,
          totalVideoFrames: 10000,
          adaptiveBufferLevel: 1,
          fallbackCount: 1,
          timeshiftUsed: true,
          splitViewUsed: true,
          fullscreenUsed: true,
          pipUsed: false,
          localHour: 21,
          localWeekday: 0,
          appVersion: '1.2.3',
          platform: 'darwin',
          arch: 'arm64',
          distribution: 'dmg'
        })
      });

      await fetch(`${srv.baseUrl}/api/v1/telemetry/feature`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventId: 'evt-feat-0001', feature: 'pip' })
      });

      await fetch(`${srv.baseUrl}/api/v1/telemetry/feature`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventId: 'evt-feat-0002', feature: 'timeshift-rewind' })
      });

      await fetch(`${srv.baseUrl}/api/v1/telemetry/crash`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          eventId: 'evt-crash-0001',
          signature: 'abcdef0123456789',
          kind: 'renderer-error',
          name: 'TypeError',
          message: 'Failed https://user:secret@provider.test/live.m3u',
          stack: 'at /Users/guirosmaninho/app.js:10:2',
          appVersion: '1.2.3',
          platform: 'darwin',
          arch: 'arm64'
        })
      });

      // Public stats endpoint is public and accurate
      const pubRes = await fetch(`${srv.baseUrl}/api/v1/public/stats`);
      assert.equal(pubRes.status, 200);
      const pub = await pubRes.json();
      assert.equal(pub.totalWatchSeconds, 600);
      assert.equal(pub.totalWatchMinutes, 10);
      assert.equal(pub.totalSessions, 1);
      assert.equal(pub.totalUsers, 1);
      assert.equal(pub.activeMonthlyUsers, 1);
      assert.equal(pub.onlineNow, 1);
      assert.equal(pub.watchingNow, 1);
      assert.equal(pub.totalBytesConsumed, 500_000_000);

      // Admin endpoints require Cloudflare Access token
      assert.equal((await fetch(`${srv.baseUrl}/api/v1/admin/overview`)).status, 401);
      assert.equal((await fetch(`${srv.baseUrl}/admin`)).status, 401);

      const adminHtml = await fetch(`${srv.baseUrl}/admin`, {
        headers: { Cookie: `CF_Authorization=${adminToken}` }
      });
      assert.equal(adminHtml.status, 200);
      assert.match(await adminHtml.text(), /TELEMETRY ADMIN/);

      const adminRes = await fetch(`${srv.baseUrl}/api/v1/admin/overview?days=30`, {
        headers: { 'Cf-Access-Jwt-Assertion': adminToken }
      });
      assert.equal(adminRes.status, 200);
      const overview = await adminRes.json();
      assert.equal(overview.admin.email, 'admin@guirosmaninho.com');
      assert.equal(overview.periodSummary.dauToday, 1);
      assert.equal(overview.periodSummary.wauCurrent, 1);
      assert.equal(overview.periodSummary.mauCurrent, 1);
      assert.equal(overview.periodSummary.peakHour, 21);
      assert.equal(overview.periodSummary.avgStartupLatencyMs, 820);
      assert.equal(overview.periodSummary.playbackFailureRatePercent, 0);
      assert.equal(overview.periodSummary.droppedFrames, 50);
      assert.equal(overview.periodSummary.totalVideoFrames, 10000);
      assert.equal(overview.periodSummary.droppedFrameRatioPercent, 0.5);
      assert.equal(overview.periodSummary.engineFallbacks, 1);
      assert.equal(overview.periodSummary.fallbackRatePercent, 100);
      assert.equal(overview.periodSummary.avgBytesPerWatchHour, 3_000_000_000);
      assert.equal(overview.breakdowns.countries[0].name, 'PT');
      assert.equal(overview.breakdowns.engines[0].name, 'hls');
      assert.equal(overview.breakdowns.sessionDurations[0].name, '5-15m');
      assert.equal(overview.breakdowns.startupLatencies[0].name, '0.5-1s');
      assert.equal(overview.breakdowns.qualityTiers[0].name, 'FHD');
      assert.equal(overview.breakdowns.resolutionTiers[0].name, '1080p');
      assert.equal(overview.breakdowns.videoCodecs[0].name, 'h264');
      assert.equal(overview.breakdowns.audioCodecs[0].name, 'aac');
      assert.equal(overview.breakdowns.fpsBuckets[0].name, '50');
      assert.equal(overview.breakdowns.adaptiveBuffers[0].name, 'level-1');
      assert.equal(overview.breakdowns.playlistCounts[0].name, '2');
      assert.equal(overview.breakdowns.favoritesBuckets[0].name, '6-20');
      assert.equal(overview.breakdowns.autoRefreshBuckets[0].name, '24h+');
      assert.equal(overview.breakdowns.historyRetentionBuckets[0].name, '1-30d');
      assert.equal(overview.breakdowns.displayResolutions[0].name, '4k+');
      const modeNames = new Set(overview.breakdowns.sessionModes.map(m => m.name));
      assert.equal(modeNames.has('timeshift'), true);
      assert.equal(modeNames.has('split-view'), true);
      assert.equal(modeNames.has('fullscreen'), true);
      assert.equal(modeNames.has('fallback'), true);
      assert.equal(modeNames.has('pip'), false);
      const featureNames = new Set(overview.breakdowns.features.map(f => f.name));
      assert.equal(featureNames.has('timeshift-rewind'), true);
      assert.equal(featureNames.has('live_timeshift_enabled'), true);
      assert.equal(featureNames.has('autoplay_last_channel'), true);
      assert.equal(featureNames.has('sidebar_collapsed'), true);
      assert.equal(overview.recentCrashes.length, 1);
      assert.doesNotMatch(overview.recentCrashes[0].message, /secret|provider\.test/);
      assert.doesNotMatch(overview.recentCrashes[0].stackSample, /guirosmaninho/);

      // Dismiss crash requires custom admin header
      const noHeaderDel = await fetch(`${srv.baseUrl}/api/v1/admin/crashes/abcdef0123456789`, {
        method: 'DELETE',
        headers: { 'Cf-Access-Jwt-Assertion': adminToken }
      });
      assert.equal(noHeaderDel.status, 403);

      const delRes = await fetch(`${srv.baseUrl}/api/v1/admin/crashes/abcdef0123456789`, {
        method: 'DELETE',
        headers: { 'Cf-Access-Jwt-Assertion': adminToken, 'X-Freaky-Admin': '1' }
      });
      assert.equal(delRes.status, 200);

      // Closing heartbeat removes presence immediately
      await fetch(`${srv.baseUrl}/api/v1/telemetry/heartbeat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...hb, eventId: 'evt-hb-close', state: 'closing', deltaWatchSeconds: 0, deltaBytes: 0, newDay: false, newWeek: false, newMonth: false, newInstall: false })
      });
      const pubAfterClose = await (await fetch(`${srv.baseUrl}/api/v1/public/stats`)).json();
      assert.equal(pubAfterClose.onlineNow, 0);
      assert.equal(pubAfterClose.watchingNow, 0);
    } finally {
      await srv.close();
    }
  });

  it('migrates legacy daily_stats tables cleanly without losing existing rows', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-telemetry-migrate-'));
    const dbPath = path.join(tmpDir, 'legacy.sqlite');
    try {
      const legacyDb = new DatabaseSync(dbPath);
      legacyDb.exec(`
        CREATE TABLE daily_stats (
          day_utc TEXT PRIMARY KEY NOT NULL,
          watch_seconds INTEGER NOT NULL DEFAULT 0,
          sessions INTEGER NOT NULL DEFAULT 0,
          active_users INTEGER NOT NULL DEFAULT 0,
          new_users INTEGER NOT NULL DEFAULT 0,
          bytes_consumed INTEGER NOT NULL DEFAULT 0,
          crashes INTEGER NOT NULL DEFAULT 0,
          playback_failures INTEGER NOT NULL DEFAULT 0,
          startup_latency_sum_ms INTEGER NOT NULL DEFAULT 0,
          startup_latency_count INTEGER NOT NULL DEFAULT 0,
          stall_count INTEGER NOT NULL DEFAULT 0,
          buffering_ms INTEGER NOT NULL DEFAULT 0
        );
        INSERT INTO daily_stats(day_utc, watch_seconds, sessions) VALUES ('2026-12-01', 1200, 3);
      `);
      legacyDb.close();

      const store = createTelemetryStore({ dbPath, now: () => new Date('2026-12-06T20:00:00.000Z') });
      try {
        store.recordSession({
          eventId: 'evt-migrated-1',
          durationSeconds: 300,
          startupLatencyMs: 600,
          streamMode: 'mpegts-relay',
          droppedFrames: 5,
          totalVideoFrames: 5000,
          fallbackCount: 1,
          localHour: 20,
          localWeekday: 0
        });
        const overview = store.getAdminOverview({ days: 30 });
        assert.equal(overview.periodSummary.sessions, 4);
        assert.equal(overview.periodSummary.droppedFrames, 5);
        assert.equal(overview.periodSummary.engineFallbacks, 1);
        assert.equal(overview.breakdowns.engines[0].name, 'mpegts-relay');
      } finally {
        store.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
