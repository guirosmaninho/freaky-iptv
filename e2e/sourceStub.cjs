// Runs in the Electron main process (loaded from app.evaluate via createRequire).
// Installs one fixture for both source download channels: the legacy
// `download-url-text` (text or throw) and `download-source-text`, which
// returns the bridge's SourceDownloadResult shape instead of throwing.

function failureCode(error) {
  const message = error instanceof Error ? error.message : String(error ?? '');
  if (/too large/i.test(message)) return 'too-large';
  if (/timed? ?out|ETIMEDOUT/i.test(message)) return 'timeout';
  if (/\b401\b/.test(message)) return 'unauthorized';
  if (/\b403\b/.test(message)) return 'forbidden';
  if (/\b(404|410)\b/.test(message)) return 'not-found';
  return 'network';
}

function installSourceStub(ipcMain, respond) {
  ipcMain.removeHandler('download-url-text');
  ipcMain.handle('download-url-text', (_event, url) => respond(url));
  ipcMain.removeHandler('download-source-text');
  ipcMain.handle('download-source-text', async (_event, url) => {
    try {
      return { ok: true, notModified: false, text: String(await respond(url)) };
    } catch (error) {
      return { ok: false, code: failureCode(error) };
    }
  });
}

module.exports = { installSourceStub };
