import { archiveWindow } from './services/archivePlayback';
import { isArchiveAvailable } from './services/archiveGuide';
import { useI18n } from './hooks/useI18n';
import { useConfirm } from './hooks/useConfirm';
import { useSettingsStore } from './hooks/useSettingsStore';
import { testSourceConnection, useSourceSync } from './hooks/useSourceSync';
import { useWatchSession } from './hooks/useWatchSession';
import React, { lazy, startTransition, Suspense, useCallback, useState, useEffect, useMemo, useRef } from 'react';
import { ReminderNotifications } from './components/ReminderNotifications';
import { Sidebar } from './components/Sidebar';
import { StartupScreen } from './components/StartupScreen';
import { HomeTab } from './components/HomeTab';
import { TelemetryConsentModal } from './components/TelemetryConsentModal';
import { ReleaseNotesModal } from './components/ReleaseNotesModal';
import type { SettingsSavePayload } from './components/SettingsTab';
import type { AvailableReview, Channel, EPGProgram, PlaylistSource, Reminder, StorageHealth, StorageInfo, UpdateCheckResult, VideoFit } from './types';
import { emptyGuide, readStoredCacheSnapshot } from './services/sourceCache';
import { CACHE_UNREADABLE_NOTICE } from './hooks/useSourceSync';
import { MAX_PLAYLIST_NAME_LENGTH, channelBelongsToPlaylist, getActivePlaylist, rememberPlaylistChannel, resolvePlaylistSelection } from './services/playlistSources';
import { computeStats } from './services/statsCalculator';
import type { ComputedStats } from './services/statsCalculator';
import { EMPTY_CHANNEL_EPG_INFO, getEpgInfoFromPrograms, createChannelEpgReader } from './services/epgSchedule';
import { buildChannelProgramLookup } from './services/channelEpgLookup';
import { displayProgrammeTitle } from './services/epgShared';
import { getChannelBaseNamePreserveCase, getChannelQualityLabel } from './services/utils';
import { normalizeQualityMappings } from './services/settingsValidation';
import { getRelativeChannelIndex, isEditableShortcutTarget, nextVolume, resolveChannelShortcut } from './services/channelNavigation';
import { getChannelVariantIds, isChannelFavorite, buildPlayableChannelIndex, attachPlaybackVariants, groupChannelsByQuality } from './services/channelCollection';
import {
  applyChannelVisibility, buildGroupEntries, hiddenChannelPredicate, mergeVisibilityPatch, restrictionKeysForChannel, toggleHiddenChannel,
  visibleCategories, VisibilityLimitError, type ChannelVisibilityPatch
} from './services/channelVisibility';
import { acceptZapStep, findChannelByNumber, zapDigit, zapDigitLimit } from './services/numericZap';
import { createZapScheduler, type ZapScheduler } from './services/zapScheduler';
import { decidePlaybackAccess, resolveAutoplayChannel, type PlaybackOrigin } from './services/playbackAccess';
import { errorNotice, infoNotice, isAlertNotice, renderNotice, warningNotice, type Notice } from './services/notices';
import { preferredQualityChannel } from './services/playbackRecovery';
import { pruneResumePositions } from './services/resume';
import { pruneShortFailures } from './services/playbackQuality';
import { getChannelInitials, isUsableChannelLogo } from './services/channelArtwork';
import { computeAvailableReviews, getDisplayReview } from './services/reviewCalculator';
import {
  loadGreetingHistory,
  rememberGreetingId,
  resolveHomeGreeting,
  selectHomeGreetingTemplate,
  type HomeGreetingAction,
  type HomeGreetingContext,
  type HomeGreetingSelection
} from './services/homeGreeting';

const LiveGrid = lazy(() => import('./components/LiveGrid').then(module => ({ default: module.LiveGrid })));
const TvGuideTab = lazy(() => import('./components/TvGuideTab').then(module => ({ default: module.TvGuideTab })));
const AboutTab = lazy(() => import('./components/AboutTab').then(module => ({ default: module.AboutTab })));
const RecordingsTab = lazy(() => import('./components/RecordingsTab').then(module => ({ default: module.RecordingsTab })));
const SettingsTab = lazy(() => import('./components/SettingsTab').then(module => ({ default: module.SettingsTab })));
const VideoPlayer = lazy(() => import('./components/VideoPlayer').then(module => ({
  default: module.VideoPlayer
})));
const StatsTab = lazy(() => import('./components/StatsTab').then(module => ({ default: module.StatsTab })));
const AnnualReview = lazy(() => import('./components/AnnualReview').then(module => ({ default: module.AnnualReview })));
const ShortcutsHelpDialog = lazy(() => import('./components/ShortcutsHelpDialog').then(module => ({ default: module.ShortcutsHelpDialog })));
const ParentalUnlockDialog = lazy(() => import('./components/ParentalUnlockDialog').then(module => ({ default: module.ParentalUnlockDialog })));

const TRANSIENT_NOTICE_MS = 5000;

async function finishActiveRecording() {
  const recording = await window.electron.getRecordingState();
  if (recording.status !== 'recording' && recording.status !== 'finalizing') return;
  // stopSourceRecording returns the in-flight finalization promise as well.
  await window.electron.stopSourceRecording();
}

async function isRecordingActive() {
  const recording = await window.electron.getRecordingState().catch(() => null);
  return recording?.status === 'recording';
}

/** Global shortcuts stay out of text fields and open dialogs. */
const isShortcutBlocked = (target: EventTarget | null) => {
  const element = target instanceof HTMLElement ? target : null;
  if (isEditableShortcutTarget(element)) return true;
  if (element?.closest('dialog, [role="dialog"], [role="alertdialog"]')) return true;
  return Boolean(document.querySelector('dialog[open]'));
};

