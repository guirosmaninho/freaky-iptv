/**
 * Applies a validated backup to settings.json and SQLite as one unit.
 *
 * The safety snapshot is taken with SQLite closed, so it holds a consistent
 * database. History, reminders and the cache wipe are one SQLite transaction.
 * If any step fails, SQLite is closed again before the snapshot files are
 * restored, and the settings store drops its in-memory copies, so neither the
 * worker nor a later settings write can bring back the imported values.
 */
function createBackupImporter({ settingsStore, dataStore, createSnapshot, restoreSnapshot }) {
  async function rollback(snapshotDir) {
    await dataStore.withDatabaseClosed(() => settingsStore.withFileReplaced(() => restoreSnapshot(snapshotDir)));
    await dataStore.init();
  }

  /** Resolves with the saved public settings; rejects after rolling back. */
  async function apply({ settings, history, reminders }) {
    const snapshotDir = await dataStore.withDatabaseClosed(() => createSnapshot());
    try {
      const { settings: saved } = await settingsStore.replace(settings);
      await dataStore.importData({ history, reminders });
      return saved;
    } catch (error) {
      try {
        await rollback(snapshotDir);
      } catch {
        // The snapshot stays on disk for manual recovery.
        console.error('Could not restore the data from before the backup import.');
      }
      throw error;
    }
  }

  return { apply };
}

module.exports = { createBackupImporter };
