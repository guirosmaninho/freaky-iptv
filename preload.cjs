const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Keep optional provider metadata within the host's IPC limits. Long artwork URLs
// cannot be shortened without changing the resource, so let Discord use the app icon.
const activityText = value => typeof value === 'string' ? value.trim().slice(0, 256) : '';

function subscribe(channel, callback) {
  const listener = (_event, value) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

// Only the File object's path leaves the renderer; main validates and approves it.
function droppedFilePath(file) {
  try {
    return webUtils.getPathForFile(file) || '';
  } catch {
    return '';
  }
}

// Preferences saved by versions that ran at file:// are handed over once. Only
// keys this origin does not have yet are written, before any page script runs.
function applyLegacyStorage() {
  let entries;
  try {
    entries = ipcRenderer.sendSync('legacy-storage-entries');
  } catch {
    return;
  }
  if (!Array.isArray(entries) || entries.length === 0) return;
  try {
    for (const entry of entries) {
      if (!Array.isArray(entry) || typeof entry[0] !== 'string' || typeof entry[1] !== 'string') continue;
      if (window.localStorage.getItem(entry[0]) === null) window.localStorage.setItem(entry[0], entry[1]);
    }
    ipcRenderer.send('legacy-storage-migrated');
  } catch {
    // Storage unavailable or full: the next load tries again.
  }
}

applyLegacyStorage();

contextBridge.exposeInMainWorld('electron', {
  platform: process.platform,
  loadSettings: () => ipcRenderer.invoke('load-settings'),
  saveSettings: (settings, preservePlaylists) => ipcRenderer.invoke('save-settings', settings, preservePlaylists),
  patchSettings: (patch) => ipcRenderer.invoke('patch-settings', patch),
  loadCache: (playlistId) => ipcRenderer.invoke('load-cache', playlistId),
  saveCache: (snapshot, playlistId) => ipcRenderer.invoke('save-cache', snapshot, playlistId),
  loadCacheBytes: (playlistId) => ipcRenderer.invoke('load-cache-bytes', playlistId),
  saveCacheBytes: (bytes, playlistId) => ipcRenderer.invoke('save-cache-bytes', bytes, playlistId),
  pruneHistory: (beforeUtcIso) => ipcRenderer.invoke('prune-history', beforeUtcIso),
  getStorageHealth: () => ipcRenderer.invoke('get-storage-health'),
  setParentalPin: (request) => ipcRenderer.invoke('set-parental-pin', request),
  verifyParentalPin: (pin) => ipcRenderer.invoke('verify-parental-pin', pin),
  selectLocalSource: (kind) => ipcRenderer.invoke('select-local-source', kind),
  approveDroppedSource: (file, kind) => {
    const filePath = droppedFilePath(file);
    return filePath
      ? ipcRenderer.invoke('approve-local-source', filePath, kind)
      : Promise.resolve({ ok: false, error: 'Choose a local file.' });
  },
  downloadSourceText: (url, validators) => ipcRenderer.invoke('download-source-text', url, validators),
  setAlwaysOnTop: (enabled) => ipcRenderer.invoke('set-always-on-top', enabled),
  onPowerStateChange: (callback) => subscribe('power-state-changed', callback),
  loadHistory: () => ipcRenderer.invoke('load-history'),
  saveHistory: (sessions) => ipcRenderer.invoke('save-history', sessions),
  appendHistory: (session) => ipcRenderer.invoke('append-history', session),
  getStorageInfo: () => ipcRenderer.invoke('get-storage-info'),
  clearCache: () => ipcRenderer.invoke('clear-cache'),
  clearHistory: () => ipcRenderer.invoke('clear-history'),
  loadReminders: () => ipcRenderer.invoke('load-reminders'),
  saveReminders: (reminders) => ipcRenderer.invoke('save-reminders', reminders),
  onReminderNotification: (callback) => {
    const listener = (_event, reminder) => callback(reminder);
    ipcRenderer.on('reminder-notification', listener);
    return () => ipcRenderer.removeListener('reminder-notification', listener);
  },
  selectRecordingDirectory: () => ipcRenderer.invoke('select-recording-directory'),
  openRecordingDirectory: () => ipcRenderer.invoke('open-recording-directory'),
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),
  getAppUpdateState: () => ipcRenderer.invoke('get-app-update-state'),
  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
  downloadUpdate: () => ipcRenderer.invoke('download-update'),
  installUpdate: () => ipcRenderer.invoke('install-update'),
  getPendingInstalledRelease: () => ipcRenderer.invoke('get-pending-installed-release'),
  getInstalledReleaseNotes: () => ipcRenderer.invoke('get-installed-release-notes'),
  acknowledgeInstalledRelease: () => ipcRenderer.invoke('acknowledge-installed-release'),
  openInstalledReleasePage: () => ipcRenderer.invoke('open-installed-release-page'),
  onUpdateStatus: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('app-update-status', listener);
    return () => ipcRenderer.removeListener('app-update-status', listener);
  },
  openExternalUrl: (url) => ipcRenderer.invoke('open-external-url', url),
  exportBackup: (password) => ipcRenderer.invoke('export-backup', password),
  importBackup: (password) => ipcRenderer.invoke('import-backup', password),
  capturePlaybackFrame: (request) => ipcRenderer.invoke('capture-playback-frame', request),
  copyStatisticsCard: (request) => ipcRenderer.invoke('copy-statistics-card', request),
  saveStatisticsCard: (request) => ipcRenderer.invoke('save-statistics-card', request),
  copyText: (value) => ipcRenderer.invoke('copy-text', value),
  startSourceRecording: (request) => ipcRenderer.invoke('start-source-recording', request),
  stopSourceRecording: () => ipcRenderer.invoke('stop-source-recording'),
  getRecordingState: () => ipcRenderer.invoke('get-recording-state'),
  listRecordings: () => ipcRenderer.invoke('list-recordings'),
  getRecordingPlaybackUrl: (id) => ipcRenderer.invoke('get-recording-playback-url', id),
  getRecordingThumbnail: (id) => ipcRenderer.invoke('get-recording-thumbnail', id),
  startRecordingPlayback: (id, position) => ipcRenderer.invoke('start-recording-playback', id, position),
  renameRecording: (request) => ipcRenderer.invoke('rename-recording', request),
  deleteRecording: (id) => ipcRenderer.invoke('delete-recording', id),
  getDiagnostics: () => ipcRenderer.invoke('get-diagnostics'),
  exportDiagnostics: () => ipcRenderer.invoke('export-diagnostics'),
  getTelemetryPromptEligible: () => ipcRenderer.invoke('get-telemetry-prompt-eligible'),
  getTelemetryPreview: () => ipcRenderer.invoke('get-telemetry-preview'),
  updateTelemetryContext: (context) => ipcRenderer.invoke('telemetry-update-context', context),
  setTelemetryPlaybackState: (state) => ipcRenderer.invoke('telemetry-playback-state', state),
  recordTelemetryPlaybackBytes: (sessionId, bytes, source) => ipcRenderer.invoke('telemetry-playback-bytes', sessionId, bytes, source),
  recordTelemetryPlaybackSession: (summary) => ipcRenderer.invoke('telemetry-playback-session', summary),
  recordTelemetryFeatureEvent: (feature) => ipcRenderer.invoke('telemetry-feature-event', feature),
  reportTelemetryCrash: (crash) => ipcRenderer.invoke('telemetry-report-crash', crash),
  onRecordingStateChange: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('recording-state-changed', listener);
    return () => ipcRenderer.removeListener('recording-state-changed', listener);
  },
  testXtream: source => ipcRenderer.invoke('test-xtream', source),
  loadXtream: sourceId => ipcRenderer.invoke('load-xtream', sourceId),
  xtreamArchiveUrl: (sourceId, streamId, startUtc, durationMinutes) =>
    ipcRenderer.invoke('xtream-archive-url', sourceId, streamId, startUtc, durationMinutes),
  downloadText: (url) => ipcRenderer.invoke('download-url-text', url),
  fetchMediaArtwork: (url) => ipcRenderer.invoke('fetch-media-artwork', typeof url === 'string' && url.length <= 2048 ? url : ''),
  getPlaybackEngines: () => ipcRenderer.invoke('get-playback-engines'),
  startVlcProxy: (url, options) => ipcRenderer.invoke('start-vlc-proxy', url, options),
  stopVlcProxy: (proxyId) => ipcRenderer.invoke('stop-vlc-proxy', proxyId),
  getProxyTraffic: () => ipcRenderer.invoke('get-proxy-traffic'),
  startPlaybackRelay: (url, autoReconnect) => ipcRenderer.invoke('start-playback-relay', url, autoReconnect),
  stopPlaybackRelay: (relayId) => ipcRenderer.invoke('stop-playback-relay', relayId),
  getPlaybackRelayTraffic: (relayId) => ipcRenderer.invoke('get-playback-relay-traffic', relayId),
  setPlaybackActive: (active) => ipcRenderer.invoke('set-playback-active', active),
  setWindowFullscreen: (active) => ipcRenderer.invoke('set-window-fullscreen', active),
  focusAppWindow: () => ipcRenderer.invoke('focus-app-window'),
  onWindowFullscreenChange: (callback) => {
    const listener = (_event, active) => callback(active);
    ipcRenderer.on('window-fullscreen-changed', listener);
    return () => ipcRenderer.removeListener('window-fullscreen-changed', listener);
  },
  setDiscordActivity: (channelName, startTimeIso, logoUrl, programTitle) => ipcRenderer.invoke('set-discord-activity',
    activityText(channelName), startTimeIso, typeof logoUrl === 'string' && logoUrl.length <= 256 ? logoUrl : '', activityText(programTitle)),
  clearDiscordActivity: () => ipcRenderer.invoke('clear-discord-activity'),
  onAppBeforeClose: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('app-before-close', listener);
    return () => ipcRenderer.removeListener('app-before-close', listener);
  },
  confirmAppClose: () => ipcRenderer.send('app-close-ready'),
  cancelAppClose: () => ipcRenderer.send('app-close-canceled'),
});
