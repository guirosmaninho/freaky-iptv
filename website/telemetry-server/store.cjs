const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const PRESENCE_TTL_MS = 7 * 60 * 1000;
const SEEN_EVENT_TTL_MS = 24 * 60 * 60 * 1000;
const CRASH_RETENTION_DAYS = 90;
const MAX_DELTA_WATCH_SECONDS = 600;
const MAX_DELTA_BYTES = 20 * 1024 * 1024 * 1024;

const ALLOWED_PLATFORMS = new Set(['win32', 'darwin', 'linux']);
const ALLOWED_ARCHES = new Set(['x64', 'arm64', 'ia32']);
const ALLOWED_DISTRIBUTIONS = new Set(['nsis', 'portable', 'dmg', 'zip', 'release-page', 'dev', 'unknown']);
const ALLOWED_LOCALES = new Set(['system', 'pt-PT', 'en']);
const ALLOWED_THEMES = new Set(['system', 'light', 'dark']);
const ALLOWED_PLAYLIST_BUCKETS = new Set(['0', '1-99', '100-999', '1k-10k', '10k+']);
const ALLOWED_PLAYLIST_COUNT_BUCKETS = new Set(['0', '1', '2', '3-5', '6+']);
const ALLOWED_FAVORITES_BUCKETS = new Set(['0', '1-5', '6-20', '21-50', '50+']);
const ALLOWED_AUTO_REFRESH_BUCKETS = new Set(['off', '1-4h', '5-12h', '24h+']);
const ALLOWED_HISTORY_RETENTION_BUCKETS = new Set(['forever', '1-30d', '31-365d', '365d+']);
const ALLOWED_DISPLAY_RESOLUTIONS = new Set(['<=720p', '1080p', '1440p', '4k+', 'unknown']);
const ALLOWED_QUALITY_TIERS = new Set(['4K', 'FHD', 'HEVC', 'HD', 'SD', 'Low', 'Backup', 'Source', 'unknown']);
const ALLOWED_RESOLUTION_TIERS = new Set(['<=480p', '720p', '1080p', '1440p', '4k+', 'unknown']);
const ALLOWED_VIDEO_CODECS = new Set(['h264', 'hevc', 'av1', 'vp9', 'mpeg2', 'other', 'unknown']);
const ALLOWED_AUDIO_CODECS = new Set(['aac', 'ac3', 'eac3', 'opus', 'mp3', 'other', 'unknown']);
const ALLOWED_FPS_BUCKETS = new Set(['<=25', '30', '50', '60+', 'unknown']);
const ALLOWED_ADAPTIVE_LEVELS = new Set([0, 1, 2]);
const ALLOWED_STREAM_MODES = new Set([
  'native', 'hls', 'mpegts', 'mpegts-relay', 'direct', 'ffmpeg', 'libvlc', 'proxy-copy', 'proxy-hardware', 'copy', 'hardware', 'automatic', 'unknown'
]);
const ALLOWED_BYTES_SOURCES = new Set(['network', 'proxy', 'direct-estimate', 'unavailable-proxy', 'unknown']);
const ALLOWED_FAILURE_CODES = new Set([
  'authentication', 'unavailable', 'timeout', 'codec', 'decode', 'proxy', 'network', 'unknown'
]);
const ALLOWED_FEATURES = new Set([
  'pip', 'recording-completed', 'recording-failed', 'screenshot',
  'backup-export', 'backup-import', 'reminder', 'update-check',
  'update-downloaded', 'update-release-page', 'sqlite-recovered',
  'timeshift-rewind', 'timeshift-pause', 'timeshift-go-live', 'timeshift-scrub',
  'split-view-opened', 'split-view-audio-switch',
  'playlist-added', 'playlist-switched', 'quality-switched',
  'fullscreen-entered', 'stats-overlay-opened', 'channel-zap',
  'favorite-added', 'search-used', 'tv-guide-opened', 'stats-tab-opened',
  'recordings-tab-opened', 'annual-review-opened', 'stats-card-exported',
  'release-notes-viewed', 'diagnostics-exported'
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

function toSessionDurationBucket(seconds) {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s < 60) return '<1m';
  if (s < 300) return '1-5m';
  if (s < 900) return '5-15m';
  if (s < 3600) return '15-60m';
  if (s < 10800) return '1-3h';
  return '3h+';
}

function toStartupLatencyBucket(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value < 500) return '<500ms';
  if (value < 1000) return '0.5-1s';
  if (value < 2000) return '1-2s';
  if (value < 5000) return '2-5s';
  return '5s+';
}

function sanitizeVersion(value) {
  if (typeof value !== 'string') return '0.0.0';
  const trimmed = value.trim();
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]{1,24})?$/.test(trimmed) ? trimmed : '0.0.0';
}

function sanitizeCountry(value) {
  if (typeof value !== 'string') return '';
  const upper = value.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(upper) || upper === 'XX' || upper === 'T1') return '';
  return upper;
}

