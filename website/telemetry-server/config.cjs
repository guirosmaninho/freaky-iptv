const path = require('node:path');

function readPositiveInt(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Builds telemetry server options from environment variables.
 * Throws when the development Access bypass is requested in production.
 */
function readTelemetryConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';
  const devBypassAccess = env.TELEMETRY_DEV_BYPASS_ACCESS === '1';
  if (devBypassAccess && production) {
    throw new Error('TELEMETRY_DEV_BYPASS_ACCESS=1 is refused when NODE_ENV=production.');
  }
  const dbPath = env.TELEMETRY_DB_PATH || path.join('/data', 'telemetry.sqlite');
  const snapshotDir = env.TELEMETRY_SNAPSHOT_DIR === 'off'
    ? ''
    : (env.TELEMETRY_SNAPSHOT_DIR || path.join(path.dirname(dbPath), 'snapshots'));
  const globalPerMinute = readPositiveInt(env.TELEMETRY_GLOBAL_RATE_LIMIT, 0);
  const limits = globalPerMinute ? { globalPerMinute } : {};
  return {
    port: readPositiveInt(env.PORT, 8081),
    host: env.HOST || '0.0.0.0',
    dbPath,
    adminDir: env.TELEMETRY_ADMIN_DIR || path.resolve(__dirname, '../admin'),
    snapshotDir,
    snapshotKeep: readPositiveInt(env.TELEMETRY_SNAPSHOT_KEEP, 14),
    cfTeamDomain: env.CF_ACCESS_TEAM_DOMAIN || '',
    cfAudience: env.CF_ACCESS_AUD || '',
    cfAllowedEmails: env.CF_ACCESS_ALLOWED_EMAILS || '',
    devBypassAccess,
    production,
    limits
  };
}

module.exports = {
  readTelemetryConfig
};
