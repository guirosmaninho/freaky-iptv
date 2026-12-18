const { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, Menu, net: electronNet, Notification, powerMonitor, powerSaveBlocker, protocol, safeStorage, screen, session, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { createSelfTestDataDirectory, formatSelfTestResult, isSelfTestRun, waitForRendererReady } = require('./electron/selfTest.cjs');

// A real packaged build never honours test hooks. E2E specs that spoof
// app.isPackaged still run through the default Electron binary (defaultApp).
const IS_PACKAGED_BUILD = app.isPackaged && process.defaultApp !== true;
if (IS_PACKAGED_BUILD && (app.commandLine.hasSwitch('remote-debugging-port') || app.commandLine.hasSwitch('remote-debugging-pipe') ||
    process.argv.some(argument => /^--remote-debugging-(?:port|pipe)\b/.test(argument)))) {
  app.exit(1);
  process.exit(1);
}
if (IS_PACKAGED_BUILD) {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('FREAKYIPTV_')) delete process.env[key];
  }
}
const IS_SELF_TEST = isSelfTestRun();
if (IS_SELF_TEST) {
  // A fresh private profile: the caller cannot choose where it lives.
  const selfTestDirectory = createSelfTestDataDirectory();
  process.env.FREAKYIPTV_DATA_DIR = path.join(selfTestDirectory, 'data');
  process.env.FREAKYIPTV_RECORDINGS_DIR = path.join(selfTestDirectory, 'recordings');
  process.env.FREAKYIPTV_E2E = '1';
  delete process.env.FREAKYIPTV_E2E_VISIBLE;
  process.once('exit', () => fs.rmSync(selfTestDirectory, { recursive: true, force: true }));
}

if (process.env.FREAKYIPTV_E2E === '1') {
  app.disableHardwareAcceleration();
}
const IS_HIDDEN_E2E = process.env.FREAKYIPTV_E2E === '1' && process.env.FREAKYIPTV_E2E_VISIBLE !== '1';
if (IS_HIDDEN_E2E && process.platform === 'darwin') {
  app.dock?.hide();
  app.setActivationPolicy?.('accessory');
}
app.commandLine.appendSwitch('enable-features', 'PlatformHEVCDecoderSupport');
// Disable Chromium autoplay restrictions to prevent playback stalling on boot/channel change
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// Keep hardware acceleration and DirectComposition video paths enabled for lower CPU usage.
app.commandLine.appendSwitch('disable-features', ['CalculateNativeWinOcclusion'].join(','));

const { autoUpdater } = require('electron-updater');
const { normalizeHistoryList } = require('./historyStorage.cjs');
const { testXtream, loadXtream, archiveUrl } = require('./electron/xtreamClient.cjs');
const { createXtreamChannelBuilder } = require('./electron/xtreamParser.cjs');
const { createSecretStorage } = require('./electron/secretStorage.cjs');
const { decryptBackup, encryptBackup, mergeImportedData, removeUnapprovedLocalValues, validateBackupPassword } = require('./electron/backupCore.cjs');
const { createBackupImporter } = require('./electron/backupImport.cjs');
const { isPlaylistId } = require('./electron/playlistProfiles.cjs');
const { clampCaptureBounds, createUniqueMediaPath, decodePngDataUrl, detectArtworkMimeType, assertWritableDirectory, sanitizeFilePart, validatePngBuffer } = require('./electron/mediaCore.cjs');
const { createFileSnapshot, migrateLegacyData, restoreFileSnapshot } = require('./electron/storageCore.cjs');
const { createDataStore } = require('./electron/dataStore.cjs');
const { createRecordingLibrary } = require('./electron/recordingLibrary.cjs');
const { createRecordingPlayback } = require('./electron/recordingPlayback.cjs');
const { openStreamingHttpRequest } = require('./electron/streamingHttpCore.cjs');
const { startNativeProxyInput } = require('./electron/nativeProxyInput.cjs');
const { getNativeRuntimeDirectory, resolvePlatformDirectories } = require('./electron/platformCore.cjs');
const { DEFAULT_TELEMETRY_BASE_URL, PRIVACY_POLICY_URL, sanitizeCrashText, createTelemetryController } = require('./electron/telemetryCore.cjs');
const { LIMITS, USER_AGENTS } = require('./electron/hostConstants.cjs');
const { assertAllowedNetworkTarget, createNetworkGuard, isLoopbackHostname } = require('./electron/networkGuard.cjs');
const { createSourceDownloader, decodeTextBody } = require('./electron/textDownload.cjs');
const { createLocalSourceRegistry } = require('./electron/localSources.cjs');
const { createParentalLock } = require('./electron/parentalLock.cjs');
const { createLegacyStorageMigration, readLegacyLocalStorage } = require('./electron/legacyStorageMigration.cjs');
const { createSettingsStore } = require('./electron/settingsStore.cjs');
const { createLocalMediaRegistry } = require('./electron/localMedia.cjs');
const { APP_ENTRY_URL, APP_ORIGIN, APP_SCHEME, SCHEME_PRIVILEGES, createAppProtocolHandler, isAppEntryUrl } = require('./electron/appProtocol.cjs');
const { createPlaybackRelayService } = require('./electron/playbackRelay.cjs');
const { createRendererCorsPolicy, replaceHeader } = require('./electron/rendererCors.cjs');
const { createMiniPlayerController } = require('./electron/miniPlayer.cjs');
const { createNativeInputStarter, createRecordingService } = require('./electron/recordingService.cjs');
const { createProxyService } = require('./electron/proxyService.cjs');
const { GITHUB_RELEASES_URL, PROJECT_URL, createUpdateService } = require('./electron/updateService.cjs');
const { MAX_DISCORD_ASSET_LENGTH, createDiscordPresence } = require('./electron/discordPresence.cjs');
const { createReminderScheduler } = require('./electron/reminderScheduler.cjs');
const { createHostI18n } = require('./electron/hostI18n.cjs');

// Native dialogs and notifications follow the app language setting.
const hostI18n = createHostI18n({
  systemLanguages: () => (typeof app.getPreferredSystemLanguages === 'function' ? app.getPreferredSystemLanguages() : []).concat(app.getLocale())
});

protocol.registerSchemesAsPrivileged([SCHEME_PRIVILEGES]);

// Keep all application-owned state under the platform's standard application
// data directory. Tests can isolate this with FREAKYIPTV_DATA_DIR.
const PLATFORM_DIRECTORIES = resolvePlatformDirectories({
  platform: process.platform,
  env: process.env,
  appDataPath: app.getPath('appData'),
  videosPath: app.getPath('videos')
});
const LEGACY_DATA_DIR = PLATFORM_DIRECTORIES.legacyDir;
const DATA_DIR = PLATFORM_DIRECTORIES.dataDir;
const CACHE_DIR = path.join(DATA_DIR, 'cache');
const RECORDING_THUMBNAIL_DIR = path.join(CACHE_DIR, 'recording-thumbnails');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const RELEASE_NOTES_STATE_FILE = path.join(DATA_DIR, 'release-notes.json');
const CACHE_FILE = path.join(CACHE_DIR, 'snapshot.json');
const HISTORY_FILE = path.join(DATA_DIR, 'watch_history.json');
const DATABASE_FILE = path.join(DATA_DIR, 'freaky-iptv.sqlite');
const DEFAULT_RECORDING_DIR = PLATFORM_DIRECTORIES.recordingDir;
const MAX_URL_LENGTH = LIMITS.urlLength;
const MAX_SETTINGS_PAYLOAD_BYTES = LIMITS.settingsPayloadBytes;
const MAX_CACHE_PAYLOAD_BYTES = LIMITS.cachePayloadBytes;
const MAX_HISTORY_PAYLOAD_BYTES = LIMITS.historyPayloadBytes;
const MAX_PNG_BYTES = 16 * 1024 * 1024;
const MAX_MEDIA_ARTWORK_BYTES = 2 * 1024 * 1024;
const MEDIA_ARTWORK_TIMEOUT_MS = 6000;
const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const MAINTENANCE_DELAY_MS = 2 * 60 * 1000;
const MAINTENANCE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const NEW_ISSUE_URL = `${PROJECT_URL}/issues/new`;
const ALLOWED_EXTERNAL_URLS = new Set([PROJECT_URL, NEW_ISSUE_URL, GITHUB_RELEASES_URL, PRIVACY_POLICY_URL]);
// The Vite dev server is used only by an unpackaged, non-test launch.
const USES_DEV_SERVER = !app.isPackaged && process.env.FREAKYIPTV_E2E !== '1';
const DEV_SERVER_URL = 'http://localhost:5173';
const RENDERER_ORIGIN = USES_DEV_SERVER ? DEV_SERVER_URL : APP_ORIGIN;
const rendererCors = createRendererCorsPolicy({ rendererOrigin: RENDERER_ORIGIN });

const migrationStatus = !IS_PACKAGED_BUILD && process.env.FREAKYIPTV_E2E === '1'
  ? { migrated: false, status: 'test-isolated', copied: [] }
  : LEGACY_DATA_DIR ? migrateLegacyData({ legacyDir: LEGACY_DATA_DIR, dataDir: DATA_DIR }) : { migrated: false, status: 'not-applicable', copied: [] };
fs.mkdirSync(CACHE_DIR, { recursive: true });
fs.mkdirSync(RECORDING_THUMBNAIL_DIR, { recursive: true });
fs.mkdirSync(BACKUP_DIR, { recursive: true });
app.setPath('userData', path.join(DATA_DIR, 'electron'));
const dataStore = createDataStore({
  dataDir: DATA_DIR,
  legacyHistoryFile: HISTORY_FILE,
  legacyCacheFile: CACHE_FILE
});
let dataRecoveryNotice = null;
let mainWindow = null;
let startupComplete = false;

