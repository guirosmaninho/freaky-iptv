const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { describe, it } = require('node:test');

const { createCloudflareAccessVerifier, extractJwtFromRequest } = require('../website/telemetry-server/cloudflareAccess.cjs');
const { readTelemetryConfig } = require('../website/telemetry-server/config.cjs');
const { createTelemetryServer, rateLimitKeyForAddress } = require('../website/telemetry-server/server.cjs');
const { createSnapshotScheduler, listSnapshots } = require('../website/telemetry-server/snapshots.cjs');
const { createTelemetryStore, limits } = require('../website/telemetry-server/store.cjs');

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
    let fixedNow = new Date('2026-12-06T21:15:00.000Z');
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
      // Send heartbeat (clamps absurd watch seconds to one interval for a new session, deduplicates duplicate eventId)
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
          stack: 'at /Users/exampleuser/app.js:10:2',
          appVersion: '1.2.3',
          platform: 'darwin',
          arch: 'arm64'
        })
      });

      // Public stats endpoint is public and accurate
      const pubRes = await fetch(`${srv.baseUrl}/api/v1/public/stats`);
      assert.equal(pubRes.status, 200);
      const pub = await pubRes.json();
      assert.equal(pub.totalWatchSeconds, 330);
      assert.equal(pub.totalWatchMinutes, 6);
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
      assert.equal(overview.periodSummary.avgBytesPerWatchHour, Math.round(500_000_000 / (330 / 3600)));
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
      assert.doesNotMatch(overview.recentCrashes[0].stackSample, /exampleuser/);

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
      // Public stats are cached for 30 s regardless of ingestion.
      const pubCached = await (await fetch(`${srv.baseUrl}/api/v1/public/stats`)).json();
      assert.equal(pubCached.onlineNow, 1);
      fixedNow = new Date(fixedNow.getTime() + 31_000);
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

function silentLogger() {
  const lines = [];
  return { lines, error: (line) => lines.push(String(line)), warn: () => {}, log: () => {} };
}

function heartbeat(overrides = {}) {
  return {
    eventId: crypto.randomUUID(),
    ephemeralSessionId: 'abcdefabcdefabcdefabcdefabcdef01',
    state: 'playing',
    deltaWatchSeconds: 0,
    deltaBytes: 0,
    localHour: 12,
    localWeekday: 1,
    appVersion: '1.2.3',
    platform: 'win32',
    arch: 'x64',
    ...overrides
  };
}

function postJson(baseUrl, route, body, headers = {}) {
  return fetch(`${baseUrl}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  });
}

describe('Cloudflare Access token rejection', () => {
  const teamDomain = 'team.cloudflareaccess.com';
  const audience = 'aud-xyz';
  const nowSec = 1_900_000_000;
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const attacker = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'kid-a', alg: 'RS256', use: 'sig' };
  const claims = { iss: `https://${teamDomain}`, aud: [audience], email: 'owner@example.com', exp: nowSec + 300 };

  function makeVerifier(counter) {
    return createCloudflareAccessVerifier({
      teamDomain,
      audience,
      nowSeconds: () => nowSec,
      fetchJwks: async () => {
        if (counter) counter.count += 1;
        return { keys: [jwk] };
      }
    });
  }

  it('rejects a token signed with a different key under a known kid', async () => {
    const forged = signRs256Jwt({ alg: 'RS256', kid: 'kid-a' }, claims, attacker.privateKey);
    const result = await makeVerifier().verifyToken(forged);
    assert.equal(result.ok, false);
    assert.equal(result.status, 401);
  });

  it('rejects a token whose signature was swapped from another token', async () => {
    const valid = signRs256Jwt({ alg: 'RS256', kid: 'kid-a' }, claims, privateKey);
    const other = signRs256Jwt({ alg: 'RS256', kid: 'kid-a' }, { ...claims, email: 'intruder@example.com' }, privateKey);
    const [header, payload] = other.split('.');
    const tampered = `${header}.${payload}.${valid.split('.')[2]}`;
    assert.equal((await makeVerifier().verifyToken(tampered)).status, 401);
  });

  it('rejects an unknown kid after a single forced key refresh', async () => {
    const counter = { count: 0 };
    const verifier = makeVerifier(counter);
    const token = signRs256Jwt({ alg: 'RS256', kid: 'kid-unknown' }, claims, privateKey);
    const result = await verifier.verifyToken(token);
    assert.equal(result.ok, false);
    assert.equal(result.status, 401);
    assert.equal(counter.count, 1);
    await verifier.verifyToken(token);
    assert.equal(counter.count, 1, 'refresh is throttled');
  });

  it('rejects expired, not-yet-valid and non-RS256 tokens', async () => {
    const verifier = makeVerifier();
    const expired = signRs256Jwt({ alg: 'RS256', kid: 'kid-a' }, { ...claims, exp: nowSec - 120 }, privateKey);
    assert.equal((await verifier.verifyToken(expired)).status, 401);
    const future = signRs256Jwt({ alg: 'RS256', kid: 'kid-a' }, { ...claims, nbf: nowSec + 600 }, privateKey);
    assert.equal((await verifier.verifyToken(future)).status, 401);
    const noneAlg = `${base64Url(JSON.stringify({ alg: 'none', kid: 'kid-a' }))}.${base64Url(JSON.stringify(claims))}.`;
    assert.equal((await verifier.verifyToken(noneAlg)).ok, false);
  });

  it('treats a malformed CF_Authorization cookie as missing instead of throwing', async () => {
    assert.equal(extractJwtFromRequest({ headers: { cookie: 'CF_Authorization=%E0%A4%A' } }), '');
    const srv = await startServer({ dbPath: ':memory:', accessVerifier: makeVerifier(), logger: silentLogger() });
    try {
      const res = await fetch(`${srv.baseUrl}/api/v1/admin/overview`, { headers: { Cookie: 'CF_Authorization=%E0%A4%A' } });
      assert.equal(res.status, 401);
      const health = await fetch(`${srv.baseUrl}/api/v1/health`);
      assert.equal(health.status, 200);
    } finally {
      await srv.close();
    }
  });
});

