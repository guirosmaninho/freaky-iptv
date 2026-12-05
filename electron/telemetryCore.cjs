const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');

const DEFAULT_TELEMETRY_BASE_URL = 'https://freakyiptv.guirosmaninho.com';
const PRIVACY_POLICY_URL = 'https://freakyiptv.guirosmaninho.com/privacy';
const DEFAULT_HEARTBEAT_INTERVAL_MS = 5 * 60 * 1000;
const MAX_PENDING_CRASHES = 10;
const MAX_DELTA_WATCH_SECONDS = 600;
const MAX_DELTA_BYTES = 20 * 1024 * 1024 * 1024;

const ALLOWED_PLATFORMS = new Set(['win32', 'darwin', 'linux']);
const ALLOWED_ARCHES = new Set(['x64', 'arm64', 'ia32']);
const ALLOWED_DISTRIBUTIONS = new Set(['nsis', 'portable', 'dmg', 'zip', 'release-page', 'dev', 'unknown']);
const ALLOWED_LOCALES = new Set(['system', 'pt-PT', 'en']);
const ALLOWED_THEMES = new Set(['system', 'light', 'dark']);
const ALLOWED_PLAYLIST_BUCKETS = new Set(['0', '1-99', '100-999', '1k-10k', '10k+']);
const ALLOWED_STREAM_MODES = new Set([
  'native', 'hls', 'mpegts', 'proxy-copy', 'proxy-hardware', 'copy', 'hardware', 'automatic', 'unknown'
]);
const ALLOWED_BYTES_SOURCES = new Set(['network', 'proxy', 'direct-estimate', 'unavailable-proxy', 'unknown']);
const ALLOWED_FAILURE_CODES = new Set([
  'authentication', 'unavailable', 'timeout', 'codec', 'decode', 'proxy', 'network', 'unknown'
]);
const ALLOWED_FEATURES = new Set([
  'pip', 'recording-completed', 'recording-failed', 'screenshot',
  'backup-export', 'backup-import', 'reminder', 'update-check',
  'update-downloaded', 'sqlite-recovered'
]);
const ALLOWED_CRASH_KINDS = new Set([
  'main-uncaught', 'main-rejection', 'renderer-error', 'renderer-rejection',
  'renderer-gone', 'child-process-gone', 'proxy-crash', 'ffmpeg-crash', 'unknown'
]);

function pickAllowed(value, allowedSet, fallback) {
  return typeof value === 'string' && allowedSet.has(value) ? value : fallback;
}

function clampInt(value, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return min;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function toPlaylistSizeBucket(channelCount) {
  const count = Number(channelCount);
  if (!Number.isFinite(count) || count <= 0) return '0';
  if (count < 100) return '1-99';
  if (count < 1000) return '100-999';
  if (count <= 10000) return '1k-10k';
  return '10k+';
}

function getDayKeyUtc(date) {
  return date.toISOString().slice(0, 10);
}

function getMonthKeyUtc(date) {
  return date.toISOString().slice(0, 7);
}

function getIsoWeekKeyUtc(date) {
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((utc - yearStart) / 86400000) + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function sanitizeVersion(value) {
  if (typeof value !== 'string') return '0.0.0';
  const trimmed = value.trim();
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]{1,24})?$/.test(trimmed) ? trimmed : '0.0.0';
}