function resolveTelemetryDistribution() {
  if (!app.isPackaged) return 'dev';
  if (process.platform === 'win32') return process.env.PORTABLE_EXECUTABLE_FILE ? 'portable' : 'nsis';
  if (process.platform === 'darwin') return 'dmg';
  return 'unknown';
}

function resolveTelemetryEndpointBase() {
  if (app.isPackaged) return DEFAULT_TELEMETRY_BASE_URL;
  const override = typeof process.env.FREAKYIPTV_TELEMETRY_ENDPOINT === 'string'
    ? process.env.FREAKYIPTV_TELEMETRY_ENDPOINT.trim()
    : '';
  return override;
}

const telemetryController = createTelemetryController({
  dataDir: DATA_DIR,
  appVersion: app.getVersion(),
  platform: process.platform,
  arch: process.arch,
  distribution: resolveTelemetryDistribution(),
  endpointBase: resolveTelemetryEndpointBase()
});

function applyTelemetrySettings(settings) {
  telemetryController.updateContext({
    locale: settings?.language || 'system',
    theme: settings?.appearance || 'system',
    hasEpg: Boolean(settings?.epgUrl && String(settings.epgUrl).trim()),
    playlistCount: Array.isArray(settings?.playlists)
      ? settings.playlists.length
      : (settings?.playlistUrl ? 1 : 0),
    favoritesCount: Array.isArray(settings?.favoriteChannelIds) ? settings.favoriteChannelIds.length : 0,
    discordRpcEnabled: settings?.discordRpcEnabled !== false,
    liveTimeshiftEnabled: settings?.liveTimeshiftEnabled !== false,
    autoplayLastChannel: settings?.autoplayLastChannel !== false,
    autoRefreshHours: settings?.autoRefreshHours ?? 4,
    historyRetentionDays: settings?.historyRetentionDays ?? 365
  });
  telemetryController.setPreferences({
    telemetryEnabled: settings?.telemetryEnabled === true,
    crashReportsEnabled: settings?.crashReportsEnabled === true
  });
}

function writeSelfTestResult(result) {
  process.stdout.write(`${formatSelfTestResult({ ...result, version: app.getVersion() })}\n`);
}

process.on('uncaughtException', (error) => {
  console.error('Uncaught exception in main process.');
  void telemetryController.recordCrash({
    kind: 'main-uncaught',
    name: error?.name || 'Error',
    message: error?.message || String(error),
    stack: error?.stack || ''
  }, { immediate: false });
  // A failure before the window is ready leaves no usable app: say so and quit
  // instead of running on in an undefined state.
  if (!startupComplete) {
    if (IS_SELF_TEST) writeSelfTestResult({ ok: false, error: 'startup-exception' });
    else if (app.isReady()) dialog.showErrorBox(hostI18n.t('Freaky IPTV could not start'), hostI18n.t('An unexpected error stopped Freaky IPTV from starting. Restart the app to try again.'));
    app.exit(1);
  }
});

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled rejection in main process.');
  const error = reason instanceof Error ? reason : new Error(String(reason || 'Unhandled rejection'));
  void telemetryController.recordCrash({
    kind: 'main-rejection',
    name: error.name || 'UnhandledRejection',
    message: error.message,
    stack: error.stack || ''
  }, { immediate: true });
});

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

const discordPresence = createDiscordPresence({ verbose: !app.isPackaged });

// Read-only compatibility with the key derivation used by early Windows builds.
let legacyEncryptionKey;
function decryptLegacyAes(value) {
  if (!legacyEncryptionKey) {
    const query = spawnSync('reg.exe', ['query', 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], {
      encoding: 'utf8', windowsHide: true, timeout: 5000
    });
    const machineGuid = query.status === 0
      ? (query.stdout.match(/MachineGuid\s+REG_SZ\s+(\S+)/)?.[1] ?? '')
      : (process.env.COMPUTERNAME || 'NebulaDefaultMachineGuid');
    const username = process.env.USERNAME || 'NebulaUser';
    const salt = crypto.scryptSync(username, 'NebulaSalt', 16);
    legacyEncryptionKey = crypto.pbkdf2Sync(machineGuid + '_' + username, salt, 10000, 32, 'sha256');
  }
  const [, iv, ciphertext] = value.split(':');
  const decipher = crypto.createDecipheriv('aes-256-cbc', legacyEncryptionKey, Buffer.from(iv, 'hex'));
  return decipher.update(ciphertext, 'base64', 'utf8') + decipher.final('utf8');
}

function getUnpackedResourcePath(relativePath) {
  const basePath = app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked')
    : __dirname;
  return path.join(basePath, relativePath);
}

function getNativeRuntimePath(...relativeParts) {
  if (app.isPackaged) {
    return getUnpackedResourcePath(path.join('native-runtime-package', ...relativeParts));
  }
  return path.join(__dirname, 'native-runtime', getNativeRuntimeDirectory(process.platform, process.arch), ...relativeParts);
}

const secretStorage = createSecretStorage({
  safeStorage,
  platform: process.platform,
  decryptLegacyAes,
  unprotectDpapi(value) {
    const helperPath = getNativeRuntimePath('dpapi', 'dpapi-helper.exe');
    const result = spawnSync(helperPath, ['unprotect'], {
      input: value, encoding: 'utf8', windowsHide: true, timeout: 10_000
    });
    if (result.status !== 0 || !result.stdout) throw new Error('Legacy credential unavailable.');
    return result.stdout;
  },
  onShouldReEncrypt: () => settingsStore.markReEncrypt()
});

const localSources = createLocalSourceRegistry({
  getApprovedPaths: () => settingsStore.internal().approvedLocalSources,
  setApprovedPaths: approvedLocalSources => settingsStore.updateInternal({ approvedLocalSources })
});

const settingsStore = createSettingsStore({
  settingsFile: SETTINGS_FILE,
  secretStorage,
  defaultRecordingDirectory: DEFAULT_RECORDING_DIR,
  isApprovedLocalUrl: url => localSources.isApprovedUrl(url)
});

const parentalLock = createParentalLock({
  readStoredPin: () => settingsStore.internal().parentalPin,
  writeStoredPin: parentalPin => settingsStore.updateInternal({ parentalPin }),
  readLockout: () => settingsStore.internal().parentalLockout,
  writeLockout: parentalLockout => settingsStore.updateInternal({ parentalLockout })
});

// Renderer preferences saved at the file:// origin by versions up to 1.3.x.
// The dev server keeps its own origin.
const legacyStorageMigration = createLegacyStorageMigration({
  readState: () => settingsStore.internal().legacyStorageMigration,
  writeState: legacyStorageMigration => settingsStore.updateInternal({ legacyStorageMigration }),
  canRecordState: () => settingsStore.exists(),
  readLegacyEntries: () => readLegacyLocalStorage({ userDataDirectory: app.getPath('userData') })
});
let legacyStorageReady = Promise.resolve();

// Background services read the recording folder synchronously.
let currentRecordingDirectory = DEFAULT_RECORDING_DIR;

function applySettingsSideEffects(settings) {
  hostI18n.setLanguage(settings.language);
  currentRecordingDirectory = settings.recordingDirectory || DEFAULT_RECORDING_DIR;
  recordingLibrary.onDirectoryChanged(currentRecordingDirectory);
  void discordPresence.applySettings(settings);
  applyTelemetrySettings(settings);
}

function writeJsonAtomic(filePath, data) {
  const tempPath = filePath + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.renameSync(tempPath, filePath);
  } finally {
    fs.rmSync(tempPath, { force: true });
  }
}

function assertPlainObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object.`);
  }
}

function assertPayloadSize(value, maxBytes, label) {
  const serialized = JSON.stringify(value);
  if (typeof serialized !== 'string') throw new TypeError(`${label} is not serializable.`);
  if (Buffer.byteLength(serialized, 'utf8') > maxBytes) throw new RangeError(`${label} is too large.`);
}

function assertBoundedString(value, label, maxLength, optional = false) {
  if (optional && (value === undefined || value === null || value === '')) return;
  if (typeof value !== 'string' || value.length > maxLength) {
    throw new TypeError(`${label} must be a string no longer than ${maxLength} characters.`);
  }
}

function assertHttpUrlText(value, label) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new TypeError(`${label} must be a valid URL.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new TypeError(`${label} must use HTTP or HTTPS.`);
  return parsed;
}

function getFileStorageInfo(filePath) {
  try {
    const stats = fs.statSync(filePath);
    return { bytes: stats.size, updatedAtUtc: stats.mtime.toISOString() };
  } catch (err) {
    if (err && err.code === 'ENOENT') return { bytes: 0, updatedAtUtc: '' };
    throw err;
  }
}

// --- Renderer trust -------------------------------------------------------

function isTrustedRendererUrl(urlText) {
  try {
    if (USES_DEV_SERVER) {
      const parsed = new URL(urlText);
      return parsed.protocol === 'http:' &&
        (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') &&
        parsed.port === '5173';
    }
    return isAppEntryUrl(urlText);
  } catch {
    return false;
  }
}

function isMainWindowWebContents(webContentsId) {
  return Boolean(mainWindow && !mainWindow.isDestroyed() && webContentsId === mainWindow.webContents.id);
}

function assertTrustedIpcSender(event) {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
    throw new Error('Rejected IPC from an untrusted webContents.');
  }
  if (!event.senderFrame || event.senderFrame !== mainWindow.webContents.mainFrame) {
    throw new Error('Rejected IPC from a non-main frame.');
  }
  if (!isTrustedRendererUrl(event.senderFrame.url)) {
    throw new Error('Rejected IPC from an untrusted renderer URL.');
  }
}