describe('telemetry server robustness and abuse limits', () => {
  it('returns a generic 500 when a handler throws and keeps serving', async () => {
    const logger = silentLogger();
    const store = createTelemetryStore({ dbPath: ':memory:' });
    store.recordFeature = () => { throw new Error('SQLITE_CORRUPT: database disk image is malformed at /data/telemetry.sqlite'); };
    let statsCalls = 0;
    const realStats = store.getPublicStats;
    store.getPublicStats = () => {
      statsCalls += 1;
      if (statsCalls === 1) throw new Error('SQLITE_BUSY: database is locked');
      return realStats();
    };
    const srv = await startServer({ store, logger });
    try {
      const res = await postJson(srv.baseUrl, '/api/v1/telemetry/feature', { eventId: 'evt-feature-500', feature: 'pip' });
      assert.equal(res.status, 500);
      const text = await res.text();
      assert.doesNotMatch(text, /SQLITE|telemetry\.sqlite|malformed/);
      const statsRes = await fetch(`${srv.baseUrl}/api/v1/public/stats`);
      assert.equal(statsRes.status, 500);
      assert.doesNotMatch(await statsRes.text(), /SQLITE/);
      assert.equal((await fetch(`${srv.baseUrl}/api/v1/public/stats`)).status, 200, 'server keeps running');
      assert.equal(logger.lines.length, 2);
    } finally {
      await srv.close();
    }
  });

  it('returns validation messages as 400 and rejects bad JSON and oversized bodies', async () => {
    const srv = await startServer({ dbPath: ':memory:', logger: silentLogger() });
    try {
      const invalid = await postJson(srv.baseUrl, '/api/v1/telemetry/feature', { eventId: 'evt-feature-1', feature: 'not-a-feature' });
      assert.equal(invalid.status, 400);
      assert.equal((await invalid.json()).error, 'Unsupported feature name.');
      const badJson = await postJson(srv.baseUrl, '/api/v1/telemetry/feature', '{"eventId":');
      assert.equal(badJson.status, 400);
      const huge = await postJson(srv.baseUrl, '/api/v1/telemetry/crash', { eventId: 'evt-big-0001', stack: 'x'.repeat(40 * 1024) });
      assert.equal(huge.status, 413);
      assert.equal((await huge.json()).error, 'Payload too large.');
      const unknown = await postJson(srv.baseUrl, '/api/v1/telemetry/other', {});
      assert.equal(unknown.status, 404);
    } finally {
      await srv.close();
    }
  });

  it('exposes only an ok flag on the health endpoint and reports database failures', async () => {
    const store = createTelemetryStore({ dbPath: ':memory:' });
    const srv = await startServer({ store, logger: silentLogger() });
    try {
      const ok = await fetch(`${srv.baseUrl}/api/v1/health`);
      assert.equal(ok.status, 200);
      assert.deepEqual(await ok.json(), { ok: true });
      store.ping = () => { throw new Error('disk I/O error'); };
      const down = await fetch(`${srv.baseUrl}/api/v1/health`);
      assert.equal(down.status, 503);
      assert.deepEqual(await down.json(), { ok: false });
    } finally {
      await srv.close();
    }
  });

  it('rate limits per client with 429 and Retry-After, keyed per IPv6 /64', async () => {
    const srv = await startServer({ dbPath: ':memory:', logger: silentLogger(), limits: { perClientPerMinute: 2 } });
    try {
      const send = (ip, n) => postJson(srv.baseUrl, '/api/v1/telemetry/feature', { eventId: `evt-rate-${ip}-${n}`, feature: 'pip' }, { 'CF-Connecting-IP': ip });
      assert.equal((await send('2001:db8:1:2::10', 1)).status, 202);
      assert.equal((await send('2001:db8:1:2:ffff::99', 2)).status, 202);
      const limited = await send('2001:db8:1:2:abcd:1:2:3', 3);
      assert.equal(limited.status, 429);
      assert.equal(limited.headers.get('retry-after'), '60');
      assert.equal((await send('2001:db8:1:3::10', 4)).status, 202, 'a different /64 has its own bucket');
      assert.equal((await send('198.51.100.7', 5)).status, 202);
    } finally {
      await srv.close();
    }
  });

  it('applies a global per-minute ceiling across clients', async () => {
    let current = new Date('2026-12-10T10:00:00.000Z');
    const srv = await startServer({ dbPath: ':memory:', now: () => current, logger: silentLogger(), limits: { globalPerMinute: 3 } });
    try {
      const statuses = [];
      for (let i = 0; i < 5; i += 1) {
        const res = await postJson(srv.baseUrl, '/api/v1/telemetry/feature', { eventId: `evt-global-${i}`, feature: 'pip' }, { 'CF-Connecting-IP': `203.0.113.${i + 1}` });
        statuses.push(res.status);
      }
      assert.deepEqual(statuses, [202, 202, 202, 429, 429]);
      current = new Date(current.getTime() + 61_000);
      const after = await postJson(srv.baseUrl, '/api/v1/telemetry/feature', { eventId: 'evt-global-after', feature: 'pip' }, { 'CF-Connecting-IP': '203.0.113.50' });
      assert.equal(after.status, 202);
    } finally {
      await srv.close();
    }
  });

  it('limits new ephemeral sessions per client address', async () => {
    const srv = await startServer({ dbPath: ':memory:', logger: silentLogger(), limits: { newSessionsPerClientPer10Minutes: 2 } });
    try {
      const statuses = [];
      for (let i = 0; i < 3; i += 1) {
        const res = await postJson(srv.baseUrl, '/api/v1/telemetry/heartbeat', heartbeat({ ephemeralSessionId: `session-token-${String(i).padStart(4, '0')}-abcdef` }), { 'CF-Connecting-IP': '192.0.2.1' });
        statuses.push(res.status);
      }
      assert.deepEqual(statuses, [202, 202, 429]);
      const existing = await postJson(srv.baseUrl, '/api/v1/telemetry/heartbeat', heartbeat({ ephemeralSessionId: 'session-token-0000-abcdef' }), { 'CF-Connecting-IP': '192.0.2.1' });
      assert.equal(existing.status, 202, 'known sessions keep reporting');
    } finally {
      await srv.close();
    }
  });

  it('normalises client addresses for rate limiting', () => {
    assert.equal(rateLimitKeyForAddress('2001:db8:1:2:aaaa::1'), rateLimitKeyForAddress('2001:0db8:0001:0002:bbbb:0:0:2'));
    assert.notEqual(rateLimitKeyForAddress('2001:db8:1:2::1'), rateLimitKeyForAddress('2001:db8:1:3::1'));
    assert.equal(rateLimitKeyForAddress('::ffff:198.51.100.4'), 'v4:198.51.100.4');
    assert.equal(rateLimitKeyForAddress('198.51.100.4, 10.0.0.1'), 'v4:198.51.100.4');
    assert.equal(rateLimitKeyForAddress('[2001:db8::1]'), rateLimitKeyForAddress('2001:db8:0:0:ffff::1'));
    assert.equal(rateLimitKeyForAddress('not-an-ip'), 'unknown');
    assert.equal(rateLimitKeyForAddress(''), 'unknown');
  });
});

