// Parses and normalizes large Xtream channel lists off the main thread.
const { parentPort } = require('node:worker_threads');
const { buildXtreamChannels } = require('./xtreamClient.cjs');

parentPort.once('message', ({ source, categoriesText, streamsText }) => {
  try {
    parentPort.postMessage({ ok: true, channels: buildXtreamChannels(source, categoriesText, streamsText) });
  } catch (error) {
    // Messages from buildXtreamChannels are generic and contain no response data.
    parentPort.postMessage({ ok: false, error: error instanceof Error ? error.message : 'Invalid Xtream response.' });
  }
});