function registerTrustedHandle(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    assertTrustedIpcSender(event);
    return handler(event, ...args);
  });
}

// For ipcRenderer.sendSync: an untrusted or failing call receives `fallback`.
function registerTrustedSync(channel, handler, fallback = null) {
  ipcMain.on(channel, (event, ...args) => {
    try {
      assertTrustedIpcSender(event);
      event.returnValue = handler(event, ...args);
    } catch {
      event.returnValue = fallback;
    }
  });
}

function registerTrustedOn(channel, handler) {
  ipcMain.on(channel, (event, ...args) => {
    assertTrustedIpcSender(event);
    handler(event, ...args);
  });
}

// --- Network policy -------------------------------------------------------

const networkGuard = createNetworkGuard();
const resolveNetworkTarget = (hostname, allowPrivateNetwork = false) => networkGuard.resolveNetworkTarget(hostname, allowPrivateNetwork);
const localMedia = createLocalMediaRegistry({ getAllowedOrigin: () => RENDERER_ORIGIN });

// Local E2E fixtures serve streams from 127.0.0.1. Never in a packaged build.
function isPlaybackFixture(parsed) {
  if (IS_PACKAGED_BUILD || process.env.FREAKYIPTV_E2E !== '1') return false;
  if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1') return false;
  const origin = process.env.FREAKYIPTV_E2E_STREAM_ORIGIN;
  return !origin || parsed.origin === origin;
}

function resolvePlaybackTarget(hostname, _allowPrivate, parsed) {
  return resolveNetworkTarget(hostname, Boolean(parsed) && isPlaybackFixture(parsed));
}

async function shouldBlockRendererNetworkRequest(details) {
  if (!isMainWindowWebContents(details.webContentsId)) return false;
  if (isTrustedRendererUrl(details.url) || localMedia.isTrusted(details.url)) return false;
  let parsed;
  try {
    parsed = new URL(details.url);
  } catch {
    return true;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (!IS_PACKAGED_BUILD && process.env.FREAKYIPTV_E2E === '1' && isLoopbackHostname(parsed.hostname)) return false;
  try {
    await resolveNetworkTarget(parsed.hostname, false);
    return false;
  } catch {
    console.warn('Blocked renderer network request.');
    return true;
  }
}

const sourceDownloader = createSourceDownloader({
  resolveTarget: resolvePlaybackTarget,
  readApprovedLocalFile: url => localSources.readApproved(url)
});
const buildXtreamChannels = createXtreamChannelBuilder();

// --- Settings -------------------------------------------------------------

registerTrustedHandle('load-settings', () => settingsStore.load());

registerTrustedHandle('save-settings', async (event, settings, preservePlaylists) => {
  try {
    assertPayloadSize(settings, MAX_SETTINGS_PAYLOAD_BYTES, 'Settings');
    const { settings: next, previous } = await settingsStore.save(settings, { preservePlaylists: preservePlaylists === true });
    const keptIds = new Set(next.playlists?.map(playlist => playlist.id) ?? ['legacy']);
    const removedIds = (previous.playlists || []).filter(playlist => !keptIds.has(playlist.id)).map(playlist => playlist.id);
    if (removedIds.length) void dataStore.removePlaylistCaches(removedIds).catch(() => {});
    applySettingsSideEffects(next);
    return true;
  } catch {
    console.error('Failed to save settings.');
    return false;
  }
});

// Small, serialized preference updates avoid a delayed volume write replacing
// unrelated settings that were saved in the meantime.
registerTrustedHandle('patch-settings', async (event, patch) => {
  try {
    const { settings } = await settingsStore.patch(patch);
    applySettingsSideEffects(settings);
    return { ok: true, settings, revision: settings.settingsRevision };
  } catch {
    return { ok: false, error: 'Failed to patch settings.' };
  }
});

registerTrustedHandle('set-parental-pin', async (event, request) => {
  assertPlainObject(request, 'Parental PIN request');
  return parentalLock.setPin(request);
});

// Synchronous, so the preload can write the values before page scripts run.
registerTrustedSync('legacy-storage-entries', () => legacyStorageMigration.takeEntries());

registerTrustedOn('legacy-storage-migrated', () => {
  void legacyStorageMigration.complete().catch(() => console.warn('Could not record the preference migration.'));
});

registerTrustedHandle('verify-parental-pin', (event, pin) => {
  if (typeof pin !== 'string' || pin.length > 16) return { ok: false };
  return parentalLock.verifyPin(pin);
});

registerTrustedHandle('select-local-source', async (event, kind) => {
  if (kind !== 'playlist' && kind !== 'guide') return { ok: false, error: 'Unsupported source kind.' };
  const result = await dialog.showOpenDialog(mainWindow, {
    title: hostI18n.t(kind === 'playlist' ? 'Choose playlist file' : 'Choose guide file'),
    properties: ['openFile'],
    filters: kind === 'playlist'
      ? [{ name: hostI18n.t('Playlist'), extensions: ['m3u', 'm3u8', 'txt'] }]
      : [{ name: hostI18n.t('XMLTV guide'), extensions: ['xml', 'xmltv', 'gz'] }]
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false, canceled: true };
  return localSources.approve(result.filePaths[0], kind);
});

registerTrustedHandle('approve-local-source', (event, filePath, kind) => {
  if (typeof filePath !== 'string' || !filePath) return { ok: false, error: 'Choose a local file.' };
  return localSources.approve(filePath, kind);
});

// --- Caches and history ---------------------------------------------------

async function resolveCacheSource(id) {
  const { activePlaylistId, playlists } = await settingsStore.load();
  return playlists.find(source => source.id === (id ?? activePlaylistId));
}

registerTrustedHandle('load-cache', async (event, playlistId) => {
  try {
    const source = await resolveCacheSource(playlistId);
    return source ? await dataStore.getCache(source.id, secretStorage.decrypt) : null;
  } catch {
    console.error('Failed to load cache.');
    return null;
  }
});

registerTrustedHandle('save-cache', async (event, snapshot, playlistId) => {
  try {
    const source = await resolveCacheSource(playlistId);
    if (!source) return false;
    assertPlainObject(snapshot, 'Cache snapshot');
    // The worker serializes the snapshot and enforces the size cap.
    await dataStore.setCache(snapshot, source.id, secretStorage.encrypt, { rejectStreamIds: source.type !== 'xtream', maxBytes: MAX_CACHE_PAYLOAD_BYTES });
    return true;
  } catch {
    console.error('Failed to save cache.');
    return false;
  }
});

// Resolves null only when no cache exists. An unreadable cache rejects, so the
// renderer can tell the user instead of silently starting without channels.
registerTrustedHandle('load-cache-bytes', async (event, playlistId) => {
  try {
    const source = await resolveCacheSource(playlistId || undefined);
    return source ? await dataStore.getCacheBytes(source.id, secretStorage.decrypt) : null;
  } catch {
    console.error('Failed to load cache.');
    throw new Error('The saved channel list could not be read.');
  }
});

registerTrustedHandle('save-cache-bytes', async (event, bytes, playlistId) => {
  try {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > MAX_CACHE_PAYLOAD_BYTES) return false;
    const source = await resolveCacheSource(playlistId || undefined);
    if (!source) return false;
    await dataStore.setCacheBytes(bytes, source.id, secretStorage.encrypt, { rejectStreamIds: source.type !== 'xtream' });
    return true;
  } catch {
    console.error('Failed to save cache.');
    return false;
  }
});

registerTrustedHandle('load-history', async () => {
  try {
    const list = await dataStore.loadHistory();
    const { cleaned, dirty } = normalizeHistoryList(list);
    if (dirty) await dataStore.saveHistory(cleaned);
    return cleaned;
  } catch {
    console.error('Failed to load watch history.');
    return [];
  }
});

registerTrustedHandle('save-history', async (event, sessions) => {
  try {
    if (!Array.isArray(sessions)) throw new TypeError('History sessions must be an array.');
    assertPayloadSize(sessions, MAX_HISTORY_PAYLOAD_BYTES, 'History sessions');
    await dataStore.saveHistory(normalizeHistoryList(sessions).cleaned);
    return true;
  } catch {
    console.error('Failed to save watch history.');
    return false;
  }
});

registerTrustedHandle('append-history', async (event, session) => {
  try {
    assertPlainObject(session, 'History session');
    assertPayloadSize(session, MAX_HISTORY_PAYLOAD_BYTES, 'History session');
    const normalized = normalizeHistoryList([session]).cleaned;
    if (normalized.length !== 1) throw new TypeError('History session is invalid.');
    await dataStore.appendHistory(normalized[0]);
    return true;
  } catch {
    console.error('Failed to append watch history.');
    return false;
  }
});

registerTrustedHandle('prune-history', async (event, beforeUtcIso) => {
  try {
    assertBoundedString(beforeUtcIso, 'History cutoff', 64);
    const cutoff = new Date(beforeUtcIso);
    if (!Number.isFinite(cutoff.getTime())) throw new TypeError('Invalid history cutoff.');
    await dataStore.pruneHistory(cutoff.toISOString());
    return true;
  } catch {
    console.error('Failed to prune watch history.');
    return false;
  }
});

registerTrustedHandle('get-storage-info', async () => {
  const settingsInfo = getFileStorageInfo(SETTINGS_FILE);
  const cacheInfo = await dataStore.cacheInfo().catch(() => getFileStorageInfo(CACHE_FILE));
  const historyInfo = await dataStore.historyInfo().catch(() => ({ bytes: 0, updatedAtUtc: '' }));
  const databaseInfo = getFileStorageInfo(DATABASE_FILE);
  return {
    dataDir: DATA_DIR,
    settingsFile: SETTINGS_FILE,
    cacheFile: DATABASE_FILE,
    historyFile: DATABASE_FILE,
    settingsBytes: settingsInfo.bytes,
    cacheBytes: cacheInfo.bytes,
    historyBytes: historyInfo.bytes,
    cacheUpdatedAtUtc: cacheInfo.updatedAtUtc,
    historyUpdatedAtUtc: historyInfo.updatedAtUtc,
    databaseBytes: databaseInfo.bytes,
    recoveryNotice: dataRecoveryNotice,
    migrationStatus
  };
});

async function getStorageHealth() {
  try {
    const health = await dataStore.storageHealth();
    return { healthy: health.healthy === true, databaseBytes: Number(health.databaseBytes) || 0, recoveryNotice: health.recoveryNotice?.message || dataRecoveryNotice?.message || null };
  } catch {
    return { healthy: false, databaseBytes: getFileStorageInfo(DATABASE_FILE).bytes, recoveryNotice: dataRecoveryNotice?.message || null };
  }
}

registerTrustedHandle('get-storage-health', () => getStorageHealth());

registerTrustedHandle('clear-cache', async () => {
  try {
    await dataStore.clearCache();
    return true;
  } catch {
    console.error('Failed to clear cache.');
    return false;
  }
});

registerTrustedHandle('clear-history', async () => {
  try {
    await dataStore.clearHistory();
    return true;
  } catch {
    console.error('Failed to clear watch history.');
    return false;
  }
});

// --- Reminders ------------------------------------------------------------

const reminderScheduler = createReminderScheduler(dataStore, dispatchReminder);

function validateReminder(reminder) {
  assertPlainObject(reminder, 'Reminder');
  assertBoundedString(reminder.id, 'Reminder id', 1090);
  assertBoundedString(reminder.channelId, 'Reminder channel id', 1024);
  assertBoundedString(reminder.programmeStartUtc, 'Reminder programme start', 64);
  assertBoundedString(reminder.programmeTitle, 'Reminder programme title', 512, true);
  if (reminder.notifiedAtUtc !== undefined) {
    assertBoundedString(reminder.notifiedAtUtc, 'Reminder notification time', 64);
    if (!Number.isFinite(Date.parse(reminder.notifiedAtUtc))) throw new TypeError('Invalid reminder notification time.');
  }
  if (![0, 5, 10, 15, 30].includes(reminder.leadMinutes)) throw new TypeError('Invalid reminder lead time.');
  if (!Number.isFinite(new Date(reminder.programmeStartUtc).getTime())) throw new TypeError('Invalid reminder programme start.');
}

function dispatchReminder(reminder) {
  const start = hostI18n.formatTime(new Date(reminder.programmeStartUtc));
  const title = hostI18n.t('Freaky IPTV · {time}', { time: start });
  const body = reminder.programmeTitle || start;
  // Also notify inside the app. A successful show() can still be suppressed by OS policy.
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('reminder-notification', { ...reminder, title, body });
  }
  if (process.env?.FREAKYIPTV_E2E === '1' && process.env?.FREAKYIPTV_E2E_VISIBLE !== '1') {
    return;
  }
  let fallbackShown = false;
  const showFallback = () => {
    if (fallbackShown) return;
    fallbackShown = true;
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (process.platform === 'darwin') app.dock?.bounce('informational');
      else mainWindow.flashFrame(true);
    }
  };
  try {
    if (Notification.isSupported()) {
      const notification = new Notification({ title, body });
      notification.once('failed', showFallback);
      notification.on('click', () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.show();
          mainWindow.focus();
          mainWindow.webContents.send('reminder-notification', { ...reminder, title, body, openChannel: true });
        }
      });
      notification.show();
      return;
    }
  } catch {
    // Native notifications are unavailable: use the window fallback.
  }
  showFallback();
}

