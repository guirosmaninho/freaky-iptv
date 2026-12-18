const { readTelemetryConfig } = require('./config.cjs');
const { createTelemetryServer } = require('./server.cjs');
const { createSnapshotScheduler } = require('./snapshots.cjs');

function describeError(error) {
  return error instanceof Error ? `${error.name}: ${error.message}` : 'non-error value';
}

let config;
try {
  config = readTelemetryConfig(process.env);
} catch (error) {
  console.error(`Refusing to start: ${describeError(error)}`);
  process.exit(1);
}

const instance = createTelemetryServer(config);
const snapshots = config.snapshotDir && config.dbPath !== ':memory:'
  ? createSnapshotScheduler({ store: instance.store, dir: config.snapshotDir, keep: config.snapshotKeep })
  : null;

instance.server.listen(config.port, config.host, () => {
  console.log(`Freaky IPTV telemetry server listening on http://${config.host}:${config.port}`);
  if (config.devBypassAccess) {
    console.warn('WARNING: TELEMETRY_DEV_BYPASS_ACCESS=1 is enabled. Never use this in production.');
  } else if (!config.cfTeamDomain || !config.cfAudience) {
    console.warn('Cloudflare Access is not configured yet (set CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD). Admin endpoints are closed.');
  }
  snapshots?.start();
});

let shuttingDown = false;
const shutdown = async (exitCode = 0) => {
  if (shuttingDown) return;
  shuttingDown = true;
  snapshots?.stop();
  const forceExit = setTimeout(() => process.exit(exitCode || 1), 5000);
  forceExit.unref();
  try {
    await instance.close();
  } catch (error) {
    console.error(`Shutdown failed: ${describeError(error)}`);
  }
  process.exit(exitCode);
};

process.on('SIGTERM', () => void shutdown(0));
process.on('SIGINT', () => void shutdown(0));
process.on('unhandledRejection', (reason) => {
  console.error(`Unhandled promise rejection: ${describeError(reason)}`);
});
process.on('uncaughtException', (error) => {
  // State may be inconsistent after an uncaught exception: log, close cleanly and let the
  // container restart policy bring the service back.
  console.error(`Uncaught exception: ${describeError(error)}`);
  void shutdown(1);
});