function sanitizeText(value, maxLength = 1000) {
  if (typeof value !== 'string' || !value) return '';
  let text = value;
  text = text.replace(/\b(?:https?|rtsp|rtmp|mms|udp|rtp|file):\/\/[^\s'"<>)}\]]+/gi, '<redacted-url>');
  text = text.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '<redacted-email>');
  text = text.replace(/[A-Za-z]:\\Users\\[^\\\s:'")]+/gi, '<user-home>');
  text = text.replace(/\/(?:Users|home)\/[^/\s:'")]+/g, '<user-home>');
  text = text.replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, '<redacted-ip>');
  text = text.replace(/\b(?:[0-9a-f]{0,4}:){3,7}[0-9a-f]{0,4}\b/gi, '<redacted-ip>');
  text = text.replace(/\b(token|password|passwd|pwd|secret|apikey|api_key|auth|authorization|key)\s*[:=]\s*[^\s,;'"&]+/gi, '$1=<redacted>');
  text = text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
  return text.trim().slice(0, maxLength);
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

function shiftDayKey(date, deltaDays) {
  const copy = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + deltaDays));
  return copy.toISOString().slice(0, 10);
}

function createTelemetryStore({ dbPath, now = () => new Date() }) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS totals (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      total_watch_seconds INTEGER NOT NULL DEFAULT 0,
      total_sessions INTEGER NOT NULL DEFAULT 0,
      total_users INTEGER NOT NULL DEFAULT 0,
      total_bytes INTEGER NOT NULL DEFAULT 0,
      total_crashes INTEGER NOT NULL DEFAULT 0,
      total_playback_failures INTEGER NOT NULL DEFAULT 0,
      updated_at_utc TEXT NOT NULL
    );

    INSERT OR IGNORE INTO totals (id, updated_at_utc) VALUES (1, '${new Date(0).toISOString()}');

    CREATE TABLE IF NOT EXISTS daily_stats (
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
      buffering_ms INTEGER NOT NULL DEFAULT 0,
      dropped_frames INTEGER NOT NULL DEFAULT 0,
      total_video_frames INTEGER NOT NULL DEFAULT 0,
      engine_fallbacks INTEGER NOT NULL DEFAULT 0,
      fallback_sessions INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS period_users (
      period_type TEXT NOT NULL,
      period_key TEXT NOT NULL,
      active_users INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (period_type, period_key)
    );

    CREATE TABLE IF NOT EXISTS hourly_activity (
      local_hour INTEGER NOT NULL CHECK (local_hour >= 0 AND local_hour <= 23),
      local_weekday INTEGER NOT NULL CHECK (local_weekday >= 0 AND local_weekday <= 6),
      watch_seconds INTEGER NOT NULL DEFAULT 0,
      heartbeats INTEGER NOT NULL DEFAULT 0,
      sessions INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (local_hour, local_weekday)
    );

    CREATE TABLE IF NOT EXISTS breakdowns (
      day_utc TEXT NOT NULL,
      dimension TEXT NOT NULL,
      value TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      watch_seconds INTEGER NOT NULL DEFAULT 0,
      bytes_consumed INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day_utc, dimension, value)
    );
    CREATE INDEX IF NOT EXISTS breakdowns_dim_day_idx ON breakdowns(dimension, day_utc);

    CREATE TABLE IF NOT EXISTS active_presence (
      session_token TEXT PRIMARY KEY NOT NULL,
      state TEXT NOT NULL,
      app_version TEXT NOT NULL,
      platform TEXT NOT NULL,
      last_seen_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS active_presence_seen_idx ON active_presence(last_seen_ms);

    CREATE TABLE IF NOT EXISTS crashes (
      signature TEXT PRIMARY KEY NOT NULL,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      message TEXT NOT NULL,
      stack_sample TEXT NOT NULL,
      app_version TEXT NOT NULL,
      platform TEXT NOT NULL,
      arch TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 1,
      first_seen_utc TEXT NOT NULL,
      last_seen_utc TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS crashes_last_seen_idx ON crashes(last_seen_utc DESC);

    CREATE TABLE IF NOT EXISTS seen_events (
      event_id TEXT PRIMARY KEY NOT NULL,
      expires_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS seen_events_exp_idx ON seen_events(expires_at_ms);
  `);

  // Idempotent migration for existing production databases
  const dailyStatColumns = new Set(db.prepare('PRAGMA table_info(daily_stats)').all().map(col => col.name));
  for (const colName of ['dropped_frames', 'total_video_frames', 'engine_fallbacks', 'fallback_sessions']) {
    if (!dailyStatColumns.has(colName)) {
      db.exec(`ALTER TABLE daily_stats ADD COLUMN ${colName} INTEGER NOT NULL DEFAULT 0`);
    }
  }

  function runTransaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  let lastPruneMs = 0;
  function pruneExpired(nowMs) {
    if (nowMs - lastPruneMs < 30000) return;
    lastPruneMs = nowMs;
    db.prepare('DELETE FROM active_presence WHERE last_seen_ms < ?').run(nowMs - PRESENCE_TTL_MS);
    db.prepare('DELETE FROM seen_events WHERE expires_at_ms < ?').run(nowMs);
    const crashCutoff = new Date(nowMs - CRASH_RETENTION_DAYS * 86400 * 1000).toISOString();
    db.prepare('DELETE FROM crashes WHERE last_seen_utc < ?').run(crashCutoff);
  }

  function claimEventId(eventId, nowMs) {
    if (typeof eventId !== 'string' || eventId.length < 8 || eventId.length > 128) {
      throw new TypeError('Invalid eventId.');
    }
    const existing = db.prepare('SELECT 1 FROM seen_events WHERE event_id = ?').get(eventId);
    if (existing) return false;
    db.prepare('INSERT INTO seen_events(event_id, expires_at_ms) VALUES (?, ?)').run(eventId, nowMs + SEEN_EVENT_TTL_MS);
    return true;
  }

  function bumpBreakdown(dayUtc, dimension, value, count = 1, watchSeconds = 0, bytesConsumed = 0) {
    if (!value) return;
    db.prepare(`
      INSERT INTO breakdowns(day_utc, dimension, value, count, watch_seconds, bytes_consumed)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(day_utc, dimension, value) DO UPDATE SET
        count = count + excluded.count,
        watch_seconds = watch_seconds + excluded.watch_seconds,
        bytes_consumed = bytes_consumed + excluded.bytes_consumed
    `).run(dayUtc, dimension, value, count, watchSeconds, bytesConsumed);
  }

  function recordHeartbeat(body, { country = '' } = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new TypeError('Invalid heartbeat payload.');
    }
    const currentDate = now();
    const nowMs = currentDate.getTime();
    const dayUtc = getDayKeyUtc(currentDate);
    const weekUtc = getIsoWeekKeyUtc(currentDate);
    const monthUtc = getMonthKeyUtc(currentDate);
    const isoNow = currentDate.toISOString();

    const sessionToken = typeof body.ephemeralSessionId === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(body.ephemeralSessionId)
      ? body.ephemeralSessionId
      : '';
    if (!sessionToken) throw new TypeError('Invalid ephemeralSessionId.');

    const state = ['idle', 'playing', 'closing'].includes(body.state) ? body.state : 'idle';
    const deltaWatchSeconds = clampInt(body.deltaWatchSeconds || 0, 0, MAX_DELTA_WATCH_SECONDS);
    const deltaBytes = clampInt(body.deltaBytes || 0, 0, MAX_DELTA_BYTES);
    const bytesSource = pickAllowed(body.bytesSource, ALLOWED_BYTES_SOURCES, 'unknown');
    const localHour = clampInt(body.localHour, 0, 23);
    const localWeekday = clampInt(body.localWeekday, 0, 6);
    const newDay = body.newDay === true;
    const newWeek = body.newWeek === true;
    const newMonth = body.newMonth === true;
    const newInstall = body.newInstall === true;
    const appVersion = sanitizeVersion(body.appVersion);
    const platform = pickAllowed(body.platform, ALLOWED_PLATFORMS, 'win32');
    const arch = pickAllowed(body.arch, ALLOWED_ARCHES, 'x64');
    const platformArch = `${platform}-${arch}`;
    const distribution = pickAllowed(body.distribution, ALLOWED_DISTRIBUTIONS, 'unknown');
    const locale = pickAllowed(body.locale, ALLOWED_LOCALES, 'system');
    const theme = pickAllowed(body.theme, ALLOWED_THEMES, 'system');
    const playlistSizeBucket = pickAllowed(body.playlistSizeBucket, ALLOWED_PLAYLIST_BUCKETS, '0');
    const playlistCountBucket = pickAllowed(body.playlistCountBucket, ALLOWED_PLAYLIST_COUNT_BUCKETS, '');
    const favoritesBucket = pickAllowed(body.favoritesBucket, ALLOWED_FAVORITES_BUCKETS, '');
    const autoRefreshBucket = pickAllowed(body.autoRefreshBucket, ALLOWED_AUTO_REFRESH_BUCKETS, '');
    const historyRetentionBucket = pickAllowed(body.historyRetentionBucket, ALLOWED_HISTORY_RETENTION_BUCKETS, '');
    const displayResolution = pickAllowed(body.displayResolution, ALLOWED_DISPLAY_RESOLUTIONS, '');
    const hasEpg = body.hasEpg === true;
    const discordRpcEnabled = body.discordRpcEnabled === true;
    const liveTimeshiftEnabled = typeof body.liveTimeshiftEnabled === 'boolean' ? body.liveTimeshiftEnabled : null;
    const autoplayLastChannel = body.autoplayLastChannel === true;
    const sidebarCollapsed = body.sidebarCollapsed === true;
    const cleanCountry = sanitizeCountry(country);

    return runTransaction(() => {
      pruneExpired(nowMs);
      if (!claimEventId(body.eventId, nowMs)) {
        return { accepted: true, duplicate: true };
      }

      if (state === 'closing') {
        db.prepare('DELETE FROM active_presence WHERE session_token = ?').run(sessionToken);
      } else {
        db.prepare(`
          INSERT INTO active_presence(session_token, state, app_version, platform, last_seen_ms)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(session_token) DO UPDATE SET
            state = excluded.state,
            app_version = excluded.app_version,
            platform = excluded.platform,
            last_seen_ms = excluded.last_seen_ms
        `).run(sessionToken, state, appVersion, platformArch, nowMs);
      }

      db.prepare(`
        UPDATE totals SET
          total_watch_seconds = total_watch_seconds + ?,
          total_users = total_users + ?,
          total_bytes = total_bytes + ?,
          updated_at_utc = ?
        WHERE id = 1
      `).run(deltaWatchSeconds, newInstall ? 1 : 0, deltaBytes, isoNow);

      db.prepare(`
        INSERT INTO daily_stats(day_utc, watch_seconds, active_users, new_users, bytes_consumed)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(day_utc) DO UPDATE SET
          watch_seconds = watch_seconds + excluded.watch_seconds,
          active_users = active_users + excluded.active_users,
          new_users = new_users + excluded.new_users,
          bytes_consumed = bytes_consumed + excluded.bytes_consumed
      `).run(dayUtc, deltaWatchSeconds, newDay ? 1 : 0, newInstall ? 1 : 0, deltaBytes);

      if (newWeek) {
        db.prepare(`
          INSERT INTO period_users(period_type, period_key, active_users)
          VALUES ('week', ?, 1)
          ON CONFLICT(period_type, period_key) DO UPDATE SET active_users = active_users + 1
        `).run(weekUtc);
      }
      if (newMonth) {
        db.prepare(`
          INSERT INTO period_users(period_type, period_key, active_users)
          VALUES ('month', ?, 1)
          ON CONFLICT(period_type, period_key) DO UPDATE SET active_users = active_users + 1
        `).run(monthUtc);
      }

      if (deltaWatchSeconds > 0 || state !== 'closing') {
        db.prepare(`
          INSERT INTO hourly_activity(local_hour, local_weekday, watch_seconds, heartbeats, sessions)
          VALUES (?, ?, ?, ?, 0)
          ON CONFLICT(local_hour, local_weekday) DO UPDATE SET
            watch_seconds = watch_seconds + excluded.watch_seconds,
            heartbeats = heartbeats + excluded.heartbeats
        `).run(localHour, localWeekday, deltaWatchSeconds, state === 'closing' ? 0 : 1);
      }

      // Count user-level distribution dimensions once per active user day (newDay) so active users aren't over-counted.
      if (newDay) {
        bumpBreakdown(dayUtc, 'version', appVersion, 1, 0, 0);
        bumpBreakdown(dayUtc, 'platform', platformArch, 1, 0, 0);
        bumpBreakdown(dayUtc, 'distribution', distribution, 1, 0, 0);
        bumpBreakdown(dayUtc, 'locale', locale, 1, 0, 0);
        bumpBreakdown(dayUtc, 'theme', theme, 1, 0, 0);
        bumpBreakdown(dayUtc, 'playlist_bucket', playlistSizeBucket, 1, 0, 0);
        if (playlistCountBucket) bumpBreakdown(dayUtc, 'playlist_count_bucket', playlistCountBucket, 1, 0, 0);
        if (favoritesBucket) bumpBreakdown(dayUtc, 'favorites_bucket', favoritesBucket, 1, 0, 0);
        if (autoRefreshBucket) bumpBreakdown(dayUtc, 'auto_refresh_bucket', autoRefreshBucket, 1, 0, 0);
        if (historyRetentionBucket) bumpBreakdown(dayUtc, 'history_retention_bucket', historyRetentionBucket, 1, 0, 0);
        if (displayResolution && displayResolution !== 'unknown') {
          bumpBreakdown(dayUtc, 'display_resolution', displayResolution, 1, 0, 0);
        }
        if (hasEpg) bumpBreakdown(dayUtc, 'feature', 'has_epg', 1, 0, 0);
        if (discordRpcEnabled) bumpBreakdown(dayUtc, 'feature', 'discord_rpc', 1, 0, 0);
        if (liveTimeshiftEnabled === true) bumpBreakdown(dayUtc, 'feature', 'live_timeshift_enabled', 1, 0, 0);
        else if (liveTimeshiftEnabled === false) bumpBreakdown(dayUtc, 'feature', 'live_timeshift_disabled', 1, 0, 0);
        if (autoplayLastChannel) bumpBreakdown(dayUtc, 'feature', 'autoplay_last_channel', 1, 0, 0);
        if (sidebarCollapsed) bumpBreakdown(dayUtc, 'feature', 'sidebar_collapsed', 1, 0, 0);
        if (cleanCountry) bumpBreakdown(dayUtc, 'country', cleanCountry, 1, 0, 0);
      }

      if (deltaBytes > 0) {
        bumpBreakdown(dayUtc, 'bytes_source', bytesSource, 0, deltaWatchSeconds, deltaBytes);
      }

      return { accepted: true, duplicate: false };
    });
  }

  function recordSession(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new TypeError('Invalid session payload.');
    }
    const currentDate = now();
    const nowMs = currentDate.getTime();
    const dayUtc = getDayKeyUtc(currentDate);
    const isoNow = currentDate.toISOString();

    const durationSeconds = clampInt(body.durationSeconds || 0, 0, 86400);
    const startupLatencyMs = body.startupLatencyMs !== undefined && body.startupLatencyMs !== null
      ? clampInt(body.startupLatencyMs, 0, 120000)
      : null;
    const bufferingDurationMs = clampInt(body.bufferingDurationMs || 0, 0, 86400000);
    const stallCount = clampInt(body.stallCount || 0, 0, 500);
    const streamMode = pickAllowed(body.streamMode, ALLOWED_STREAM_MODES, 'unknown');
    const failed = body.failed === true;
    const failureCode = failed ? pickAllowed(body.failureCode, ALLOWED_FAILURE_CODES, 'unknown') : null;
    const qualityTier = pickAllowed(body.qualityTier, ALLOWED_QUALITY_TIERS, 'unknown');
    const resolutionTier = pickAllowed(body.resolutionTier, ALLOWED_RESOLUTION_TIERS, 'unknown');
    const videoCodec = pickAllowed(body.videoCodec, ALLOWED_VIDEO_CODECS, 'unknown');
    const audioCodec = pickAllowed(body.audioCodec, ALLOWED_AUDIO_CODECS, 'unknown');
    const fpsBucket = pickAllowed(body.fpsBucket, ALLOWED_FPS_BUCKETS, 'unknown');
    const droppedFrames = clampInt(body.droppedFrames || 0, 0, 100000);
    const totalVideoFrames = clampInt(body.totalVideoFrames || 0, 0, 50000000);
    const rawAdaptiveLevel = Number(body.adaptiveBufferLevel);
    const hasAdaptiveLevel = body.adaptiveBufferLevel !== undefined && body.adaptiveBufferLevel !== null && ALLOWED_ADAPTIVE_LEVELS.has(rawAdaptiveLevel);
    const adaptiveBufferLevel = hasAdaptiveLevel ? rawAdaptiveLevel : null;
    const fallbackCount = clampInt(body.fallbackCount || 0, 0, 10);
    const timeshiftUsed = body.timeshiftUsed === true;
    const splitViewUsed = body.splitViewUsed === true;
    const fullscreenUsed = body.fullscreenUsed === true;
    const pipUsed = body.pipUsed === true;
    const localHour = clampInt(body.localHour, 0, 23);
    const localWeekday = clampInt(body.localWeekday, 0, 6);

    return runTransaction(() => {
      pruneExpired(nowMs);
      if (!claimEventId(body.eventId, nowMs)) {
        return { accepted: true, duplicate: true };
      }

      db.prepare(`
        UPDATE totals SET
          total_sessions = total_sessions + 1,
          total_playback_failures = total_playback_failures + ?,
          updated_at_utc = ?
        WHERE id = 1
      `).run(failed ? 1 : 0, isoNow);

      db.prepare(`
        INSERT INTO daily_stats(
          day_utc, sessions, playback_failures,
          startup_latency_sum_ms, startup_latency_count, stall_count, buffering_ms,
          dropped_frames, total_video_frames, engine_fallbacks, fallback_sessions
        )
        VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(day_utc) DO UPDATE SET
          sessions = sessions + 1,
          playback_failures = playback_failures + excluded.playback_failures,
          startup_latency_sum_ms = startup_latency_sum_ms + excluded.startup_latency_sum_ms,
          startup_latency_count = startup_latency_count + excluded.startup_latency_count,
          stall_count = stall_count + excluded.stall_count,
          buffering_ms = buffering_ms + excluded.buffering_ms,
          dropped_frames = dropped_frames + excluded.dropped_frames,
          total_video_frames = total_video_frames + excluded.total_video_frames,
          engine_fallbacks = engine_fallbacks + excluded.engine_fallbacks,
          fallback_sessions = fallback_sessions + excluded.fallback_sessions
      `).run(
        dayUtc,
        failed ? 1 : 0,
        startupLatencyMs ?? 0,
        startupLatencyMs !== null ? 1 : 0,
        stallCount,
        bufferingDurationMs,
        droppedFrames,
        totalVideoFrames,
        fallbackCount,
        fallbackCount > 0 ? 1 : 0
      );

      db.prepare(`
        INSERT INTO hourly_activity(local_hour, local_weekday, watch_seconds, heartbeats, sessions)
        VALUES (?, ?, 0, 0, 1)
        ON CONFLICT(local_hour, local_weekday) DO UPDATE SET
          sessions = sessions + 1
      `).run(localHour, localWeekday);

      bumpBreakdown(dayUtc, 'engine', streamMode, 1, durationSeconds, 0);
      bumpBreakdown(dayUtc, 'session_duration', toSessionDurationBucket(durationSeconds), 1, durationSeconds, 0);
      if (startupLatencyMs !== null) {
        bumpBreakdown(dayUtc, 'startup_latency', toStartupLatencyBucket(startupLatencyMs), 1, 0, 0);
      }
      if (qualityTier !== 'unknown') bumpBreakdown(dayUtc, 'quality_tier', qualityTier, 1, durationSeconds, 0);
      if (resolutionTier !== 'unknown') bumpBreakdown(dayUtc, 'resolution_tier', resolutionTier, 1, durationSeconds, 0);
      if (videoCodec !== 'unknown') bumpBreakdown(dayUtc, 'video_codec', videoCodec, 1, durationSeconds, 0);
      if (audioCodec !== 'unknown') bumpBreakdown(dayUtc, 'audio_codec', audioCodec, 1, durationSeconds, 0);
      if (fpsBucket !== 'unknown') bumpBreakdown(dayUtc, 'fps_bucket', fpsBucket, 1, durationSeconds, 0);
      if (adaptiveBufferLevel !== null) {
        bumpBreakdown(dayUtc, 'adaptive_buffer', `level-${adaptiveBufferLevel}`, 1, durationSeconds, 0);
      }
      if (timeshiftUsed) bumpBreakdown(dayUtc, 'session_mode', 'timeshift', 1, durationSeconds, 0);
      if (splitViewUsed) bumpBreakdown(dayUtc, 'session_mode', 'split-view', 1, durationSeconds, 0);
      if (fullscreenUsed) bumpBreakdown(dayUtc, 'session_mode', 'fullscreen', 1, durationSeconds, 0);
      if (pipUsed) bumpBreakdown(dayUtc, 'session_mode', 'pip', 1, durationSeconds, 0);
      if (fallbackCount > 0) bumpBreakdown(dayUtc, 'session_mode', 'fallback', 1, durationSeconds, 0);
      if (failed && failureCode) {
        bumpBreakdown(dayUtc, 'failure_code', failureCode, 1, 0, 0);
      }

      return { accepted: true, duplicate: false };
    });
  }

  function recordFeature(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new TypeError('Invalid feature payload.');
    }
    const feature = pickAllowed(body.feature, ALLOWED_FEATURES, '');
    if (!feature) throw new TypeError('Unsupported feature name.');
    const currentDate = now();
    const nowMs = currentDate.getTime();
    const dayUtc = getDayKeyUtc(currentDate);

    return runTransaction(() => {
      pruneExpired(nowMs);
      if (!claimEventId(body.eventId, nowMs)) {
        return { accepted: true, duplicate: true };
      }
      bumpBreakdown(dayUtc, 'feature', feature, 1, 0, 0);
      return { accepted: true, duplicate: false };
    });
  }

  function recordCrash(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new TypeError('Invalid crash payload.');
    }
    const currentDate = now();
    const nowMs = currentDate.getTime();
    const dayUtc = getDayKeyUtc(currentDate);
    const isoNow = currentDate.toISOString();

    const kind = pickAllowed(body.kind, ALLOWED_CRASH_KINDS, 'unknown');
    const name = sanitizeText(String(body.name || 'Error'), 80) || 'Error';
    const message = sanitizeText(String(body.message || ''), 400);
    const stackSample = sanitizeText(String(body.stack || ''), 2000);
    const appVersion = sanitizeVersion(body.appVersion);
    const platform = pickAllowed(body.platform, ALLOWED_PLATFORMS, 'win32');
    const arch = pickAllowed(body.arch, ALLOWED_ARCHES, 'x64');
    const signature = typeof body.signature === 'string' && /^[a-f0-9]{12,64}$/i.test(body.signature)
      ? body.signature.toLowerCase().slice(0, 32)
      : crypto.createHash('sha256').update(`${kind}|${name}|${message}`).digest('hex').slice(0, 16);

    return runTransaction(() => {
      pruneExpired(nowMs);
      if (!claimEventId(body.eventId, nowMs)) {
        return { accepted: true, duplicate: true };
      }

      db.prepare(`
        UPDATE totals SET total_crashes = total_crashes + 1, updated_at_utc = ? WHERE id = 1
      `).run(isoNow);

      db.prepare(`
        INSERT INTO daily_stats(day_utc, crashes) VALUES (?, 1)
        ON CONFLICT(day_utc) DO UPDATE SET crashes = crashes + 1
      `).run(dayUtc);

      db.prepare(`
        INSERT INTO crashes(
          signature, kind, name, message, stack_sample,
          app_version, platform, arch, count, first_seen_utc, last_seen_utc
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
        ON CONFLICT(signature) DO UPDATE SET
          count = count + 1,
          app_version = excluded.app_version,
          platform = excluded.platform,
          arch = excluded.arch,
          message = CASE WHEN excluded.message <> '' THEN excluded.message ELSE crashes.message END,
          stack_sample = CASE WHEN excluded.stack_sample <> '' THEN excluded.stack_sample ELSE crashes.stack_sample END,
          last_seen_utc = excluded.last_seen_utc
      `).run(signature, kind, name, message, stackSample, appVersion, platform, arch, isoNow, isoNow);

      return { accepted: true, duplicate: false };
    });
  }

  function deleteCrash(signature) {
    if (typeof signature !== 'string' || !/^[a-f0-9]{12,64}$/i.test(signature)) return false;
    const result = db.prepare('DELETE FROM crashes WHERE signature = ?').run(signature.toLowerCase());
    return result.changes > 0;
  }

  function getPresenceSummary(nowMs) {
    const cutoff = nowMs - PRESENCE_TTL_MS;
    const rows = db.prepare('SELECT state, app_version, platform FROM active_presence WHERE last_seen_ms >= ?').all(cutoff);
    let watchingNow = 0;
    let idleNow = 0;
    const byPlatform = new Map();
    const byVersion = new Map();
    for (const row of rows) {
      if (row.state === 'playing') watchingNow += 1;
      else idleNow += 1;
      byPlatform.set(row.platform, (byPlatform.get(row.platform) || 0) + 1);
      byVersion.set(row.app_version, (byVersion.get(row.app_version) || 0) + 1);
    }
    return {
      onlineNow: rows.length,
      watchingNow,
      idleNow,
      activeByPlatform: [...byPlatform.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
      activeByVersion: [...byVersion.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count)
    };
  }

  function getPublicStats() {
    const currentDate = now();
    const nowMs = currentDate.getTime();
    const monthUtc = getMonthKeyUtc(currentDate);
    const totals = db.prepare('SELECT * FROM totals WHERE id = 1').get();
    const mauRow = db.prepare("SELECT active_users FROM period_users WHERE period_type = 'month' AND period_key = ?").get(monthUtc);
    const presence = getPresenceSummary(nowMs);
    const totalWatchSeconds = Number(totals?.total_watch_seconds || 0);
    const totalWatchMinutes = Math.round(totalWatchSeconds / 60);
    const totalWatchHours = Math.round((totalWatchSeconds / 3600) * 10) / 10;

    return {
      totalWatchSeconds,
      totalWatchMinutes,
      totalWatchHours,
      totalSessions: Number(totals?.total_sessions || 0),
      totalUsers: Number(totals?.total_users || 0),
      activeMonthlyUsers: Number(mauRow?.active_users || 0),
      totalBytesConsumed: Number(totals?.total_bytes || 0),
      onlineNow: presence.onlineNow,
      watchingNow: presence.watchingNow,
      updatedAtUtc: totals?.updated_at_utc && totals.updated_at_utc !== new Date(0).toISOString()
        ? totals.updated_at_utc
        : currentDate.toISOString()
    };
  }

  function queryBreakdown(dimension, sinceDayUtc, limit = 24) {
    const safeLimit = clampInt(limit, 1, 100);
    const rows = sinceDayUtc
      ? db.prepare(`
          SELECT value AS name, SUM(count) AS count, SUM(watch_seconds) AS watchSeconds, SUM(bytes_consumed) AS bytesConsumed
          FROM breakdowns WHERE dimension = ? AND day_utc >= ?
          GROUP BY value ORDER BY count DESC, watchSeconds DESC, bytesConsumed DESC LIMIT ?
        `).all(dimension, sinceDayUtc, safeLimit)
      : db.prepare(`
          SELECT value AS name, SUM(count) AS count, SUM(watch_seconds) AS watchSeconds, SUM(bytes_consumed) AS bytesConsumed
          FROM breakdowns WHERE dimension = ?
          GROUP BY value ORDER BY count DESC, watchSeconds DESC, bytesConsumed DESC LIMIT ?
        `).all(dimension, safeLimit);
    return rows.map(row => ({
      name: String(row.name),
      count: Number(row.count || 0),
      watchSeconds: Number(row.watchSeconds || 0),
      bytesConsumed: Number(row.bytesConsumed || 0)
    }));
  }

  function getAdminOverview({ days = 30 } = {}) {
    const currentDate = now();
    const nowMs = currentDate.getTime();
    const clampedDays = days === 0 ? 0 : clampInt(days, 1, 365);
    const sinceDayUtc = clampedDays === 0 ? null : shiftDayKey(currentDate, -(clampedDays - 1));
    const todayUtc = getDayKeyUtc(currentDate);
    const weekUtc = getIsoWeekKeyUtc(currentDate);
    const monthUtc = getMonthKeyUtc(currentDate);

    const totalsRow = db.prepare('SELECT * FROM totals WHERE id = 1').get();
    const presence = getPresenceSummary(nowMs);
    const todayRow = db.prepare('SELECT active_users FROM daily_stats WHERE day_utc = ?').get(todayUtc);
    const wauRow = db.prepare("SELECT active_users FROM period_users WHERE period_type = 'week' AND period_key = ?").get(weekUtc);
    const mauRow = db.prepare("SELECT active_users FROM period_users WHERE period_type = 'month' AND period_key = ?").get(monthUtc);

    const dailyRows = sinceDayUtc
      ? db.prepare('SELECT * FROM daily_stats WHERE day_utc >= ? ORDER BY day_utc ASC').all(sinceDayUtc)
      : db.prepare('SELECT * FROM daily_stats ORDER BY day_utc ASC').all();

    const byDay = new Map(dailyRows.map(row => [row.day_utc, row]));
    const dailySeries = [];
    if (clampedDays > 0) {
      for (let i = clampedDays - 1; i >= 0; i -= 1) {
        const key = shiftDayKey(currentDate, -i);
        const row = byDay.get(key);
        const latCount = Number(row?.startup_latency_count || 0);
        dailySeries.push({
          dayUtc: key,
          watchSeconds: Number(row?.watch_seconds || 0),
          sessions: Number(row?.sessions || 0),
          activeUsers: Number(row?.active_users || 0),
          newUsers: Number(row?.new_users || 0),
          bytesConsumed: Number(row?.bytes_consumed || 0),
          crashes: Number(row?.crashes || 0),
          playbackFailures: Number(row?.playback_failures || 0),
          stalls: Number(row?.stall_count || 0),
          bufferingMs: Number(row?.buffering_ms || 0),
          droppedFrames: Number(row?.dropped_frames || 0),
          totalVideoFrames: Number(row?.total_video_frames || 0),
          engineFallbacks: Number(row?.engine_fallbacks || 0),
          avgStartupLatencyMs: latCount > 0 ? Math.round(Number(row.startup_latency_sum_ms || 0) / latCount) : null
        });
      }
    } else {
      for (const row of dailyRows) {
        const latCount = Number(row.startup_latency_count || 0);
        dailySeries.push({
          dayUtc: row.day_utc,
          watchSeconds: Number(row.watch_seconds || 0),
          sessions: Number(row.sessions || 0),
          activeUsers: Number(row.active_users || 0),
          newUsers: Number(row.new_users || 0),
          bytesConsumed: Number(row.bytes_consumed || 0),
          crashes: Number(row.crashes || 0),
          playbackFailures: Number(row.playback_failures || 0),
          stalls: Number(row.stall_count || 0),
          bufferingMs: Number(row.buffering_ms || 0),
          droppedFrames: Number(row.dropped_frames || 0),
          totalVideoFrames: Number(row.total_video_frames || 0),
          engineFallbacks: Number(row.engine_fallbacks || 0),
          avgStartupLatencyMs: latCount > 0 ? Math.round(Number(row.startup_latency_sum_ms || 0) / latCount) : null
        });
      }
    }

    let rangeWatchSeconds = 0;
    let rangeSessions = 0;
    let rangeBytes = 0;
    let rangeCrashes = 0;
    let rangeFailures = 0;
    let rangeNewUsers = 0;
    let rangeLatSum = 0;
    let rangeLatCount = 0;
    let rangeStalls = 0;
    let rangeBufferingMs = 0;
    let rangeDroppedFrames = 0;
    let rangeTotalVideoFrames = 0;
    let rangeEngineFallbacks = 0;
    let rangeFallbackSessions = 0;
    for (const row of dailyRows) {
      rangeWatchSeconds += Number(row.watch_seconds || 0);
      rangeSessions += Number(row.sessions || 0);
      rangeBytes += Number(row.bytes_consumed || 0);
      rangeCrashes += Number(row.crashes || 0);
      rangeFailures += Number(row.playback_failures || 0);
      rangeNewUsers += Number(row.new_users || 0);
      rangeLatSum += Number(row.startup_latency_sum_ms || 0);
      rangeLatCount += Number(row.startup_latency_count || 0);
      rangeStalls += Number(row.stall_count || 0);
      rangeBufferingMs += Number(row.buffering_ms || 0);
      rangeDroppedFrames += Number(row.dropped_frames || 0);
      rangeTotalVideoFrames += Number(row.total_video_frames || 0);
      rangeEngineFallbacks += Number(row.engine_fallbacks || 0);
      rangeFallbackSessions += Number(row.fallback_sessions || 0);
    }

    const hourlyRaw = db.prepare('SELECT local_hour, local_weekday, watch_seconds, heartbeats, sessions FROM hourly_activity').all();
    const hourlyActivity = Array.from({ length: 24 }, (_, hour) => ({ hour, watchSeconds: 0, heartbeats: 0, sessions: 0 }));
    const weekdayActivity = Array.from({ length: 7 }, (_, weekday) => ({ weekday, watchSeconds: 0, heartbeats: 0, sessions: 0 }));
    for (const row of hourlyRaw) {
      const h = hourlyActivity[row.local_hour];
      const d = weekdayActivity[row.local_weekday];
      if (h) {
        h.watchSeconds += Number(row.watch_seconds || 0);
        h.heartbeats += Number(row.heartbeats || 0);
        h.sessions += Number(row.sessions || 0);
      }
      if (d) {
        d.watchSeconds += Number(row.watch_seconds || 0);
        d.heartbeats += Number(row.heartbeats || 0);
        d.sessions += Number(row.sessions || 0);
      }
    }
    const peakHourEntry = [...hourlyActivity].sort((a, b) => (b.watchSeconds - a.watchSeconds) || (b.heartbeats - a.heartbeats))[0];
    const peakWeekdayEntry = [...weekdayActivity].sort((a, b) => (b.watchSeconds - a.watchSeconds) || (b.heartbeats - a.heartbeats))[0];

    const totalWatchSeconds = Number(totalsRow?.total_watch_seconds || 0);
    const totalSessions = Number(totalsRow?.total_sessions || 0);
    const totalCrashes = Number(totalsRow?.total_crashes || 0);
    const crashFreeSessionRate = totalSessions > 0
      ? Math.max(0, Math.min(100, Math.round(((totalSessions - Math.min(totalSessions, totalCrashes)) / totalSessions) * 1000) / 10))
      : 100;

    const recentCrashes = db.prepare(`
      SELECT signature, kind, name, message, stack_sample, app_version, platform, arch, count, first_seen_utc, last_seen_utc
      FROM crashes ORDER BY last_seen_utc DESC LIMIT 50
    `).all().map(row => ({
      signature: row.signature,
      kind: row.kind,
      name: row.name,
      message: row.message,
      stackSample: row.stack_sample,
      appVersion: row.app_version,
      platform: row.platform,
      arch: row.arch,
      count: Number(row.count || 0),
      firstSeenUtc: row.first_seen_utc,
      lastSeenUtc: row.last_seen_utc
    }));

    return {
      generatedAtUtc: currentDate.toISOString(),
      days: clampedDays,
      totals: {
        totalWatchSeconds,
        totalWatchMinutes: Math.round(totalWatchSeconds / 60),
        totalWatchHours: Math.round((totalWatchSeconds / 3600) * 10) / 10,
        totalSessions,
        totalUsers: Number(totalsRow?.total_users || 0),
        totalBytesConsumed: Number(totalsRow?.total_bytes || 0),
        totalCrashes,
        totalPlaybackFailures: Number(totalsRow?.total_playback_failures || 0),
        crashFreeSessionRate
      },
      realtime: presence,
      periodSummary: {
        watchSeconds: rangeWatchSeconds,
        sessions: rangeSessions,
        bytesConsumed: rangeBytes,
        crashes: rangeCrashes,
        playbackFailures: rangeFailures,
        dauToday: Number(todayRow?.active_users || 0),
        wauCurrent: Number(wauRow?.active_users || 0),
        mauCurrent: Number(mauRow?.active_users || 0),
        newUsersInRange: rangeNewUsers,
        avgSessionSeconds: rangeSessions > 0 ? Math.round(rangeWatchSeconds / rangeSessions) : 0,
        avgStartupLatencyMs: rangeLatCount > 0 ? Math.round(rangeLatSum / rangeLatCount) : null,
        stallsPerWatchHour: rangeWatchSeconds >= 60 ? Math.round((rangeStalls / (rangeWatchSeconds / 3600)) * 10) / 10 : 0,
        bufferingRatioPercent: rangeWatchSeconds > 0
          ? Math.round((rangeBufferingMs / (rangeWatchSeconds * 1000)) * 1000) / 10
          : 0,
        playbackFailureRatePercent: rangeSessions > 0
          ? Math.round((rangeFailures / rangeSessions) * 1000) / 10
          : 0,
        droppedFrames: rangeDroppedFrames,
        totalVideoFrames: rangeTotalVideoFrames,
        droppedFrameRatioPercent: rangeTotalVideoFrames > 0
          ? Math.round((rangeDroppedFrames / rangeTotalVideoFrames) * 10000) / 100
          : 0,
        engineFallbacks: rangeEngineFallbacks,
        fallbackRatePercent: rangeSessions > 0
          ? Math.round((rangeFallbackSessions / rangeSessions) * 1000) / 10
          : 0,
        avgBytesPerWatchHour: rangeWatchSeconds >= 60
          ? Math.round(rangeBytes / (rangeWatchSeconds / 3600))
          : 0,
        peakHour: peakHourEntry && (peakHourEntry.watchSeconds > 0 || peakHourEntry.heartbeats > 0) ? peakHourEntry.hour : null,
        peakWeekday: peakWeekdayEntry && (peakWeekdayEntry.watchSeconds > 0 || peakWeekdayEntry.heartbeats > 0) ? peakWeekdayEntry.weekday : null
      },
      dailySeries,
      hourlyActivity,
      weekdayActivity,
      breakdowns: {
        versions: queryBreakdown('version', sinceDayUtc),
        platforms: queryBreakdown('platform', sinceDayUtc),
        distributions: queryBreakdown('distribution', sinceDayUtc),
        engines: queryBreakdown('engine', sinceDayUtc),
        failureCodes: queryBreakdown('failure_code', sinceDayUtc),
        bytesSources: queryBreakdown('bytes_source', sinceDayUtc),
        locales: queryBreakdown('locale', sinceDayUtc),
        themes: queryBreakdown('theme', sinceDayUtc),
        playlistBuckets: queryBreakdown('playlist_bucket', sinceDayUtc),
        playlistCounts: queryBreakdown('playlist_count_bucket', sinceDayUtc),
        favoritesBuckets: queryBreakdown('favorites_bucket', sinceDayUtc),
        autoRefreshBuckets: queryBreakdown('auto_refresh_bucket', sinceDayUtc),
        historyRetentionBuckets: queryBreakdown('history_retention_bucket', sinceDayUtc),
        displayResolutions: queryBreakdown('display_resolution', sinceDayUtc),
        sessionDurations: queryBreakdown('session_duration', sinceDayUtc),
        startupLatencies: queryBreakdown('startup_latency', sinceDayUtc),
        qualityTiers: queryBreakdown('quality_tier', sinceDayUtc),
        resolutionTiers: queryBreakdown('resolution_tier', sinceDayUtc),
        videoCodecs: queryBreakdown('video_codec', sinceDayUtc),
        audioCodecs: queryBreakdown('audio_codec', sinceDayUtc),
        fpsBuckets: queryBreakdown('fps_bucket', sinceDayUtc),
        adaptiveBuffers: queryBreakdown('adaptive_buffer', sinceDayUtc),
        sessionModes: queryBreakdown('session_mode', sinceDayUtc),
        features: queryBreakdown('feature', sinceDayUtc, 50),
        countries: queryBreakdown('country', sinceDayUtc)
      },
      recentCrashes
    };
  }

  function close() {
    db.close();
  }

  return {
    recordHeartbeat,
    recordSession,
    recordFeature,
    recordCrash,
    deleteCrash,
    getPublicStats,
    getAdminOverview,
    close
  };
}

module.exports = {
  createTelemetryStore,
  sanitizeText
};