registerTrustedHandle('load-reminders', () => reminderScheduler.load());

registerTrustedHandle('save-reminders', async (event, reminders) => {
  if (!Array.isArray(reminders) || reminders.length > 10000) throw new TypeError('Invalid reminders collection.');
  for (const reminder of reminders) validateReminder(reminder);
  return reminderScheduler.save(reminders);
});

// --- Backups --------------------------------------------------------------

function createSafetySnapshot() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return createFileSnapshot([SETTINGS_FILE, HISTORY_FILE, DATABASE_FILE], path.join(BACKUP_DIR, `pre-import-${stamp}`));
}

async function pruneSafetySnapshots() {
  const entries = await fs.promises.readdir(BACKUP_DIR, { withFileTypes: true });
  const snapshots = await Promise.all(entries
    .filter(entry => entry.isDirectory() && entry.name.startsWith('pre-import-'))
    .map(async entry => ({ entry, stats: await fs.promises.stat(path.join(BACKUP_DIR, entry.name)) })));
  snapshots.sort((left, right) => right.stats.mtimeMs - left.stats.mtimeMs);
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  await Promise.all(snapshots.slice(3)
    .filter(snapshot => snapshot.stats.mtimeMs < cutoff)
    .map(snapshot => fs.promises.rm(path.join(BACKUP_DIR, snapshot.entry.name), { recursive: true, force: true })));
}

registerTrustedHandle('select-recording-directory', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: hostI18n.t('Choose recordings folder'),
    defaultPath: currentRecordingDirectory,
    properties: ['openDirectory', 'createDirectory']
  });
  if (result.canceled || !result.filePaths[0]) return null;
  const directory = assertWritableDirectory(result.filePaths[0]);
  // Only a folder picked here (or the default) can become the recording folder.
  return settingsStore.approveRecordingDirectory(directory);
});

registerTrustedHandle('open-recording-directory', async () => {
  const directory = assertWritableDirectory(currentRecordingDirectory);
  const error = await shell.openPath(directory);
  return error ? { ok: false, error } : { ok: true, path: directory };
});

registerTrustedHandle('open-external-url', async (event, url) => {
  if (typeof url === 'string' && ALLOWED_EXTERNAL_URLS.has(url)) {
    await shell.openExternal(url);
    return true;
  }
  return false;
});

registerTrustedHandle('export-backup', async (event, password) => {
  if (!validateBackupPassword(password)) return { ok: false, error: 'Password must contain at least 10 characters.' };
  const result = await dialog.showSaveDialog(mainWindow, {
    title: hostI18n.t('Export backup'),
    defaultPath: path.join(app.getPath('documents'), `FreakyIPTV_${new Date().toISOString().slice(0, 10)}.freakyiptv-backup`),
    filters: [{ name: hostI18n.t('Freaky IPTV backup'), extensions: ['freakyiptv-backup'] }]
  });
  if (result.canceled || !result.filePath) return { ok: false, canceled: true };
  try {
    const exportedSettings = { ...(await settingsStore.load()) };
    for (const key of ['telemetryConsent', 'telemetryEnabled', 'crashReportsEnabled', 'parentalLockEnabled', 'parentalLockDamaged', 'settingsRevision']) delete exportedSettings[key];
    const payload = {
      schemaVersion: 2,
      appVersion: app.getVersion(),
      createdAtUtc: new Date().toISOString(),
      settings: exportedSettings,
      history: await dataStore.loadHistory(),
      reminders: await dataStore.loadReminders()
    };
    writeJsonAtomic(result.filePath, await encryptBackup(payload, password));
    void telemetryController.recordFeatureEvent('backup-export');
    return { ok: true, path: result.filePath };
  } catch {
    return { ok: false, error: 'Backup export failed.' };
  }
});

const backupImporter = createBackupImporter({
  settingsStore,
  dataStore,
  createSnapshot: createSafetySnapshot,
  restoreSnapshot: restoreFileSnapshot
});

