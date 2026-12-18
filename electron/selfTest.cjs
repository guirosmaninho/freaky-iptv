const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SELF_TEST_FLAG = '--self-test';
const RENDERER_READY_SCRIPT = "typeof window.electron?.loadSettings === 'function' && Boolean(document.getElementById('root')?.childElementCount)";

function isSelfTestRun(argv = process.argv) {
  return argv.includes(SELF_TEST_FLAG);
}

/** A fresh private data directory; the caller cannot choose its location. */
function createSelfTestDataDirectory() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-iptv-self-test-'));
}

function formatSelfTestResult({ ok, version, error }) {
  return JSON.stringify(ok ? { selfTest: 'ok', version } : { selfTest: 'error', version, error: String(error || 'unknown').slice(0, 200) });
}

/** Polls the renderer until the bridge is installed and React has rendered. */
async function waitForRendererReady(webContents, { timeoutMs = 60_000, intervalMs = 250, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now } = {}) {
  const deadline = now() + timeoutMs;
  while (now() < deadline) {
    if (webContents.isDestroyed?.()) throw new Error('renderer-gone');
    try {
      if (await webContents.executeJavaScript(RENDERER_READY_SCRIPT, true)) return true;
    } catch {
      // The document may still be loading.
    }
    await sleep(intervalMs);
  }
  throw new Error('renderer-timeout');
}

module.exports = { RENDERER_READY_SCRIPT, SELF_TEST_FLAG, createSelfTestDataDirectory, formatSelfTestResult, isSelfTestRun, waitForRendererReady };
