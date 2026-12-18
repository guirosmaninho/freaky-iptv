import type { PlaybackOptions } from './services/playbackOptions';

export interface Channel {
  streamId?: string;
  epgChannelId?: string;
  categoryId?: string;
  tvArchive?: 0 | 1;
  tvArchiveDuration?: number;
  archive?: EPGProgram;
  resumeSeconds?: number;
  id: string;
  tvgId: string;
  name: string;
  logoUrl: string;
  groupTitle: string;
  streamUrl: string;
  duration: number;
  attributes: Record<string, string>;
  variants?: Channel[];
  /** Changes whenever any rendered channel detail or variant changes. */
  contentRevision?: string;
}


export interface ParserIssue {
  sourceType: string;
  lineNumber: number;
  message: string;
}

export interface M3UPlaylist {
  sourceUrlHash: string;
  importedAtUtc: string;
  channels: Channel[];
  issues: ParserIssue[];
}

export interface EPGProgram {
  channelId: string;
  title: string;
  subTitle: string;
  description: string;
  category: string;
  iconUrl: string;
  startUtc: string; // ISO String
  stopUtc: string;  // ISO String
  rawStart?: string;
  rawStop?: string;
}

export interface EpgGuide {
  programsByChannel: Record<string, EPGProgram[]>;
  displayNames: Record<string, string>;
  normalizedNames: Record<string, string>;
  issues: ParserIssue[];
}

export type UiTheme = 'system' | 'light' | 'dark';
export type AppLanguage = 'system' | 'pt-PT' | 'en';
export type RecordingMode = 'source-mkv';
export type TelemetryConsent = 'undecided' | 'accepted' | 'declined';
export type AdaptiveBufferLevel = 0 | 1 | 2;
export type PlaybackStatus = 'idle' | 'starting' | 'buffering' | 'recovering' | 'playing' | 'failed';
export type PlaybackFailureCode = 'authentication' | 'unavailable' | 'timeout' | 'codec' | 'decode' | 'proxy' | 'network' | 'unknown';

export interface TelemetrySamplePreview {
  endpoint: string;
  telemetryEnabled: boolean;
  crashReportsEnabled: boolean;
  privacyGuarantees: {
    persistentUserId: boolean;
    ipAddressStored: boolean;
    playlistOrEpgUrlsIncluded: boolean;
    channelOrProgrammeNamesIncluded: boolean;
  };
  sampleHeartbeat: Record<string, unknown>;
}

export interface TelemetryContextUpdate {
  locale?: AppLanguage;
  theme?: UiTheme;
  hasEpg?: boolean;
  channelCount?: number;
  playlistCount?: number;
  favoritesCount?: number;
  discordRpcEnabled?: boolean;
  liveTimeshiftEnabled?: boolean;
  autoplayLastChannel?: boolean;
  autoRefreshHours?: number;
  historyRetentionDays?: number;
  displayWidth?: number;
  displayHeight?: number;
  sidebarCollapsed?: boolean;
}

export interface TelemetryPlaybackSummary {
  playingDurationMs: number;
  startupLatencyMs?: number;
  bufferingDurationMs?: number;
  stallCount?: number;
  streamMode?: string;
  bytesSource?: WatchSession['bytesSource'];
  failureCode?: PlaybackFailureCode;
  qualityTier?: string;
  videoHeight?: number;
  videoCodec?: string;
  audioCodec?: string;
  fps?: number;
  droppedFrames?: number;
  totalVideoFrames?: number;
  adaptiveBufferLevel?: AdaptiveBufferLevel;
  fallbackCount?: number;
  timeshiftUsed?: boolean;
  splitViewUsed?: boolean;
  fullscreenUsed?: boolean;
  pipUsed?: boolean;
}

export interface TelemetryCrashInput {
  kind: 'renderer-error' | 'renderer-rejection';
  name: string;
  message: string;
  stack?: string;
}