registerTrustedHandle('import-backup', async (event, password) => {
  if (!validateBackupPassword(password)) return { ok: false, error: 'Password must contain at least 10 characters.' };
  const result = await dialog.showOpenDialog(mainWindow, {
    title: hostI18n.t('Import backup'),
    filters: [{ name: hostI18n.t('Freaky IPTV backup'), extensions: ['freakyiptv-backup'] }],
    properties: ['openFile']
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false, canceled: true };

  let attempted = false;
  try {
    const stat = fs.statSync(result.filePaths[0]);
    if (stat.size > 64 * 1024 * 1024) throw new Error('Backup is too large.');
    const envelope = JSON.parse(fs.readFileSync(result.filePaths[0], 'utf8'));
    const imported = await decryptBackup(envelope, password);
    if (![1, 2].includes(imported.schemaVersion) || !imported.settings || !Array.isArray(imported.history)) throw new Error('Backup could not be opened.');
    const currentSettings = await settingsStore.loadForRecovery();
    const current = { settings: currentSettings, history: await dataStore.loadHistory() };
    const merged = mergeImportedData(current, imported);
    // Older backups do not contain newer settings: keep this device's values.
    merged.settings = { ...currentSettings, ...merged.settings };
    delete merged.settings.preferredStreamMode;
    merged.settings.recordingMode = 'source-mkv';
    // Privacy consent stays local to each device rather than migrating across backups.
    merged.settings.telemetryConsent = currentSettings.telemetryConsent;
    merged.settings.telemetryEnabled = currentSettings.telemetryEnabled;
    merged.settings.crashReportsEnabled = currentSettings.crashReportsEnabled;
    const warnings = removeUnapprovedLocalValues(merged.settings, {
      isApprovedLocalUrl: url => localSources.isApprovedUrl(url),
      isApprovedRecordingDirectory: directory => settingsStore.isApprovedRecordingDirectory(directory),
      defaultRecordingDirectory: DEFAULT_RECORDING_DIR
    });
    assertPayloadSize(merged.settings, MAX_SETTINGS_PAYLOAD_BYTES, 'Imported settings');
    settingsStore.validate(merged.settings, { previous: currentSettings });
    assertPayloadSize(merged.history, MAX_HISTORY_PAYLOAD_BYTES, 'Imported history');
    if (Array.isArray(merged.reminders)) for (const reminder of merged.reminders) validateReminder(reminder);
    attempted = true;
    const saved = await backupImporter.apply({
      settings: merged.settings,
      history: normalizeHistoryList(merged.history).cleaned,
      reminders: Array.isArray(merged.reminders) ? merged.reminders : []
    });
    await reminderScheduler.load().catch(() => {});
    applySettingsSideEffects(saved);
    void telemetryController.recordFeatureEvent('backup-import');
    return { ok: true, settings: saved, historyCount: merged.history.length, requiresSync: true, warnings };
  } catch {
    if (attempted) {
      // The import was rolled back: reload what is on disk again.
      await reminderScheduler.load().catch(() => {});
      applySettingsSideEffects(await settingsStore.loadForRecovery());
    }
    return { ok: false, error: 'Backup could not be opened. Check the password and file.' };
  }
});

// --- Screenshots and clipboard --------------------------------------------

// Electron 44+ exposes the W3C-style asynchronous clipboard in the main process.
function writePngToClipboard(png) {
  return clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
}

registerTrustedHandle('capture-playback-frame', async (event, request) => {
  assertPlainObject(request, 'Capture request');
  assertBoundedString(request.channelName, 'Channel name', 256);
  let png;
  if (request.pngDataUrl !== undefined) {
    png = decodePngDataUrl(request.pngDataUrl, MAX_PNG_BYTES);
  } else {
    assertPlainObject(request.bounds, 'Capture bounds');
    const bounds = clampCaptureBounds(request.bounds, mainWindow.getContentBounds());
    const captured = await mainWindow.webContents.capturePage(bounds);
    png = captured.toPNG();
  }
  if (png.length === 0) return { ok: false, error: 'The video frame could not be captured.' };
  let outputPath;
  let diskError = null;
  let clipboardError = null;
  try {
    const directory = assertWritableDirectory(currentRecordingDirectory);
    outputPath = createUniqueMediaPath(directory, request.channelName, '.png');
    fs.writeFileSync(outputPath, png, { flag: 'wx' });
  } catch (error) {
    diskError = error;
  }
  try {
    await writePngToClipboard(png);
  } catch (error) {
    clipboardError = error;
  }
  if (!outputPath && clipboardError) return { ok: false, error: 'The screenshot could not be saved or copied.' };
  void telemetryController.recordFeatureEvent('screenshot');
  return {
    ok: true,
    path: outputPath,
    copiedToClipboard: !clipboardError,
    error: diskError
      ? 'The image was copied to the clipboard, but the file could not be saved.'
      : (clipboardError ? 'The file was saved, but the image could not be copied to the clipboard.' : undefined)
  };
});

registerTrustedHandle('copy-statistics-card', async (event, request) => {
  assertPlainObject(request, 'Statistics card request');
  const png = validatePngBuffer(request.pngBytes, MAX_PNG_BYTES);
  await writePngToClipboard(png);
  void telemetryController.recordFeatureEvent('stats-card-exported');
  return { ok: true, copiedToClipboard: true };
});

registerTrustedHandle('save-statistics-card', async (event, request) => {
  assertPlainObject(request, 'Statistics card request');
  assertBoundedString(request.suggestedName, 'Statistics card filename', 128);
  const png = validatePngBuffer(request.pngBytes, MAX_PNG_BYTES);
  const baseName = sanitizeFilePart(request.suggestedName || 'FreakyIPTV_Statistics');
  const result = await dialog.showSaveDialog(mainWindow, {
    title: hostI18n.t('Save statistics image'),
    defaultPath: path.join(app.getPath('pictures'), `${baseName}.png`),
    filters: [{ name: hostI18n.t('PNG image'), extensions: ['png'] }]
  });
  if (result.canceled || !result.filePath) return { ok: false, canceled: true };
  const outputPath = result.filePath.toLowerCase().endsWith('.png') ? result.filePath : `${result.filePath}.png`;
  fs.writeFileSync(outputPath, png);
  void telemetryController.recordFeatureEvent('stats-card-exported');
  return { ok: true, path: outputPath };
});

registerTrustedHandle('copy-text', async (event, value) => {
  assertBoundedString(value, 'Clipboard text', 32 * 1024);
  await clipboard.writeText(value);
  return true;
});

// --- FFmpeg ---------------------------------------------------------------

function resolveFfmpegPath() {
  try {
    const bundled = require('ffmpeg-static');
    const unpacked = bundled.replace('app.asar', 'app.asar.unpacked');
    if (fs.existsSync(unpacked)) return unpacked;
    if (fs.existsSync(bundled)) return bundled;
  } catch {
    // ffmpeg-static is optional in development checkouts.
  }
  return 'ffmpeg';
}

let ffmpegEncoderList = null;

// Detect available FFmpeg encoders without blocking the main thread.
function getFfmpegEncoderList() {
  if (ffmpegEncoderList !== null) return Promise.resolve(ffmpegEncoderList);
  return new Promise((resolve) => {
    let output = '';
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Only cache successful detections so transient failures can retry.
      if (value) ffmpegEncoderList = value;
      resolve(value);
    };
    const child = spawn(resolveFfmpegPath(), ['-hide_banner', '-encoders'], { windowsHide: true });
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already exited */ }
      finish('');
    }, 3000);
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    child.once('error', () => finish(''));
    child.once('close', () => finish(output));
  });
}

async function getPreferredAacEncoder() {
  const list = await getFfmpegEncoderList();
  return process.platform === 'win32' && /\baac_mf\b/.test(list) ? 'aac_mf' : 'aac';
}

function findLibVlcProxyHelperPath() {
  const executableName = process.platform === 'win32' ? 'LibVlcProxyHelper.exe' : 'LibVlcProxyHelper';
  if (!(process.platform === 'win32' && process.arch === 'x64') &&
      !(process.platform === 'darwin' && ['arm64', 'x64'].includes(process.arch))) return null;
  const helper = getNativeRuntimePath('libvlc-proxy', executableName);
  return fs.existsSync(helper) ? helper : null;
}

function getPlaybackEngines() {
  const engines = ['direct'];
  if (fs.existsSync(resolveFfmpegPath())) engines.push('ffmpeg');
  if (findLibVlcProxyHelperPath()) engines.push('libvlc');
  return engines;
}

// --- Playback relay, compatibility engines and recording ------------------

function startPlaybackRelayUpstream(relay, currentUrl = relay.sourceUrl) {
  return openStreamingHttpRequest(currentUrl, {
    allowPrivateNetwork: false,
    maxRedirects: LIMITS.redirects,
    resolveTarget: resolvePlaybackTarget,
    // FFmpeg gives up on the local stream after ten seconds. Reconnect the
    // remote source first so consumers never need to restart that local URL.
    timeoutMs: 8000
  });
}

const playbackRelays = createPlaybackRelayService({
  media: localMedia,
  openUpstream: sourceUrl => startPlaybackRelayUpstream({ sourceUrl })
});

const proxyService = createProxyService({
  media: localMedia,
  relays: playbackRelays,
  startNativeProxyInput,
  resolveTarget: resolvePlaybackTarget,
  resolveFfmpegPath,
  getPreferredAacEncoder,
  findLibVlcHelper: findLibVlcProxyHelperPath
});

async function assertMediaSourceAllowed(parsed) {
  assertAllowedNetworkTarget(parsed.hostname, isPlaybackFixture(parsed));
  await resolvePlaybackTarget(parsed.hostname, false, parsed);
}

const recordingService = createRecordingService({
  relays: playbackRelays,
  startNativeInput: createNativeInputStarter({ startNativeProxyInput, resolveTarget: resolvePlaybackTarget, unregister: () => {} }),
  assertSourceAllowed: assertMediaSourceAllowed,
  resolveFfmpegPath,
  getDirectory: () => currentRecordingDirectory,
  prepareDirectory: assertWritableDirectory,
  createOutputPath: createUniqueMediaPath,
  onState: state => sendToRenderer('recording-state-changed', state),
  onTelemetry: event => void telemetryController.recordFeatureEvent(event)
});

registerTrustedHandle('start-source-recording', async (event, request) => {
  assertPlainObject(request, 'Recording request');
  assertBoundedString(request.sourceUrl, 'Recording source URL', MAX_URL_LENGTH);
  assertHttpUrlText(request.sourceUrl, 'Recording source URL');
  assertBoundedString(request.channelName, 'Channel name', 256);
  assertBoundedString(request.relayId, 'Playback relay id', 64, true);
  try {
    return await recordingService.start({ sourceUrl: request.sourceUrl, channelName: request.channelName, relayId: request.relayId || null });
  } catch {
    return { ok: false, error: 'Recording could not start.' };
  }
});

registerTrustedHandle('stop-source-recording', () => recordingService.stop());

registerTrustedHandle('get-recording-state', () => recordingService.getState());

