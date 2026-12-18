import { playbackOptionLabels, type PlaybackOptions } from '../services/playbackOptions';
import { useAvailableEngines } from '../hooks/useAvailableEngines';
import type { EngineMode } from '../services/engineFallback';
import { useI18n } from '../hooks/useI18n';
import type { TranslationParams } from '../services/i18n';
import { useConfirm } from '../hooks/useConfirm';
import React, { useEffect, useMemo, useState } from 'react';
import type { AppLanguage, MigrationStatus, PlaylistSource, StorageHealth, StorageInfo, TelemetrySamplePreview, UiTheme, VideoFit } from '../types';
import { formatBytes, formatDateTime } from '../services/localeFormat';
import { plural } from '../services/plural';
import { DiagnosticsTab } from './DiagnosticsTab';
import { NumberField, SettingsSection, StatusRow } from './settings/SettingsFields';
import { PlaylistSettings } from './settings/PlaylistSettings';
import { ParentalLockSection } from './settings/ParentalLockSection';
import { ParentalUnlockDialog } from './ParentalUnlockDialog';
import { sourceErrors } from './settings/sourceValidation';
import { createLocalSourceApproval, savedLocalSourceUrls } from './settings/localSourceApprovals';
import { getActivePlaylist, normalizeXtreamSource, type PlaylistSelection } from '../services/playlistSources';
import '../settings.css';
import {
  DEFAULT_QUALITY_MAPPINGS,
  findDuplicateQualityKeywords,
  normalizeQualityMappings
} from '../services/settingsValidation';

export interface SettingsSavePayload extends PlaylistSelection {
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
  reduceVisualEffects: boolean;
  videoFit: VideoFit;
  /** Present (empty) only when the user chose "Unhide all channels and groups". */
  hiddenGroupKeys?: string[];
  hiddenChannelIds?: string[];
}

interface SettingsTabProps {
  initialPlaylistSelection: PlaylistSelection;
  initialQualityMappings: Record<string, string>;
  initialAutoRefreshHours: number;
  initialAutoplayLastChannel: boolean;
  initialGlobalEngine: EngineMode;
  initialPlayback: PlaybackOptions;
  initialLiveTimeshiftEnabled: boolean;
  initialHistoryRetentionDays: number;
  initialDiscordRpcEnabled: boolean;
  initialDiscordShowChannel: boolean;
  initialDiscordShowProgram: boolean;
  initialDiscordShowArtwork: boolean;
  initialDiscordClientId: string;
  initialAppearance: UiTheme;
  initialLanguage: AppLanguage;
  initialRecordingDirectory: string;
  initialTelemetryEnabled: boolean;
  initialCrashReportsEnabled: boolean;
  initialReduceVisualEffects?: boolean;
  initialVideoFit?: VideoFit;
  initialHiddenGroupKeys?: readonly string[];
  initialHiddenChannelIds?: readonly string[];
  /** settings.parentalLockEnabled */
  parentalLockEnabled?: boolean;
  /** settings.parentalLockDamaged: the stored PIN could not be read. */
  parentalLockDamaged?: boolean;
  /** Called after a PIN is set or removed (the host saves it immediately). */
  onParentalLockChange?: (enabled: boolean) => void;
  /** From getStorageHealth(); shown under Advanced when present. */
  storageHealth?: StorageHealth | null;
  cacheStatus: string;
  guideStatus: string;
  statusText: string;
  isLoading: boolean;
  storageInfo: StorageInfo | null;
  favoritesCount: number;
  recentCount: number;
  /** Resolves false when the save was cancelled (for example, to keep a running recording). */
  onSave: (payload: SettingsSavePayload) => Promise<boolean | void>;
  onSaveAndRefresh: (payload: SettingsSavePayload) => Promise<boolean | void>;
  onTestSources: (playlistUrl: string, epgUrl: string) => Promise<string>;
  onClearCache: () => Promise<void>;
  onClearHistory: () => Promise<void>;
  onClearFavorites: () => Promise<void>;
  onClearRecents: () => Promise<void>;
  onImportBackup: (password: string) => Promise<boolean>;
  onDirtyChange?: (isDirty: boolean) => void;
}

const QUALITY_MAPPING_ORDER = ['4K', 'FHD', 'HEVC', 'HD', 'SD', 'Low', 'Backup'];
const SETTINGS_CATEGORIES = [
  ['sources', 'Sources'], ['playback', 'Playback'], ['appearance', 'Appearance'], ['privacy', 'Privacy'], ['advanced', 'Advanced']
] as const;

