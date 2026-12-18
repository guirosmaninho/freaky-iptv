import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppLanguage, AppSettings, TelemetryConsent, UiTheme, VideoFit } from '../types';
import { setAppLanguage } from '../services/i18n';
import { globalEngineMode, saveGlobalEngine, type EngineMode } from '../services/engineFallback';
import { playbackOptions, type PlaybackOptions } from '../services/playbackOptions';
import { getActivePlaylist, type PlaylistSelection } from '../services/playlistSources';
import { appendOpenedReviewId, normalizeOpenedReviewIds } from '../services/reviewCalculator';
import {
  DEFAULT_APP_BEHAVIOUR, DEFAULT_DISPLAY_PREFERENCES, DEFAULT_QUALITY_MAPPINGS, normalizeDisplayPreferences, normalizeQualityMappings,
  type DisplayPreferences
} from '../services/settingsValidation';
import { errorNotice, type Notice } from '../services/notices';

const VOLUME_PERSIST_DEBOUNCE_MS = 400;
const DEFAULT_DISCORD_CLIENT_ID = '1514411481259577364';

/** The Settings screen's save payload (structurally SettingsTab's SettingsSavePayload). */
export interface PreferencePayload extends PlaylistSelection {
  playlistUrl: string;
  epgUrl: string;
  qualityMappings: Record<string, string>;
  autoRefreshHours: number;
  autoplayLastChannel: boolean;
  globalEngine: EngineMode;
  playback: PlaybackOptions;
  liveTimeshiftEnabled: boolean;
  historyRetentionDays: number;
  discordRpcEnabled: boolean;
  discordShowChannel: boolean;
  discordShowProgram: boolean;
  discordShowArtwork: boolean;
  discordClientId: string;
  appearance: UiTheme;
  language: AppLanguage;
  recordingDirectory: string;
  telemetryEnabled: boolean;
  crashReportsEnabled: boolean;
  reduceVisualEffects?: boolean;
  videoFit?: VideoFit;
  hiddenGroupKeys?: string[];
  hiddenChannelIds?: string[];
  groupOrder?: string[];
}

export type DisplayPatch = Partial<DisplayPreferences>;

const resolveTheme = (appearance: UiTheme) => appearance === 'system'
  ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  : appearance;

const applyThemeToDocument = (appearance: UiTheme) => {
  const resolved = resolveTheme(appearance);
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
};

const displayFields = (payload: Partial<PreferencePayload>): DisplayPatch => {
  const patch: DisplayPatch = {};
  if (payload.reduceVisualEffects !== undefined) patch.reduceVisualEffects = payload.reduceVisualEffects;
  if (payload.videoFit !== undefined) patch.videoFit = payload.videoFit;
  if (payload.hiddenGroupKeys !== undefined) patch.hiddenGroupKeys = payload.hiddenGroupKeys;
  if (payload.hiddenChannelIds !== undefined) patch.hiddenChannelIds = payload.hiddenChannelIds;
  if (payload.groupOrder !== undefined) patch.groupOrder = payload.groupOrder;
  return patch;
};

/**
 * Persisted preferences: loading, the Settings save, small immediate patches
 * (volume, favourites, display), the dirty flag and theme/language effects.
 * Values that are changed in quick succession (volume, favourites, recents,
 * review ids, display lists) are read from refs so saves never use stale copies.
 */
/** The host could not read the stored PIN record: the lock stays on until a new PIN is set (contract C2). */
const isParentalLockDamaged = (settings: AppSettings & { readonly parentalLockDamaged?: boolean }) =>
  settings.parentalLockDamaged === true;

