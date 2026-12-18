const { Worker } = require('node:worker_threads');
const { resolveWorkerPath } = require('./dataStore.cjs');
const { buildXtreamChannels } = require('./xtreamClient.cjs');

/**
 * Returns buildChannels(source, categoriesText, streamsText) that runs in a
 * short-lived worker thread. If the worker cannot start (for example when its
 * script is not unpacked from ASAR) the same transform runs in-process.
 */
function createXtreamChannelBuilder({ workerPath = resolveWorkerPath(__dirname, 'xtreamWorker.cjs'), timeoutMs = 120_000 } = {}) {
  return function buildChannels(source, categoriesText, streamsText) {
    return new Promise((resolve, reject) => {
      let worker;
      let settled = false;
      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        void worker?.terminate();
        callback(value);
      };
      const fallback = () => {
        try { finish(resolve, buildXtreamChannels(source, categoriesText, streamsText)); }
        catch (error) { finish(reject, error); }
      };
      const timer = setTimeout(() => finish(reject, new Error('Timed out reading Xtream data.')), timeoutMs);
      try {
        worker = new Worker(workerPath);
      } catch {
        fallback();
        return;
      }
      worker.once('message', message => {
        if (message?.ok && Array.isArray(message.channels)) finish(resolve, message.channels);
        else finish(reject, new Error(typeof message?.error === 'string' ? message.error : 'Invalid Xtream response.'));
      });
      // A missing (still packed) worker script or a crashed thread: use the
      // in-process transform rather than failing the refresh.
      worker.once('error', fallback);
      worker.once('exit', () => finish(reject, new Error('Could not read Xtream data.')));
      worker.postMessage({ source, categoriesText, streamsText });
    });
  };
}

module.exports = { createXtreamChannelBuilder };