// The compact glass caches its backdrop while the player is still.
function refreshPlayerBackdrop() {
  document.querySelector('.player-shell--compact')?.dispatchEvent(new Event('glass-measure'));
}

export const SettingsTab: React.FC<SettingsTabProps> = (props) => {
  const { t, locale } = useI18n();
  const availableEngines = useAvailableEngines();
  const {
    initialPlaylistSelection, initialQualityMappings, initialAutoRefreshHours,
    initialAutoplayLastChannel, initialLiveTimeshiftEnabled, initialHistoryRetentionDays,
    initialDiscordRpcEnabled, initialDiscordShowChannel, initialDiscordShowProgram, initialDiscordShowArtwork, initialDiscordClientId,
    initialAppearance, initialLanguage, initialRecordingDirectory,
    initialTelemetryEnabled, initialCrashReportsEnabled, cacheStatus, guideStatus, statusText,
    isLoading, storageInfo, favoritesCount, recentCount, onSave, onSaveAndRefresh,
    onTestSources, onClearCache, onClearHistory, onClearFavorites, onClearRecents,
    onImportBackup, onDirtyChange,
    initialReduceVisualEffects = false, initialVideoFit = 'contain', initialHiddenGroupKeys, initialHiddenChannelIds,
    parentalLockEnabled = false, parentalLockDamaged = false, onParentalLockChange, storageHealth
  } = props;
  const confirm = useConfirm();
  const [playlistSelection, setPlaylistSelection] = useState(initialPlaylistSelection);
  const [playlistFormReset, setPlaylistFormReset] = useState(0);
  const [qualityMappings, setQualityMappings] = useState(initialQualityMappings);
  const [autoRefreshHours, setAutoRefreshHours] = useState(initialAutoRefreshHours);
  const [autoplayLastChannel, setAutoplayLastChannel] = useState(initialAutoplayLastChannel);
  const [playback, setPlayback] = useState(props.initialPlayback);
  const [globalEngine, setGlobalEngine] = useState(props.initialGlobalEngine);
  const [liveTimeshiftEnabled, setLiveTimeshiftEnabled] = useState(initialLiveTimeshiftEnabled);
  const [historyRetentionDays, setHistoryRetentionDays] = useState(initialHistoryRetentionDays);
  const [discordRpcEnabled, setDiscordRpcEnabled] = useState(initialDiscordRpcEnabled);
  const [discordShowChannel, setDiscordShowChannel] = useState(initialDiscordShowChannel);
  const [discordShowProgram, setDiscordShowProgram] = useState(initialDiscordShowProgram);
  const [discordShowArtwork, setDiscordShowArtwork] = useState(initialDiscordShowArtwork);
  const [appearance, setAppearance] = useState<UiTheme>(initialAppearance);
  const [language, setLanguage] = useState<AppLanguage>(initialLanguage);
  const [recordingDirectory, setRecordingDirectory] = useState(initialRecordingDirectory);
  const [telemetryEnabled, setTelemetryEnabled] = useState(initialTelemetryEnabled);
  const [crashReportsEnabled, setCrashReportsEnabled] = useState(initialCrashReportsEnabled);
  const [reduceVisualEffects, setReduceVisualEffects] = useState(initialReduceVisualEffects);
  const [videoFit, setVideoFit] = useState<VideoFit>(initialVideoFit);
  const [unhideAll, setUnhideAll] = useState(false);
  const [lockEnabled, setLockEnabled] = useState(parentalLockEnabled);
  const [pinReplaced, setPinReplaced] = useState(false);
  const lockDamaged = parentalLockDamaged && !pinReplaced;
  const [unlockingForUnhide, setUnlockingForUnhide] = useState(false);
  const [telemetryPreview, setTelemetryPreview] = useState<TelemetrySamplePreview | null>(null);
  const [showTelemetryPreview, setShowTelemetryPreview] = useState(false);
  const [exportPassword, setExportPassword] = useState('');
  const [exportPasswordConfirmation, setExportPasswordConfirmation] = useState('');
  const [importPassword, setImportPassword] = useState('');
  const [category, setCategory] = useState('sources');
  // English catalogue key (or a message from elsewhere) and its values, translated when shown.
  const [message, setMessageState] = useState<{ key: string; params?: TranslationParams }>({ key: '' });
  const setMessage = (key: string, params?: TranslationParams) => setMessageState(params ? { key, params } : { key });
  const [isSaving, setIsSaving] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [isDirty, setIsDirty] = useState(false);

  const isApprovedLocalSource = useMemo(
    () => createLocalSourceApproval(savedLocalSourceUrls(initialPlaylistSelection.playlists)),
    [initialPlaylistSelection.playlists]
  );
  const hiddenCount = initialHiddenGroupKeys && initialHiddenChannelIds
    ? (unhideAll ? 0 : initialHiddenGroupKeys.length + initialHiddenChannelIds.length)
    : (unhideAll ? 0 : null);
  const normalizedMappings = useMemo(() => normalizeQualityMappings(qualityMappings), [qualityMappings]);
  const duplicateQualityKeywords = useMemo(() => findDuplicateQualityKeywords(normalizedMappings), [normalizedMappings]);
  const { playlists } = playlistSelection;
  const playlist = getActivePlaylist(playlistSelection);
  const { playlistUrl, epgUrl } = playlist;
  const canConnect = !Object.values(sourceErrors(playlist, true, isApprovedLocalSource)).some(Boolean);
  const invalidPlaylist = playlists.find(source => !source.name.trim() ||
    Object.values(sourceErrors(source, playlists.length > 1, isApprovedLocalSource)).some(Boolean));
  const hasValidationErrors = Boolean(invalidPlaylist || duplicateQualityKeywords.length > 0);
  const isBusy = isLoading || isSaving || isTesting;
  const statusMessage = invalidPlaylist && invalidPlaylist !== playlist
    ? t('Check the settings for {playlist}.', { playlist: invalidPlaylist.name.trim() || t('Unnamed playlist') })
    : t(message.key || (isDirty ? 'You have unsaved changes.' : ''), message.params);

  useEffect(refreshPlayerBackdrop, [category, playlist.id, playlist.type, playlistFormReset]);

  useEffect(() => {
    onDirtyChange?.(isDirty);
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!isDirty) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      onDirtyChange?.(false);
    };
  }, [isDirty, onDirtyChange]);

  useEffect(() => {
    const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    document.documentElement.dataset.theme = appearance === 'system' ? (isDark ? 'dark' : 'light') : appearance;
  }, [appearance]);

  const markDirty = () => setIsDirty(true);
  const change = <T,>(setter: React.Dispatch<React.SetStateAction<T>>, value: T) => {
    setter(value);
    markDirty();
  };

  const addPlaylist = () => {
    setMessage('');
    const saved = playlists.length === 1 && playlist.type !== 'xtream' && !playlistUrl.trim() ? [] : playlists;
    const source = { id: crypto.randomUUID(), name: t('Playlist {number}', { number: saved.length + 1 }), playlistUrl: '', epgUrl: '' };
    change<PlaylistSelection>(setPlaylistSelection, { playlists: [...saved, source], activePlaylistId: source.id });
  };

  const removePlaylist = () => {
    setMessage('');
    const remaining = playlists.filter(source => source.id !== playlist.id);
    const next = remaining.length ? remaining : [{ id: crypto.randomUUID(), name: t('Playlist {number}', { number: 1 }), playlistUrl: '', epgUrl: '' }];
    change(setPlaylistSelection, { playlists: next, activePlaylistId: next[0].id });
  };

  const changePlaylist = (changes: Partial<PlaylistSource>) => {
    setMessage('');
    // Never carry credentials or generated URLs into a different source type.
    const updated = changes.type
      ? { id: playlist.id, name: playlist.name, type: changes.type, playlistUrl: '', epgUrl: '' }
      : { ...playlist, ...changes };
    change(setPlaylistSelection, {
      ...playlistSelection,
      playlists: playlists.map(source => source.id === playlist.id ? updated : source)
    });
  };

  const buildPayload = (): SettingsSavePayload => {
    const normalized = playlists.map(source => {
      const trimmed = { ...source, name: source.name.trim(), playlistUrl: source.playlistUrl.trim(), epgUrl: source.epgUrl.trim() };
      return trimmed.type === 'xtream' ? normalizeXtreamSource(trimmed) : trimmed;
    });
    const active = getActivePlaylist({ playlists: normalized, activePlaylistId: playlist.id });
    return {
      activePlaylistId: playlist.id,
      playlists: normalized,
      playlistUrl: active.playlistUrl,
      epgUrl: active.epgUrl,
      qualityMappings: normalizedMappings,
      autoRefreshHours: Math.max(0, Math.min(168, Math.round(Number(autoRefreshHours) || 0))),
      autoplayLastChannel,
      globalEngine,
      playback,
      liveTimeshiftEnabled,
      historyRetentionDays: Math.max(0, Math.min(3650, Math.round(Number(historyRetentionDays) || 0))),
      discordRpcEnabled,
      discordShowChannel,
      discordShowProgram,
      discordShowArtwork,
      discordClientId: initialDiscordClientId.trim(),
      appearance,
      language,
      recordingDirectory,
      telemetryEnabled,
      crashReportsEnabled,
      reduceVisualEffects,
      videoFit,
      ...(unhideAll ? { hiddenGroupKeys: [], hiddenChannelIds: [] } : {})
    };
  };

  const save = async (syncAfterSave: boolean) => {
    if (hasValidationErrors) return setMessage('Fix the highlighted fields before continuing.');
    setIsSaving(true);
    setMessage('');
    try {
      const payload = buildPayload();
      // Cancelled: the draft stays as it is, unsaved.
      if (await (syncAfterSave ? onSaveAndRefresh(payload) : onSave(payload)) === false) return;
      setMessage(syncAfterSave ? 'Settings saved and sources synchronised.' : 'Settings saved.');
      setIsDirty(false);
      setUnhideAll(false);
    } catch {
      setMessage('Failed to save settings.');
    } finally {
      setIsSaving(false);
    }
  };

  const discard = () => {
    setPlaylistSelection(initialPlaylistSelection);
    setPlaylistFormReset(current => current + 1);
    setQualityMappings(initialQualityMappings);
    setAutoRefreshHours(initialAutoRefreshHours);
    setAutoplayLastChannel(initialAutoplayLastChannel);
    setGlobalEngine(props.initialGlobalEngine);
    setPlayback(props.initialPlayback);
    setLiveTimeshiftEnabled(initialLiveTimeshiftEnabled);
    setHistoryRetentionDays(initialHistoryRetentionDays);
    setDiscordRpcEnabled(initialDiscordRpcEnabled);
    setDiscordShowChannel(initialDiscordShowChannel);
    setDiscordShowProgram(initialDiscordShowProgram);
    setDiscordShowArtwork(initialDiscordShowArtwork);
    setAppearance(initialAppearance);
    setLanguage(initialLanguage);
    setRecordingDirectory(initialRecordingDirectory);
    setTelemetryEnabled(initialTelemetryEnabled);
    setCrashReportsEnabled(initialCrashReportsEnabled);
    setReduceVisualEffects(initialReduceVisualEffects);
    setVideoFit(initialVideoFit);
    setUnhideAll(false);
    setExportPassword('');
    setExportPasswordConfirmation('');
    setImportPassword('');
    setMessage('Changes discarded.');
    setIsDirty(false);
    onDirtyChange?.(false);
  };

  const testSources = async () => {
    if (!canConnect) return setMessage('Fix the highlighted fields before continuing.');
    setIsTesting(true);
    setMessage('');
    try {
      if (playlist.type === 'xtream') {
        const account = await window.electron.testXtream(normalizeXtreamSource(playlist));
        changePlaylist({ account });
        setMessage(account.status === 'Active' ? 'Connection successful.' : 'The Xtream account is inactive.');
      } else {
        setMessage(await onTestSources(playlistUrl.trim(), epgUrl.trim()));
      }
    } catch (error) {
      setMessage(error instanceof Error && error.name === 'GuideConnectionError' ? error.message : 'Source test failed.');
    } finally {
      setIsTesting(false);
    }
  };

  const chooseRecordingDirectory = async () => {
    const selected = await window.electron.selectRecordingDirectory();
    if (selected) change(setRecordingDirectory, selected);
  };

  const toggleTelemetryPreview = async () => {
    if (showTelemetryPreview) {
      setShowTelemetryPreview(false);
      return;
    }
    const preview = await window.electron.getTelemetryPreview();
    setTelemetryPreview(preview);
    setShowTelemetryPreview(true);
  };

  const runDestructiveAction = async (title: string, confirmLabel: string, action: () => Promise<void>, successMessage: string) => {
    if (!await confirm({ title, message: t('This action cannot be undone.'), confirmLabel, tone: 'danger' })) return;
    setIsSaving(true);
    setMessage('');
    try { await action(); setMessage(successMessage); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Action failed.'); }
    finally { setIsSaving(false); }
  };

  const exportBackup = async () => {
    if (exportPassword.length < 10) return setMessage('Backup password must contain at least 10 characters.');
    if (exportPassword !== exportPasswordConfirmation) return setMessage('Backup password confirmation does not match.');
    setIsSaving(true);
    try {
      const result = await window.electron.exportBackup(exportPassword);
      if (!result.ok && !result.canceled) throw new Error(result.error || 'Backup export failed.');
      if (result.ok) setMessage('Backup exported to {path}.', { path: result.path ?? '' });
      setExportPassword('');
      setExportPasswordConfirmation('');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Backup export failed.'); }
    finally { setIsSaving(false); }
  };

  const importBackup = async () => {
    if (importPassword.length < 10) return setMessage('Backup password must contain at least 10 characters.');
    if (isDirty && !await confirm({
      title: t('Discard unsaved settings changes and import this backup?'),
      confirmLabel: t('Import and merge backup'),
      tone: 'danger'
    })) return;
    setIsSaving(true);
    try {
      if (await onImportBackup(importPassword)) {
        setMessage('Backup imported. Sources are being synchronised.');
        setImportPassword('');
        setIsDirty(false);
        onDirtyChange?.(false);
        window.location.reload();
      }
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Backup import failed.'); }
    finally { setIsSaving(false); }
  };

  const confirmUnhideAll = async () => {
    if (!await confirm({
      title: t('Unhide all channels and groups?'),
      message: t('Hidden channels and groups appear again after you save.'),
      confirmLabel: t('Unhide all')
    })) return;
    setUnhideAll(true);
    markDirty();
  };

  const requestUnhideAll = () => {
    if (lockEnabled || lockDamaged) setUnlockingForUnhide(true);
    else void confirmUnhideAll();
  };

  const changeParentalLock = (enabled: boolean) => {
    setLockEnabled(enabled);
    setPinReplaced(true);
    onParentalLockChange?.(enabled);
  };

  return (
    <div className="animate-fade settings-page settings-page--grouped" onAnimationEnd={refreshPlayerBackdrop}>
      <header className="page-header settings-header">
        <h2>{t("Settings")}</h2>
        <div className="settings-save-bar">
          <span role="status" className={hasValidationErrors ? 'is-error' : ''}>{statusMessage}</span>
          <div>
            <button type="button" className="btn-secondary" onClick={discard} disabled={isBusy || !isDirty}>{t("Discard")}</button>
            <button type="button" className="btn-primary" onClick={() => void save(false)} disabled={isBusy || !isDirty || hasValidationErrors}>{t(isSaving ? 'Saving…' : 'Save changes')}</button>
          </div>
        </div>
      </header>

      <div className="settings-workspace">
        <nav className="settings-category-nav" aria-label={t("Settings categories")}>
          {SETTINGS_CATEGORIES.map(([item, label]) => <button type="button" key={item} className={category === item ? 'is-selected' : ''} aria-current={category === item ? 'page' : undefined} onClick={() => setCategory(item)}><strong>{t(label)}</strong></button>)}
        </nav>
        <div className="settings-category-panel" key={category} onScrollEnd={refreshPlayerBackdrop}>
      {category === 'sources' && <SettingsSection id="sources" title={t("Sources")}>
        <PlaylistSettings
          key={playlistFormReset} playlists={playlists} playlist={playlist} disabled={isBusy}
          onSelect={id => { setMessage(''); change(setPlaylistSelection, { ...playlistSelection, activePlaylistId: id }); }}
          onAdd={addPlaylist} onRemove={removePlaylist} onChange={changePlaylist}
          isApprovedLocalSource={isApprovedLocalSource}
        />
        <div className="settings-inline-fields">
          <NumberField zeroLabel={t("Off")} enabledValue={24} label={t("Refresh sources every (hours)")} value={autoRefreshHours} min={0} max={168} disabled={isBusy} onChange={(value) => change(setAutoRefreshHours, value)} />
        </div>
        <div className="settings-source-actions">
          <button type="button" className="btn-secondary" onClick={testSources} disabled={isBusy || !canConnect}>{t(isTesting ? 'Testing…' : 'Test connection')}</button>
          <button type="button" className="btn-secondary" onClick={() => void save(true)} disabled={isBusy || !canConnect || hasValidationErrors}>{t(isSaving ? 'Synchronising…' : 'Synchronise now')}</button>
        </div>
      </SettingsSection>}

      {category === 'playback' && <SettingsSection id="playback" title={t("Playback")}>
        <label className="settings-field">
          <span>{t('Default playback engine')}</span>
          <select className="text-input" value={globalEngine} disabled={isBusy}
            onChange={event => change(setGlobalEngine, event.target.value as EngineMode)}>
            <option value="auto">{t('Automatic')}</option>
            <option value="direct">{t('Direct')}</option>
            <option value="ffmpeg" disabled={!availableEngines.includes('ffmpeg')}>FFmpeg</option>
            <option value="libvlc" disabled={!availableEngines.includes('libvlc')}>LibVLC</option>
          </select>
        </label>
        {(Object.keys(playbackOptionLabels) as Array<keyof PlaybackOptions>).map(key => (
          <label key={key} className="settings-switch-row">
            <input type="checkbox" checked={playback[key]} disabled={isBusy}
              onChange={event => change(setPlayback, { ...playback, [key]: event.target.checked })} />
            <span><strong>{t(playbackOptionLabels[key])}</strong></span>
          </label>
        ))}
        <label className="settings-switch-row"><input type="checkbox" checked={autoplayLastChannel} onChange={(event) => change(setAutoplayLastChannel, event.target.checked)} disabled={isBusy} /><span><strong>{t("Play the last channel automatically")}</strong></span></label>
        <label className="settings-switch-row"><input type="checkbox" checked={liveTimeshiftEnabled} onChange={(event) => change(setLiveTimeshiftEnabled, event.target.checked)} disabled={isBusy} /><span><strong>{t("Keep live rewind buffer")}</strong></span></label>
        <label className="settings-field">
          <span>{t('Picture size')}</span>
          <select className="text-input" value={videoFit} disabled={isBusy}
            onChange={event => change(setVideoFit, event.target.value as VideoFit)}>
            <option value="contain">{t('Fit')}</option>
            <option value="cover">{t('Fill')}</option>
            <option value="fill">{t('Stretch')}</option>
          </select>
        </label>
      </SettingsSection>}

      {category === 'playback' && <SettingsSection id="recordings" title={t("Recordings")}>
        <label className="settings-field"><span>{t("Output folder")}</span><div className="settings-path-row"><input className="text-input" value={recordingDirectory} readOnly aria-label={t("Recording output folder")} /><button type="button" className="btn-secondary" onClick={chooseRecordingDirectory} disabled={isBusy}>{t("Choose")}</button><button type="button" className="btn-secondary" onClick={() => void window.electron.openRecordingDirectory()} disabled={isBusy}>{t("Open")}</button></div></label>

      </SettingsSection>}

      {category === 'appearance' && <SettingsSection id="appearance" title={t("Appearance")}>
        <fieldset className="segmented-control appearance-segmented appearance-radios" disabled={isBusy}>
          <legend className="sr-only">{t("Application appearance")}</legend>
          {(['system', 'light', 'dark'] as const).map(option => (
            <label key={option} className={appearance === option ? 'is-selected' : ''}>
              <input type="radio" name="settings-appearance" value={option} checked={appearance === option}
                onChange={() => change(setAppearance, option)} />
              <span>{t(option === 'system' ? 'Use system setting' : option === 'light' ? 'Light' : 'Dark')}</span>
            </label>
          ))}
        </fieldset>
        <label className="settings-switch-row"><input type="checkbox" checked={reduceVisualEffects} onChange={(event) => change(setReduceVisualEffects, event.target.checked)} disabled={isBusy} /><span><strong>{t('Reduce visual effects')}</strong></span></label>
        <label className="settings-field"><span>{t("Language")}</span><select className="text-input" value={language} onChange={(event) => change(setLanguage, event.target.value as AppLanguage)} disabled={isBusy} aria-label={t("Application language")}><option value="system">{t("Use system language")}</option><option value="pt-PT" lang="pt-PT">Português (Portugal)</option><option value="en" lang="en">English</option></select></label>
      </SettingsSection>}

      {category === 'privacy' && <SettingsSection id="telemetry" title={t("Anonymous telemetry")}>
        <label className="settings-switch-row"><input type="checkbox" checked={telemetryEnabled} onChange={(event) => change(setTelemetryEnabled, event.target.checked)} disabled={isBusy} /><span><strong>{t("Share anonymous usage statistics")}</strong></span></label>
        <label className="settings-switch-row"><input type="checkbox" checked={crashReportsEnabled} onChange={(event) => change(setCrashReportsEnabled, event.target.checked)} disabled={isBusy} /><span><strong>{t("Send anonymous crash reports")}</strong></span></label>
        <p className="settings-telemetry-summary">{t("Never sends playlist URLs, TV guide URLs, channel names, programme titles, viewing history, IP addresses or device IDs.")}</p>
        <div className="settings-telemetry-actions">
          <button type="button" className="btn-secondary" onClick={() => void toggleTelemetryPreview()} disabled={isBusy}>
            {t(showTelemetryPreview ? 'Hide sample payload' : 'Inspect sample payload')}
          </button>
          <button type="button" className="btn-secondary" onClick={() => void window.electron.openExternalUrl('https://freakyiptv.guirosmaninho.com/privacy')} disabled={isBusy}>
            {t('Privacy policy')} ↗
          </button>
        </div>
        {showTelemetryPreview && telemetryPreview && (
          <pre className="diagnostics-json settings-telemetry-preview" aria-label={t('Anonymous telemetry payload preview')}>
            {JSON.stringify(telemetryPreview, null, 2)}
          </pre>
        )}
      </SettingsSection>}

      {category === 'privacy' && <SettingsSection id="integrations" title={t("Integrations")}>
        <label className="settings-switch-row"><input type="checkbox" checked={discordRpcEnabled} onChange={(event) => change(setDiscordRpcEnabled, event.target.checked)} disabled={isBusy} /><span><strong>{t("Discord Rich Presence")}</strong></span></label>
        <label className="settings-switch-row" data-disabled={!discordRpcEnabled}><input type="checkbox" checked={discordShowChannel} onChange={(event) => change(setDiscordShowChannel, event.target.checked)} disabled={isBusy || !discordRpcEnabled} /><span><strong>{t("Include the channel name")}</strong></span></label>
        <label className="settings-switch-row" data-disabled={!discordRpcEnabled}><input type="checkbox" checked={discordShowProgram} onChange={(event) => change(setDiscordShowProgram, event.target.checked)} disabled={isBusy || !discordRpcEnabled} /><span><strong>{t("Include programme title")}</strong></span></label>
        <label className="settings-switch-row" data-disabled={!discordRpcEnabled}><input type="checkbox" checked={discordShowArtwork} onChange={(event) => change(setDiscordShowArtwork, event.target.checked)} disabled={isBusy || !discordRpcEnabled} /><span><strong>{t("Include channel artwork")}</strong></span></label>
      </SettingsSection>}

      {category === 'privacy' && <SettingsSection id="data" title={t("Data & privacy")}>
        <div className="settings-inline-fields"><NumberField zeroLabel={t("Keep forever")} enabledValue={30} label={t("Keep viewing history for (days)")} value={historyRetentionDays} min={0} max={3650} disabled={isBusy} onChange={(value) => change(setHistoryRetentionDays, value)} /></div>
        <div className="settings-backup-fields">
          <div className="settings-subheading"><strong>{t("Encrypted backup")}</strong></div>
          <label className="settings-field">
            <span>{t("Export password")}<small>{t('At least 10 characters')}</small></span>
            <input type="password" className="text-input" minLength={10} value={exportPassword} onChange={(event) => setExportPassword(event.target.value)} autoComplete="new-password" />
          </label>
          <label className="settings-field">
            <span>{t("Confirm export password")}</span>
            <input type="password" className="text-input" value={exportPasswordConfirmation} onChange={(event) => setExportPasswordConfirmation(event.target.value)} autoComplete="new-password" />
          </label>
          <button type="button" className="btn-secondary" disabled={isBusy} onClick={exportBackup}>{t("Export encrypted backup")}</button>
          <label className="settings-field">
            <span>{t("Password for imported backup")}</span>
            <input type="password" className="text-input" value={importPassword} onChange={(event) => setImportPassword(event.target.value)} autoComplete="current-password" />
          </label>
          <button type="button" className="btn-secondary" disabled={isBusy} onClick={importBackup}>{t("Import and merge backup")}</button>
        </div>
        <div className="settings-data-actions">
          <button className="btn-secondary" type="button" disabled={isBusy} onClick={() => void runDestructiveAction(t('Clear the cached channel list and guide'), t('Clear cache'), onClearCache, 'Cache cleared.')}>{t("Clear cache")}</button>
          <button className="btn-secondary" type="button" disabled={isBusy} onClick={() => void runDestructiveAction(t('Clear all viewing history'), t('Clear history'), onClearHistory, 'History cleared.')}>{t("Clear history")}</button>
          <button className="btn-secondary" type="button" disabled={isBusy || favoritesCount === 0} onClick={() => void runDestructiveAction(plural(locale, favoritesCount, { one: t('Clear {count} favourite'), other: t('Clear {count} favourites') }), t('Clear favourites'), onClearFavorites, 'Favourites cleared.')}>{t('Clear favourites ({count})', { count: favoritesCount.toLocaleString(locale) })}</button>
          <button className="btn-secondary" type="button" disabled={isBusy || recentCount === 0} onClick={() => void runDestructiveAction(plural(locale, recentCount, { one: t('Clear {count} recent channel'), other: t('Clear {count} recent channels') }), t('Clear recents'), onClearRecents, 'Recent channels cleared.')}>{t('Clear recents ({count})', { count: recentCount.toLocaleString(locale) })}</button>
        </div>
      </SettingsSection>}

      {category === 'privacy' && <ParentalLockSection
        enabled={lockEnabled || lockDamaged} damaged={lockDamaged} disabled={isBusy} onEnabledChange={changeParentalLock}
        hiddenCount={hiddenCount} onUnhideAll={requestUnhideAll}
      />}

      {category === 'advanced' && <SettingsSection id="diagnostics" title={t("Diagnostics")}>
        <DiagnosticsTab embedded />
      </SettingsSection>}

      {category === 'advanced' && <section className="settings-group settings-advanced">
        <h3>{t('Local storage & quality')}</h3>
        <div className="settings-advanced-content">
          <div className="settings-status-grid">
            <StatusRow label={t("Playlist cache")} value={cacheStatus || t('No cache loaded')} /><StatusRow label={t("TV guide cache")} value={guideStatus || t('No guide loaded')} /><StatusRow label={t("Operation")} value={statusText} strong={isLoading} /><StatusRow label={t("Data folder")} value={storageInfo?.dataDir || t('Unavailable')} /><StatusRow label={t("Migration")} value={storageInfo?.migrationStatus ? migrationText(storageInfo.migrationStatus, t, locale) : t('Unavailable')} /><StatusRow label={t("Cache size")} value={formatBytes(storageInfo?.cacheBytes || 0, locale)} /><StatusRow label={t("History size")} value={formatBytes(storageInfo?.historyBytes || 0, locale)} /><StatusRow label={t("Last update")} value={storageInfo?.cacheUpdatedAtUtc ? formatDateTime(storageInfo.cacheUpdatedAtUtc, locale) ?? t('Unknown') : t('Never')} />
            {storageHealth && <>
              <StatusRow label={t('Database')} value={t(storageHealth.healthy ? 'Healthy' : 'Needs repair')} strong={!storageHealth.healthy} />
              <StatusRow label={t('Database size')} value={formatBytes(storageHealth.databaseBytes, locale)} />
              {storageHealth.recoveryNotice && <StatusRow label={t('Recovery')} value={t(storageHealth.recoveryNotice)} />}
            </>}
          </div>
          <div className="settings-quality-header"><span>{t("Quality detection labels")}</span>{duplicateQualityKeywords.length > 0 && <span role="alert">{t("Duplicate keywords:")} {duplicateQualityKeywords.join(', ')}</span>}<button type="button" className="btn-secondary" onClick={() => { setQualityMappings(DEFAULT_QUALITY_MAPPINGS); markDirty(); }} disabled={isBusy}>{t("Reset defaults")}</button></div>
          <div className="settings-quality-grid">{QUALITY_MAPPING_ORDER.map(label => <label key={label} htmlFor={`quality-mapping-${label}`}><span>{t(label)}</span><input id={`quality-mapping-${label}`} type="text" className="text-input" value={qualityMappings[label] || ''} onChange={(event) => { setQualityMappings(previous => ({ ...previous, [label]: event.target.value })); markDirty(); }} placeholder={t("Comma-separated keywords")} disabled={isBusy} /></label>)}</div>
        </div>
      </section>}

        </div>
      </div>
      <ParentalUnlockDialog
        open={unlockingForUnhide}
        damaged={lockDamaged}
        onUnlocked={() => { setUnlockingForUnhide(false); void confirmUnhideAll(); }}
        onCancel={() => setUnlockingForUnhide(false)}
      />
    </div>
  );
};


const MIGRATION_LABELS: Readonly<Record<string, string>> = {
  migrated: 'Migrated', 'already-current': 'Up to date', 'no-legacy-data': 'No earlier data',
  'not-applicable': 'Not needed', 'test-isolated': 'Test data folder'
};

function migrationText(migration: MigrationStatus, t: (text: string, params?: TranslationParams) => string, locale: string): string {
  const status = t(MIGRATION_LABELS[migration.status] ?? migration.status);
  const count = migration.copied.length;
  return count ? `${status} (${plural(locale, count, { one: t('{count} file copied'), other: t('{count} files copied') })})` : status;
}
