const fs = require('node:fs');
const path = require('node:path');

const SNAPSHOT_PATTERN = /^telemetry-(\d{4}-\d{2}-\d{2})\.sqlite$/;
const DEFAULT_KEEP = 14;
const CHECK_INTERVAL_MS = 60 * 60 * 1000;

function listSnapshots(dir) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (error) {
    if (error && error.code === 'ENOENT') return [];
    throw error;
  }
  return names
    .filter(name => SNAPSHOT_PATTERN.test(name))
    .sort();
}

/**
 * Keeps one aggregate-only copy of the telemetry database per UTC day and deletes all but
 * the newest `keep` copies.
 */
function createSnapshotScheduler({ store, dir, keep = DEFAULT_KEEP, now = () => new Date(), logger = console }) {
  if (!store || typeof store.createSnapshot !== 'function') {
    throw new TypeError('A telemetry store with createSnapshot() is required.');
  }
  if (typeof dir !== 'string' || !dir) {
    throw new TypeError('A snapshot directory is required.');
  }
  const keepCount = Number.isInteger(keep) && keep > 0 ? keep : DEFAULT_KEEP;
  let timer = null;

  function prune() {
    const snapshots = listSnapshots(dir);
    const excess = snapshots.slice(0, Math.max(0, snapshots.length - keepCount));
    for (const name of excess) {
      fs.rmSync(path.join(dir, name), { force: true });
    }
    return excess;
  }

  function runIfDue() {
    const dayUtc = now().toISOString().slice(0, 10);
    const fileName = `telemetry-${dayUtc}.sqlite`;
    const existing = listSnapshots(dir);
    let created = null;
    if (!existing.includes(fileName)) {
      created = store.createSnapshot(path.join(dir, fileName));
    }
    const removed = prune();
    return { created, removed };
  }

  function safeRun() {
    try {
      runIfDue();
    } catch (error) {
      logger.error(`Telemetry snapshot failed: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  }

  return {
    runIfDue,
    start() {
      if (timer) return;
      safeRun();
      timer = setInterval(safeRun, CHECK_INTERVAL_MS);
      if (typeof timer.unref === 'function') timer.unref();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    }
  };
}

module.exports = {
  createSnapshotScheduler,
  listSnapshots
};