export type TelemetryFeatureEvent =
  | 'pip'
  | 'recording-completed'
  | 'recording-failed'
  | 'screenshot'
  | 'backup-export'
  | 'backup-import'
  | 'reminder'
  | 'update-check'
  | 'update-downloaded'
  | 'update-release-page'
  | 'sqlite-recovered'
  | 'timeshift-rewind'
  | 'timeshift-pause'
  | 'timeshift-go-live'
  | 'timeshift-scrub'
  | 'split-view-opened'
  | 'split-view-audio-switch'
  | 'playlist-added'
  | 'playlist-switched'
  | 'quality-switched'
  | 'fullscreen-entered'
  | 'stats-overlay-opened'
  | 'channel-zap'
  | 'favorite-added'
  | 'search-used'
  | 'tv-guide-opened'
  | 'stats-tab-opened'
  | 'recordings-tab-opened'
  | 'annual-review-opened'
  | 'stats-card-exported'
  | 'release-notes-viewed'
  | 'diagnostics-exported';

export interface XtreamAccount {
  status: string;
  expDate: number | null;
  maxConnections: number;
  activeCons: number;
  timezone: string;
}

export interface PlaylistSource {
  type?: 'm3u' | 'xtream';
  serverUrl?: string;
  username?: string;
  password?: string;
  container?: 'ts' | 'm3u8';
  account?: XtreamAccount;
  epgOverride?: string;
  id: string;
  name: string;
  playlistUrl: string;
  epgUrl: string;
}

export interface AppSettings extends Partial<PlaybackOptions> {
  playlistUrl: string;
  epgUrl: string;
  playlists?: PlaylistSource[];
  activePlaylistId?: string;
  lastPlayedChannelId: string;
  favoriteChannelIds: string[];
  recentlyViewedChannelIds: string[];
  volume: number;
  qualityMappings?: Record<string, string>;
  autoRefreshHours?: number;
  autoplayLastChannel?: boolean;
  liveTimeshiftEnabled?: boolean;
  historyRetentionDays?: number;
  discordRpcEnabled?: boolean;
  discordShowChannel?: boolean;
  discordShowProgram?: boolean;
  discordShowArtwork?: boolean;
  discordClientId?: string;
  appearance?: UiTheme;
  language?: AppLanguage;
  recordingDirectory?: string;
  recordingMode?: RecordingMode;
  openedReviewIds?: string[];
  dismissedReviewIds?: string[];
  telemetryConsent?: TelemetryConsent;
  telemetryEnabled?: boolean;
  crashReportsEnabled?: boolean;
  /** Disables liquid glass and backdrop blur. */
  reduceVisualEffects?: boolean;
  /** Keys are `${playlistId}\n${groupTitle}`; at most 2000 items of 600 characters. */
  hiddenGroupKeys?: string[];
  /**
   * Stable channel restriction keys: `${playlistId}\n` + `tvg:<id>`, `name:<normalised>` or
   * `sha:<hash>` (never the stream URL); at most 20000 items of up to 1024 characters.
   */
  hiddenChannelIds?: string[];
  /** User group order, same key format as hiddenGroupKeys; at most 2000 items. */
  groupOrder?: string[];
  videoFit?: VideoFit;
  /** Read-only: derived by the host from the stored PIN hash. Ignored on save. */
  readonly parentalLockEnabled?: boolean;
  /** Read-only: the stored PIN record exists but cannot be read. The lock stays
   *  on (parentalLockEnabled is true) until a new PIN is set without the old one. */
  readonly parentalLockDamaged?: boolean;
  /** Host-owned save counter. Ignored on save. */
  readonly settingsRevision?: number;
}

export type VideoFit = 'contain' | 'cover' | 'fill';

export type ReviewKind = 'weekly' | 'monthly' | 'annual';

export interface ReviewPeriod {
  kind: ReviewKind;
  key: string;
  label: string;
  year: number;
  startUtc: string;
  endUtc: string;
}

export interface ReviewRankingEntry {
  key: string;
  name: string;
  group: string;
  totalTimeMs: number;
  sessionCount: number;
  share: number;
}

export interface ReviewNamedTotal {
  name: string;
  totalTimeMs: number;
  share: number;
}