function sanitizeCrashText(value, maxLength = 2000) {
  if (typeof value !== 'string' || !value) return '';
  let text = value;
  // Redact URLs (including credentials, query tokens, hosts)
  text = text.replace(/\b(?:https?|rtsp|rtmp|mms|udp|rtp|file):\/\/[^\s'"<>)}\]]+/gi, '<redacted-url>');
  // Redact email addresses
  text = text.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '<redacted-email>');
  // Redact Windows user home paths (e.g., C:\Users\John\...)
  text = text.replace(/[A-Za-z]:\\Users\\[^\\\s:'")]+/gi, '<user-home>');
  // Redact macOS / Linux home paths (e.g., /Users/john/... or /home/john/...)
  text = text.replace(/\/(?:Users|home)\/[^/\s:'")]+/g, '<user-home>');
  // Redact IPv4 addresses
  text = text.replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, '<redacted-ip>');
  // Redact IPv6 addresses
  text = text.replace(/\b(?:[0-9a-f]{0,4}:){3,7}[0-9a-f]{0,4}\b/gi, '<redacted-ip>');
  // Redact common credential key-value fragments
  text = text.replace(/\b(token|password|passwd|pwd|secret|apikey|api_key|auth|authorization|key)\s*[:=]\s*[^\s,;'"&]+/gi, '$1=<redacted>');
  // Strip control characters except newlines and tabs
  text = text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
  return text.trim().slice(0, maxLength);
}

function computeCrashSignature(kind, name, message, stack) {
  const firstFrame = (stack || '')
    .split('\n')
    .map(line => line.trim())
    .find(line => line.startsWith('at ')) || '';
  const normalizedFrame = firstFrame.replace(/:\d+:\d+/g, ':0:0').slice(0, 160);
  const normalizedMsg = (message || '').replace(/\b\d+\b/g, '#').slice(0, 160);
  return crypto
    .createHash('sha256')
    .update(`${kind}|${name}|${normalizedMsg}|${normalizedFrame}`)
    .digest('hex')
    .slice(0, 16);
}

function normalizeCrashReport(input, envInfo, nowDate) {
  const kind = pickAllowed(input?.kind, ALLOWED_CRASH_KINDS, 'unknown');
  const name = sanitizeCrashText(String(input?.name || 'Error'), 80) || 'Error';
  const message = sanitizeCrashText(String(input?.message || ''), 400);
  const stack = sanitizeCrashText(String(input?.stack || ''), 2000);
  const signature = computeCrashSignature(kind, name, message, stack);
  return {
    eventId: crypto.randomUUID(),
    signature,
    kind,
    name,
    message,
    stack,
    appVersion: envInfo.appVersion,
    platform: envInfo.platform,
    arch: envInfo.arch,
    distribution: envInfo.distribution,
    occurredAtUtc: nowDate.toISOString()
  };
}

function defaultPostJson(urlString, body, timeoutMs) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(urlString);
    } catch {
      resolve({ ok: false, status: 0 });
      return;
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      resolve({ ok: false, status: 0 });
      return;
    }
    const payload = Buffer.from(JSON.stringify(body), 'utf8');
    const transport = parsed.protocol === 'https:' ? https : http;
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const req = transport.request({
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || undefined,
      path: `${parsed.pathname}${parsed.search}`,
      method: 'POST',
      timeout: timeoutMs,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': String(payload.length),
        'User-Agent': `FreakyIPTV/${body?.appVersion || '0.0.0'}`
      }
    }, (res) => {
      res.resume();
      res.once('end', () => {
        finish({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode || 0 });
      });
    });
    req.once('timeout', () => {
      req.destroy();
      finish({ ok: false, status: 0 });
    });
    req.once('error', () => {
      finish({ ok: false, status: 0 });
    });
    req.end(payload);
  });
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonSafe(filePath, data) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  } catch {
    // Telemetry persistence must never throw into app control flow.
  }
}