export const App: React.FC = () => {
  const { t, locale } = useI18n();
  const confirm = useConfirm();
  // Navigation & UI States
  const [activeSection, setActiveSection] = useState('Home');
  const activeSectionRef = useRef(activeSection);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(() => window.innerWidth < 1200);
  const [isLoading, setIsLoading] = useState(true);
  const [startupProgress, setStartupProgress] = useState<number | null>(0);
  const dismissStartup = useCallback(() => setStartupProgress(null), []);
  const [appUpdate, setAppUpdate] = useState<UpdateCheckResult | null>(null);
  const [status, setStatus] = useState<Notice>(() => {
    const importNotice = sessionStorage.getItem('freaky-import-notice');
    if (importNotice) sessionStorage.removeItem('freaky-import-notice');
    return importNotice ? warningNotice(importNotice) : infoNotice('Ready');
  });
  const [transientNotice, setTransientNotice] = useState<Notice | null>(null);
  const [storageInfo, setStorageInfo] = useState<StorageInfo | null>(null);
  const [storageHealth, setStorageHealth] = useState<StorageHealth | null>(null);

  useEffect(() => {
    let acceptSnapshot = true;
    const unsubscribe = window.electron.onUpdateStatus((update) => {
      acceptSnapshot = false;
      setAppUpdate(update);
    });
    window.electron.getAppUpdateState().then((update) => {
      if (acceptSnapshot) setAppUpdate(update);
    }).catch(() => {});
    return () => {
      acceptSnapshot = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    activeSectionRef.current = activeSection;
  }, [activeSection]);

  // Storage details are only shown in Settings: never read them on the zapping path.
  const refreshStorageInfo = useCallback(async () => {
    try {
      setStorageInfo(await window.electron.getStorageInfo());
    } catch (err) {
      console.warn('Failed to load storage info:', err);
    }
  }, []);
  const refreshStorageInfoIfShown = useCallback(() => {
    if (activeSectionRef.current === 'Settings') void refreshStorageInfo();
  }, [refreshStorageInfo]);

  const settingsStore = useSettingsStore(setStatus);
  const {
    volume, favoriteChannelIds, recentChannelIds, qualityMappings, autoRefreshHours, autoplayLastChannel, playback, globalEngine,
    liveTimeshiftEnabled, historyRetentionDays, appearance, language, recordingDirectory, display, parentalLockEnabled,
    parentalLockDamaged, settingsDirty, discordRpcEnabled, discordShowChannel, discordShowProgram, discordShowArtwork, discordClientId,
    telemetryEnabled, crashReportsEnabled, showTelemetryPrompt, savingTelemetryConsent, openedReviewIds, dismissedReviewIds,
    setQualityMappings, setSettingsDirty, setShowTelemetryPrompt, applyLoadedLanguage, applyLoadedSettings, applySavedPreferences,
    applySavedAppearance, saveSettings, patchDisplay, refreshParentalLock, updateFavorites, updateRecents, changeVolume,
    flushPendingVolumeSave, decideTelemetryConsent, markReviewOpened, markReviewDismissed
  } = settingsStore;

  const sources = useSourceSync({ qualityMappings, autoRefreshHours, notify: setStatus, onStorageChanged: refreshStorageInfoIfShown });
  const {
    playlistSelection, playlistSelectionRef, setPlaylistSelection, activeSource, activePlaylistId, playlistUrl, epgUrl,
    rawChannels, channels, epgGuide, epgTickMs, setEpgTickMs, cacheNotice, guideStatus, refreshingGuide,
    cachedSourcesRef, restoreStartupCache, refreshSources, loadSelectionCache, regroupChannels, resetRefreshBackoff, clearCache, retryGuide
  } = sources;

  const watch = useWatchSession(historyRetentionDays);
  const {
    watchHistory, activeSessionId, currentPlayStartTime, endCurrentSessionRef, startSession, clearActiveSession,
    handlePlaybackEvent, handleRecordSessionBytes, adoptLoadedHistory, applyRetention, loadStatisticsHistory
  } = watch;

  // Active video channel & controls
  const [activeChannel, setActiveChannel] = useState<Channel | null>(null);
  const [playerCollapseRequest, setPlayerCollapseRequest] = useState(0);
  const [zapPreview, setZapPreview] = useState<Channel | null>(null);
  const [zapDigits, setZapDigits] = useState('');
  const [resumeRecordingId, setResumeRecordingId] = useState<string>();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  // Channel visibility (hidden groups/channels, parental lock)
  const [showHiddenPreference, setShowHiddenPreference] = useState(false);
  const [parentalUnlocked, setParentalUnlocked] = useState(false);
  const [parentalUnlockOpen, setParentalUnlockOpen] = useState(false);
  const parentalUnlockResolverRef = useRef<((unlocked: boolean) => void) | null>(null);
  const showHiddenChannels = parentalLockEnabled ? parentalUnlocked : showHiddenPreference;

  // Statistics and reviews
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [stats, setStats] = useState<ComputedStats | null>(null);
  const [statsError, setStatsError] = useState('');
  const [reviewClockMs, setReviewClockMs] = useState(() => Date.now());
  const [homeGreetingSelection, setHomeGreetingSelection] = useState<HomeGreetingSelection | null>(null);

  const guideNotice = guideStatus.lastSuccess
    ? renderNotice(guideStatus.notice, t) + ' ' + t('Showing the guide saved on {date}.', { date: new Date(guideStatus.lastSuccess).toLocaleString(locale) })
    : renderNotice(guideStatus.notice, t);

  useEffect(() => { document.documentElement.lang = locale; }, [locale]);

  useEffect(() => {
    if (!transientNotice) return;
    const timer = window.setTimeout(() => setTransientNotice(null), TRANSIENT_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [transientNotice]);

  const tickerRef = useRef<number | null>(null);
  const startupTimerIdsRef = useRef<number[]>([]);
  const playChannelRef = useRef<((channel: Channel, saveState?: boolean, preserveExpanded?: boolean, explicitVariant?: boolean,
    origin?: PlaybackOrigin) => Promise<void>) | null>(null);
  const activeChannelRef = useRef<Channel | null>(null);
  const lastZapStepAtRef = useRef<number | null>(null);
  const zapSchedulerRef = useRef<ZapScheduler<Channel> | null>(null);
  // Playback gate state (see services/playbackAccess): read at the moment a channel starts.
  const parentalUnlockedRef = useRef(parentalUnlocked);
  const showHiddenPreferenceRef = useRef(showHiddenPreference);
  const authorizedPlaybackKeysRef = useRef<ReadonlySet<string>>(new Set());
  const visibilityListsRef = useRef({ hiddenGroupKeys: display.hiddenGroupKeys, hiddenChannelIds: display.hiddenChannelIds });
  const navigationConfirmPendingRef = useRef(false);
  const closeConfirmPendingRef = useRef(false);

  useEffect(() => {
    activeChannelRef.current = activeChannel;
  }, [activeChannel]);

  useEffect(() => {
    parentalUnlockedRef.current = parentalUnlocked;
    showHiddenPreferenceRef.current = showHiddenPreference;
    visibilityListsRef.current = { hiddenGroupKeys: display.hiddenGroupKeys, hiddenChannelIds: display.hiddenChannelIds };
  }, [display.hiddenChannelIds, display.hiddenGroupKeys, parentalUnlocked, showHiddenPreference]);

  // Settings shows storage details and health; the lock state can change there.
  const settingsShown = activeSection === 'Settings';
  useEffect(() => {
    void refreshParentalLock();
    if (!settingsShown) return;
    let current = true;
    window.electron.getStorageInfo().then(info => { if (current) setStorageInfo(info); })
      .catch(err => console.warn('Failed to load storage info:', err));
    window.electron.getStorageHealth().then(health => { if (current) setStorageHealth(health); }).catch(() => {});
    return () => { current = false; };
  }, [refreshParentalLock, settingsShown]);

  const channelProgramLookup = useMemo(
    () => buildChannelProgramLookup(channels, epgGuide, qualityMappings),
    [channels, epgGuide, qualityMappings]
  );

  const playableChannelIndex = useMemo(
    () => buildPlayableChannelIndex(channels),
    [channels]
  );

  // Hidden groups and channels leave every list, search and zapping unless shown.
  const groupEntries = useMemo(
    () => buildGroupEntries(channels, activePlaylistId, display.hiddenGroupKeys, display.groupOrder),
    [activePlaylistId, channels, display.groupOrder, display.hiddenGroupKeys]
  );
  const visibleChannels = useMemo(() => applyChannelVisibility(channels, {
    playlistId: activePlaylistId,
    hiddenGroupKeys: display.hiddenGroupKeys,
    hiddenChannelIds: display.hiddenChannelIds,
    showHidden: showHiddenChannels
  }), [activePlaylistId, channels, display.hiddenChannelIds, display.hiddenGroupKeys, showHiddenChannels]);
  const visibleChannelIndex = useMemo(
    () => visibleChannels === channels ? playableChannelIndex : buildPlayableChannelIndex(visibleChannels),
    [channels, playableChannelIndex, visibleChannels]
  );
  const categories = useMemo(() => visibleCategories(groupEntries, showHiddenChannels), [groupEntries, showHiddenChannels]);
  const isChannelHidden = useMemo(
    () => hiddenChannelPredicate(activePlaylistId, display.hiddenGroupKeys, display.hiddenChannelIds),
    [activePlaylistId, display.hiddenChannelIds, display.hiddenGroupKeys]
  );
  const visibleChannelsRef = useRef(visibleChannels);
  const visibleChannelIndexRef = useRef(visibleChannelIndex);
  useEffect(() => {
    visibleChannelsRef.current = visibleChannels;
    visibleChannelIndexRef.current = visibleChannelIndex;
  }, [visibleChannelIndex, visibleChannels]);

  const favoritesCount = useMemo(
    () => channels.reduce((count, channel) => count + (isChannelFavorite(channel, favoriteChannelIds) ? 1 : 0), 0),
    [channels, favoriteChannelIds]
  );

  const recentChannels = useMemo(() => {
    const list: Channel[] = [];
    const seen = new Set<string>();

    for (const id of recentChannelIds) {
      const found = visibleChannelIndex.channelById.get(id);
      if (found && !seen.has(found.id)) {
        seen.add(found.id);
        list.push(found);
      }
    }

    return list;
  }, [visibleChannelIndex, recentChannelIds]);

  const getChannelEpgInfo = useMemo(
    () => {
      const read = createChannelEpgReader(channelProgramLookup.programs, epgTickMs);
      return (channel: Channel) => channelProgramLookup.ambiguousIds.has(channel.id)
        ? { ...EMPTY_CHANNEL_EPG_INFO, ambiguous: true }
        : read(channel);
    },
    [channelProgramLookup, epgTickMs]
  );

  const activeChannelEpgInfo = useMemo(
    () => activeChannel ? getChannelEpgInfo(activeChannel) : EMPTY_CHANNEL_EPG_INFO,
    [activeChannel, getChannelEpgInfo]
  );

  const homeGreetingContext = useMemo<HomeGreetingContext>(() => ({
    now: new Date(epgTickMs),
    locale,
    channels: visibleChannels,
    recentChannelIds,
    favoriteChannelIds,
    watchHistory,
    qualityMappings,
    getCurrentProgram: channel => getChannelEpgInfo(channel).program
  }), [visibleChannels, epgTickMs, favoriteChannelIds, getChannelEpgInfo, qualityMappings, recentChannelIds, watchHistory, locale]);

  const homeGreeting = useMemo(
    () => activeSection === 'Home' && homeGreetingSelection ? resolveHomeGreeting(homeGreetingSelection, homeGreetingContext) : null,
    [activeSection, homeGreetingContext, homeGreetingSelection]
  );

  useEffect(() => {
    if (!activeChannel || activeChannelEpgInfo.nextChangeAtMs === null) return;

    const delayMs = Math.max(0, activeChannelEpgInfo.nextChangeAtMs - Date.now()) + 50;
    const timeoutId = window.setTimeout(() => {
      setEpgTickMs(Date.now());
    }, delayMs);

    return () => window.clearTimeout(timeoutId);
  }, [activeChannel, activeChannelEpgInfo.nextChangeAtMs, setEpgTickMs]);

  useEffect(() => {
    if (import.meta.env.DEV) console.log('[Discord RPC Hook] Activity state changed');
    if (!discordRpcEnabled) {
      window.electron.clearDiscordActivity().catch(() => {});
      return;
    }

    if (!activeChannel || !currentPlayStartTime) {
      window.electron.clearDiscordActivity().catch(() => {});
      return;
    }

    const baseChannelName = getChannelBaseNamePreserveCase(activeChannel.name, qualityMappings) || activeChannel.name;
    const programTitle = activeChannel.archive
      ? t('Archive') + ' · ' + displayProgrammeTitle(activeChannel.archive.title, t)
      : activeChannelEpgInfo.program ? displayProgrammeTitle(activeChannelEpgInfo.program.title, t) : '';

    window.electron.setDiscordActivity(
      baseChannelName,
      currentPlayStartTime,
      activeChannel.streamId ? '' : activeChannel.logoUrl || '',
      programTitle
    ).catch(err => {
      console.warn('Failed to set Discord activity:', err);
    });
  }, [
    activeChannel,
    activeChannelEpgInfo.program,
    t,
    currentPlayStartTime,
    qualityMappings,
    discordRpcEnabled,
    discordShowChannel,
    discordShowProgram,
    discordShowArtwork
  ]);

  // Sync non-identifying context to the host telemetry controller
  useEffect(() => {
    const pixelRatio = Number(window.devicePixelRatio) || 1;
    const configuredPlaylistCount = playlistSelection.playlists.filter(p => p.playlistUrl.trim()).length;
    void window.electron.updateTelemetryContext({
      locale: language,
      theme: appearance,
      hasEpg: Boolean(epgUrl.trim()),
      channelCount: rawChannels.length,
      playlistCount: configuredPlaylistCount,
      favoritesCount: favoriteChannelIds.size,
      discordRpcEnabled,
      liveTimeshiftEnabled,
      autoplayLastChannel,
      autoRefreshHours,
      historyRetentionDays,
      displayWidth: Math.round(window.screen.width * pixelRatio),
      displayHeight: Math.round(window.screen.height * pixelRatio),
      sidebarCollapsed: isSidebarCollapsed
    }).catch(() => {});
  }, [
    appearance,
    autoRefreshHours,
    autoplayLastChannel,
    discordRpcEnabled,
    epgUrl,
    favoriteChannelIds.size,
    historyRetentionDays,
    isSidebarCollapsed,
    language,
    liveTimeshiftEnabled,
    playlistSelection.playlists,
    rawChannels.length
  ]);

  // Forward sanitized unhandled renderer crashes to the host crash reporter (no-op unless opted in)
  useEffect(() => {
    const handleWindowError = (event: ErrorEvent) => {
      const error = event.error instanceof Error ? event.error : null;
      void window.electron.reportTelemetryCrash({
        kind: 'renderer-error',
        name: error?.name || 'Error',
        message: error?.message || event.message || 'Unhandled renderer error',
        stack: error?.stack || ''
      }).catch(() => {});
    };
    const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason;
      const error = reason instanceof Error ? reason : null;
      void window.electron.reportTelemetryCrash({
        kind: 'renderer-rejection',
        name: error?.name || 'UnhandledRejection',
        message: error?.message || (typeof reason === 'string' ? reason : 'Unhandled promise rejection'),
        stack: error?.stack || ''
      }).catch(() => {});
    };
    window.addEventListener('error', handleWindowError);
    window.addEventListener('unhandledrejection', handleUnhandledRejection);
    return () => {
      window.removeEventListener('error', handleWindowError);
      window.removeEventListener('unhandledrejection', handleUnhandledRejection);
    };
  }, []);

  const availableReviews = useMemo(
    () => computeAvailableReviews(watchHistory, new Date(reviewClockMs), qualityMappings),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Review dates follow the shared language preference.
    [qualityMappings, reviewClockMs, watchHistory, locale]
  );
  const displayedReview = useMemo(
    () => getDisplayReview(availableReviews, dismissedReviewIds),
    [availableReviews, dismissedReviewIds]
  );
  const isDisplayedReviewOpened = Boolean(displayedReview && openedReviewIds.includes(displayedReview.period.key));
  const annualReview = useMemo(
    () => availableReviews.find(review => review.kind === 'annual' && review.annualData) || null,
    [availableReviews]
  );
  const effectiveActiveSection = activeSection === 'YearReview' && !annualReview ? 'Home' : activeSection;

  useEffect(() => {
    const now = new Date();
    const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const timeoutId = window.setTimeout(() => setReviewClockMs(Date.now()), Math.max(1000, nextMidnight.getTime() - now.getTime() + 100));
    return () => window.clearTimeout(timeoutId);
  }, [reviewClockMs]);

  // 1. Initial Startup Load
  useEffect(() => {
    const initializeApp = async () => {
      setIsLoading(true);
      setStatus(infoNotice('Initialising app…'));
      let greetingWasSelected = false;
      let cacheReadFailed = false;
      try {
        let completedReads = 0;
        const trackRead = async <Value,>(task: Promise<Value>): Promise<Value> => {
          const value = await task;
          const progress = Math.round(100 * ++completedReads / (reads.length + 1));
          setStartupProgress(current => current === null ? null : progress);
          return value;
        };
        const reads = [
          trackRead(window.electron.loadSettings().then(async settings => {
            await applyLoadedLanguage(settings);
            return settings;
          })),
          // No id: the active playlist's cache.
          // A failed cache read must not block startup; the user is told below.
          // Rejected reads and stored bytes that are not a valid snapshot are both unreadable (contract C1).
          trackRead(window.electron.loadCacheBytes().then(readStoredCacheSnapshot).catch(error => {
            console.error('Failed to read the channel cache:', error instanceof Error ? error.name : 'Error');
            cacheReadFailed = true;
            return null;
          })),
          trackRead(window.electron.loadHistory()),
          trackRead(window.electron.loadReminders()),
          trackRead(window.electron.getTelemetryPromptEligible())
        ] as const;
        const [settings, cache, history, loadedReminders, telemetryPromptEligible] = await Promise.all(reads);
        const loadedPlaylists = resolvePlaylistSelection(settings);
        setPlaylistSelection(loadedPlaylists);
        const loaded = applyLoadedSettings(settings);
        pruneResumePositions(loaded.historyRetentionDays);
        pruneShortFailures(loaded.historyRetentionDays);
        if (telemetryPromptEligible) setShowTelemetryPrompt(true);

        // B. Cache: the same channel, guide and mapping objects reach the program lookup memo.
        const { cached, grouped } = restoreStartupCache(cache, settings.playlistUrl, settings.epgUrl || '', loaded.mappings);
        const loadedGuide = cached?.guide ?? emptyGuide();

        // C. Retain history; dashboard statistics are computed when opened.
        setReminders(loadedReminders);
        const retainedHistory = await adoptLoadedHistory(history, loaded.historyRetentionDays);

        const greetingNow = new Date();
        const greetingProgramLookup = buildChannelProgramLookup(grouped, loadedGuide, loaded.mappings);
        const visibleAtStartup = applyChannelVisibility(grouped, {
          playlistId: loadedPlaylists.activePlaylistId,
          hiddenGroupKeys: loaded.display.hiddenGroupKeys,
          hiddenChannelIds: loaded.display.hiddenChannelIds,
          showHidden: false
        });
        const greetingContext: HomeGreetingContext = {
          now: greetingNow,
          channels: visibleAtStartup,
          recentChannelIds: settings.recentlyViewedChannelIds || [],
          favoriteChannelIds: new Set(settings.favoriteChannelIds || []),
          watchHistory: retainedHistory,
          qualityMappings: loaded.mappings,
          getCurrentProgram: channel => getEpgInfoFromPrograms(
            greetingProgramLookup.programs.get(channel.id),
            greetingNow.getTime()
          ).program
        };
        const greetingSelection = selectHomeGreetingTemplate(
          greetingContext,
          loadGreetingHistory(window.localStorage)
        );
        rememberGreetingId(window.localStorage, greetingSelection.id);
        setHomeGreetingSelection(greetingSelection);
        greetingWasSelected = true;

        setStatus(cacheReadFailed
          ? errorNotice(CACHE_UNREADABLE_NOTICE)
          : infoNotice(cached ? 'Ready (loaded from cache)' : 'Ready'));
        setStartupProgress(100);

        // AutoPlay last watched channel from this playlist. Hidden channels are
        // never candidates; the playback gate checks again when it starts.
        if (loaded.autoplayLastChannel && cached) {
          const scopedRecents = (settings.recentlyViewedChannelIds || []).filter(id => channelBelongsToPlaylist(id, loadedPlaylists.activePlaylistId));
          const candidateIds = [settings.lastPlayedChannelId, ...scopedRecents];
          const found = resolveAutoplayChannel(candidateIds, cached.channels, buildPlayableChannelIndex(visibleAtStartup).channelById);
          if (found) {
            const autoplayTimer = window.setTimeout(() => {
              if (playlistSelectionRef.current.activePlaylistId === loadedPlaylists.activePlaylistId) {
                void playChannelRef.current?.(found, false, false, false, 'autoplay');
              }
            }, 600);
            startupTimerIdsRef.current.push(autoplayTimer);
          }
        }
      } catch (err) {
        setStartupProgress(null);
        console.error('App initialization failed:', err);
        setStatus(errorNotice('Initialisation failed.'));
        if (!greetingWasSelected) {
          const fallbackContext: HomeGreetingContext = {
            now: new Date(),
            channels: [],
            recentChannelIds: [],
            favoriteChannelIds: new Set<string>(),
            watchHistory: [],
            getCurrentProgram: () => null
          };
          const fallbackSelection = selectHomeGreetingTemplate(
            fallbackContext,
            loadGreetingHistory(window.localStorage)
          );
          rememberGreetingId(window.localStorage, fallbackSelection.id);
          setHomeGreetingSelection(fallbackSelection);
        }
      } finally {
        setIsLoading(false);
      }
    };

    void initializeApp();

    // Setup periodic guide update ticker (every minute to refresh progress bars)
    tickerRef.current = window.setInterval(() => {
      setEpgTickMs(Date.now());
    }, 60 * 1000);

    const startupTimers = startupTimerIdsRef;
    const endSession = endCurrentSessionRef;
    return () => {
      if (tickerRef.current) clearInterval(tickerRef.current);
      for (const timerId of startupTimers.current) clearTimeout(timerId);
      startupTimers.current = [];
      void endSession.current();
      window.electron.clearDiscordActivity().catch(() => {});
    };
  }, [adoptLoadedHistory, applyLoadedLanguage, applyLoadedSettings, endCurrentSessionRef, playlistSelectionRef, restoreStartupCache,
    setEpgTickMs, setPlaylistSelection, setShowTelemetryPrompt]);

  const handleNavigate = useCallback(async (section: string) => {
    if (activeSection === 'Settings' && section !== 'Settings' && settingsDirty) {
      if (navigationConfirmPendingRef.current) return false;
      navigationConfirmPendingRef.current = true;
      try {
        const discard = await confirm({
          title: t('Discard unsaved settings changes?'),
          confirmLabel: t('Discard'),
          tone: 'danger'
        });
        if (!discard) return false;
      } finally {
        navigationConfirmPendingRef.current = false;
      }
      applySavedAppearance();
      setSettingsDirty(false);
    }
    setPlayerCollapseRequest(current => current + 1);
    if (section !== activeSection) {
      if (section === 'Guide') void window.electron.recordTelemetryFeatureEvent?.('tv-guide-opened')?.catch(() => {});
      else if (section === 'Stats') void window.electron.recordTelemetryFeatureEvent?.('stats-tab-opened')?.catch(() => {});
      else if (section === 'Recordings') void window.electron.recordTelemetryFeatureEvent?.('recordings-tab-opened')?.catch(() => {});
    }
    startTransition(() => {
      setActiveSection(current => current === section ? current : section);
    });
    return true;
  }, [activeSection, applySavedAppearance, confirm, setSettingsDirty, settingsDirty, t]);

  const handleToggleSidebar = useCallback(() => {
    setIsSidebarCollapsed(current => !current);
  }, []);

  /** Full settings save with the current sources and the latest preference values. */
  const persistSettings = useCallback((lastChannelId = activeChannelRef.current?.id || '', mappings = qualityMappings) => saveSettings({
    lastChannelId, mappings, selection: playlistSelectionRef.current
  }), [playlistSelectionRef, qualityMappings, saveSettings]);

  const handleOpenReview = useCallback(async (review: AvailableReview) => {
    markReviewOpened(review.period.key);
    if (review.kind === 'annual') {
      void window.electron.recordTelemetryFeatureEvent?.('annual-review-opened')?.catch(() => {});
    }
    void handleNavigate(review.kind === 'annual' ? 'YearReview' : 'Stats');

    try {
      await persistSettings();
    } catch (err) {
      console.error('Failed to persist opened review:', err);
      setStatus(errorNotice('Review opened, but its read status could not be saved.'));
    }
  }, [handleNavigate, markReviewOpened, persistSettings]);

  const handleDismissReview = useCallback(async (review: AvailableReview) => {
    markReviewDismissed(review.period.key);
    try {
      await persistSettings();
    } catch (err) {
      console.error('Failed to persist dismissed review:', err);
      setStatus(errorNotice('Review dismissed, but this choice could not be saved.'));
    }
  }, [markReviewDismissed, persistSettings]);

  const playRequest = useRef(0);

  // Handle Stop Playback
  const handleStopPlayback = useCallback(async () => {
    playRequest.current++;
    zapSchedulerRef.current?.cancel();
    try {
      await window.electron.setWindowFullscreen(false);
    } catch (error) {
      console.warn('Failed to exit fullscreen while stopping playback:', error);
    }
    await finishActiveRecording();
    await endCurrentSessionRef.current();
    activeChannelRef.current = null;
    authorizedPlaybackKeysRef.current = new Set();
    setActiveChannel(null);
    clearActiveSession();
    setStatus(infoNotice('Playback stopped.'));
    window.electron.clearDiscordActivity().catch(() => {});
  }, [clearActiveSession, endCurrentSessionRef]);

  /** A running recording stops when the playlist changes: ask first. */
  const confirmSourceChange = useCallback(async () => {
    if (!await isRecordingActive()) return true;
    return confirm({
      title: t('Stop recording and change playlist?'),
      confirmLabel: t('Stop recording'),
      cancelLabel: t('Keep recording'),
      tone: 'danger'
    });
  }, [confirm, t]);

  const handleSleepTimerElapsed = useCallback(() => {
    void handleStopPlayback().then(() => {
      const notice = infoNotice('Sleep timer ended playback.');
      setStatus(notice);
      setTransientNotice(notice);
    });
  }, [handleStopPlayback]);

  /** Returns false when the user kept a running recording: nothing was changed. */
  const applySourceSelection = async (
    payload: Pick<SettingsSavePayload, 'playlists' | 'activePlaylistId' | 'playlistUrl' | 'epgUrl'> & Partial<SettingsSavePayload>,
    mappingsObj: Record<string, string>
  ) => {
    const playlistChanged = payload.activePlaylistId !== activePlaylistId || payload.playlistUrl !== playlistUrl;
    const sourcesChanged = playlistChanged || payload.epgUrl !== epgUrl;
    if (playlistChanged) {
      if (!await confirmSourceChange()) return false;
      zapSchedulerRef.current?.cancel();
      for (const timer of startupTimerIdsRef.current) window.clearTimeout(timer);
      startupTimerIdsRef.current = [];
      if (activeChannelRef.current) await handleStopPlayback();
    }

    await saveSettings({
      lastChannelId: playlistChanged ? '' : activeChannelRef.current?.id || '',
      mappings: mappingsObj,
      payload
    });

    const nextSelection = { playlists: payload.playlists, activePlaylistId: payload.activePlaylistId };
    playlistSelectionRef.current = nextSelection;
    let nextRawChannels = rawChannels;
    if (sourcesChanged) {
      const list = await loadSelectionCache(payload);
      if (list === null) return true;
      nextRawChannels = list;
    }
    setPlaylistSelection(nextSelection);
    // Only replace the mappings when the content actually changed: a new
    // object identity would restart live playback for an unrelated save.
    const mappingsChanged = JSON.stringify(mappingsObj) !== JSON.stringify(qualityMappings);
    if (mappingsChanged) setQualityMappings(mappingsObj);
    if (sourcesChanged || mappingsChanged) regroupChannels(nextRawChannels, mappingsObj);
    return true;
  };

  /** Returns false when the save was cancelled (a running recording was kept). */
  const handleSaveSettings = async (payload: SettingsSavePayload) => {
    const previousSelection = playlistSelectionRef.current;
    const prevConfiguredCount = previousSelection.playlists.filter(p => p.playlistUrl.trim()).length;
    const nextConfiguredCount = payload.playlists.filter(p => p.playlistUrl.trim()).length;
    const switchedToExistingPlaylist = payload.activePlaylistId !== previousSelection.activePlaylistId
      && previousSelection.playlists.some(p => p.id === payload.activePlaylistId && p.playlistUrl.trim());
    const mappingsObj = normalizeQualityMappings(payload.qualityMappings);
    // The user changed something: allow one immediate retry of every source.
    resetRefreshBackoff();
    if (!await applySourceSelection(payload, mappingsObj)) return false;
    applySavedPreferences(payload);
    pruneResumePositions(payload.historyRetentionDays);
    pruneShortFailures(payload.historyRetentionDays);

    if (nextConfiguredCount > prevConfiguredCount) {
      void window.electron.recordTelemetryFeatureEvent?.('playlist-added')?.catch(() => {});
    } else if (switchedToExistingPlaylist) {
      void window.electron.recordTelemetryFeatureEvent?.('playlist-switched')?.catch(() => {});
    }

    const retainedHistory = await applyRetention(payload.historyRetentionDays);
    if (retainedHistory) setStats(computeStats(retainedHistory, { qualityMappings: mappingsObj }));
    void refreshStorageInfo();
    return true;
  };

  const handleSaveAndRefresh = async (payload: SettingsSavePayload) => {
    if (!await handleSaveSettings(payload)) return false;
    setIsLoading(true);
    try {
      await refreshSources(payload.activePlaylistId, payload.playlistUrl, payload.epgUrl, normalizeQualityMappings(payload.qualityMappings), { playlist: true, guide: true });
      startTransition(() => setActiveSection('Live'));
    } finally {
      setIsLoading(false);
    }
    return true;
  };

  /** First run: a playlist file dropped on Home, already approved by the host. */
  const handleAddLocalPlaylist = async ({ url, name }: { url: string; name: string }) => {
    const selection = playlistSelectionRef.current;
    const active = getActivePlaylist(selection);
    const baseName = name.replace(/\.[^./\\]+$/, '').trim().slice(0, MAX_PLAYLIST_NAME_LENGTH).trim();
    // A dropped file is an M3U source; Xtream credentials of the slot are not carried over.
    const nextActive: PlaylistSource = { id: active.id, type: 'm3u', name: baseName || active.name, playlistUrl: url, epgUrl: active.epgUrl };
    const playlists = selection.playlists.map(playlist => playlist.id === active.id ? nextActive : playlist);
    const payload = { playlists, activePlaylistId: active.id, playlistUrl: url, epgUrl: nextActive.epgUrl };
    const mappingsObj = normalizeQualityMappings(qualityMappings);
    const wasConfigured = Boolean(active.playlistUrl.trim());
    resetRefreshBackoff();
    try {
      if (!await applySourceSelection(payload, mappingsObj)) return;
    } catch {
      setStatus(errorNotice('Failed to save settings.'));
      return;
    }
    if (!wasConfigured) void window.electron.recordTelemetryFeatureEvent?.('playlist-added')?.catch(() => {});
    setIsLoading(true);
    try {
      await refreshSources(active.id, url, nextActive.epgUrl, mappingsObj, { playlist: true, guide: Boolean(nextActive.epgUrl.trim()) });
      startTransition(() => setActiveSection('Live'));
    } finally {
      setIsLoading(false);
    }
  };

  const handleTestSources = (targetPlaylistUrl: string, targetEpgUrl: string) =>
    testSourceConnection(targetPlaylistUrl, targetEpgUrl, { notify: setStatus, t });

  const handleClearCache = async () => {
    await clearCache();
    await refreshStorageInfo();
  };

  const handleClearHistory = async () => {
    await watch.clearHistory();
    setStats(computeStats([]));
    await refreshStorageInfo();
  };

  const reminderSave = useRef(Promise.resolve());
  const handleToggleReminder = useCallback((channel: Channel, programme: EPGProgram, leadMinutes: Reminder['leadMinutes'] = 10) => {
    const id = `${channel.id}\u0000${programme.startUtc}`;
    reminderSave.current = reminderSave.current.then(async () => {
      // Reload before each queued edit so fast clicks and delivery markers are retained.
      const current = await window.electron.loadReminders();
      const existing = current.some(item => item.id === id);
      const start = Date.parse(programme.startUtc);
      if (!existing && !(start > Date.now())) {
        setStatus(warningNotice('This programme has already started.'));
        setEpgTickMs(Date.now());
        return;
      }
      const next = existing
        ? current.filter(item => item.id !== id)
        : [...current, { id, channelId: channel.id, programmeStartUtc: programme.startUtc, programmeTitle: programme.title.slice(0, 512), leadMinutes }];
      if (!await window.electron.saveReminders(next)) throw new Error('Failed to save reminder.');
      setReminders(next);
      if (!existing) void window.electron.recordTelemetryFeatureEvent('reminder').catch(() => {});
      setStatus(existing ? infoNotice('Reminder removed.') : !leadMinutes
        ? infoNotice('Reminder set for the start of {programme}.', { programme: programme.title })
        : start - leadMinutes * 60_000 <= Date.now() ? infoNotice('Programme reminder.')
          : infoNotice('Reminder set for {minutes} minutes before {programme}.', { minutes: leadMinutes, programme: programme.title }));
    }).catch(() => setStatus(errorNotice('Failed to save reminder.')));
  }, [setEpgTickMs]);

  const handleClearFavorites = async () => {
    updateFavorites(current => new Set(Array.from(current).filter(id => !channelBelongsToPlaylist(id, activePlaylistId))));
    await persistSettings();
  };

  const handleClearRecents = async () => {
    updateRecents(current => current.filter(id => !channelBelongsToPlaylist(id, activePlaylistId)));
    await persistSettings('');
  };

  const handleImportBackup = async (password: string) => {
    const result = await window.electron.importBackup(password);
    if (!result.ok) {
      if (result.canceled) return false;
      throw new Error(result.error || 'Backup import failed.');
    }
    if (result.warnings?.length) sessionStorage.setItem('freaky-import-notice', result.warnings.join('\n'));
    return true;
  };

  /** A running recording stops when the channel changes: ask first. */
  const confirmChannelChange = useCallback(async () => {
    if (!await isRecordingActive()) return true;
    return confirm({
      title: t('Stop recording and change channel?'),
      confirmLabel: t('Stop recording'),
      cancelLabel: t('Keep recording'),
      tone: 'danger'
    });
  }, [confirm, t]);

  const requestParentalUnlock = useCallback(() => new Promise<boolean>(resolve => {
    parentalUnlockResolverRef.current?.(false);
    parentalUnlockResolverRef.current = resolve;
    setParentalUnlockOpen(true);
  }), []);
  const finishParentalUnlock = useCallback((unlocked: boolean) => {
    setParentalUnlockOpen(false);
    // A damaged PIN may have been replaced in the dialog.
    if (unlocked) void refreshParentalLock();
    const resolve = parentalUnlockResolverRef.current;
    parentalUnlockResolverRef.current = null;
    resolve?.(unlocked);
  }, [refreshParentalLock]);

  /**
   * Playback gate for hidden channels, used by every path that starts a
   * channel. The lists and the active playlist are read at call time, so a
   * reminder that switched playlists is checked against the right source.
   */
  const authorizePlayback = useCallback(async (channel: Channel, playlistId: string, origin: PlaybackOrigin) => {
    const lists = visibilityListsRef.current;
    if (!hiddenChannelPredicate(playlistId, lists.hiddenGroupKeys, lists.hiddenChannelIds)(channel)) return true;
    const keys = restrictionKeysForChannel(playlistId, channel);
    const authorized = keys.some(key => authorizedPlaybackKeysRef.current.has(key));
    // Fails closed: an unreadable lock state counts as on.
    const lockEnabled = await refreshParentalLock();
    const decision = decidePlaybackAccess({
      restricted: true, lockEnabled, unlocked: parentalUnlockedRef.current || authorized, showHidden: showHiddenPreferenceRef.current, origin
    });
    if (decision !== 'unlock') return decision === 'allow';
    if (!await requestParentalUnlock()) return false;
    authorizedPlaybackKeysRef.current = new Set(keys);
    return true;
  }, [refreshParentalLock, requestParentalUnlock]);

  // Handle Play Channel
  const playChannel = useCallback(async (channel: Channel, saveState = true, preserveExpanded = false, explicitVariant = false,
    origin: PlaybackOrigin = 'user') => {
    try {
      for (const timer of startupTimerIdsRef.current) window.clearTimeout(timer);
      startupTimerIdsRef.current = [];
      // A manual selection replaces any pending keyboard zap.
      if (origin !== 'zap') zapSchedulerRef.current?.cancel();
      const source = getActivePlaylist(playlistSelectionRef.current);
      if (!channelBelongsToPlaylist(channel.id, source.id)) return;
      const request = ++playRequest.current;
      const grouped = channel.archive ? channel : attachPlaybackVariants(channel, channels);
      if (!await authorizePlayback(grouped, source.id, origin) || request !== playRequest.current) return;
      if (!await confirmChannelChange() || request !== playRequest.current) return;
      let playbackChannel: Channel;
      if (channel.archive) {
        const programme = channel.archive;
        if (source.type !== 'xtream' || !channel.streamId || !isArchiveAvailable(channel, programme, Date.now())) {
          setStatus(errorNotice('Archive unavailable.'));
          return;
        }
        const { duration, startUtc, durationMinutes } = archiveWindow(programme);
        const streamUrl = await window.electron.xtreamArchiveUrl(source.id, channel.streamId, startUtc, durationMinutes);
        if (playRequest.current !== request) return;
        playbackChannel = { ...channel, streamUrl, variants: undefined, duration };
      } else {
        playbackChannel = grouped;
        if (!explicitVariant) {
          playbackChannel = preferredQualityChannel(source.id, playbackChannel, qualityMappings, playback.autoQuality);
        }
      }

      await finishActiveRecording();
      const currentSource = getActivePlaylist(playlistSelectionRef.current);
      if (request !== playRequest.current || source.id !== currentSource.id || source.playlistUrl !== currentSource.playlistUrl) return;

      // Close active watch session first
      const previousSessionSave = endCurrentSessionRef.current();

      // Open new channel
      activeChannelRef.current = playbackChannel;
      setActiveChannel(playbackChannel);
      if (!preserveExpanded) setPlayerCollapseRequest(current => current + 1);
      setStatus(infoNotice('Playing {channel}.', { channel: playbackChannel.name }));

      // Add to recently viewed, then start the new watch session
      updateRecents(current => rememberPlaylistChannel(current, playbackChannel.id));
      startSession(playbackChannel, source.id, qualityMappings);

      if (saveState) {
        await Promise.all([previousSessionSave, persistSettings(playbackChannel.id)]);
      } else {
        await previousSessionSave;
      }
    } catch {
      console.error('Play channel failed.');
      setStatus(errorNotice('Playback failed. Stream could not be opened.'));
    }
  }, [authorizePlayback, channels, confirmChannelChange, endCurrentSessionRef, persistSettings, playback.autoQuality, playlistSelectionRef,
    qualityMappings, startSession, updateRecents]);

  const playArchive = useCallback((channel: Channel, archive: EPGProgram) => {
    void playChannel({ ...channel, archive });
  }, [playChannel]);

  const openReminderChannel = async (reminder: Reminder) => {
    const selection = playlistSelectionRef.current;
    const source = selection.playlists.find(item => channelBelongsToPlaylist(reminder.channelId, item.id));
    if (!source?.playlistUrl) {
      setStatus(errorNotice('Reminder channel unavailable.'));
      return;
    }
    if (!await handleNavigate('Live')) return;
    try {
      let channel = playableChannelIndex.channelById.get(reminder.channelId);
      if (source.id !== selection.activePlaylistId) {
        if (!await applySourceSelection({
          playlists: selection.playlists, activePlaylistId: source.id,
          playlistUrl: source.playlistUrl, epgUrl: source.epgUrl
        }, qualityMappings)) return;
        if (playlistSelectionRef.current.activePlaylistId !== source.id) return;
        const findChannel = () => buildPlayableChannelIndex(groupChannelsByQuality(
          cachedSourcesRef.current?.channels || [], qualityMappings
        )).channelById.get(reminder.channelId);
        channel = findChannel();
        if (!channel) {
          const request = playRequest.current;
          await refreshSources(source.id, source.playlistUrl, source.epgUrl, qualityMappings, { playlist: true, guide: false });
          if (request !== playRequest.current || playlistSelectionRef.current.activePlaylistId !== source.id) return;
          channel = findChannel();
        }
      }
      if (channel) await playChannel(channel);
      else setStatus(errorNotice('Reminder channel unavailable.'));
    } catch {
      setStatus(errorNotice('Reminder channel unavailable.'));
    }
  };

  useEffect(() => {
    playChannelRef.current = playChannel;
  }, [playChannel]);

  useEffect(() => window.electron.onAppBeforeClose(() => {
    void (async () => {
      if (settingsDirty) {
        // The host closes anyway after its handshake deadline, as it did with window.confirm.
        if (closeConfirmPendingRef.current) return;
        closeConfirmPendingRef.current = true;
        let discard: boolean;
        try {
          discard = await confirm({ title: t('Discard unsaved settings changes?'), confirmLabel: t('Discard'), tone: 'danger' });
        } finally {
          closeConfirmPendingRef.current = false;
        }
        if (!discard) {
          window.electron.cancelAppClose();
          return;
        }
      }
      try {
        await finishActiveRecording();
        await flushPendingVolumeSave();
        await endCurrentSessionRef.current();
      } finally {
        window.electron.confirmAppClose();
      }
    })();
  }), [confirm, endCurrentSessionRef, flushPendingVolumeSave, settingsDirty, t]);

  const handleToggleFavorite = useCallback(async (channel: Channel) => {
    const variantIds = getChannelVariantIds(channel);
    let added = false;
    updateFavorites(current => {
      const updated = new Set(current);
      if (variantIds.some(id => updated.has(id))) {
        for (const id of variantIds) updated.delete(id);
      } else {
        for (const id of variantIds) updated.add(id);
        added = true;
      }
      return updated;
    });
    setStatus(infoNotice(added ? '{channel} added to favourites.' : '{channel} removed from favourites.', { channel: channel.name }));
    if (added) void window.electron.recordTelemetryFeatureEvent?.('favorite-added')?.catch(() => {});
    await persistSettings();
  }, [persistSettings, updateFavorites]);

  // Channel visibility: saved immediately, like favourites.
  // A full restriction list refuses the change; existing restrictions are never evicted.
  const reportVisibilitySaveFailure = useCallback((error?: unknown) => setStatus(error instanceof VisibilityLimitError
    ? errorNotice(error.list === 'hiddenGroupKeys'
      ? 'Too many hidden groups. Show a hidden group before hiding another.'
      : 'Too many hidden channels. Show a hidden channel before hiding another.')
    : errorNotice('Failed to save settings.')), []);
  const handleUpdateChannelVisibility = useCallback((patch: ChannelVisibilityPatch) => {
    void patchDisplay(current => mergeVisibilityPatch(current, patch, activePlaylistId)).catch(reportVisibilitySaveFailure);
  }, [activePlaylistId, patchDisplay, reportVisibilitySaveFailure]);
  const handleHideChannel = useCallback((channel: Channel) => {
    void patchDisplay(current => ({ hiddenChannelIds: toggleHiddenChannel(current.hiddenChannelIds, activePlaylistId, channel, true) }))
      .catch(reportVisibilitySaveFailure);
  }, [activePlaylistId, patchDisplay, reportVisibilitySaveFailure]);
  const handleUnhideChannel = useCallback((channel: Channel) => {
    void patchDisplay(current => ({ hiddenChannelIds: toggleHiddenChannel(current.hiddenChannelIds, activePlaylistId, channel, false) }))
      .catch(reportVisibilitySaveFailure);
  }, [activePlaylistId, patchDisplay, reportVisibilitySaveFailure]);

  const handleShowHiddenChannelsChange = useCallback(async (show: boolean) => {
    if (!show) {
      // Relock: pending zaps may target channels that are hidden again.
      zapSchedulerRef.current?.cancel();
      authorizedPlaybackKeysRef.current = new Set();
      setShowHiddenPreference(false);
      setParentalUnlocked(false);
      return;
    }
    if (!await refreshParentalLock()) {
      setShowHiddenPreference(true);
      return;
    }
    if (await requestParentalUnlock()) setParentalUnlocked(true);
  }, [refreshParentalLock, requestParentalUnlock]);

  const handleVideoFitChange = useCallback((videoFit: VideoFit) => {
    void patchDisplay({ videoFit }).catch(reportVisibilitySaveFailure);
  }, [patchDisplay, reportVisibilitySaveFailure]);

  // Channel Navigation: zapping and channel numbers
  const tuneChannel = useCallback((channel: Channel) => {
    void window.electron.recordTelemetryFeatureEvent?.('channel-zap')?.catch(() => {});
    void playChannelRef.current?.(channel, true, true, false, 'zap');
  }, []);

  useEffect(() => {
    const scheduler = createZapScheduler<Channel>({
      showPreview: setZapPreview,
      showDigits: setZapDigits,
      digitLimit: () => zapDigitLimit(visibleChannelsRef.current),
      findByNumber: number => findChannelByNumber(visibleChannelsRef.current, number),
      // Delayed targets are tuned only while playing and while still visible.
      resolveTarget: target => activeChannelRef.current ? visibleChannelIndexRef.current.channelById.get(target.id) ?? null : null,
      tune: tuneChannel
    });
    zapSchedulerRef.current = scheduler;
    return () => {
      scheduler.dispose();
      if (zapSchedulerRef.current === scheduler) zapSchedulerRef.current = null;
    };
  }, [tuneChannel]);

  const tuneChannelRelative = useCallback((offset: number, repeat = false) => {
    const list = visibleChannelsRef.current;
    if (list.length === 0) return;
    const now = performance.now();
    if (!acceptZapStep(repeat, lastZapStepAtRef.current, now)) return;
    lastZapStepAtRef.current = now;

    const currentChannel = zapSchedulerRef.current?.pendingTarget() ?? activeChannelRef.current;
    const currentIndex = currentChannel
      ? visibleChannelIndex.indexById.get(currentChannel.id) ?? -1
      : -1;
    zapSchedulerRef.current?.schedule(list[getRelativeChannelIndex(currentIndex, offset, list.length)]);
  }, [visibleChannelIndex]);

  const handleNextChannel = useCallback(() => tuneChannelRelative(1), [tuneChannelRelative]);
  const handlePrevChannel = useCallback(() => tuneChannelRelative(-1), [tuneChannelRelative]);

  const handleZapDigit = useCallback((digit: string) => {
    zapSchedulerRef.current?.digit(digit);
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (effectiveActiveSection === 'YearReview' || event.defaultPrevented || isShortcutBlocked(event.target)) return;
      if (event.key === '?' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        setShortcutsOpen(true);
        return;
      }
      const hasActiveChannel = Boolean(activeChannelRef.current);
      const digit = zapDigit(event);
      if (digit !== null) {
        if (!hasActiveChannel || event.repeat) return;
        event.preventDefault();
        handleZapDigit(digit);
        return;
      }
      const action = resolveChannelShortcut(
        {
          key: event.key,
          altKey: event.altKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
          defaultPrevented: event.defaultPrevented,
          target: event.target as HTMLElement | null
        },
        hasActiveChannel
      );
      if (!action) return;
      if ((action === 'prev-channel' || action === 'next-channel') && !hasActiveChannel) return;
      event.preventDefault();
      if (action === 'prev-channel') {
        tuneChannelRelative(-1, event.repeat);
      } else if (action === 'next-channel') {
        tuneChannelRelative(1, event.repeat);
      } else if (action === 'volume-up') {
        changeVolume(nextVolume(volume, 1));
      } else if (action === 'volume-down') {
        changeVolume(nextVolume(volume, -1));
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [changeVolume, effectiveActiveSection, handleZapDigit, tuneChannelRelative, volume]);

  const handleRefreshStats = useCallback(async () => {
    setStatsError('');
    try {
      const history = await loadStatisticsHistory();
      setStats(computeStats(history, { qualityMappings }));
    } catch (error) {
      setStatsError('Unable to load statistics.');
      throw error;
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- Date labels follow the shared locale.
  }, [loadStatisticsHistory, qualityMappings, locale]);

  const handleCopyStatsCard = useCallback(async (png: Uint8Array) => {
    const result = await window.electron.copyStatisticsCard({ pngBytes: png });
    if (!result.ok) throw new Error(result.error || 'Unable to copy the statistics image.');
  }, []);

  const handleSaveStatsCard = useCallback(async (png: Uint8Array) => {
    const result = await window.electron.saveStatisticsCard({
      pngBytes: png,
      suggestedName: `FreakyIPTV_Statistics_${new Date().toISOString().slice(0, 10)}`
    });
    if (!result.ok && !result.canceled) throw new Error(result.error || 'Unable to save the statistics image.');
  }, []);

  useEffect(() => {
    if (activeSection !== 'Stats') return;
    const timeoutId = window.setTimeout(() => {
      void handleRefreshStats().catch(err => console.error('Failed to refresh statistics:', err));
    }, 0);

    return () => window.clearTimeout(timeoutId);
  }, [activeSection, handleRefreshStats, locale]);

  const handleSidebarNavigate = useCallback((section: string) => {
    if (section === 'YearReview' && annualReview) {
      void handleOpenReview(annualReview);
      return;
    }
    void handleNavigate(section);
  }, [annualReview, handleNavigate, handleOpenReview]);

  const handleHomeGreetingAction = useCallback((action: HomeGreetingAction) => {
    if (action.kind === 'play-channel') {
      const channel = visibleChannelIndex.channelById.get(action.channelId);
      if (channel) {
        void playChannel(channel);
        return;
      }
      void handleNavigate('Live');
      return;
    }
    void handleNavigate(action.section);
  }, [handleNavigate, playChannel, visibleChannelIndex]);


  const renderLiveGrid = (favoritesOnly: boolean) => (
    <LiveGrid key={favoritesOnly ? 'favorites' : 'live'} onNavigate={handleNavigate}
      channels={visibleChannels}
      categories={categories}
      activeChannel={activeChannel}
      favoriteChannelIds={favoriteChannelIds}
      onPlayChannel={playChannel}
      onToggleFavorite={handleToggleFavorite}
      getChannelEpgInfo={getChannelEpgInfo}
      showFavoritesOnly={favoritesOnly}
      qualityMappings={qualityMappings}
      groupEntries={groupEntries}
      showHiddenChannels={showHiddenChannels}
      onShowHiddenChannelsChange={handleShowHiddenChannelsChange}
      onUpdateChannelVisibility={handleUpdateChannelVisibility}
      onHideChannel={handleHideChannel}
      parentalLockEnabled={parentalLockEnabled}
      isChannelHidden={showHiddenChannels ? isChannelHidden : undefined}
      onUnhideChannel={handleUnhideChannel}
    />
  );

  const renderActiveSection = () => {
    switch (effectiveActiveSection) {
      case 'Live':
        return renderLiveGrid(false);
      case 'Favorites':
        return renderLiveGrid(true);
      case 'Guide':
        return (
          <TvGuideTab
            onPlayArchive={playArchive}
            schedules={channelProgramLookup.programs}
            nowMs={epgTickMs}
            notice={guideStatus.notice.tone === 'warning' ? guideNotice : ''}
            refreshing={refreshingGuide}
            onRetry={epgUrl ? retryGuide : undefined}
            onNavigate={handleNavigate}
            channels={visibleChannels}
            qualityMappings={qualityMappings}
            onPlayChannel={playChannel}
            getChannelEpgInfo={getChannelEpgInfo}
            reminders={reminders}
            onToggleReminder={handleToggleReminder}
          />
        );
      case 'Stats':
        return stats ? (
          <Suspense fallback={<div role="status" aria-live="polite" className="app-loading-state">{t('Loading statistics…')}</div>}>
            <StatsTab
              stats={stats}
              historyRetentionDays={historyRetentionDays}
              playlists={playlistSelection.playlists}
              qualityMappings={qualityMappings}
              onRefreshStats={handleRefreshStats}
              onCopyStatsCard={handleCopyStatsCard}
              onSaveStatsCard={handleSaveStatsCard}
            />
          </Suspense>
        ) : statsError ? (
          <div className="app-loading-state" role="alert">
            <span>{t(statsError)}</span>
            <button className="btn-secondary" onClick={() => void handleRefreshStats().catch(() => {})}>{t('Retry')}</button>
          </div>
        ) : (
          <div role="status" aria-live="polite" className="app-loading-state">{t('Loading statistics…')}</div>
        );
      case 'Recordings':
        return <RecordingsTab resumeRecordingId={resumeRecordingId} onResumeHandled={() => setResumeRecordingId(undefined)} onBrowseChannels={() => void handleNavigate('Live')} />;
      case 'YearReview':
        return annualReview?.annualData ? (
          <Suspense fallback={<div role="status" aria-live="polite" className="app-loading-state">{t('Loading Year Review…')}</div>}>
            <AnnualReview data={annualReview.annualData} onExit={() => void handleNavigate('Home')} />
          </Suspense>
        ) : null;
      case 'About':
        return <AboutTab appUpdate={appUpdate} />;
      case 'Settings':
        return (
          <SettingsTab
            initialPlaylistSelection={playlistSelection}
            initialQualityMappings={qualityMappings}
            initialAutoRefreshHours={autoRefreshHours}
            initialAutoplayLastChannel={autoplayLastChannel}
            initialPlayback={playback}
            initialGlobalEngine={globalEngine}
            initialLiveTimeshiftEnabled={liveTimeshiftEnabled}
            initialHistoryRetentionDays={historyRetentionDays}
            initialDiscordRpcEnabled={discordRpcEnabled}
            initialDiscordShowChannel={discordShowChannel}
            initialDiscordShowProgram={discordShowProgram}
            initialDiscordShowArtwork={discordShowArtwork}
            initialDiscordClientId={discordClientId}
            initialAppearance={appearance}
            initialLanguage={language}
            initialRecordingDirectory={recordingDirectory}
            initialTelemetryEnabled={telemetryEnabled}
            initialCrashReportsEnabled={crashReportsEnabled}
            cacheStatus={renderNotice(cacheNotice, t)}
            guideStatus={guideNotice}
            statusText={renderNotice(status, t)}
            isLoading={isLoading}
            storageInfo={storageInfo}
            storageHealth={storageHealth}
            favoritesCount={favoritesCount}
            recentCount={recentChannelIds.filter(id => channelBelongsToPlaylist(id, activePlaylistId)).length}
            onSave={handleSaveSettings}
            onSaveAndRefresh={handleSaveAndRefresh}
            onTestSources={handleTestSources}
            onClearCache={handleClearCache}
            onClearHistory={handleClearHistory}
            onClearFavorites={handleClearFavorites}
            onClearRecents={handleClearRecents}
            onImportBackup={handleImportBackup}
            onDirtyChange={setSettingsDirty}
            initialReduceVisualEffects={display.reduceVisualEffects}
            initialVideoFit={display.videoFit}
            initialHiddenGroupKeys={display.hiddenGroupKeys}
            initialHiddenChannelIds={display.hiddenChannelIds}
            parentalLockEnabled={parentalLockEnabled}
            parentalLockDamaged={parentalLockDamaged}
            onParentalLockChange={() => void refreshParentalLock()}
          />
        );
      case 'Home':
      default:
        return (
          <HomeTab
            schedules={channelProgramLookup.programs}
            nowMs={epgTickMs}
            reminders={reminders}
            watchHistory={watchHistory}
            onToggleReminder={handleToggleReminder}
            onResumeArchive={(channel, archive, resumeSeconds) => void playChannel({ ...channel, archive, resumeSeconds })}
            onResumeRecording={id => {
              setResumeRecordingId(id);
              void handleNavigate('Recordings');
            }}
            channels={visibleChannels}
            hasPlaylist={Boolean(playlistUrl.trim())}
            greeting={homeGreeting}
            recentChannels={recentChannels}
            activeChannel={activeChannel}
            favoriteChannelIds={favoriteChannelIds}
            onPlayChannel={playChannel}
            onToggleFavorite={handleToggleFavorite}
            getChannelEpgInfo={getChannelEpgInfo}
            onNavigate={handleNavigate}
            onGreetingAction={handleHomeGreetingAction}
            qualityMappings={qualityMappings}
            displayedReview={displayedReview}
            isDisplayedReviewOpened={isDisplayedReviewOpened}
            onOpenReview={(review) => { void handleOpenReview(review); }}
            onDismissReview={(review) => { void handleDismissReview(review); }}
            onAddLocalPlaylist={source => { void handleAddLocalPlaylist(source); }}
          />
        );
    }
  };

  const sectionTitle = effectiveActiveSection === 'Home' ? 'Home' : effectiveActiveSection === 'YearReview' ? 'Year Review' : effectiveActiveSection === 'Live' ? 'Live TV' : effectiveActiveSection === 'Guide' ? 'TV Guide' : effectiveActiveSection === 'Stats' ? 'Statistics' : effectiveActiveSection === 'Favorites' ? 'Favourites' : effectiveActiveSection;
  const hasStatusError = isAlertNotice(status);
  const starting = startupProgress !== null;
  const zapNumberChannel = zapDigits ? findChannelByNumber(visibleChannels, Number(zapDigits)) : null;

  const shell = (
    <div 
      className="app-shell"
      inert={starting}
      aria-hidden={starting || undefined}
      style={{
        display: 'flex',
        width: '100vw',
        height: '100vh',
        background: 'transparent',
        overflow: 'hidden'
      }}
    >
      <ReminderNotifications onOpen={openReminderChannel} />
      {/* App Sidebar */}
      <Sidebar
        activeSection={effectiveActiveSection}
        onNavigate={handleSidebarNavigate}
        isCollapsed={isSidebarCollapsed}
        onToggleCollapse={handleToggleSidebar}
        showYearReview={Boolean(annualReview)}
        updateVersion={appUpdate?.version}
      />

      {/* Main Content Pane */}
      <main
        className={`app-main-surface ${activeChannel ? 'app-main-surface--compact-player' : ''}`}
        aria-labelledby="active-section-title"
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          padding: '24px 28px',
          height: '100%',
          overflow: 'hidden',
          position: 'relative'
        }}
      >
        <h1 id="active-section-title" className="sr-only">{t(sectionTitle)}</h1>
        {hasStatusError && (
          <div className="app-status-alert" role="alert">
            {renderNotice(status, t)}
          </div>
        )}
        <div className="app-status-notice" role="status" aria-live="polite">
          {transientNotice && renderNotice(transientNotice, t)}
        </div>
        {zapDigits ? (
          <div className="zap-overlay zap-overlay--number" role="status" aria-live="polite">
            <div className="zap-overlay-placeholder" aria-hidden="true">{zapDigits}</div>
            <div>
              <span>{t('Channel number')}</span>
              <strong>{zapNumberChannel
                ? getChannelBaseNamePreserveCase(zapNumberChannel.name, qualityMappings) || zapNumberChannel.name
                : t('No channel {number}', { number: zapDigits })}</strong>
            </div>
          </div>
        ) : zapPreview && (
          <div className="zap-overlay" role="status" aria-live="polite">
            {isUsableChannelLogo(zapPreview.logoUrl) ? <img src={zapPreview.logoUrl} alt="" /> : <div className="zap-overlay-placeholder" aria-hidden="true">{getChannelInitials(zapPreview.name)}</div>}
            <div>
              <span>{getChannelQualityLabel(zapPreview.name, qualityMappings)}</span>
              <strong>{getChannelBaseNamePreserveCase(zapPreview.name, qualityMappings) || zapPreview.name}</strong>
              <small>{(() => {
                const program = getChannelEpgInfo(zapPreview).program;
                return program ? displayProgrammeTitle(program.title, t) : t('Live TV');
              })()}</small>
            </div>
          </div>
        )}
        {/* Active Tab View */}
        <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
          {isLoading && effectiveActiveSection !== 'Settings' ? (
            <div 
              role="status"
              aria-live="polite"
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                height: '100%',
                gap: '16px'
              }}
            >
              <svg className="animate-spin" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="var(--accent-primary)" strokeWidth="3.5" style={{ animation: 'spin 1s linear infinite' }} aria-hidden="true">
                <circle cx="12" cy="12" r="10" stroke="rgba(255,255,255,0.1)"/>
                <path d="M4 12a8 8 0 0 1 8-8" />
              </svg>
              <span style={{ fontSize: '14px', color: 'var(--text-secondary)', fontWeight: 500 }}>
                {t('Loading cache database…')}
              </span>
            </div>
          ) : (
            <Suspense fallback={<div role="status" className="app-loading-state">{t('Loading…')}</div>}>
              {renderActiveSection()}
            </Suspense>
          )}
        </div>

        {/* Unified Bottom Expandable Video Player */}
        {activeChannel && (
          <Suspense
            fallback={
              <div
                className="player-shell player-shell--compact"
                style={{
                  marginTop: '16px',
                  justifyContent: 'center',
                  color: 'var(--text-secondary)',
                  fontSize: '13px',
                  fontWeight: 600
                }}
              >
                {t('Loading player…')}
              </div>
            }
          >
            <VideoPlayer
              sourceId={activePlaylistId}
              globalEngine={globalEngine}
              {...playback}
              singleConnection={activeSource.type === 'xtream' && activeSource.account?.maxConnections === 1}
              channel={activeChannel}
              availableChannels={visibleChannels}
              volume={volume}
              onVolumeChange={changeVolume}
              onStop={handleStopPlayback}
              onNextChannel={handleNextChannel}
              onPrevChannel={handlePrevChannel}
              sessionId={activeSessionId}
              onRecordSessionBytes={handleRecordSessionBytes}
              collapseRequest={playerCollapseRequest}
              currentProgram={activeChannel.archive || activeChannelEpgInfo.program}
              currentProgress={activeChannelEpgInfo.progress}
              epgTickMs={epgTickMs}
              onPlayChannel={variant => void playChannel(variant, true, true, true)}
              qualityMappings={qualityMappings}
              liveTimeshiftEnabled={liveTimeshiftEnabled}
              onPlaybackEvent={handlePlaybackEvent}
              videoFit={display.videoFit}
              onVideoFitChange={handleVideoFitChange}
              reduceVisualEffects={display.reduceVisualEffects}
              onSleepTimerElapsed={handleSleepTimerElapsed}
            />
          </Suspense>
        )}
      </main>
      {showTelemetryPrompt && !isLoading && !starting && (
        <TelemetryConsentModal
          onAccept={() => void decideTelemetryConsent(true)}
          onDecline={() => void decideTelemetryConsent(false)}
          isSaving={savingTelemetryConsent}
        />
      )}
      <ReleaseNotesModal enabled={!starting && !isLoading && !showTelemetryPrompt} />
      {shortcutsOpen && (
        <Suspense fallback={null}>
          <ShortcutsHelpDialog open onClose={() => setShortcutsOpen(false)} />
        </Suspense>
      )}
      {parentalUnlockOpen && (
        <Suspense fallback={null}>
          <ParentalUnlockDialog open damaged={parentalLockDamaged} onUnlocked={() => finishParentalUnlock(true)} onCancel={() => finishParentalUnlock(false)} />
        </Suspense>
      )}
    </div>
  );

  return (
    <>
      {shell}
      {starting && <StartupScreen progress={startupProgress} onDone={dismissStartup} />}
    </>
  );
};

export default App;