export interface ReviewTimelinePoint {
  label: string;
  totalTimeMs: number;
}

export interface ReviewSummary {
  period: ReviewPeriod;
  totalWatchMs: number;
  favoriteChannel: ReviewRankingEntry | null;
  busiestDayLabel: string;
  busiestDayMs: number;
  sessionCount: number;
  uniqueChannelCount: number;
  activeDays: number;
  averagePerActiveDayMs: number;
  longestSessionMs: number;
  longestSessionChannel: string;
  measuredBytes: number | null;
}

export interface AnnualReviewTelemetry {
  averageStartupLatencyMs: number | null;
  bufferingDurationMs: number | null;
  stallCount: number | null;
  stallDurationMs: number | null;
  failureCount: number | null;
}

export interface AnnualReviewData {
  summary: ReviewSummary;
  equivalentDays: number;
  topChannels: ReviewRankingEntry[];
  topGroups: ReviewNamedTotal[];
  monthlyTotals: ReviewTimelinePoint[];
  weekdayTotals: ReviewTimelinePoint[];
  hourTotals: ReviewTimelinePoint[];
  qualityTotals: ReviewNamedTotal[];
  streamModeTotals: ReviewNamedTotal[];
  busiestWeekLabel: string;
  busiestWeekMs: number;
  longestStreakDays: number;
  telemetry: AnnualReviewTelemetry;
}

export interface AvailableReview {
  kind: ReviewKind;
  period: ReviewPeriod;
  summary: ReviewSummary;
  annualData: AnnualReviewData | null;
}

export interface PlaybackAttempt {
  engine: 'native' | 'hls' | 'mpegts' | 'proxy-copy' | 'proxy-hardware' | 'libvlc';
  startedAtUtc: string;
  durationMs?: number;
  result: 'pending' | 'playing' | 'failed';
  failureCode?: PlaybackFailureCode;
}

export interface PlaybackFailure {
  code: PlaybackFailureCode;
  message: string;
  attempts: PlaybackAttempt[];
}

export interface RecordingState {
  status: 'idle' | 'recording' | 'finalizing' | 'completed' | 'failed';
  mode: RecordingMode | null;
  /** Never sent by the host; kept optional for existing renderer state. */
  path?: string | null;
  startedAtUtc: string | null;
  bytes: number;
  error: string | null;
  /** True while a recording waits for the source to send data again. */
  reconnecting?: boolean;
}

export interface RecordingResult {
  ok: boolean;
  canceled?: boolean;
  path?: string;
  error?: string;
  state?: RecordingState;
  copiedToClipboard?: boolean;
}

export interface PlaybackRelayResult {
  ok: boolean;
  relayId?: string;
  url?: string;
  errorCode?: PlaybackFailureCode;
  error?: string;
}

export interface BackupResult {
  ok: boolean;
  canceled?: boolean;
  path?: string;
  error?: string;
  settings?: AppSettings;
  historyCount?: number;
  requiresSync?: boolean;
  warnings?: string[];
}

export interface MigrationStatus {
  status: 'migrated' | 'already-current' | 'no-legacy-data' | 'test-isolated' | 'not-applicable';
  migrated?: boolean;
  copied: string[];
  markerPath?: string;
}

export interface CacheSnapshot {
  schemaVersion: number;
  playlistUrlHash: string;
  epgUrlHash: string;
  parserVersion: string;
  savedAtUtc: string;
  /** Older snapshots used the playlist timestamp for both sources. */
  guideUpdatedAtUtc?: string | null;
  channels: Channel[];
  programs: EPGProgram[];
  epgChannelDisplayNames: Record<string, string>;
  epgNormalizedNameMap: Record<string, string>;
}