const recordingLibrary = createRecordingLibrary({
  getDirectory: () => currentRecordingDirectory,
  thumbnailDirectory: RECORDING_THUMBNAIL_DIR,
  resolveFfmpegPath,
  dataStore,
  trashItem: file => shell.trashItem(file)
});
const recordingPlayback = createRecordingPlayback({
  resolveFfmpegPath,
  getPreferredAacEncoder,
  writeCorsHeaders: localMedia.writeCorsHeaders,
  localMediaTokenMatches: localMedia.tokenMatches,
  registerTrustedLocalMediaUrl: localMedia.register,
  unregisterTrustedLocalMediaUrl: localMedia.unregister,
  token: localMedia.token
});

registerTrustedHandle('list-recordings', () => recordingLibrary.scanRecordings());
registerTrustedHandle('get-recording-playback-url', async (event, id) => {
  await recordingLibrary.lookup(id);
  return { ok: true, url: `freaky-recording://${encodeURIComponent(id)}` };
});
registerTrustedHandle('get-recording-thumbnail', async (event, id) => {
  try {
    const entry = await recordingLibrary.lookup(id);
    const image = await recordingLibrary.loadRecordingThumbnail(entry);
    return { ok: true, dataUrl: `data:image/jpeg;base64,${image.toString('base64')}` };
  } catch {
    return { ok: false, error: 'Unable to generate a preview for this recording.' };
  }
});
registerTrustedHandle('start-recording-playback', async (event, id, position) => {
  try {
    const entry = await recordingLibrary.lookup(id);
    return { ok: true, url: await recordingPlayback.start(entry, position) };
  } catch {
    return { ok: false, error: 'Could not transcode recording for playback.' };
  }
});
registerTrustedHandle('rename-recording', async (event, request) => {
  assertPlainObject(request, 'Recording rename request');
  assertBoundedString(request.name, 'Recording name', 256);
  return recordingLibrary.rename(request.id, request.name);
});
registerTrustedHandle('delete-recording', (event, id) => recordingLibrary.remove(id));

registerTrustedHandle('start-playback-relay', async (event, url, autoReconnect = true) => {
  try {
    assertBoundedString(url, 'Stream URL', MAX_URL_LENGTH);
    await assertMediaSourceAllowed(assertHttpUrlText(url, 'Stream URL'));
    const relay = await playbackRelays.start(url, { autoReconnect: autoReconnect === true });
    return { ok: true, relayId: relay.id, url: relay.url };
  } catch {
    console.warn('Failed to start playback relay.');
    return { ok: false, errorCode: 'network', error: 'The live stream relay could not start.' };
  }
});

registerTrustedHandle('stop-playback-relay', (event, id) => {
  assertBoundedString(id, 'Playback relay id', 64, true);
  if (!id) return true;
  return playbackRelays.release(id, 'playback');
});

registerTrustedHandle('get-playback-relay-traffic', (event, id) => {
  assertBoundedString(id, 'Playback relay id', 64, true);
  return id ? playbackRelays.traffic(id) : 0;
});

registerTrustedHandle('get-playback-engines', () => getPlaybackEngines());

registerTrustedHandle('start-vlc-proxy', async (event, url, options = {}) => {
  try {
    assertBoundedString(url, 'Stream URL', MAX_URL_LENGTH);
    await assertMediaSourceAllowed(assertHttpUrlText(url, 'Stream URL'));
    assertPlainObject(options, 'Proxy options');
    if (options.mode !== undefined && !['copy', 'hardware', 'libvlc'].includes(options.mode)) throw new TypeError('Invalid proxy mode.');
    assertBoundedString(options.relayId, 'Playback relay id', 64, true);
  } catch {
    proxyService.stop();
    return { ok: false, errorCode: 'proxy', error: 'The compatibility video engine could not start.' };
  }
  return proxyService.start(url, { mode: options.mode, relayId: options.relayId || undefined });
});

registerTrustedHandle('stop-vlc-proxy', (event, proxyId) => {
  proxyService.stop(proxyId);
  return true;
});

registerTrustedHandle('get-proxy-traffic', () => proxyService.traffic());

// --- Diagnostics and telemetry --------------------------------------------

async function getDiagnosticReport() {
  const health = await getStorageHealth();
  return {
    schemaVersion: 1,
    exportedAtUtc: new Date().toISOString(),
    app: { version: app.getVersion(), platform: process.platform, electron: process.versions.electron, node: process.versions.node },
    storage: { database: dataRecoveryNotice ? 'recovered' : 'healthy', recoveryNotice: dataRecoveryNotice?.message || null },
    playback: { engines: ['native', 'hls', 'mpegts', 'proxy-copy', 'proxy-hardware'], recording: recordingService.publicState().status },
    privacy: { urlsIncluded: false, tokensIncluded: false, namesIncluded: false },
    notifications: { nativeSupported: Notification.isSupported() },
    casting: { available: false, reason: 'Casting adapters are not installed in this build.' },
    database: { healthy: health.healthy, databaseBytes: health.databaseBytes }
  };
}

registerTrustedHandle('get-diagnostics', () => getDiagnosticReport());
registerTrustedHandle('export-diagnostics', async () => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: hostI18n.t('Export diagnostics'),
    defaultPath: path.join(app.getPath('documents'), `freaky-diagnostics-${new Date().toISOString().slice(0, 10)}.json`),
    filters: [{ name: 'JSON', extensions: ['json'] }]
  });
  if (result.canceled || !result.filePath) return { ok: false, canceled: true };
  await fs.promises.writeFile(result.filePath, JSON.stringify(await getDiagnosticReport(), null, 2), 'utf8');
  void telemetryController.recordFeatureEvent('diagnostics-exported');
  return { ok: true };
});

registerTrustedHandle('get-telemetry-prompt-eligible', async () => {
  const settings = await settingsStore.loadForRecovery();
  if (settings.telemetryConsent !== 'undecided') return false;
  if (process.env.FREAKYIPTV_E2E === '1' && process.env.FREAKYIPTV_TELEMETRY_PROMPT !== '1') return false;
  return true;
});

registerTrustedHandle('get-telemetry-preview', () => telemetryController.getSamplePayload());

registerTrustedHandle('telemetry-update-context', (_event, context) => {
  assertPlainObject(context, 'Telemetry context');
  telemetryController.updateContext(context);
  return true;
});

registerTrustedHandle('telemetry-playback-state', (_event, state) => {
  assertPlainObject(state, 'Telemetry playback state');
  telemetryController.setPlaybackState(state);
  return true;
});

registerTrustedHandle('telemetry-playback-bytes', (_event, sessionId, bytes, source) => {
  assertBoundedString(sessionId, 'Telemetry session id', 128, true);
  telemetryController.recordPlaybackBytes(sessionId || '', bytes, source);
  return true;
});

registerTrustedHandle('telemetry-playback-session', async (_event, summary) => {
  assertPlainObject(summary, 'Telemetry playback summary');
  await telemetryController.recordPlaybackSession(summary);
  return true;
});

registerTrustedHandle('telemetry-feature-event', async (_event, feature) => {
  assertBoundedString(feature, 'Telemetry feature', 64);
  await telemetryController.recordFeatureEvent(feature);
  return true;
});

registerTrustedHandle('telemetry-report-crash', async (_event, crash) => {
  assertPlainObject(crash, 'Telemetry crash report');
  await telemetryController.recordCrash({
    kind: crash.kind === 'renderer-rejection' ? 'renderer-rejection' : 'renderer-error',
    name: typeof crash.name === 'string' ? crash.name.slice(0, 80) : 'Error',
    message: typeof crash.message === 'string' ? crash.message.slice(0, 500) : '',
    stack: typeof crash.stack === 'string' ? crash.stack.slice(0, 3000) : ''
  }, { immediate: true });
  return true;
});

// --- Downloads, artwork and Xtream ----------------------------------------