describe('telemetry store ingestion bounds', () => {
  it('bounds watch time and bytes by the wall time since the session last reported', () => {
    let current = new Date('2026-12-10T12:00:00.000Z');
    const store = createTelemetryStore({ dbPath: ':memory:', now: () => current });
    try {
      store.recordHeartbeat(heartbeat({ deltaWatchSeconds: 99_999, deltaBytes: 1e15 }));
      let stats = store.getPublicStats();
      assert.equal(stats.totalWatchSeconds, limits.FIRST_HEARTBEAT_MAX_SECONDS);
      assert.equal(stats.totalBytesConsumed, limits.FIRST_HEARTBEAT_MAX_SECONDS * limits.MAX_BYTES_PER_SECOND);
      assert.ok(stats.totalBytesConsumed <= 2.1e9);

      current = new Date(current.getTime() + 60_000);
      store.recordHeartbeat(heartbeat({ deltaWatchSeconds: 600, deltaBytes: 1e12 }));
      stats = store.getPublicStats();
      const secondAllowed = 60 + limits.HEARTBEAT_SLACK_SECONDS;
      assert.equal(stats.totalWatchSeconds, limits.FIRST_HEARTBEAT_MAX_SECONDS + secondAllowed);

      // A legitimate retry after a failed heartbeat can carry up to 600 s once 10 minutes passed.
      current = new Date(current.getTime() + 6 * 60_000);
      store.recordHeartbeat(heartbeat({ deltaWatchSeconds: 600 }));
      assert.equal(store.getPublicStats().totalWatchSeconds, limits.FIRST_HEARTBEAT_MAX_SECONDS + secondAllowed + 375);
    } finally {
      store.close();
    }
  });

  it('counts install and period flags at most once per session and period', () => {
    const current = new Date('2026-12-10T12:00:00.000Z');
    const store = createTelemetryStore({ dbPath: ':memory:', now: () => current });
    try {
      const flags = { newDay: true, newWeek: true, newMonth: true, newInstall: true };
      for (let i = 0; i < 5; i += 1) store.recordHeartbeat(heartbeat(flags));
      const overview = store.getAdminOverview({ days: 1 });
      assert.equal(overview.totals.totalUsers, 1);
      assert.equal(overview.periodSummary.dauToday, 1);
      assert.equal(overview.periodSummary.wauCurrent, 1);
      assert.equal(overview.periodSummary.mauCurrent, 1);
    } finally {
      store.close();
    }
  });

  it('caps new crash signatures per day and in total', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-telemetry-crash-'));
    const dbPath = path.join(tmpDir, 'crash.sqlite');
    let current = new Date('2026-12-01T08:00:00.000Z');
    const store = createTelemetryStore({ dbPath, now: () => current });
    const crash = (i) => ({
      eventId: `evt-crash-${current.toISOString()}-${i}`,
      signature: crypto.createHash('sha256').update(`${current.toISOString()}-${i}`).digest('hex').slice(0, 16),
      kind: 'renderer-error',
      name: 'Error',
      message: `boom ${i}`
    });
    const countRows = () => {
      const raw = new DatabaseSync(dbPath, { readOnly: true });
      try {
        return raw.prepare('SELECT COUNT(*) AS n FROM crashes').get().n;
      } finally {
        raw.close();
      }
    };
    try {
      const firstDayCrash = crash(0);
      for (let i = 0; i < limits.MAX_NEW_CRASH_SIGNATURES_PER_DAY + 25; i += 1) store.recordCrash(crash(i));
      assert.equal(countRows(), limits.MAX_NEW_CRASH_SIGNATURES_PER_DAY);
      assert.equal(store.getAdminOverview({ days: 1 }).totals.totalCrashes, limits.MAX_NEW_CRASH_SIGNATURES_PER_DAY + 25, 'every crash is still counted');

      const days = Math.ceil(limits.MAX_CRASH_ROWS / limits.MAX_NEW_CRASH_SIGNATURES_PER_DAY) + 1;
      for (let d = 1; d <= days; d += 1) {
        current = new Date(Date.UTC(2026, 11, 1 + d, 8));
        for (let i = 0; i < limits.MAX_NEW_CRASH_SIGNATURES_PER_DAY; i += 1) store.recordCrash(crash(i));
      }
      assert.equal(countRows(), limits.MAX_CRASH_ROWS);

      // Known signatures keep grouping after the caps are reached.
      store.recordCrash({ ...firstDayCrash, eventId: 'evt-known-repeat' });
      const raw = new DatabaseSync(dbPath, { readOnly: true });
      try {
        assert.equal(raw.prepare('SELECT count FROM crashes WHERE signature = ?').get(firstDayCrash.signature).count, 2);
      } finally {
        raw.close();
      }
    } finally {
      store.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('keeps total counters within the safe integer range', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-telemetry-big-'));
    const dbPath = path.join(tmpDir, 'big.sqlite');
    try {
      const store = createTelemetryStore({ dbPath, now: () => new Date('2026-12-10T12:00:00.000Z') });
      store.close();
      const raw = new DatabaseSync(dbPath);
      raw.exec('UPDATE totals SET total_bytes = 9000000000000000000, total_watch_seconds = 9007199254740990 WHERE id = 1');
      raw.close();
      const reopened = createTelemetryStore({ dbPath, now: () => new Date('2026-12-10T12:00:00.000Z') });
      try {
        const before = reopened.getPublicStats();
        assert.equal(before.totalBytesConsumed, Number.MAX_SAFE_INTEGER);
        reopened.recordHeartbeat(heartbeat({ deltaWatchSeconds: 300, deltaBytes: 1000 }));
        const after = reopened.getPublicStats();
        assert.equal(after.totalWatchSeconds, Number.MAX_SAFE_INTEGER);
        assert.ok(Number.isSafeInteger(after.totalBytesConsumed));
        assert.doesNotThrow(() => reopened.getAdminOverview({ days: 30 }));
      } finally {
        reopened.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('writes rotated daily snapshots without ephemeral presence or event ids', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-telemetry-snap-'));
    let current = new Date('2026-12-10T12:00:00.000Z');
    const snapshotDir = path.join(tmpDir, 'snapshots');
    const store = createTelemetryStore({ dbPath: path.join(tmpDir, 'telemetry.sqlite'), now: () => current });
    try {
      store.recordHeartbeat(heartbeat({ deltaWatchSeconds: 120 }));
      const scheduler = createSnapshotScheduler({ store, dir: snapshotDir, keep: 3, now: () => current, logger: silentLogger() });
      const first = scheduler.runIfDue();
      assert.ok(first.created);
      assert.equal(scheduler.runIfDue().created, null, 'one snapshot per UTC day');

      const snap = new DatabaseSync(first.created, { readOnly: true });
      try {
        assert.equal(snap.prepare('SELECT COUNT(*) AS n FROM active_presence').get().n, 0);
        assert.equal(snap.prepare('SELECT COUNT(*) AS n FROM seen_events').get().n, 0);
        assert.equal(snap.prepare('SELECT total_watch_seconds AS s FROM totals').get().s, 120);
      } finally {
        snap.close();
      }

      for (let d = 1; d <= 4; d += 1) {
        current = new Date(current.getTime() + 86_400_000);
        scheduler.runIfDue();
      }
      assert.deepEqual(listSnapshots(snapshotDir), [
        'telemetry-2026-12-12.sqlite',
        'telemetry-2026-12-13.sqlite',
        'telemetry-2026-12-14.sqlite'
      ]);
      assert.equal(fs.readdirSync(snapshotDir).some(name => name.endsWith('.partial')), false);
    } finally {
      store.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('telemetry server configuration', () => {
  it('refuses the development Access bypass in production', () => {
    assert.throws(() => readTelemetryConfig({ NODE_ENV: 'production', TELEMETRY_DEV_BYPASS_ACCESS: '1' }), /refused/);
    assert.equal(readTelemetryConfig({ TELEMETRY_DEV_BYPASS_ACCESS: '1' }).devBypassAccess, true);
    assert.equal(readTelemetryConfig({ NODE_ENV: 'production' }).devBypassAccess, false);
    assert.throws(() => createTelemetryServer({ dbPath: ':memory:', devBypassAccess: true, production: true }), /production/);
  });

  it('derives snapshot and limit settings from the environment', () => {
    const config = readTelemetryConfig({ TELEMETRY_DB_PATH: '/srv/data/t.sqlite', TELEMETRY_GLOBAL_RATE_LIMIT: '1200', TELEMETRY_SNAPSHOT_KEEP: '7' });
    assert.equal(config.snapshotDir, path.join('/srv/data', 'snapshots'));
    assert.equal(config.snapshotKeep, 7);
    assert.deepEqual(config.limits, { globalPerMinute: 1200 });
    assert.equal(readTelemetryConfig({ TELEMETRY_SNAPSHOT_DIR: 'off' }).snapshotDir, '');
    assert.deepEqual(readTelemetryConfig({ TELEMETRY_GLOBAL_RATE_LIMIT: 'abc' }).limits, {});
  });
});
