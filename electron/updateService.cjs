const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');
const { spawn: spawnProcess } = require('node:child_process');
const { compareVersions, getInstalledReleaseNotesState, isTrustedGithubAssetUrl, isTrustedGithubRedirectUrl, PROJECT_OWNER, PROJECT_REPOSITORY, selectInstalledReleaseNotes, selectReleaseCandidate } = require('./updateCore.cjs');
const { createPortableReplacementPlan, isSafePortableExecutablePath } = require('./portableUpdate.cjs');
const { LIMITS, USER_AGENTS } = require('./hostConstants.cjs');

const MAX_UPDATE_DOWNLOAD_BYTES = 2 * 1024 * 1024 * 1024;
const PROJECT_URL = `https://github.com/${PROJECT_OWNER}/${PROJECT_REPOSITORY}`;
const GITHUB_RELEASES_URL = `${PROJECT_URL}/releases/latest`;
const GITHUB_RELEASE_API_URL = `https://api.github.com/repos/${PROJECT_OWNER}/${PROJECT_REPOSITORY}/releases`;
const GITHUB_LATEST_RELEASE_URL = `${GITHUB_RELEASE_API_URL}/latest`;

function hashFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.once('error', reject);
    stream.once('end', () => resolve(hash.digest('hex')));
  });
}

/** The release asset must publish a SHA-256 digest; downloads without one,
 *  or with a different one, are refused. */
function parseSha256Digest(value) {
  const match = /^sha256:([a-f0-9]{64})$/i.exec(typeof value === 'string' ? value : '');
  return match ? match[1].toLowerCase() : null;
}

/**
 * Manual updates. Windows installers use electron-updater, portable builds
 * replace their executable through a PowerShell helper, and macOS opens
 * GitHub Releases.
 */