async function fetchMediaArtwork(urlText) {
  let parsedUrl;
  try {
    parsedUrl = new URL(urlText);
  } catch {
    return { ok: false };
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') return { ok: false };

  let response = null;
  let timer = null;
  try {
    response = await openStreamingHttpRequest(urlText, {
      allowPrivateNetwork: false,
      maxRedirects: LIMITS.redirects,
      resolveTarget: resolveNetworkTarget,
      timeoutMs: MEDIA_ARTWORK_TIMEOUT_MS,
      userAgent: USER_AGENTS.artwork,
      accept: 'image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8,*/*;q=0.5'
    });
    const statusCode = response.statusCode || 0;
    if (statusCode < 200 || statusCode >= 300) {
      response.destroy();
      return { ok: false };
    }
    const chunks = [];
    let byteLength = 0;
    let timedOut = false;
    timer = setTimeout(() => {
      timedOut = true;
      response?.destroy(new Error('Timed out downloading media artwork.'));
    }, MEDIA_ARTWORK_TIMEOUT_MS);
    for await (const chunk of response) {
      byteLength += chunk.length;
      if (byteLength > MAX_MEDIA_ARTWORK_BYTES) {
        response.destroy();
        return { ok: false };
      }
      chunks.push(chunk);
    }
    if (timedOut || byteLength === 0) return { ok: false };
    const decodedBody = await decodeTextBody(Buffer.concat(chunks, byteLength), String(response.headers['content-encoding'] || ''), MAX_MEDIA_ARTWORK_BYTES);
    if (decodedBody.length === 0 || decodedBody.length > MAX_MEDIA_ARTWORK_BYTES) return { ok: false };
    const mimeType = detectArtworkMimeType(decodedBody, String(response.headers['content-type'] || ''));
    if (!mimeType) return { ok: false };
    return { ok: true, dataUrl: `data:${mimeType};base64,${decodedBody.toString('base64')}`, mimeType };
  } catch {
    response?.destroy();
    return { ok: false };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

registerTrustedHandle('fetch-media-artwork', async (_event, url) => {
  assertBoundedString(url, 'Channel artwork URL', 2048, true);
  const trimmed = typeof url === 'string' ? url.trim() : '';
  if (!trimmed) return { ok: false };
  return fetchMediaArtwork(trimmed);
});

registerTrustedHandle('test-xtream', async (_event, source) => {
  try {
    assertPlainObject(source, 'Source');
    assertPayloadSize(source, MAX_SETTINGS_PAYLOAD_BYTES, 'Source');
    return await testXtream(source, sourceDownloader.downloadUrlText);
  } catch {
    throw new Error('Xtream connection failed.');
  }
});

async function savedXtreamSource(id) {
  if (!isPlaylistId(id)) throw new Error('Invalid source.');
  const source = await resolveCacheSource(id);
  if (source?.type !== 'xtream') throw new Error('Invalid source.');
  return source;
}

registerTrustedHandle('load-xtream', async (_event, id) => {
  try {
    const source = await savedXtreamSource(id);
    const result = await loadXtream(source, sourceDownloader.downloadUrlText, { buildChannels: buildXtreamChannels });
    // Merge account limits and provider timezone into the latest settings,
    // preserving edits and discarding a stale request after a source switch.
    await settingsStore.update(settings => {
      const current = settings.playlists.find(item => item.id === id);
      if (settings.activePlaylistId !== id || current?.playlistUrl !== source.playlistUrl) throw new Error('Stale source.');
      current.account = result.account;
      return settings;
    });
    return result;
  } catch {
    throw new Error('Xtream channel refresh failed.');
  }
});

registerTrustedHandle('xtream-archive-url', async (_event, id, streamId, startUtc, durationMinutes) => {
  try {
    return archiveUrl(await savedXtreamSource(id), streamId, startUtc, durationMinutes);
  } catch {
    throw new Error('Archive unavailable.');
  }
});

registerTrustedHandle('download-url-text', async (event, url) => {
  assertBoundedString(url, 'Download URL', MAX_URL_LENGTH);
  try {
    return await sourceDownloader.downloadUrlText(url);
  } catch {
    throw new Error('Source download failed.');
  }
});

registerTrustedHandle('download-source-text', async (event, url, validators) => {
  if (typeof url !== 'string' || url.length > MAX_URL_LENGTH) return { ok: false, code: 'invalid' };
  if (validators !== undefined && validators !== null && (typeof validators !== 'object' || Array.isArray(validators))) return { ok: false, code: 'invalid' };
  return sourceDownloader.downloadSourceText(url, validators || undefined);
});

// --- Updates --------------------------------------------------------------

const updateService = createUpdateService({
  app,
  autoUpdater,
  shell,
  telemetry: telemetryController,
  sendToRenderer,
  releaseNotesStateFile: RELEASE_NOTES_STATE_FILE,
  settingsFile: SETTINGS_FILE,
  bundledNotesFile: path.join(__dirname, 'RELEASE_NOTES.md'),
  bundledVersion: require('./package.json').version,
  writeJsonAtomic,
  isUpdateCapable: () => app.isPackaged && !IS_SELF_TEST
});

registerTrustedHandle('get-app-version', () => app.getVersion());
registerTrustedHandle('get-app-update-state', () => updateService.getPublicState());
registerTrustedHandle('check-for-updates', () => updateService.check());
registerTrustedHandle('download-update', () => updateService.download());
registerTrustedHandle('install-update', () => updateService.install());
registerTrustedHandle('get-pending-installed-release', () => updateService.getPendingInstalledRelease());
registerTrustedHandle('get-installed-release-notes', () => updateService.loadInstalledReleaseNotes());
registerTrustedHandle('acknowledge-installed-release', () => updateService.acknowledgeInstalledRelease());
registerTrustedHandle('open-installed-release-page', () => updateService.openInstalledReleasePage());

// --- Window ---------------------------------------------------------------

let keepPlaybackAwakeBlockerId = null;
let mainWindowCloseConfirmed = false;
let mainWindowCloseApproved = false;
let mainWindowCloseTimer = null;
let appQuitRequested = false;
let appQuitReady = false;
let appQuitPreparation = null;

function prepareAppQuit() {
  if (appQuitPreparation) return appQuitPreparation;
  appQuitPreparation = (async () => {
    try {
      await recordingService.stop();
      await telemetryController.flushOnQuit({ timeoutMs: 1200 });
      await dataStore.close();
    } catch {
      console.error('Failed to finish local shutdown cleanup.');
    } finally {
      appQuitReady = true;
      app.quit();
    }
  })();
  return appQuitPreparation;
}

function confirmMainWindowClose() {
  mainWindowCloseConfirmed = true;
  if (mainWindowCloseTimer !== null) {
    clearTimeout(mainWindowCloseTimer);
    mainWindowCloseTimer = null;
  }
  mainWindow?.close();
}

registerTrustedOn('app-close-ready', () => {
  mainWindowCloseApproved = true;
  confirmMainWindowClose();
});

function cancelMainWindowClose() {
  if (mainWindowCloseTimer !== null) clearTimeout(mainWindowCloseTimer);
  mainWindowCloseTimer = null;
  mainWindowCloseConfirmed = false;
  mainWindowCloseApproved = false;
  appQuitRequested = false;
}

registerTrustedOn('app-close-canceled', cancelMainWindowClose);

function setPlaybackAwake(active) {
  if (active) {
    if (keepPlaybackAwakeBlockerId === null || !powerSaveBlocker.isStarted(keepPlaybackAwakeBlockerId)) {
      keepPlaybackAwakeBlockerId = powerSaveBlocker.start('prevent-app-suspension');
    }
    return true;
  }
  if (keepPlaybackAwakeBlockerId !== null && powerSaveBlocker.isStarted(keepPlaybackAwakeBlockerId)) {
    powerSaveBlocker.stop(keepPlaybackAwakeBlockerId);
  }
  keepPlaybackAwakeBlockerId = null;
  return true;
}

registerTrustedHandle('set-playback-active', (event, active) => {
  if (typeof active !== 'boolean') throw new TypeError('Playback state must be a boolean.');
  return setPlaybackAwake(active);
});

registerTrustedHandle('set-window-fullscreen', (event, active) => {
  if (typeof active !== 'boolean') throw new TypeError('Fullscreen state must be a boolean.');
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (IS_HIDDEN_E2E) return false;
  mainWindow.setFullScreen(active);
  return active;
});

const miniPlayer = createMiniPlayerController({
  getWindow: () => mainWindow,
  getDisplayMatching: bounds => screen.getDisplayMatching(bounds)
});

// Always on top also shrinks the window to a 16:9 mini player; turning it off
// restores the previous bounds.
registerTrustedHandle('set-always-on-top', (event, enabled) => miniPlayer.setEnabled(enabled));

registerTrustedHandle('focus-app-window', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (IS_HIDDEN_E2E) return false;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
  mainWindow.moveTop();
  return true;
});

registerTrustedHandle('set-discord-activity', (event, channelName, startTimeIso, logoUrl, programTitle) => {
  assertBoundedString(channelName, 'Channel name', 256);
  assertBoundedString(startTimeIso, 'Playback start time', 64, true);
  assertBoundedString(logoUrl, 'Channel logo URL', MAX_DISCORD_ASSET_LENGTH, true);
  assertBoundedString(programTitle, 'Programme title', 256, true);
  discordPresence.setActivity(channelName, startTimeIso, logoUrl, programTitle);
  return true;
});

registerTrustedHandle('clear-discord-activity', () => {
  discordPresence.clearActivity();
  return true;
});

/** Stops what only exists for the window: players, compatibility engines
 *  and the Discord presence. A recording keeps its own relay. */
function releaseWindowResources() {
  setPlaybackAwake(false);
  playbackRelays.releaseAll('playback');
  proxyService.stop();
  recordingPlayback.stop();
  discordPresence.clearForClosedWindow();
}

function createWindow() {
  Menu.setApplicationMenu(null);

  const iconPath = app.isPackaged
    ? path.join(__dirname, 'dist', 'cat_icon.png')
    : path.join(__dirname, 'public', 'cat_icon.png');

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 720,
    minWidth: 1024,
    minHeight: 600,
    show: !IS_HIDDEN_E2E,
    skipTaskbar: IS_HIDDEN_E2E,
    paintWhenInitiallyHidden: true,
    title: 'Freaky IPTV',
    icon: iconPath,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      autoplayPolicy: 'no-user-gesture-required',
      // A macOS window can be temporarily treated as background while its
      // surface moves to an HDMI display or a Space changes. Keeping the
      // renderer live prevents timer/video frame throttling during that
      // transition. Windows retains the previous behaviour.
      backgroundThrottling: process.platform !== 'darwin'
    }
  });

  if (IS_HIDDEN_E2E) mainWindow.webContents.setBackgroundThrottling(false);

  mainWindow.setMenu(null);
  mainWindow.setMenuBarVisibility(false);
  mainWindow.setBackgroundColor('#101721');

  mainWindow.on('enter-full-screen', () => mainWindow?.webContents.send('window-fullscreen-changed', true));
  mainWindow.on('leave-full-screen', () => mainWindow?.webContents.send('window-fullscreen-changed', false));

  if (!app.isPackaged) {
    mainWindow.webContents.on('console-message', (details) => {
      console.log(`[Renderer] [${details.level}] ${sanitizeCrashText(details.message)}`);
    });
  }

  mainWindow.webContents.on('will-prevent-unload', event => {
    if (mainWindowCloseApproved) event.preventDefault();
    else cancelMainWindowClose();
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-attach-webview', (event) => event.preventDefault());
  for (const navigationEvent of ['will-navigate', 'will-redirect']) {
    mainWindow.webContents.on(navigationEvent, (event, targetUrl) => {
      if (!isTrustedRendererUrl(targetUrl)) event.preventDefault();
    });
  }

  if (USES_DEV_SERVER) {
    mainWindow.loadURL(DEV_SERVER_URL);
  } else {
    const window = mainWindow;
    // The preload must receive the migrated preferences on the first load.
    void legacyStorageReady.then(() => {
      if (!window.isDestroyed()) window.loadURL(APP_ENTRY_URL);
    });
  }

  mainWindow.on('close', (event) => {
    if (mainWindowCloseConfirmed || !mainWindow || mainWindow.isDestroyed()) return;
    event.preventDefault();
    mainWindow.webContents.send('app-before-close');
    if (mainWindowCloseTimer === null) {
      mainWindowCloseTimer = setTimeout(() => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        confirmMainWindowClose();
      }, 8000);
    }
  });

  mainWindow.on('closed', () => {
    releaseWindowResources();
    if (mainWindowCloseTimer !== null) {
      clearTimeout(mainWindowCloseTimer);
      mainWindowCloseTimer = null;
    }
    mainWindowCloseConfirmed = false;
    mainWindowCloseApproved = false;
    mainWindow = null;
    miniPlayer.reset();
    if (appQuitRequested) void prepareAppQuit();
  });
}