export interface WatchSession {
  isArchive?: boolean;
  sessionId?: string;
  channelId: string;
  canonicalChannelId?: string;
  channelName: string;
  baseChannelName?: string;
  channelGroup: string;
  selectedAtUtc?: string;
  playbackStartedAtUtc?: string;
  startTimeUtc: string; // ISO String
  endTimeUtc: string;   // ISO String
  bytesConsumed: number;
  bytesSource?: 'network' | 'direct-estimate' | 'unavailable-proxy' | 'legacy' | 'proxy';
  playingDurationMs?: number;
  bufferingDurationMs?: number;
  startupLatencyMs?: number;
  stallCount?: number;
  stallDurationMs?: number;
  failureReason?: string;
  streamMode?: string;
  qualityLabel?: string;
}

export type PlaybackSessionEvent =
  | {
      type: 'playing';
      atUtc: string;
      startupLatencyMs: number;
      streamMode: string;
    }
  | {
      type: 'stalled';
      continuation?: boolean;
      atUtc: string;
    }
  | {
      type: 'buffering-start' | 'paused' | 'ended';
      atUtc: string;
    }
  | {
      type: 'metrics';
      atUtc: string;
      videoHeight?: number;
      videoCodec?: string;
      audioCodec?: string;
      fps?: number;
      droppedFrames?: number;
      totalVideoFrames?: number;
      adaptiveBufferLevel?: AdaptiveBufferLevel;
      fallbackCount?: number;
      timeshiftUsed?: boolean;
      splitViewUsed?: boolean;
      fullscreenUsed?: boolean;
      pipUsed?: boolean;
    }
  | {
      type: 'failure';
      atUtc: string;
      reason: string;
    };

export interface StorageInfo {
  dataDir: string;
  settingsFile: string;
  cacheFile: string;
  historyFile: string;
  settingsBytes: number;
  cacheBytes: number;
  historyBytes: number;
  cacheUpdatedAtUtc: string;
  historyUpdatedAtUtc: string;
  databaseBytes?: number;
  recoveryNotice?: { message: string; quarantinedPath?: string } | null;
  migrationStatus: MigrationStatus;
}

export interface StorageHealth {
  healthy: boolean;
  databaseBytes: number;
  recoveryNotice?: string | null;
}

export type LocalSourceKind = 'playlist' | 'guide';

export interface LocalSourceResult {
  ok: boolean;
  url?: string;
  name?: string;
  canceled?: boolean;
  error?: string;
}

export type SourceDownloadErrorCode = 'too-large' | 'timeout' | 'unauthorized' | 'forbidden' | 'not-found' | 'http' | 'network' | 'invalid';

export type SourceDownloadResult =
  | { ok: true; notModified: false; text: string; etag?: string; lastModified?: string }
  | { ok: true; notModified: true }
  | { ok: false; code: SourceDownloadErrorCode };

export type PowerState = 'suspend' | 'resume';

export interface ParentalPinResult {
  ok: boolean;
  error?: 'invalid-current' | 'invalid-format' | 'locked';
  /** The stored PIN cannot be read: only setting a new PIN (without currentPin) is accepted. */
  damaged?: boolean;
}

export interface ParentalPinVerifyResult {
  ok: boolean;
  lockedForMs?: number;
  /** The stored PIN cannot be read; verification always fails until a new PIN is set. */
  damaged?: boolean;
}

export type SettingsPatch = Partial<Pick<AppSettings,
  'volume' | 'appearance' | 'language' | 'liveTimeshiftEnabled' | 'discordRpcEnabled' | 'discordShowChannel' |
  'discordShowProgram' | 'discordShowArtwork' | 'telemetryConsent' | 'telemetryEnabled' | 'crashReportsEnabled' |
  'reduceVisualEffects' | 'videoFit' | 'hiddenGroupKeys' | 'hiddenChannelIds' | 'groupOrder'>>;

export interface Reminder {
  id: string;
  channelId: string;
  programmeStartUtc: string;
  programmeTitle: string;
  leadMinutes: 0 | 5 | 10 | 15 | 30;
  notifiedAtUtc?: string;
}

export interface RecordingEntry {
  id: string;
  name: string;
  bytes: number;
  modifiedAtUtc: string;
  status: 'ready' | 'missing' | 'failed';
}

export type UpdateStatus = 'idle' | 'unsupported' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'downloaded' | 'installing' | 'error';

