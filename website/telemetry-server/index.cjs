const path = require('node:path');
const { createTelemetryServer } = require('./server.cjs');

const port = Number(process.env.PORT || 8081);
const host = process.env.HOST || '0.0.0.0';
const dbPath = process.env.TELEMETRY_DB_PATH || path.join('/data', 'telemetry.sqlite');
const adminDir = process.env.TELEMETRY_ADMIN_DIR || path.resolve(__dirname, '../admin');
const devBypassAccess = process.env.TELEMETRY_DEV_BYPASS_ACCESS === '1';

const instance = createTelemetryServer({
  dbPath,
  adminDir,
  cfTeamDomain: process.env.CF_ACCESS_TEAM_DOMAIN || '',
  cfAudience: process.env.CF_ACCESS_AUD || '',
  cfAllowedEmails: process.env.CF_ACCESS_ALLOWED_EMAILS || '',
  devBypassAccess
});

instance.server.listen(port, host, () => {
  console.log(`Freaky IPTV telemetry server listening on http://${host}:${port}`);
  if (devBypassAccess) {
    console.warn('WARNING: TELEMETRY_DEV_BYPASS_ACCESS=1 is enabled. Never use this in production.');
  } else if (!process.env.CF_ACCESS_TEAM_DOMAIN || !process.env.CF_ACCESS_AUD) {
    console.warn('Cloudflare Access is not configured yet (set CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD). Admin endpoints are closed.');
  }
});

const shutdown = async () => {
  await instance.close();
  process.exit(0);
};
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