function createUpdateService({
  app,
  autoUpdater,
  shell,
  telemetry,
  sendToRenderer,
  releaseNotesStateFile,
  settingsFile,
  bundledNotesFile,
  bundledVersion,
  writeJsonAtomic,
  isUpdateCapable,
  env = process.env,
  platform = process.platform,
  spawn = spawnProcess,
  logger = console
}) {
  const state = { status: 'idle', target: '', version: '', notes: '', asset: null, downloadedPath: '', progress: 0, message: '' };
  let installedReleaseNotesState = null;

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;

  function getTarget() {
    if (!isUpdateCapable()) return '';
    if (platform === 'win32') return env.PORTABLE_EXECUTABLE_FILE ? 'portable' : 'nsis';
    if (platform === 'darwin') return 'release-page';
    return '';
  }

  function getPublicState() {
    const { status, target, version, notes, progress, message } = state;
    return { status, target, version, notes, progress, message };
  }

  function publish(nextState) {
    Object.assign(state, nextState);
    const published = getPublicState();
    sendToRenderer('app-update-status', published);
    return published;
  }

  function failure(error) {
    logger.warn('Manual update failed:', error?.message || 'unknown error');
    return publish({ status: 'error', progress: 0, message: 'Unable to check for or download the update. Try again.' });
  }

  async function openReleasePage() {
    await shell.openExternal(GITHUB_RELEASES_URL);
    void telemetry.recordFeatureEvent('update-release-page');
    return true;
  }

  function recordInstalledReleaseNotesVersion(version) {
    try {
      writeJsonAtomic(releaseNotesStateFile, { version });
    } catch {
      logger.warn('Unable to save the release notes state.');
    }
  }

  function initializeInstalledReleaseNotes() {
    if (!getTarget()) return;
    let lastSeenVersion;
    try {
      lastSeenVersion = JSON.parse(fs.readFileSync(releaseNotesStateFile, 'utf8'))?.version;
    } catch (error) {
      if (error?.code !== 'ENOENT') logger.warn('Unable to read the release notes state.');
    }
    installedReleaseNotesState = getInstalledReleaseNotesState(app.getVersion(), lastSeenVersion, fs.existsSync(settingsFile));
    if (installedReleaseNotesState?.recordBaseline) recordInstalledReleaseNotesVersion(installedReleaseNotesState.version);
  }

  function installedReleaseApiUrl() {
    return installedReleaseNotesState ? `${GITHUB_RELEASE_API_URL}/tags/v${installedReleaseNotesState.version}` : null;
  }

  function getGithubJson(urlText) {
    if (!urlText || (urlText !== GITHUB_LATEST_RELEASE_URL && urlText !== installedReleaseApiUrl())) {
      return Promise.reject(new Error('Unexpected update metadata URL.'));
    }
    return new Promise((resolve, reject) => {
      const request = https.get(urlText, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': USER_AGENTS.github(app.getVersion()) },
        timeout: 15_000
      }, response => {
        if (response.statusCode !== 200) {
          response.resume();
          reject(new Error(`GitHub release lookup returned ${response.statusCode}.`));
          return;
        }
        let bytes = 0;
        let body = '';
        response.setEncoding('utf8');
        response.on('data', chunk => {
          bytes += Buffer.byteLength(chunk);
          if (bytes > 1024 * 1024) {
            response.destroy(new Error('GitHub release metadata is too large.'));
            return;
          }
          body += chunk;
        });
        response.on('error', reject);
        response.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch {
            reject(new Error('GitHub returned invalid release metadata.'));
          }
        });
      });
      request.once?.('timeout', () => request.destroy(new Error('GitHub release lookup timed out.')));
      request.once?.('error', reject);
    });
  }

  async function loadInstalledReleaseNotes() {
    if (!installedReleaseNotesState) return null;
    const { version } = installedReleaseNotesState;
    if (version === bundledVersion) {
      try {
        const notes = fs.readFileSync(bundledNotesFile, 'utf8').slice(0, 16 * 1024).trim();
        if (notes) return notes;
      } catch (error) {
        if (error?.code !== 'ENOENT') logger.warn('Unable to read the bundled release notes.');
      }
    }
    try {
      return selectInstalledReleaseNotes(await getGithubJson(installedReleaseApiUrl()), version);
    } catch {
      return null;
    }
  }

  function downloadPortableAsset(asset, destinationPath, onProgress) {
    const expectedDigest = parseSha256Digest(asset?.digest);
    if (!asset || !isTrustedGithubAssetUrl(asset.url) || !Number.isSafeInteger(asset.size) || asset.size <= 0 ||
        asset.size > MAX_UPDATE_DOWNLOAD_BYTES || !expectedDigest) {
      return Promise.reject(new Error('Invalid portable update asset.'));
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      let received = 0;
      const output = fs.createWriteStream(destinationPath, { flags: 'wx' });
      const fail = error => {
        if (settled) return;
        settled = true;
        // Close the write stream first: on Windows, rmSync on a file with an
        // open handle throws EBUSY and this runs inside an event handler.
        const removeTempFile = () => {
          try {
            fs.rmSync(destinationPath, { force: true });
          } catch {
            logger.warn('Failed to remove partial update download.');
          }
          reject(error);
        };
        if (output.closed) removeTempFile();
        else {
          output.destroy();
          output.once('close', removeTempFile);
        }
      };
      output.once('error', fail);

      const requestAsset = (urlText, redirectCount = 0) => {
        const trusted = redirectCount === 0 ? isTrustedGithubAssetUrl(urlText) : isTrustedGithubRedirectUrl(urlText);
        if (!trusted || redirectCount > LIMITS.redirects) {
          fail(new Error('Blocked an untrusted update download redirect.'));
          return;
        }
        const request = https.get(urlText, { headers: { 'User-Agent': USER_AGENTS.github(app.getVersion()) }, timeout: 30_000 }, response => {
          if ([301, 302, 303, 307, 308].includes(response.statusCode || 0)) {
            const location = response.headers.location;
            response.resume();
            if (!location) {
              fail(new Error('Update download redirect has no location.'));
              return;
            }
            try {
              requestAsset(new URL(location, urlText).toString(), redirectCount + 1);
            } catch {
              fail(new Error('Update download redirect is invalid.'));
            }
            return;
          }
          if (response.statusCode !== 200) {
            response.resume();
            fail(new Error(`Update download returned ${response.statusCode}.`));
            return;
          }
          const contentLength = Number(response.headers['content-length'] || 0);
          if (contentLength && contentLength !== asset.size) {
            response.resume();
            fail(new Error('Update download size does not match the release metadata.'));
            return;
          }
          response.on('data', chunk => {
            received += chunk.length;
            if (received > asset.size) {
              response.destroy(new Error('Update download exceeded the expected size.'));
              return;
            }
            onProgress(Math.round((received / asset.size) * 100));
          });
          response.once('error', fail);
          response.pipe(output);
        });
        request.once('timeout', () => request.destroy(new Error('Update download timed out.')));
        request.once('error', fail);
      };

      output.once('finish', () => {
        output.close(async () => {
          try {
            if (received !== asset.size) throw new Error('Update download is incomplete.');
            if ((await hashFileSha256(destinationPath)) !== expectedDigest) {
              throw new Error('Update download checksum does not match the release metadata.');
            }
            if (!settled) {
              settled = true;
              resolve(destinationPath);
            }
          } catch (error) {
            fail(error);
          }
        });
      });
      requestAsset(asset.url);
    });
  }

  async function check({ background = false } = {}) {
    const target = getTarget();
    if (!target) {
      return publish({ status: 'unsupported', target: '', progress: 0, message: 'Updates are only available in a packaged application.' });
    }
    if (['checking', 'downloading', 'downloaded', 'installing'].includes(state.status) || (background && state.version)) {
      return getPublicState();
    }
    publish({ status: 'checking', target, version: '', notes: '', asset: null, downloadedPath: '', progress: 0, message: '' });
    if (!background) void telemetry.recordFeatureEvent('update-check');
    try {
      if (target === 'release-page') {
        const release = await getGithubJson(GITHUB_LATEST_RELEASE_URL);
        if (!release || release.draft || release.prerelease || compareVersions(release.tag_name, app.getVersion()) <= 0) {
          return publish({ status: 'up-to-date', message: 'You already have the latest version.' });
        }
        const version = release.tag_name.replace(/^v/i, '');
        if (!background) await openReleasePage();
        return publish({
          status: 'available',
          version,
          notes: typeof release.body === 'string' ? release.body.slice(0, 16 * 1024) : '',
          message: background ? 'Update available.' : 'New version found. GitHub Releases were opened in your browser.'
        });
      }
      if (target === 'portable') {
        const candidate = selectReleaseCandidate(await getGithubJson(GITHUB_LATEST_RELEASE_URL), app.getVersion(), 'portable');
        if (!candidate) return publish({ status: 'up-to-date', message: 'You already have the latest version.' });
        return publish({ status: 'available', version: candidate.version, notes: candidate.notes, asset: candidate.asset, message: 'Update available.' });
      }
      const result = await autoUpdater.checkForUpdates();
      const version = result?.updateInfo?.version;
      if (!result?.isUpdateAvailable || !version || compareVersions(version, app.getVersion()) <= 0) {
        return publish({ status: 'up-to-date', message: 'You already have the latest version.' });
      }
      return publish({
        status: 'available',
        version,
        notes: typeof result.updateInfo.releaseNotes === 'string' ? result.updateInfo.releaseNotes.slice(0, 16 * 1024) : '',
        message: 'Update available.'
      });
    } catch (error) {
      return failure(error);
    }
  }

  async function download() {
    if (state.target === 'release-page') {
      await openReleasePage();
      return publish({ status: 'available', message: 'GitHub Releases were opened in your browser.' });
    }
    if (state.status !== 'available' || !state.target) {
      return publish({ status: 'error', message: 'Check for an update before starting the download.' });
    }
    publish({ status: 'downloading', progress: 0, message: 'Downloading the update…' });
    try {
      if (state.target === 'portable') {
        const executablePath = env.PORTABLE_EXECUTABLE_FILE || '';
        if (!isSafePortableExecutablePath(executablePath) || !state.asset) throw new Error('Portable executable path is unavailable.');
        const downloadedPath = path.join(path.dirname(executablePath), `.${path.basename(state.asset.name)}.download`);
        fs.rmSync(downloadedPath, { force: true });
        await downloadPortableAsset(state.asset, downloadedPath, progress => publish({ progress }));
        void telemetry.recordFeatureEvent('update-downloaded');
        return publish({ status: 'downloaded', downloadedPath, progress: 100, message: 'Update ready to install.' });
      }
      await autoUpdater.downloadUpdate();
      void telemetry.recordFeatureEvent('update-downloaded');
      return publish({ status: 'downloaded', progress: 100, message: 'Update ready to install.' });
    } catch (error) {
      return failure(error);
    }
  }

  function install() {
    if (state.target === 'release-page') {
      return publish({ status: 'unsupported', message: 'On macOS, download the new version from GitHub Releases.' });
    }
    if (state.status !== 'downloaded' || !state.target) {
      return publish({ status: 'error', message: 'The update is not ready to install yet.' });
    }
    if (state.target === 'nsis') {
      publish({ status: 'installing', message: 'Restarting to install the update…' });
      autoUpdater.quitAndInstall(false, true);
      return getPublicState();
    }
    try {
      const plan = createPortableReplacementPlan({
        executablePath: env.PORTABLE_EXECUTABLE_FILE || '',
        downloadedPath: state.downloadedPath,
        pid: process.pid,
        systemRoot: env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows'
      });
      fs.writeFileSync(plan.scriptPath, plan.scriptBytes, { mode: 0o600 });
      const helper = spawn(plan.command, plan.args, { detached: true, stdio: 'ignore', windowsHide: true });
      helper.unref();
      publish({ status: 'installing', message: 'Restarting to install the update…' });
      app.quit();
      return getPublicState();
    } catch (error) {
      return failure(error);
    }
  }

  autoUpdater.on('download-progress', progress => {
    if (state.target === 'nsis' && state.status === 'downloading') publish({ progress: Math.round(progress.percent) });
  });
  autoUpdater.on('error', error => {
    if (state.target === 'nsis' && ['checking', 'downloading'].includes(state.status)) failure(error);
  });

  return {
    check,
    download,
    install,
    getPublicState,
    getTarget,
    initializeInstalledReleaseNotes,
    loadInstalledReleaseNotes,
    getPendingInstalledRelease: () => (installedReleaseNotesState?.pending ? installedReleaseNotesState.version : null),
    acknowledgeInstalledRelease() {
      if (!installedReleaseNotesState?.pending) return;
      installedReleaseNotesState.pending = false;
      recordInstalledReleaseNotesVersion(installedReleaseNotesState.version);
    },
    async openInstalledReleasePage() {
      if (!installedReleaseNotesState) return false;
      await shell.openExternal(`${PROJECT_URL}/releases/tag/v${installedReleaseNotesState.version}`);
      return true;
    },
    // Exposed for behavioural tests.
    downloadPortableAsset
  };
}

module.exports = { GITHUB_LATEST_RELEASE_URL, GITHUB_RELEASES_URL, PROJECT_URL, createUpdateService, parseSha256Digest };