export interface UpdateCheckResult {
  status: UpdateStatus;
  target: '' | 'nsis' | 'portable' | 'release-page';
  version: string;
  notes: string;
  progress: number;
  message: string;
}
// Extend global window interface for Electron preload IPC handlers
declare global {
  interface Window {
    electron: {
      platform: string;
      loadSettings: () => Promise<AppSettings>;
      saveSettings: (settings: AppSettings, preservePlaylists?: boolean) => Promise<boolean>;
      patchSettings: (patch: SettingsPatch) => Promise<{ ok: boolean; settings?: AppSettings; revision?: number; error?: string }>;
      loadCache: (playlistId?: string) => Promise<CacheSnapshot | null>;
      saveCache: (snapshot: CacheSnapshot, playlistId?: string) => Promise<boolean>;
      /** UTF-8 JSON of a CacheSnapshot. An omitted id means the active playlist.
       *  Resolves null only when no cache exists; rejects when a saved cache cannot be read. */
      loadCacheBytes: (playlistId?: string) => Promise<Uint8Array | null>;
      /** The buffer is transferred to the data worker. */
      saveCacheBytes: (bytes: Uint8Array, playlistId?: string) => Promise<boolean>;
      loadHistory: () => Promise<WatchSession[]>;
      pruneHistory: (beforeUtcIso: string) => Promise<boolean>;
      getStorageHealth: () => Promise<StorageHealth>;
      /** Without currentPin, a new PIN is accepted only when the stored PIN is damaged. */
      setParentalPin: (request: { currentPin?: string; newPin: string | null }) => Promise<ParentalPinResult>;
      verifyParentalPin: (pin: string) => Promise<ParentalPinVerifyResult>;
      selectLocalSource: (kind: LocalSourceKind) => Promise<LocalSourceResult>;
      approveDroppedSource: (file: File, kind: LocalSourceKind) => Promise<LocalSourceResult>;
      downloadSourceText: (url: string, validators?: { etag?: string; lastModified?: string }) => Promise<SourceDownloadResult>;
      setAlwaysOnTop: (enabled: boolean) => Promise<boolean>;
      onPowerStateChange: (callback: (state: PowerState) => void) => () => void;
      saveHistory: (sessions: WatchSession[]) => Promise<boolean>;
      appendHistory: (session: WatchSession) => Promise<boolean>;
      getStorageInfo: () => Promise<StorageInfo>;
      clearCache: () => Promise<boolean>;
    clearHistory: () => Promise<boolean>;
    loadReminders: () => Promise<Reminder[]>;
    saveReminders: (reminders: Reminder[]) => Promise<boolean>;
    onReminderNotification: (callback: (reminder: Reminder & { openChannel?: boolean; title?: string; body?: string }) => void) => () => void;
      selectRecordingDirectory: () => Promise<string | null>;
      openRecordingDirectory: () => Promise<{ ok: boolean; path?: string; error?: string }>;
      getAppVersion: () => Promise<string>;
      getAppUpdateState: () => Promise<UpdateCheckResult>;
      checkForUpdates: () => Promise<UpdateCheckResult>;
      downloadUpdate: () => Promise<UpdateCheckResult>;
      installUpdate: () => Promise<UpdateCheckResult>;
      getPendingInstalledRelease: () => Promise<string | null>;
      getInstalledReleaseNotes: () => Promise<string | null>;
      acknowledgeInstalledRelease: () => Promise<void>;
      openInstalledReleasePage: () => Promise<boolean>;
      onUpdateStatus: (callback: (state: UpdateCheckResult) => void) => () => void;
      openExternalUrl: (url: string) => Promise<boolean>;
      exportBackup: (password: string) => Promise<BackupResult>;
      importBackup: (password: string) => Promise<BackupResult>;
      capturePlaybackFrame: (request: { bounds?: { x: number; y: number; width: number; height: number }; pngDataUrl?: string; channelName: string }) => Promise<RecordingResult>;
      copyStatisticsCard: (request: { pngBytes: Uint8Array }) => Promise<RecordingResult>;
      saveStatisticsCard: (request: { pngBytes: Uint8Array; suggestedName: string }) => Promise<RecordingResult>;
      copyText: (value: string) => Promise<boolean>;
      startSourceRecording: (request: { sourceUrl: string; channelName: string; relayId?: string | null }) => Promise<RecordingResult>;
      stopSourceRecording: () => Promise<RecordingState>;
    getRecordingState: () => Promise<RecordingState>;
    listRecordings: () => Promise<RecordingEntry[]>;
    getRecordingPlaybackUrl: (id: string) => Promise<{ ok: boolean; url?: string; error?: string }>;
    getRecordingThumbnail: (id: string) => Promise<{ ok: boolean; dataUrl?: string; error?: string }>;
    startRecordingPlayback: (id: string, position?: number) => Promise<{ ok: boolean; url?: string; error?: string }>;
    renameRecording: (request: { id: string; name: string }) => Promise<{ ok: boolean; id?: string; error?: string }>;
    deleteRecording: (id: string) => Promise<{ ok: boolean; error?: string }>;
    getDiagnostics: () => Promise<Record<string, unknown>>;
    exportDiagnostics: () => Promise<{ ok: boolean; canceled?: boolean }>;
    getTelemetryPromptEligible: () => Promise<boolean>;
    getTelemetryPreview: () => Promise<TelemetrySamplePreview>;
    updateTelemetryContext: (context: TelemetryContextUpdate) => Promise<boolean>;
    setTelemetryPlaybackState: (state: { playing: boolean; bytesSource?: WatchSession['bytesSource'] }) => Promise<boolean>;
    recordTelemetryPlaybackBytes: (sessionId: string, bytes: number, source: WatchSession['bytesSource']) => Promise<boolean>;
    recordTelemetryPlaybackSession: (summary: TelemetryPlaybackSummary) => Promise<boolean>;
    recordTelemetryFeatureEvent: (feature: TelemetryFeatureEvent) => Promise<boolean>;
    reportTelemetryCrash: (crash: TelemetryCrashInput) => Promise<boolean>;
      onRecordingStateChange: (callback: (state: RecordingState) => void) => () => void;
      testXtream: (source: PlaylistSource) => Promise<XtreamAccount>;
      loadXtream: (sourceId: string) => Promise<{ channels: Channel[]; account: XtreamAccount }>;
      xtreamArchiveUrl: (sourceId: string, streamId: string, startUtc: string, durationMinutes: number) => Promise<string>;
      downloadText: (url: string) => Promise<string>;
      fetchMediaArtwork: (url: string) => Promise<{ ok: boolean; dataUrl?: string; mimeType?: string }>;
      getPlaybackEngines: () => Promise<Array<'direct' | 'ffmpeg' | 'libvlc'>>;
      startVlcProxy: (url: string, options?: { mode?: 'copy' | 'hardware' | 'libvlc'; relayId?: string | null }) => Promise<{ ok: boolean; url?: string; proxyId?: string; errorCode?: PlaybackFailureCode; error?: string }>;
      stopVlcProxy: (proxyId?: string) => Promise<boolean>;
      getProxyTraffic: () => Promise<number>;
      startPlaybackRelay: (url: string, autoReconnect?: boolean) => Promise<PlaybackRelayResult>;
      stopPlaybackRelay: (relayId?: string | null) => Promise<boolean>;
      getPlaybackRelayTraffic: (relayId?: string | null) => Promise<number>;
      setPlaybackActive: (active: boolean) => Promise<boolean>;
      setWindowFullscreen: (active: boolean) => Promise<boolean>;
      focusAppWindow: () => Promise<boolean>;
      onWindowFullscreenChange: (callback: (active: boolean) => void) => () => void;
      setDiscordActivity: (channelName: string, startTimeIso: string, logoUrl?: string, programTitle?: string) => Promise<boolean>;
      clearDiscordActivity: () => Promise<boolean>;
      onAppBeforeClose: (callback: () => void) => () => void;
      confirmAppClose: () => void;
      cancelAppClose: () => void;
    };
  }
}