export function useSettingsStore(notify: (notice: Notice) => void) {
  const [volume, setVolume] = useState(80);
  const [favoriteChannelIds, setFavoriteChannelIds] = useState<Set<string>>(() => new Set());
  const [recentChannelIds, setRecentChannelIds] = useState<string[]>([]);
  const [qualityMappings, setQualityMappings] = useState<Record<string, string>>(DEFAULT_QUALITY_MAPPINGS);
  const [autoRefreshHours, setAutoRefreshHours] = useState(DEFAULT_APP_BEHAVIOUR.autoRefreshHours);
  const [autoplayLastChannel, setAutoplayLastChannel] = useState(DEFAULT_APP_BEHAVIOUR.autoplayLastChannel);
  const [playback, setPlayback] = useState(() => playbackOptions());
  const [globalEngine, setGlobalEngine] = useState(globalEngineMode);
  const [liveTimeshiftEnabled, setLiveTimeshiftEnabled] = useState(DEFAULT_APP_BEHAVIOUR.liveTimeshiftEnabled);
  const [historyRetentionDays, setHistoryRetentionDays] = useState(DEFAULT_APP_BEHAVIOUR.historyRetentionDays);
  const [appearance, setAppearance] = useState<UiTheme>('system');
  const [language, setLanguage] = useState<AppLanguage>('system');
  const [recordingDirectory, setRecordingDirectory] = useState('');
  const [display, setDisplay] = useState<DisplayPreferences>(() => ({ ...DEFAULT_DISPLAY_PREFERENCES }));
  const [parentalLockEnabled, setParentalLockEnabled] = useState(false);
  const [parentalLockDamaged, setParentalLockDamaged] = useState(false);
  const [settingsDirty, setSettingsDirty] = useState(false);

  // Discord settings (defaults: everything shown).
  const [discordRpcEnabled, setDiscordRpcEnabled] = useState(true);
  const [discordShowChannel, setDiscordShowChannel] = useState(true);
  const [discordShowProgram, setDiscordShowProgram] = useState(true);
  const [discordShowArtwork, setDiscordShowArtwork] = useState(true);
  const [discordClientId, setDiscordClientId] = useState(DEFAULT_DISCORD_CLIENT_ID);

  // Anonymous opt-in telemetry settings
  const [telemetryConsent, setTelemetryConsent] = useState<TelemetryConsent>('undecided');
  const [telemetryEnabled, setTelemetryEnabled] = useState(false);
  const [crashReportsEnabled, setCrashReportsEnabled] = useState(false);
  const [showTelemetryPrompt, setShowTelemetryPrompt] = useState(false);
  const [savingTelemetryConsent, setSavingTelemetryConsent] = useState(false);

  const [openedReviewIds, setOpenedReviewIds] = useState<string[]>([]);
  const [dismissedReviewIds, setDismissedReviewIds] = useState<string[]>([]);

  const volumeRef = useRef(80);
  const favoritesRef = useRef<Set<string>>(favoriteChannelIds);
  const recentsRef = useRef<string[]>([]);
  const displayRef = useRef<DisplayPreferences>(display);
  const openedReviewIdsRef = useRef<string[]>([]);
  const dismissedReviewIdsRef = useRef<string[]>([]);
  const volumeSaveTimerRef = useRef<number | null>(null);
  const pendingVolumeSaveRef = useRef<(() => Promise<void>) | null>(null);
  const notifyRef = useRef(notify);

  useEffect(() => {
    notifyRef.current = notify;
  }, [notify]);

  useEffect(() => {
    void setAppLanguage(language).catch(() => notifyRef.current(errorNotice('Unable to load the application language.')));
  }, [language]);

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const applyAppearance = () => applyThemeToDocument(appearance);
    applyAppearance();
    if (appearance !== 'system') return;
    media.addEventListener('change', applyAppearance);
    return () => media.removeEventListener('change', applyAppearance);
  }, [appearance]);

  // Components and stylesheets read the preference from the root element.
  useEffect(() => {
    document.documentElement.dataset.visualEffects = display.reduceVisualEffects ? 'reduced' : 'full';
  }, [display.reduceVisualEffects]);

  /** Applies the theme of the last saved settings (after discarding a Settings preview). */
  const applySavedAppearance = useCallback(() => applyThemeToDocument(appearance), [appearance]);

  const updateFavorites = useCallback((update: (current: Set<string>) => Set<string>) => {
    const next = update(favoritesRef.current);
    favoritesRef.current = next;
    setFavoriteChannelIds(next);
    return next;
  }, []);

  const updateRecents = useCallback((update: (current: string[]) => string[]) => {
    const next = update(recentsRef.current);
    recentsRef.current = next;
    setRecentChannelIds(next);
    return next;
  }, []);

  const applyDisplay = useCallback((patch: DisplayPatch) => {
    const next = { ...displayRef.current, ...patch };
    displayRef.current = next;
    setDisplay(next);
    return next;
  }, []);

  /** Theme and language first: the startup screen is translated before the rest loads. */
  const applyLoadedLanguage = useCallback(async (settings: AppSettings) => {
    setAppearance(settings.appearance || 'system');
    setLanguage(settings.language || 'system');
    await setAppLanguage(settings.language || 'system');
  }, []);

  const applyLoadedSettings = useCallback((settings: AppSettings) => {
    volumeRef.current = settings.volume !== undefined ? settings.volume : 80;
    setVolume(volumeRef.current);
    favoritesRef.current = new Set(settings.favoriteChannelIds || []);
    setFavoriteChannelIds(favoritesRef.current);
    recentsRef.current = settings.recentlyViewedChannelIds || [];
    setRecentChannelIds(recentsRef.current);
    const mappings = normalizeQualityMappings(settings.qualityMappings || DEFAULT_QUALITY_MAPPINGS);
    setQualityMappings(mappings);
    const behaviour = {
      autoRefreshHours: settings.autoRefreshHours ?? DEFAULT_APP_BEHAVIOUR.autoRefreshHours,
      autoplayLastChannel: settings.autoplayLastChannel ?? DEFAULT_APP_BEHAVIOUR.autoplayLastChannel,
      liveTimeshiftEnabled: settings.liveTimeshiftEnabled ?? DEFAULT_APP_BEHAVIOUR.liveTimeshiftEnabled,
      historyRetentionDays: settings.historyRetentionDays ?? DEFAULT_APP_BEHAVIOUR.historyRetentionDays
    };
    setAutoRefreshHours(behaviour.autoRefreshHours);
    setAutoplayLastChannel(behaviour.autoplayLastChannel);
    setLiveTimeshiftEnabled(behaviour.liveTimeshiftEnabled);
    setHistoryRetentionDays(behaviour.historyRetentionDays);
    setPlayback(playbackOptions(settings));
    setRecordingDirectory(settings.recordingDirectory || '');
    const display = normalizeDisplayPreferences(settings);
    displayRef.current = display;
    setDisplay(display);
    setParentalLockEnabled(settings.parentalLockEnabled === true || isParentalLockDamaged(settings));
    setParentalLockDamaged(isParentalLockDamaged(settings));
    openedReviewIdsRef.current = normalizeOpenedReviewIds(settings.openedReviewIds);
    setOpenedReviewIds(openedReviewIdsRef.current);
    dismissedReviewIdsRef.current = normalizeOpenedReviewIds(settings.dismissedReviewIds);
    setDismissedReviewIds(dismissedReviewIdsRef.current);
    setDiscordRpcEnabled(settings.discordRpcEnabled !== undefined ? settings.discordRpcEnabled : true);
    setDiscordShowChannel(settings.discordShowChannel !== undefined ? settings.discordShowChannel : true);
    setDiscordShowProgram(settings.discordShowProgram !== false);
    setDiscordShowArtwork(settings.discordShowArtwork !== false);
    setDiscordClientId(settings.discordClientId || DEFAULT_DISCORD_CLIENT_ID);
    setTelemetryConsent(settings.telemetryConsent || 'undecided');
    setTelemetryEnabled(settings.telemetryEnabled === true);
    setCrashReportsEnabled(settings.crashReportsEnabled === true);
    return { mappings, display, ...behaviour };
  }, []);

  /**
   * Full settings save. Volume, favourites, recents and review ids come from
   * their latest values; `payload` carries a Settings screen save.
   */
  const saveSettings = useCallback(async (options: {
    lastChannelId: string;
    mappings: Record<string, string>;
    payload?: Partial<PreferencePayload>;
    selection?: PlaylistSelection;
  }) => {
    const { payload } = options;
    const sources = options.selection ?? (payload?.playlists && payload.activePlaylistId
      ? { playlists: payload.playlists, activePlaylistId: payload.activePlaylistId }
      : null);
    if (!sources) throw new Error('Failed to save settings.');
    const source = getActivePlaylist(sources);
    const settings: AppSettings = {
      ...sources,
      ...(payload?.playback ?? playback),
      playlistUrl: source.playlistUrl,
      epgUrl: source.epgUrl,
      volume: volumeRef.current,
      favoriteChannelIds: Array.from(favoritesRef.current),
      recentlyViewedChannelIds: recentsRef.current,
      lastPlayedChannelId: options.lastChannelId,
      qualityMappings: normalizeQualityMappings(options.mappings),
      autoRefreshHours: payload?.autoRefreshHours ?? autoRefreshHours,
      autoplayLastChannel: payload?.autoplayLastChannel ?? autoplayLastChannel,
      liveTimeshiftEnabled: payload?.liveTimeshiftEnabled ?? liveTimeshiftEnabled,
      historyRetentionDays: payload?.historyRetentionDays ?? historyRetentionDays,
      discordRpcEnabled: payload?.discordRpcEnabled ?? discordRpcEnabled,
      discordShowChannel: payload?.discordShowChannel ?? discordShowChannel,
      discordShowProgram: payload?.discordShowProgram ?? discordShowProgram,
      discordShowArtwork: payload?.discordShowArtwork ?? discordShowArtwork,
      discordClientId: payload?.discordClientId ?? discordClientId,
      appearance: payload?.appearance ?? appearance,
      language: payload?.language ?? language,
      recordingDirectory: payload?.recordingDirectory ?? recordingDirectory,
      recordingMode: 'source-mkv',
      openedReviewIds: openedReviewIdsRef.current,
      dismissedReviewIds: dismissedReviewIdsRef.current,
      telemetryConsent: payload?.telemetryEnabled !== undefined || payload?.crashReportsEnabled !== undefined
        ? (telemetryConsent === 'undecided' ? (payload.telemetryEnabled || payload.crashReportsEnabled ? 'accepted' : 'declined') : telemetryConsent)
        : telemetryConsent,
      telemetryEnabled: payload?.telemetryEnabled ?? telemetryEnabled,
      crashReportsEnabled: payload?.crashReportsEnabled ?? crashReportsEnabled,
      // Display lists change through patches; a full save only carries them from the Settings screen.
      ...(payload ? displayFields(payload) : {})
    };
    if (!await window.electron.saveSettings(settings, !payload?.playlists)) throw new Error('Failed to save settings.');
  }, [appearance, autoRefreshHours, autoplayLastChannel, crashReportsEnabled, discordClientId, discordRpcEnabled, discordShowArtwork,
    discordShowChannel, discordShowProgram, historyRetentionDays, language, liveTimeshiftEnabled, playback, recordingDirectory,
    telemetryConsent, telemetryEnabled]);

  /** Adopt the values of a successful Settings save. */
  const applySavedPreferences = useCallback((payload: PreferencePayload) => {
    setAutoRefreshHours(payload.autoRefreshHours);
    setAutoplayLastChannel(payload.autoplayLastChannel);
    saveGlobalEngine(payload.globalEngine);
    setGlobalEngine(payload.globalEngine);
    setPlayback(payload.playback);
    setLiveTimeshiftEnabled(payload.liveTimeshiftEnabled);
    setHistoryRetentionDays(payload.historyRetentionDays);
    setDiscordRpcEnabled(payload.discordRpcEnabled);
    setDiscordShowChannel(payload.discordShowChannel);
    setDiscordShowProgram(payload.discordShowProgram);
    setDiscordShowArtwork(payload.discordShowArtwork);
    setDiscordClientId(payload.discordClientId);
    setAppearance(payload.appearance);
    setLanguage(payload.language);
    setRecordingDirectory(payload.recordingDirectory);
    if (telemetryConsent === 'undecided') {
      setTelemetryConsent(payload.telemetryEnabled || payload.crashReportsEnabled ? 'accepted' : 'declined');
    }
    setTelemetryEnabled(payload.telemetryEnabled);
    setCrashReportsEnabled(payload.crashReportsEnabled);
    const display = displayFields(payload);
    if (Object.keys(display).length) applyDisplay(display);
  }, [applyDisplay, telemetryConsent]);

  /** Immediate display preference change (visibility lists, video fit, effects). */
  const patchDisplay = useCallback(async (patch: DisplayPatch | ((current: DisplayPreferences) => DisplayPatch)) => {
    const changes = typeof patch === 'function' ? patch(displayRef.current) : patch;
    applyDisplay(changes);
    const result = await window.electron.patchSettings(changes);
    if (!result.ok) throw new Error(result.error || 'Failed to save settings.');
  }, [applyDisplay]);

  /** The lock is changed in Settings through the bridge; re-read the derived flag. */
  const refreshParentalLock = useCallback(async () => {
    try {
      const settings = await window.electron.loadSettings();
      const damaged = isParentalLockDamaged(settings);
      // A damaged PIN record keeps the lock on (contract C2).
      const enabled = settings.parentalLockEnabled === true || damaged;
      setParentalLockEnabled(enabled);
      setParentalLockDamaged(damaged);
      return enabled;
    } catch {
      // Fail closed: an unreadable state keeps hidden channels behind the PIN.
      setParentalLockEnabled(true);
      return true;
    }
  }, []);

  const flushPendingVolumeSave = useCallback(async () => {
    if (volumeSaveTimerRef.current !== null) {
      window.clearTimeout(volumeSaveTimerRef.current);
      volumeSaveTimerRef.current = null;
    }
    const save = pendingVolumeSaveRef.current;
    pendingVolumeSaveRef.current = null;
    if (save) await save();
  }, []);

  const changeVolume = useCallback((newVol: number) => {
    volumeRef.current = newVol;
    setVolume(newVol);
    pendingVolumeSaveRef.current = async () => {
      const result = await window.electron.patchSettings({ volume: newVol });
      if (!result.ok) throw new Error(result.error || 'Failed to save volume.');
    };
    if (volumeSaveTimerRef.current !== null) window.clearTimeout(volumeSaveTimerRef.current);
    volumeSaveTimerRef.current = window.setTimeout(() => {
      void flushPendingVolumeSave().catch(err => console.error('Failed to save volume:', err));
    }, VOLUME_PERSIST_DEBOUNCE_MS);
  }, [flushPendingVolumeSave]);

  useEffect(() => () => {
    if (volumeSaveTimerRef.current !== null) {
      window.clearTimeout(volumeSaveTimerRef.current);
      volumeSaveTimerRef.current = null;
    }
  }, []);

  const decideTelemetryConsent = useCallback(async (accepted: boolean) => {
    setSavingTelemetryConsent(true);
    try {
      const nextConsent: TelemetryConsent = accepted ? 'accepted' : 'declined';
      const result = await window.electron.patchSettings({
        telemetryConsent: nextConsent,
        telemetryEnabled: accepted,
        crashReportsEnabled: accepted
      });
      if (result.ok) {
        setTelemetryConsent(nextConsent);
        setTelemetryEnabled(accepted);
        setCrashReportsEnabled(accepted);
        setShowTelemetryPrompt(false);
      }
    } finally {
      setSavingTelemetryConsent(false);
    }
  }, []);

  const markReviewOpened = useCallback((key: string) => {
    openedReviewIdsRef.current = appendOpenedReviewId(openedReviewIdsRef.current, key);
    setOpenedReviewIds(openedReviewIdsRef.current);
  }, []);

  const markReviewDismissed = useCallback((key: string) => {
    dismissedReviewIdsRef.current = appendOpenedReviewId(dismissedReviewIdsRef.current, key);
    setDismissedReviewIds(dismissedReviewIdsRef.current);
  }, []);

  return {
    volume, favoriteChannelIds, recentChannelIds, qualityMappings, autoRefreshHours, autoplayLastChannel, playback, globalEngine,
    liveTimeshiftEnabled, historyRetentionDays, appearance, language, recordingDirectory, display, parentalLockEnabled,
    parentalLockDamaged, settingsDirty, discordRpcEnabled, discordShowChannel, discordShowProgram, discordShowArtwork, discordClientId,
    telemetryConsent, telemetryEnabled, crashReportsEnabled, showTelemetryPrompt, savingTelemetryConsent,
    openedReviewIds, dismissedReviewIds,
    setQualityMappings, setSettingsDirty, setShowTelemetryPrompt,
    applyLoadedLanguage, applyLoadedSettings, applySavedPreferences, applySavedAppearance, saveSettings, patchDisplay,
    refreshParentalLock, updateFavorites, updateRecents, changeVolume, flushPendingVolumeSave, decideTelemetryConsent,
    markReviewOpened, markReviewDismissed
  };
}

export type SettingsStore = ReturnType<typeof useSettingsStore>;