function configureSession() {
  protocol.handle(APP_SCHEME, createAppProtocolHandler({ rootDirectory: path.join(__dirname, 'dist') }));
  protocol.handle('freaky-recording', request => {
    try {
      const id = decodeURIComponent(new URL(request.url).hostname);
      const entry = recordingLibrary.resolveRecordingId(id);
      return electronNet.fetch(pathToFileURL(entry.absolutePath).toString());
    } catch {
      return new Response('Recording not found.', { status: 404 });
    }
  });
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
    shouldBlockRendererNetworkRequest(details)
      .then(cancel => callback({ cancel }))
      .catch(() => {
        console.warn('Failed to evaluate renderer network request.');
        callback({ cancel: true });
      });
  });

  session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
    const url = details.url.toLowerCase();
    const isControlledPlaybackRequest = isMainWindowWebContents(details.webContentsId) &&
      (details.resourceType === 'media' || details.resourceType === 'xhr') &&
      (url.startsWith('http://') || url.startsWith('https://'));
    if (isControlledPlaybackRequest) {
      details.requestHeaders['User-Agent'] = USER_AGENTS.vlc;
      // Match a native VLC client: no browser identity headers.
      for (const header of ['Origin', 'Referer', 'sec-ch-ua', 'sec-ch-ua-mobile', 'sec-ch-ua-platform', 'sec-fetch-dest',
        'sec-fetch-mode', 'sec-fetch-site', 'sec-fetch-user', 'upgrade-insecure-requests', 'accept-language']) {
        delete details.requestHeaders[header];
      }
    }
    callback({ cancel: false, requestHeaders: details.requestHeaders });
  });

  // A redirect to another origin turns the request origin into "null";
  // rendererCors answers those responses with "null" so they stay readable.
  session.defaultSession.webRequest.onBeforeRedirect(details => {
    if (isMainWindowWebContents(details.webContentsId)) rendererCors.noteRedirect(details);
  });
  session.defaultSession.webRequest.onCompleted(details => rendererCors.forget(details));
  session.defaultSession.webRequest.onErrorOccurred(details => rendererCors.forget(details));

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    let responseHeaders = details.responseHeaders;
    try {
      const url = new URL(details.url);
      const fromMainWindow = isMainWindowWebContents(details.webContentsId);
      const isLocalHttpProxy = fromMainWindow && (url.protocol === 'http:' || url.protocol === 'https:') && isLoopbackHostname(url.hostname);
      const isTrustedMediaResponse = fromMainWindow && (details.resourceType === 'xhr' || details.resourceType === 'media');
      // Provider streams are read by the player with fetch/XHR. Allow only
      // the application origin to read them, never every origin.
      if (isLocalHttpProxy || isTrustedMediaResponse) {
        responseHeaders = rendererCors.applyHeaders(responseHeaders, details);
      }
      if (fromMainWindow && details.resourceType === 'mainFrame' && isTrustedRendererUrl(details.url)) {
        responseHeaders = replaceHeader(responseHeaders, 'Content-Security-Policy', "frame-ancestors 'none'");
      }
    } catch {
      // Ignore URLs Electron cannot parse and leave their headers unchanged.
    }
    callback({ responseHeaders });
  });
}

async function runSelfTest() {
  const timer = setTimeout(() => {
    writeSelfTestResult({ ok: false, error: 'timeout' });
    app.exit(1);
  }, 90_000);
  try {
    await waitForRendererReady(mainWindow.webContents, { timeoutMs: 60_000 });
    clearTimeout(timer);
    writeSelfTestResult({ ok: true });
    app.exit(0);
  } catch (error) {
    clearTimeout(timer);
    writeSelfTestResult({ ok: false, error: error?.message || 'renderer' });
    app.exit(1);
  }
}

function scheduleMaintenance() {
  const run = () => {
    void dataStore.maintenance().catch(() => console.warn('Background database maintenance failed.'));
  };
  setTimeout(() => {
    run();
    setInterval(run, MAINTENANCE_INTERVAL_MS).unref();
  }, MAINTENANCE_DELAY_MS).unref();
}

app.whenReady().then(async () => {
  if (process.platform === 'win32') app.setAppUserModelId('com.guiro.freakyiptv');
  updateService.initializeInstalledReleaseNotes();
  try {
    const initResult = await dataStore.init();
    dataRecoveryNotice = initResult?.recoveryNotice || null;
    try {
      await dataStore.migrateCaches(async () => (await settingsStore.load()).playlists, secretStorage.encrypt);
    } catch {
      console.warn('Could not protect legacy playlist caches. Migration will retry on next launch.');
    }
    await pruneSafetySnapshots();
  } catch {
    console.error('Failed to initialize the local data store.');
  }
  // The renderer requests load-reminders once it has installed the in-app
  // notification listener. Do not mark overdue reminders delivered before then.
  powerMonitor.on('suspend', () => sendToRenderer('power-state-changed', 'suspend'));
  powerMonitor.on('resume', () => {
    reminderScheduler.resume();
    sendToRenderer('power-state-changed', 'resume');
  });
  configureSession();
  // Apply saved Discord and telemetry preferences before the renderer can
  // change them, so a stale startup read never overrides a new choice.
  applySettingsSideEffects(await settingsStore.loadForRecovery());
  // Finished before the main window loads, so the preload can apply it.
  if (!USES_DEV_SERVER) {
    legacyStorageReady = legacyStorageMigration.prepare().catch(() => console.warn('Could not migrate renderer preferences.'));
  }
  createWindow();
  startupComplete = true;
  if (IS_SELF_TEST) {
    void runSelfTest();
    return;
  }

  if (updateService.getTarget()) {
    const checkForUpdates = () => { void updateService.check({ background: true }); };
    checkForUpdates();
    setInterval(checkForUpdates, UPDATE_CHECK_INTERVAL_MS).unref();
  }
  scheduleMaintenance();
  if (dataRecoveryNotice) void telemetryController.recordFeatureEvent('sqlite-recovered');

  app.on('render-process-gone', (_event, _webContents, details) => {
    void telemetryController.recordCrash({
      kind: 'renderer-gone',
      name: 'RenderProcessGone',
      message: `reason=${details?.reason || 'unknown'} exitCode=${details?.exitCode ?? 'unknown'}`,
      stack: ''
    }, { immediate: true });
  });

  app.on('child-process-gone', (_event, details) => {
    void telemetryController.recordCrash({
      kind: 'child-process-gone',
      name: 'ChildProcessGone',
      message: `type=${details?.type || 'unknown'} reason=${details?.reason || 'unknown'} exitCode=${details?.exitCode ?? 'unknown'}`,
      stack: ''
    }, { immediate: true });
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}).catch(() => {
  if (IS_SELF_TEST) writeSelfTestResult({ ok: false, error: 'startup' });
  else dialog.showErrorBox(hostI18n.t('Freaky IPTV could not start'), hostI18n.t('An unexpected error stopped Freaky IPTV from starting. Restart the app to try again.'));
  app.exit(1);
});

app.on('window-all-closed', () => {
  proxyService.stop();
  if (process.platform !== 'darwin') app.quit();
});

// The renderer must finish history/recording writes before the database closes.
// A prevented BrowserWindow close cancels app.quit(), so resume it explicitly
// after the renderer handshake (or the bounded close fallback).
app.on('before-quit', event => {
  if (appQuitReady) return;
  event.preventDefault();
  appQuitRequested = true;
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindowCloseConfirmed) mainWindow.close();
  else void prepareAppQuit();
});

app.on('will-quit', () => {
  // FFmpeg children survive parent exit on Windows; stop any active recording
  // immediately so it does not keep downloading after the app closes.
  recordingService.killNow();
  playbackRelays.closeAll();
  discordPresence.shutdown();
  setPlaybackAwake(false);
  proxyService.stop();
  recordingPlayback.stop();
});