function createTelemetryController(options) {
  const dataDir = options.dataDir;
  const stateFile = path.join(dataDir, 'telemetry-state.json');
  const pendingCrashesFile = path.join(dataDir, 'telemetry-crashes.json');
  const now = typeof options.now === 'function' ? options.now : () => new Date();
  const postJson = typeof options.postJson === 'function' ? options.postJson : defaultPostJson;
  const heartbeatIntervalMs = options.heartbeatIntervalMs || DEFAULT_HEARTBEAT_INTERVAL_MS;
  const endpointBase = typeof options.endpointBase === 'string' && options.endpointBase.trim()
    ? options.endpointBase.trim().replace(/\/+$/, '')
    : '';

  const envInfo = {
    appVersion: sanitizeVersion(options.appVersion),
    platform: pickAllowed(options.platform, ALLOWED_PLATFORMS, 'win32'),
    arch: pickAllowed(options.arch, ALLOWED_ARCHES, 'x64'),
    distribution: pickAllowed(options.distribution, ALLOWED_DISTRIBUTIONS, 'unknown')
  };

  // Ephemeral random session token: lives in RAM only, rotated on every launch, never persisted.
  let ephemeralSessionId = crypto.randomBytes(16).toString('hex');
  let telemetryEnabled = false;
  let crashReportsEnabled = false;
  let hasSentPresenceThisRun = false;
  let heartbeatTimer = null;

  // Local-only period markers so the server counts DAU/WAU/MAU/total users with ZERO user IDs.
  let localState = (() => {
    const stored = readJsonSafe(stateFile, {});
    return {
      lastSeenDayUtc: typeof stored.lastSeenDayUtc === 'string' ? stored.lastSeenDayUtc : '',
      lastSeenWeekUtc: typeof stored.lastSeenWeekUtc === 'string' ? stored.lastSeenWeekUtc : '',
      lastSeenMonthUtc: typeof stored.lastSeenMonthUtc === 'string' ? stored.lastSeenMonthUtc : '',
      everCounted: stored.everCounted === true
    };
  })();

  let context = {
    locale: 'system',
    theme: 'system',
    hasEpg: false,
    playlistSizeBucket: '0',
    discordRpcEnabled: false
  };

  // Live playback accounting for incremental deltas (independent of local history storage).
  let isPlaying = false;
  let lastPlayTickMs = null;
  let pendingWatchMs = 0;
  let pendingBytes = 0;
  let activeByteSessionId = '';
  let activeByteSessionLastBytes = 0;
  let lastBytesSource = 'unknown';

  function accumulateElapsedPlayTime(nowMs) {
    if (!isPlaying || lastPlayTickMs === null) return;
    const elapsed = Math.max(0, nowMs - lastPlayTickMs);
    // Cap any single jump (e.g. laptop sleep/wake) to heartbeat interval + 60s.
    const capped = Math.min(elapsed, Math.max(heartbeatIntervalMs + 60000, MAX_DELTA_WATCH_SECONDS * 1000));
    pendingWatchMs += capped;
    lastPlayTickMs = nowMs;
  }

  function buildHeartbeatPayload(stateOverride, consumePending) {
    const currentDate = now();
    const nowMs = currentDate.getTime();
    accumulateElapsedPlayTime(nowMs);

    const deltaWatchSeconds = clampInt(Math.floor(pendingWatchMs / 1000), 0, MAX_DELTA_WATCH_SECONDS);
    const deltaBytes = clampInt(pendingBytes, 0, MAX_DELTA_BYTES);
    if (consumePending) {
      pendingWatchMs = Math.max(0, pendingWatchMs - deltaWatchSeconds * 1000);
      pendingBytes = 0;
    }

    const dayKey = getDayKeyUtc(currentDate);
    const weekKey = getIsoWeekKeyUtc(currentDate);
    const monthKey = getMonthKeyUtc(currentDate);
    const flags = {
      newDay: localState.lastSeenDayUtc !== dayKey,
      newWeek: localState.lastSeenWeekUtc !== weekKey,
      newMonth: localState.lastSeenMonthUtc !== monthKey,
      newInstall: !localState.everCounted
    };

    const payload = {
      eventId: crypto.randomUUID(),
      ephemeralSessionId,
      state: stateOverride || (isPlaying ? 'playing' : 'idle'),
      deltaWatchSeconds,
      deltaBytes,
      bytesSource: pickAllowed(lastBytesSource, ALLOWED_BYTES_SOURCES, 'unknown'),
      localHour: clampInt(currentDate.getHours(), 0, 23),
      localWeekday: clampInt(currentDate.getDay(), 0, 6),
      ...flags,
      appVersion: envInfo.appVersion,
      platform: envInfo.platform,
      arch: envInfo.arch,
      distribution: envInfo.distribution,
      locale: context.locale,
      theme: context.theme,
      hasEpg: Boolean(context.hasEpg),
      playlistSizeBucket: context.playlistSizeBucket,
      discordRpcEnabled: Boolean(context.discordRpcEnabled)
    };

    return { payload, periodKeys: { dayKey, weekKey, monthKey }, flags };
  }

  function commitPeriodKeys(periodKeys) {
    const changed =
      localState.lastSeenDayUtc !== periodKeys.dayKey ||
      localState.lastSeenWeekUtc !== periodKeys.weekKey ||
      localState.lastSeenMonthUtc !== periodKeys.monthKey ||
      !localState.everCounted;
    if (!changed) return;
    localState = {
      lastSeenDayUtc: periodKeys.dayKey,
      lastSeenWeekUtc: periodKeys.weekKey,
      lastSeenMonthUtc: periodKeys.monthKey,
      everCounted: true
    };
    writeJsonSafe(stateFile, localState);
  }

  async function sendHeartbeat({ stateOverride = null, timeoutMs = 5000, forceIfClosing = false } = {}) {
    if (!endpointBase) return false;
    if (!telemetryEnabled && !(forceIfClosing && hasSentPresenceThisRun)) return false;

    const { payload, periodKeys } = buildHeartbeatPayload(stateOverride, true);
    const res = await postJson(`${endpointBase}/api/v1/telemetry/heartbeat`, payload, timeoutMs);
    if (res.ok) {
      hasSentPresenceThisRun = stateOverride !== 'closing';
      if (stateOverride !== 'closing' || payload.newDay || payload.newInstall) {
        commitPeriodKeys(periodKeys);
      }
      return true;
    }
    // Restore unsent watch time/bytes on transient failure (bounded).
    pendingWatchMs = Math.min(MAX_DELTA_WATCH_SECONDS * 1000, pendingWatchMs + payload.deltaWatchSeconds * 1000);
    pendingBytes = Math.min(MAX_DELTA_BYTES, pendingBytes + payload.deltaBytes);
    return false;
  }

  function startTimer() {
    stopTimer();
    if (!telemetryEnabled || !endpointBase) return;
    heartbeatTimer = setInterval(() => {
      void sendHeartbeat();
    }, heartbeatIntervalMs);
    if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();
  }

  function stopTimer() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function loadPendingCrashes() {
    const parsed = readJsonSafe(pendingCrashesFile, []);
    return Array.isArray(parsed) ? parsed.slice(-MAX_PENDING_CRASHES) : [];
  }

  function savePendingCrashes(crashes) {
    if (!crashes.length) {
      try { fs.rmSync(pendingCrashesFile, { force: true }); } catch {}
      return;
    }
    writeJsonSafe(pendingCrashesFile, crashes.slice(-MAX_PENDING_CRASHES));
  }

  async function flushPendingCrashes(timeoutMs = 5000) {
    if (!crashReportsEnabled || !endpointBase) return 0;
    const pending = loadPendingCrashes();
    if (!pending.length) return 0;
    const remaining = [];
    let sentCount = 0;
    for (const report of pending) {
      const res = await postJson(`${endpointBase}/api/v1/telemetry/crash`, report, timeoutMs);
      if (res.ok) sentCount += 1;
      else remaining.push(report);
    }
    savePendingCrashes(remaining);
    return sentCount;
  }

  function setPreferences(prefs) {
    const wasTelemetryEnabled = telemetryEnabled;
    telemetryEnabled = prefs?.telemetryEnabled === true;
    crashReportsEnabled = prefs?.crashReportsEnabled === true;

    if (!crashReportsEnabled) {
      savePendingCrashes([]);
    }

    if (telemetryEnabled) {
      if (!wasTelemetryEnabled) {
        ephemeralSessionId = crypto.randomBytes(16).toString('hex');
        pendingWatchMs = 0;
        pendingBytes = 0;
        if (isPlaying) lastPlayTickMs = now().getTime();
        void sendHeartbeat();
      }
      startTimer();
    } else {
      stopTimer();
      pendingWatchMs = 0;
      pendingBytes = 0;
      if (wasTelemetryEnabled && hasSentPresenceThisRun) {
        void sendHeartbeat({ stateOverride: 'closing', timeoutMs: 1500, forceIfClosing: true });
      }
    }

    if (crashReportsEnabled) {
      void flushPendingCrashes();
    }
  }

  function updateContext(partial) {
    if (!partial || typeof partial !== 'object') return;
    if (partial.locale !== undefined) context.locale = pickAllowed(partial.locale, ALLOWED_LOCALES, context.locale);
    if (partial.theme !== undefined) context.theme = pickAllowed(partial.theme, ALLOWED_THEMES, context.theme);
    if (partial.hasEpg !== undefined) context.hasEpg = Boolean(partial.hasEpg);
    if (partial.channelCount !== undefined) context.playlistSizeBucket = toPlaylistSizeBucket(partial.channelCount);
    if (partial.playlistSizeBucket !== undefined) {
      context.playlistSizeBucket = pickAllowed(partial.playlistSizeBucket, ALLOWED_PLAYLIST_BUCKETS, context.playlistSizeBucket);
    }
    if (partial.discordRpcEnabled !== undefined) context.discordRpcEnabled = Boolean(partial.discordRpcEnabled);
  }

  function setPlaybackState(nextState) {
    const nowMs = now().getTime();
    const playing = nextState?.playing === true;
    if (nextState?.bytesSource) {
      lastBytesSource = pickAllowed(nextState.bytesSource, ALLOWED_BYTES_SOURCES, lastBytesSource);
    }
    if (playing === isPlaying) return;
    if (playing) {
      isPlaying = true;
      lastPlayTickMs = nowMs;
    } else {
      accumulateElapsedPlayTime(nowMs);
      isPlaying = false;
      lastPlayTickMs = null;
    }
    if (telemetryEnabled) {
      void sendHeartbeat();
    }
  }

  function recordPlaybackBytes(sessionId, cumulativeBytes, source) {
    if (!telemetryEnabled) return;
    const safeBytes = clampInt(cumulativeBytes, 0, MAX_DELTA_BYTES);
    if (source) lastBytesSource = pickAllowed(source, ALLOWED_BYTES_SOURCES, lastBytesSource);
    if (sessionId && sessionId !== activeByteSessionId) {
      activeByteSessionId = sessionId;
      activeByteSessionLastBytes = 0;
    }
    const delta = Math.max(0, safeBytes - activeByteSessionLastBytes);
    if (delta > 0) {
      activeByteSessionLastBytes = safeBytes;
      pendingBytes = Math.min(MAX_DELTA_BYTES, pendingBytes + delta);
    }
  }

  async function recordPlaybackSession(summary) {
    if (!telemetryEnabled || !endpointBase || !summary || typeof summary !== 'object') return false;
    const currentDate = now();
    const payload = {
      eventId: crypto.randomUUID(),
      durationSeconds: clampInt(Math.round((Number(summary.playingDurationMs) || 0) / 1000), 0, 86400),
      startupLatencyMs: summary.startupLatencyMs !== undefined && summary.startupLatencyMs !== null
        ? clampInt(summary.startupLatencyMs, 0, 120000)
        : null,
      bufferingDurationMs: clampInt(summary.bufferingDurationMs || 0, 0, 86400000),
      stallCount: clampInt(summary.stallCount || 0, 0, 500),
      streamMode: pickAllowed(summary.streamMode, ALLOWED_STREAM_MODES, 'unknown'),
      bytesSource: pickAllowed(summary.bytesSource, ALLOWED_BYTES_SOURCES, 'unknown'),
      failed: Boolean(summary.failureCode),
      failureCode: summary.failureCode ? pickAllowed(summary.failureCode, ALLOWED_FAILURE_CODES, 'unknown') : null,
      localHour: clampInt(currentDate.getHours(), 0, 23),
      localWeekday: clampInt(currentDate.getDay(), 0, 6),
      appVersion: envInfo.appVersion,
      platform: envInfo.platform,
      arch: envInfo.arch,
      distribution: envInfo.distribution
    };
    const res = await postJson(`${endpointBase}/api/v1/telemetry/session`, payload, 5000);
    return res.ok;
  }

  async function recordFeatureEvent(feature) {
    if (!telemetryEnabled || !endpointBase) return false;
    if (!ALLOWED_FEATURES.has(feature)) return false;
    const payload = {
      eventId: crypto.randomUUID(),
      feature,
      appVersion: envInfo.appVersion,
      platform: envInfo.platform,
      arch: envInfo.arch
    };
    const res = await postJson(`${endpointBase}/api/v1/telemetry/feature`, payload, 5000);
    return res.ok;
  }

  async function recordCrash(crashInput, { immediate = true } = {}) {
    if (!crashReportsEnabled) return false;
    const report = normalizeCrashReport(crashInput, envInfo, now());
    const pending = loadPendingCrashes();
    pending.push(report);
    savePendingCrashes(pending);
    if (!immediate || !endpointBase) return true;
    await flushPendingCrashes(2500);
    return true;
  }

  async function flushOnQuit({ timeoutMs = 1500 } = {}) {
    stopTimer();
    if (!endpointBase) return;
    if (telemetryEnabled || hasSentPresenceThisRun) {
      await sendHeartbeat({ stateOverride: 'closing', timeoutMs, forceIfClosing: true });
    }
  }

  function getSamplePayload() {
    const { payload } = buildHeartbeatPayload(isPlaying ? 'playing' : 'idle', false);
    return {
      endpoint: endpointBase ? `${endpointBase}/api/v1/telemetry/heartbeat` : `${DEFAULT_TELEMETRY_BASE_URL}/api/v1/telemetry/heartbeat`,
      telemetryEnabled,
      crashReportsEnabled,
      privacyGuarantees: {
        persistentUserId: false,
        ipAddressStored: false,
        playlistOrEpgUrlsIncluded: false,
        channelOrProgrammeNamesIncluded: false
      },
      sampleHeartbeat: payload
    };
  }

  return {
    setPreferences,
    updateContext,
    setPlaybackState,
    recordPlaybackBytes,
    recordPlaybackSession,
    recordFeatureEvent,
    recordCrash,
    flushPendingCrashes,
    sendHeartbeat,
    flushOnQuit,
    getSamplePayload,
    stopTimer
  };
}

module.exports = {
  ALLOWED_CRASH_KINDS,
  ALLOWED_FAILURE_CODES,
  ALLOWED_FEATURES,
  ALLOWED_STREAM_MODES,
  DEFAULT_TELEMETRY_BASE_URL,
  PRIVACY_POLICY_URL,
  computeCrashSignature,
  createTelemetryController,
  getDayKeyUtc,
  getIsoWeekKeyUtc,
  getMonthKeyUtc,
  normalizeCrashReport,
  sanitizeCrashText,
  sanitizeVersion,
  toPlaylistSizeBucket
};
