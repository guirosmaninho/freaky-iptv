import { updateWatchTiming } from './services/watchTiming';
import { archiveWindow } from './services/archivePlayback';
import { isArchiveAvailable } from './services/archiveGuide';
import { globalEngineMode, saveGlobalEngine } from './services/engineFallback';
import { useI18n } from './hooks/useI18n';
import { setAppLanguage } from './services/i18n';
import React, { lazy, startTransition, Suspense, useCallback, useState, useEffect, useEffectEvent, useMemo, useRef } from 'react';
import { ReminderNotifications } from './components/ReminderNotifications';
import { Sidebar } from './components/Sidebar';
import { HomeTab } from './components/HomeTab';
import { TelemetryConsentModal } from './components/TelemetryConsentModal';
import { ReleaseNotesModal } from './components/ReleaseNotesModal';
import type { SettingsSavePayload } from './components/SettingsTab';
import type { AvailableReview, Channel, EPGProgram, EpgGuide, AppSettings, WatchSession, CacheSnapshot, StorageInfo, PlaybackSessionEvent, UiTheme, AppLanguage, Reminder, TelemetryConsent, UpdateCheckResult } from './types';
import { classifyPlaybackFailure } from './services/playbackFailure';
import { createPlaybackClock } from './services/playbackClock';
import { downloadAndParseM3U } from './services/m3uParser';
import { CACHE_PARSER_VERSION, CACHE_SCHEMA_VERSION, emptyGuide, guideEndsAt, guideRefreshFailure, restoreSourceCache, retainMissingSchedules, sourceRefreshNeeds, type CachedSources } from './services/sourceCache';
import { channelBelongsToPlaylist, getActivePlaylist, rememberPlaylistChannel, resolvePlaylistSelection, scopePlaylistChannelId } from './services/playlistSources';
import { downloadAndParseEPG } from './services/epgDownload';
import { computeStats } from './services/statsCalculator';
import type { ComputedStats } from './services/statsCalculator';
import { EMPTY_CHANNEL_EPG_INFO, getEpgInfoFromPrograms, createChannelEpgReader } from './services/epgSchedule';
import { buildChannelProgramLookup } from './services/channelEpgLookup';
import { sha256Short, getChannelBaseName, getChannelBaseNamePreserveCase, getChannelQualityLabel } from './services/utils';
import { DEFAULT_APP_BEHAVIOUR, DEFAULT_QUALITY_MAPPINGS, normalizeQualityMappings, validateSourceUrl } from './services/settingsValidation';
import { getRelativeChannelIndex, nextVolume, resolveChannelShortcut } from './services/channelNavigation';
import { buildCategoryList, getChannelVariantIds, isChannelFavorite, buildPlayableChannelIndex, attachPlaybackVariants, groupChannelsByQuality } from './services/channelCollection';
import { preferredQualityChannel } from './services/playbackRecovery';
import { playbackOptions } from './services/playbackOptions';
import { clearResumePositions, pruneResumePositions } from './services/resume';
import { clearShortFailures, pruneShortFailures, recordShortFailure } from './services/playbackQuality';
import { getChannelInitials, isUsableChannelLogo } from './services/channelArtwork';
import { appendOpenedReviewId, computeAvailableReviews, getDisplayReview, normalizeOpenedReviewIds } from './services/reviewCalculator';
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

const VOLUME_PERSIST_DEBOUNCE_MS = 400;

async function finishActiveRecording() {
  const recording = await window.electron.getRecordingState();
  if (recording.status !== 'recording' && recording.status !== 'finalizing') return;
  // stopSourceRecording returns the in-flight finalization promise as well.
  await window.electron.stopSourceRecording();
}

const countEpgPrograms = (programsByChannel: Record<string, EPGProgram[]>) => {
  let count = 0;
  for (const list of Object.values(programsByChannel)) {
    count += list.length;
  }
  return count;
};

const getErrorMessage = (err: unknown, fallback: string) => {
  return err instanceof Error && err.message ? err.message : fallback;
};

const pruneWatchHistory = (history: WatchSession[], retentionDays: number) => {
  if (retentionDays <= 0) return history;

  const cutoffMs = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  return history.filter(session => {
    const endMs = new Date(session.endTimeUtc || session.startTimeUtc).getTime();
    return Number.isFinite(endMs) && endMs >= cutoffMs;
  });
};

const ensureIpcSuccess = (result: boolean, message: string) => {
  if (!result) throw new Error(message);
};

export const App: React.FC = () => {
  const { t, locale } = useI18n();
  // Navigation & UI States
  const [activeSection, setActiveSection] = useState('Home');
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(() => window.innerWidth < 1200);
  const [isLoading, setIsLoading] = useState(true);
  const [appUpdate, setAppUpdate] = useState<UpdateCheckResult | null>(null);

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
  
  // App settings & sources
  const [playlistSelection, setPlaylistSelection] = useState(resolvePlaylistSelection);
  const playlistSelectionRef = useRef(playlistSelection);
  const activeSource = getActivePlaylist(playlistSelection);
  const { id: activePlaylistId, playlistUrl, epgUrl } = activeSource;
  const [volume, setVolume] = useState(80);
  const [favoriteChannelIds, setFavoriteChannelIds] = useState<Set<string>>(new Set());
  const [recentChannelIds, setRecentChannelIds] = useState<string[]>([]);
  const [rawChannels, setRawChannels] = useState<Channel[]>([]);
  const [qualityMappings, setQualityMappings] = useState<Record<string, string>>(DEFAULT_QUALITY_MAPPINGS);
  const [autoRefreshHours, setAutoRefreshHours] = useState(DEFAULT_APP_BEHAVIOUR.autoRefreshHours);
  const [autoplayLastChannel, setAutoplayLastChannel] = useState(DEFAULT_APP_BEHAVIOUR.autoplayLastChannel);
  const [resumeRecordingId, setResumeRecordingId] = useState<string>();
  const [playback, setPlayback] = useState(() => playbackOptions());
  const [globalEngine, setGlobalEngine] = useState(globalEngineMode);
  const [liveTimeshiftEnabled, setLiveTimeshiftEnabled] = useState(DEFAULT_APP_BEHAVIOUR.liveTimeshiftEnabled);
  const [historyRetentionDays, setHistoryRetentionDays] = useState(DEFAULT_APP_BEHAVIOUR.historyRetentionDays);
  const [appearance, setAppearance] = useState<UiTheme>('system');
  const [language, setLanguage] = useState<AppLanguage>('system');
  const [recordingDirectory, setRecordingDirectory] = useState('');
  
  // Discord settings
  const [discordRpcEnabled, setDiscordRpcEnabled] = useState(true);
  const [discordShowChannel, setDiscordShowChannel] = useState(true);
  const [discordShowProgram, setDiscordShowProgram] = useState(true);
  const [discordShowArtwork, setDiscordShowArtwork] = useState(true);
  const [discordClientId, setDiscordClientId] = useState('1514411481259577364');

  // Anonymous opt-in telemetry settings
  const [telemetryConsent, setTelemetryConsent] = useState<TelemetryConsent>('undecided');
  const [telemetryEnabled, setTelemetryEnabled] = useState(false);
  const [crashReportsEnabled, setCrashReportsEnabled] = useState(false);
  const [showTelemetryPrompt, setShowTelemetryPrompt] = useState(false);
  const [savingTelemetryConsent, setSavingTelemetryConsent] = useState(false);
  

  // Channels and EPG guide data
  const [channels, setChannels] = useState<Channel[]>([]);
  const [categories, setCategories] = useState<string[]>(['All channels']);
  const [epgGuide, setEpgGuide] = useState<EpgGuide>(emptyGuide);
  const [sourcesReady, setSourcesReady] = useState(false);

  // Active video channel & controls
  const [activeChannel, setActiveChannel] = useState<Channel | null>(null);
  const [activeSessionId, setActiveSessionId] = useState('');
  const [playerCollapseRequest, setPlayerCollapseRequest] = useState(0);
  const [currentPlayStartTime, setCurrentPlayStartTime] = useState<string>('');
  const [zapPreview, setZapPreview] = useState<Channel | null>(null);

  // Statistics and history
  const [watchHistory, setWatchHistory] = useState<WatchSession[]>([]);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [stats, setStats] = useState<ComputedStats | null>(null);
  const [statsError, setStatsError] = useState('');
  const [epgTickMs, setEpgTickMs] = useState(() => Date.now());
  const [reviewClockMs, setReviewClockMs] = useState(() => Date.now());
  const [openedReviewIds, setOpenedReviewIds] = useState<string[]>([]);
  const [dismissedReviewIds, setDismissedReviewIds] = useState<string[]>([]);
  const [homeGreetingSelection, setHomeGreetingSelection] = useState<HomeGreetingSelection | null>(null);

  // Status and logs
  const [cacheStatusText, setCacheStatusText] = useState('No cache loaded');
  const [guideStatus, setGuideStatus] = useState<{ text: string; warning: boolean; lastSuccess?: string | null }>({ text: 'No guide loaded', warning: false });
  const [refreshingGuide, setRefreshingGuide] = useState(false);
  const guideNotice = guideStatus.lastSuccess
    ? t(guideStatus.text) + ' ' + t('Showing the guide saved on {date}.', { date: new Date(guideStatus.lastSuccess).toLocaleString(locale) })
    : t(guideStatus.text);
  const [statusText, setStatusText] = useState(() => {
    const importNotice = sessionStorage.getItem('freaky-import-notice');
    if (importNotice) sessionStorage.removeItem('freaky-import-notice');
    return importNotice || 'Ready';
  });
  const [storageInfo, setStorageInfo] = useState<StorageInfo | null>(null);

  useEffect(() => { void setAppLanguage(language).catch(() => setStatusText('Unable to load the application language.')); document.documentElement.lang = locale; }, [language, locale]);

  // Active watch session tracker ref
  const activeSessionRef = useRef<WatchSession | null>(null);
  const activeSessionTelemetryRef = useRef<Omit<Extract<PlaybackSessionEvent, { type: 'metrics' }>, 'type' | 'atUtc'>>({});
  const activePlaybackClock = useRef(createPlaybackClock());
  const lastBufferingStartedAtMsRef = useRef<number | null>(null);
  const tickerRef = useRef<number | null>(null);
  const startupTimerIdsRef = useRef<number[]>([]);
  const watchHistoryRef = useRef<WatchSession[]>([]);
  const openedReviewIdsRef = useRef<string[]>([]);
  const dismissedReviewIdsRef = useRef<string[]>([]);
  const cachedSourcesRef = useRef<CachedSources | null>(null);
  const syncInProgressRef = useRef(false);
  const lastSyncAttemptRef = useRef(0);
  const endCurrentSessionRef = useRef<() => Promise<void>>(async () => {});
  const playChannelRef = useRef<((channel: Channel, saveState?: boolean, preserveExpanded?: boolean) => Promise<void>) | null>(null);
  const volumeSaveTimerRef = useRef<number | null>(null);
  const pendingVolumeSaveRef = useRef<(() => Promise<void>) | null>(null);
  const activeChannelRef = useRef<Channel | null>(null);
  const zapPreviewTimerRef = useRef<number | null>(null);
  const sourceSyncSequenceRef = useRef(0);

  useEffect(() => {
    activeChannelRef.current = activeChannel;
  }, [activeChannel]);

  const refreshStorageInfo = useCallback(async () => {
    try {
      setStorageInfo(await window.electron.getStorageInfo());
    } catch (err) {
      console.warn('Failed to load storage info:', err);
    }
  }, []);

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const applyAppearance = () => {
      const resolved = appearance === 'system' ? (media.matches ? 'dark' : 'light') : appearance;
      document.documentElement.dataset.theme = resolved;
      document.documentElement.style.colorScheme = resolved;
    };

    applyAppearance();
    if (appearance !== 'system') return;
    media.addEventListener('change', applyAppearance);
    return () => media.removeEventListener('change', applyAppearance);
  }, [appearance]);

  const channelProgramLookup = useMemo(
    () => buildChannelProgramLookup(channels, epgGuide, qualityMappings),
    [channels, epgGuide, qualityMappings]
  );

  const playableChannelIndex = useMemo(
    () => buildPlayableChannelIndex(channels),
    [channels]
  );

  const favoritesCount = useMemo(
    () => channels.reduce((count, channel) => count + (isChannelFavorite(channel, favoriteChannelIds) ? 1 : 0), 0),
    [channels, favoriteChannelIds]
  );

  const recentChannels = useMemo(() => {
    const list: Channel[] = [];
    const seen = new Set<string>();

    for (const id of recentChannelIds) {
      const found = playableChannelIndex.channelById.get(id);
      if (found && !seen.has(found.id)) {
        seen.add(found.id);
        list.push(found);
      }
    }

    return list;
  }, [playableChannelIndex, recentChannelIds]);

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
    channels,
    recentChannelIds,
    favoriteChannelIds,
    watchHistory,
    qualityMappings,
    getCurrentProgram: channel => getChannelEpgInfo(channel).program
  }), [channels, epgTickMs, favoriteChannelIds, getChannelEpgInfo, qualityMappings, recentChannelIds, watchHistory, locale]);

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
  }, [activeChannel, activeChannelEpgInfo.nextChangeAtMs]);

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
      ? t('Archive') + ' · ' + activeChannel.archive.title
      : activeChannelEpgInfo.program?.title || '';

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
    activeChannelEpgInfo.program?.title,
    t,
    currentPlayStartTime,
    qualityMappings,
    discordRpcEnabled,
    discordShowChannel,
    discordShowProgram,
    discordShowArtwork
  ]);

  useEffect(() => {
    watchHistoryRef.current = watchHistory;
  }, [watchHistory]);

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
      setStatusText('Initializing app...');
      let greetingWasSelected = false;
      let loadedChannels: Channel[] = [];
      let loadedGuide = emptyGuide();
      try {
        // A. Load Settings
        const [settings, cache, history, loadedReminders, telemetryPromptEligible] = await Promise.all([
          window.electron.loadSettings(),
          window.electron.loadCache(),
          window.electron.loadHistory(),
          window.electron.loadReminders(),
          window.electron.getTelemetryPromptEligible()
        ]);
        await setAppLanguage(settings.language || 'system');
        const loadedPlaylists = resolvePlaylistSelection(settings);
        playlistSelectionRef.current = loadedPlaylists;
        setPlaylistSelection(loadedPlaylists);
        setVolume(settings.volume !== undefined ? settings.volume : 80);
        setFavoriteChannelIds(new Set(settings.favoriteChannelIds || []));
        setRecentChannelIds(settings.recentlyViewedChannelIds || []);

        const mappings = normalizeQualityMappings(settings.qualityMappings || DEFAULT_QUALITY_MAPPINGS);
        setQualityMappings(mappings);
        const loadedAutoRefreshHours = settings.autoRefreshHours ?? DEFAULT_APP_BEHAVIOUR.autoRefreshHours;
        const loadedAutoplayLastChannel = settings.autoplayLastChannel ?? DEFAULT_APP_BEHAVIOUR.autoplayLastChannel;
        const loadedLiveTimeshiftEnabled = settings.liveTimeshiftEnabled ?? DEFAULT_APP_BEHAVIOUR.liveTimeshiftEnabled;
        const loadedHistoryRetentionDays = settings.historyRetentionDays ?? DEFAULT_APP_BEHAVIOUR.historyRetentionDays;
        setAutoRefreshHours(loadedAutoRefreshHours);
        setAutoplayLastChannel(loadedAutoplayLastChannel);
        setLiveTimeshiftEnabled(loadedLiveTimeshiftEnabled);
        setHistoryRetentionDays(loadedHistoryRetentionDays);
        setPlayback(playbackOptions(settings));
        pruneResumePositions(loadedHistoryRetentionDays);
        pruneShortFailures(loadedHistoryRetentionDays);
        setAppearance(settings.appearance || 'system');
        setLanguage(settings.language || 'system');
        setRecordingDirectory(settings.recordingDirectory || '');
        const loadedOpenedReviewIds = normalizeOpenedReviewIds(settings.openedReviewIds);
        openedReviewIdsRef.current = loadedOpenedReviewIds;
        setOpenedReviewIds(loadedOpenedReviewIds);
        const loadedDismissedReviewIds = normalizeOpenedReviewIds(settings.dismissedReviewIds);
        dismissedReviewIdsRef.current = loadedDismissedReviewIds;
        setDismissedReviewIds(loadedDismissedReviewIds);
        setDiscordRpcEnabled(settings.discordRpcEnabled !== undefined ? settings.discordRpcEnabled : true);
        setDiscordShowChannel(settings.discordShowChannel !== undefined ? settings.discordShowChannel : true);
        setDiscordShowProgram(settings.discordShowProgram !== false);
        setDiscordShowArtwork(settings.discordShowArtwork !== false);
        setDiscordClientId(settings.discordClientId || '1514411481259577364');
        setTelemetryConsent(settings.telemetryConsent || 'undecided');
        setTelemetryEnabled(settings.telemetryEnabled === true);
        setCrashReportsEnabled(settings.crashReportsEnabled === true);
        if (telemetryPromptEligible) {
          setShowTelemetryPrompt(true);
        }

        // B. Load Cache
        const cached = restoreSourceCache(cache, settings.playlistUrl, settings.epgUrl || '');
        cachedSourcesRef.current = cached;
        if (cached) {
          loadedGuide = cached.guide;
          loadedChannels = groupChannelsByQuality(cached.channels, mappings);
          setRawChannels(cached.channels);
          setChannels(loadedChannels);
          setCategories(buildCategoryList(loadedChannels));
          setEpgGuide(loadedGuide);
          setCacheStatusText(`Loaded cache from ${new Date(cached.savedAtUtc).toLocaleString()}.`);
          const count = countEpgPrograms(loadedGuide.programsByChannel);
          const expired = count > 0 && cached.guideEndsAtMs <= Date.now();
          const text = expired ? 'The cached guide has expired.' : count ? `${count.toLocaleString()} cached programmes.` : 'No cached guide programmes.';
          setGuideStatus({ text, warning: expired, lastSuccess: expired ? cached.guideUpdatedAtUtc : null });
        } else {
          setCacheStatusText('No valid cache matching current settings found.');
        }
        setSourcesReady(true);

        // C. Retain history; dashboard statistics are computed when opened.
        setReminders(loadedReminders);
        const retainedHistory = pruneWatchHistory(history, loadedHistoryRetentionDays);
        if (retainedHistory.length !== history.length) {
          ensureIpcSuccess(await window.electron.saveHistory(retainedHistory), 'Failed to save pruned history.');
        }
        setWatchHistory(retainedHistory);

        const greetingNow = new Date();
        const greetingProgramLookup = buildChannelProgramLookup(loadedChannels, loadedGuide, mappings);
        const greetingContext: HomeGreetingContext = {
          now: greetingNow,
          channels: loadedChannels,
          recentChannelIds: settings.recentlyViewedChannelIds || [],
          favoriteChannelIds: new Set(settings.favoriteChannelIds || []),
          watchHistory: retainedHistory,
          qualityMappings: mappings,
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

        setStatusText(cached ? 'Ready (Loaded from cache)' : 'Ready');
        void refreshStorageInfo();

        // AutoPlay last watched channel from this playlist.
        if (loadedAutoplayLastChannel && cached) {
          const scopedRecents = (settings.recentlyViewedChannelIds || []).filter(id => channelBelongsToPlaylist(id, loadedPlaylists.activePlaylistId));
          const candidateIds = [settings.lastPlayedChannelId, ...scopedRecents];
          const channelById = new Map(cached.channels.map(channel => [channel.id, channel]));
          const found = candidateIds.map(id => channelById.get(id)).find(Boolean);
          if (found) {
            const autoplayTimer = window.setTimeout(() => {
              if (playlistSelectionRef.current.activePlaylistId === loadedPlaylists.activePlaylistId) {
                void playChannelRef.current?.(found, false);
              }
            }, 600);
            startupTimerIdsRef.current.push(autoplayTimer);
          }
        }
      } catch (err) {
        console.error('App initialization failed:', err);
        setStatusText('Initialization failed.');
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

    initializeApp();

    // Setup periodic guide update ticker (every minute to refresh progress bars)
    tickerRef.current = window.setInterval(() => {
      setEpgTickMs(Date.now());
    }, 60 * 1000);

    return () => {
      if (tickerRef.current) clearInterval(tickerRef.current);
      for (const timerId of startupTimerIdsRef.current) clearTimeout(timerId);
      startupTimerIdsRef.current = [];
      void endCurrentSessionRef.current();
      window.electron.clearDiscordActivity().catch(() => {});
    };
  }, [refreshStorageInfo]);

  const handleNavigate = useCallback((section: string) => {
    if (activeSection === 'Settings' && section !== 'Settings' && settingsDirty) {
      if (!window.confirm(t('Discard unsaved settings changes?'))) return false;
      const resolved = appearance === 'system'
        ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
        : appearance;
      document.documentElement.dataset.theme = resolved;
      document.documentElement.style.colorScheme = resolved;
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
  }, [activeSection, appearance, settingsDirty, t]);

  const handleToggleSidebar = useCallback(() => {
    setIsSidebarCollapsed(current => !current);
  }, []);

  // Helper to save settings
  const saveSettingsInternal = useCallback(async (
    vol: number,
    favIds: string[],
    recentIds: string[],
    lastChannelId: string,
    mappingsObj: Record<string, string>,
    behaviour?: Partial<SettingsSavePayload>
  ) => {
    const sources = behaviour?.playlists && behaviour.activePlaylistId
      ? { playlists: behaviour.playlists, activePlaylistId: behaviour.activePlaylistId }
      : playlistSelectionRef.current;
    const source = getActivePlaylist(sources);
    const settings: AppSettings = {
      ...sources,
      ...(behaviour?.playback ?? playback),
      playlistUrl: source.playlistUrl,
      epgUrl: source.epgUrl,
      volume: vol,
      favoriteChannelIds: favIds,
      recentlyViewedChannelIds: recentIds,
      lastPlayedChannelId: lastChannelId,
      qualityMappings: normalizeQualityMappings(mappingsObj),
      autoRefreshHours: behaviour?.autoRefreshHours ?? autoRefreshHours,
      autoplayLastChannel: behaviour?.autoplayLastChannel ?? autoplayLastChannel,
      liveTimeshiftEnabled: behaviour?.liveTimeshiftEnabled ?? liveTimeshiftEnabled,
      historyRetentionDays: behaviour?.historyRetentionDays ?? historyRetentionDays,
      discordRpcEnabled: behaviour?.discordRpcEnabled ?? discordRpcEnabled,
      discordShowChannel: behaviour?.discordShowChannel ?? discordShowChannel,
      discordShowProgram: behaviour?.discordShowProgram ?? discordShowProgram,
      discordShowArtwork: behaviour?.discordShowArtwork ?? discordShowArtwork,
      discordClientId: behaviour?.discordClientId ?? discordClientId,
      appearance: behaviour?.appearance ?? appearance,
      language: behaviour?.language ?? language,
      recordingDirectory: behaviour?.recordingDirectory ?? recordingDirectory,
      recordingMode: 'source-mkv',
      openedReviewIds: openedReviewIdsRef.current,
      dismissedReviewIds: dismissedReviewIdsRef.current,
      telemetryConsent: behaviour?.telemetryEnabled !== undefined || behaviour?.crashReportsEnabled !== undefined
        ? (telemetryConsent === 'undecided' ? (behaviour.telemetryEnabled || behaviour.crashReportsEnabled ? 'accepted' : 'declined') : telemetryConsent)
        : telemetryConsent,
      telemetryEnabled: behaviour?.telemetryEnabled ?? telemetryEnabled,
      crashReportsEnabled: behaviour?.crashReportsEnabled ?? crashReportsEnabled
    };
    ensureIpcSuccess(await window.electron.saveSettings(settings, !behaviour?.playlists), 'Failed to save settings.');
    await refreshStorageInfo();
  }, [appearance, autoRefreshHours, autoplayLastChannel, crashReportsEnabled, historyRetentionDays, liveTimeshiftEnabled, playback, discordRpcEnabled, discordShowArtwork, discordShowChannel, discordShowProgram, discordClientId, language, recordingDirectory, refreshStorageInfo, telemetryConsent, telemetryEnabled]);

  const handleTelemetryConsentDecision = useCallback(async (accepted: boolean) => {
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

  const handleOpenReview = useCallback(async (review: AvailableReview) => {
    const nextOpenedReviewIds = appendOpenedReviewId(openedReviewIdsRef.current, review.period.key);
    openedReviewIdsRef.current = nextOpenedReviewIds;
    setOpenedReviewIds(nextOpenedReviewIds);
    if (review.kind === 'annual') {
      void window.electron.recordTelemetryFeatureEvent?.('annual-review-opened')?.catch(() => {});
    }
    handleNavigate(review.kind === 'annual' ? 'YearReview' : 'Stats');

    try {
      await saveSettingsInternal(
        volume,
        Array.from(favoriteChannelIds),
        recentChannelIds,
        activeChannel?.id || '',
        qualityMappings
      );
    } catch (err) {
      console.error('Failed to persist opened review:', err);
      setStatusText('Review opened, but its read status could not be saved.');
    }
  }, [activeChannel, favoriteChannelIds, handleNavigate, qualityMappings, recentChannelIds, saveSettingsInternal, volume]);

  const handleDismissReview = useCallback(async (review: AvailableReview) => {
    const nextDismissedReviewIds = appendOpenedReviewId(dismissedReviewIdsRef.current, review.period.key);
    dismissedReviewIdsRef.current = nextDismissedReviewIds;
    setDismissedReviewIds(nextDismissedReviewIds);

    try {
      await saveSettingsInternal(
        volume,
        Array.from(favoriteChannelIds),
        recentChannelIds,
        activeChannel?.id || '',
        qualityMappings
      );
    } catch (err) {
      console.error('Failed to persist dismissed review:', err);
      setStatusText('Review dismissed, but this choice could not be saved.');
    }
  }, [activeChannel, favoriteChannelIds, qualityMappings, recentChannelIds, saveSettingsInternal, volume]);

  const flushPendingVolumeSave = useCallback(async () => {
    if (volumeSaveTimerRef.current !== null) {
      window.clearTimeout(volumeSaveTimerRef.current);
      volumeSaveTimerRef.current = null;
    }

    const save = pendingVolumeSaveRef.current;
    pendingVolumeSaveRef.current = null;
    if (save) await save();
  }, []);

  const refreshSources = async (
    targetPlaylistId: string, targetPlaylistUrl: string, targetEpgUrl: string, mappings: Record<string, string>,
    needs: { playlist: boolean; guide: boolean }
  ) => {
    const operationId = ++sourceSyncSequenceRef.current;
    const isCurrent = () => sourceSyncSequenceRef.current === operationId &&
      playlistSelectionRef.current.activePlaylistId === targetPlaylistId;
    const progress = (message: string) => { if (isCurrent()) setStatusText(message); };
    const source = getActivePlaylist(playlistSelectionRef.current);
    const previous = cachedSourcesRef.current?.playlistUrl === targetPlaylistUrl ? cachedSourcesRef.current : null;
    const previousGuide = previous?.epgUrl === targetEpgUrl ? previous : null;
    let channelList = previous?.channels;
    let savedAtUtc = previous?.savedAtUtc || '';
    let guide = previousGuide?.guide || emptyGuide();
    let guideUpdatedAtUtc = previousGuide?.guideUpdatedAtUtc ?? null;
    let guideEndsAtMs = previousGuide?.guideEndsAtMs ?? 0;
    let playlistFailed = false;
    let guideFailure = '';
    syncInProgressRef.current = true;
    lastSyncAttemptRef.current = Date.now();
    setRefreshingGuide(Boolean(needs.guide && targetEpgUrl));
    try {
      if (needs.playlist) {
        try {
          const playlist = source.type === 'xtream'
            ? await window.electron.loadXtream(targetPlaylistId)
            : await downloadAndParseM3U(targetPlaylistUrl, progress);
          if (!isCurrent()) return;
          if ('account' in playlist) {
            const selection = playlistSelectionRef.current;
            const updated = { ...selection, playlists: selection.playlists.map(item =>
              item.id === targetPlaylistId ? { ...item, account: playlist.account } : item) };
            playlistSelectionRef.current = updated;
            setPlaylistSelection(updated);
          }
          if (!playlist.channels.length) throw new Error('Empty playlist');
          channelList = playlist.channels.map(channel => {
            const id = scopePlaylistChannelId(targetPlaylistId, channel.id);
            return { ...channel, id, isFavorite: favoriteChannelIds.has(id) };
          });
          savedAtUtc = new Date().toISOString();
          setCacheStatusText(`Playlist refreshed at ${new Date().toLocaleTimeString()}. ${'issues' in playlist ? playlist.issues.length : 0} warnings.`);
        } catch {
          if (!isCurrent()) return;
          playlistFailed = true;
          setCacheStatusText('Playlist refresh failed.');
        }
      }
      if (!channelList?.length) throw new Error('No channels could be loaded. Check your playlist sources and network connection.');

      if (needs.guide && targetEpgUrl) {
        try {
          const downloaded = await downloadAndParseEPG(targetEpgUrl, progress);
          if (!isCurrent()) return;
          const now = Date.now();
          const latest = guideEndsAt(downloaded);
          if (latest <= now && !channelList.some(channel => channel.tvArchive &&
            latest > now - (channel.tvArchiveDuration || 0) * 86_400_000)) {
            guideFailure = 'The guide source has no current or upcoming programmes.';
          } else {
            guide = retainMissingSchedules(downloaded, guide, now, channelList, mappings);
            guideEndsAtMs = guideEndsAt(guide);
            guideUpdatedAtUtc = new Date(now).toISOString();
            setGuideStatus({ text: `${countEpgPrograms(guide.programsByChannel).toLocaleString()} programmes loaded.`, warning: false });
          }
        } catch (error) {
          if (!isCurrent()) return;
          guideFailure = guideRefreshFailure(error);
        }
        if (guideFailure) {
          setGuideStatus({ text: guideFailure, warning: true, lastSuccess: guideUpdatedAtUtc });
        }
      } else if (!targetEpgUrl) {
        setGuideStatus({ text: 'No guide URL configured.', warning: false });
      }

      if (channelList !== previous?.channels) {
        const grouped = groupChannelsByQuality(channelList, mappings);
        setRawChannels(channelList);
        setChannels(grouped);
        setCategories(buildCategoryList(grouped));
      }
      setEpgGuide(guide);
      setEpgTickMs(Date.now());
      const updated: CachedSources = {
        playlistUrl: targetPlaylistUrl, epgUrl: targetEpgUrl, channels: channelList, savedAtUtc,
        guide, guideUpdatedAtUtc, guideEndsAtMs
      };
      if (channelList !== previous?.channels || guide !== previous?.guide || guideUpdatedAtUtc !== previous?.guideUpdatedAtUtc) {
        const snapshot: CacheSnapshot = {
          schemaVersion: CACHE_SCHEMA_VERSION, parserVersion: CACHE_PARSER_VERSION,
          playlistUrlHash: sha256Short(targetPlaylistUrl), epgUrlHash: targetEpgUrl ? sha256Short(targetEpgUrl) : '',
          savedAtUtc, guideUpdatedAtUtc, channels: channelList, programs: Object.values(guide.programsByChannel).flat(),
          epgChannelDisplayNames: guide.displayNames, epgNormalizedNameMap: guide.normalizedNames
        };
        ensureIpcSuccess(await window.electron.saveCache(snapshot, targetPlaylistId), 'Failed to save cache.');
        if (!isCurrent()) return;
        cachedSourcesRef.current = updated;
        await refreshStorageInfo();
      }
      if (playlistFailed || guideFailure) {
        progress(guideFailure || 'Playlist refresh failed.');
      } else {
        progress(`Refresh complete. ${channelList.length.toLocaleString()} channels available.`);
      }
    } catch (error) {
      if (!isCurrent()) return;
      progress(getErrorMessage(error, 'Refresh failed. Check your network connection.'));
      throw error;
    } finally {
      if (isCurrent()) {
        syncInProgressRef.current = false;
        setRefreshingGuide(false);
      }
    }
  };

  const checkSourceRefresh = useEffectEvent(() => {
    if (syncInProgressRef.current) return;
    const now = Date.now();
    // Bound retries of an offline or still-incomplete provider, including after waking from sleep.
    if (lastSyncAttemptRef.current && (autoRefreshHours === 0 || now - lastSyncAttemptRef.current < 5 * 60000)) return;
    const needs = sourceRefreshNeeds(cachedSourcesRef.current, playlistUrl, epgUrl, autoRefreshHours, now);
    if (autoRefreshHours > 0 && guideStatus.warning && epgUrl) needs.guide = true;
    if (!needs.playlist && !needs.guide) return;
    // The operation reports failures to the UI before the next retry.
    void refreshSources(activePlaylistId, playlistUrl, epgUrl, qualityMappings, needs).catch(() => {});
  });
  useEffect(() => {
    if (!sourcesReady || !playlistUrl) return;
    const startup = window.setTimeout(checkSourceRefresh, 1000);
    const interval = window.setInterval(checkSourceRefresh, 60000);
    window.addEventListener('online', checkSourceRefresh);
    return () => {
      window.clearTimeout(startup);
      window.clearInterval(interval);
      window.removeEventListener('online', checkSourceRefresh);
    };
  }, [sourcesReady, activePlaylistId, playlistUrl, epgUrl, autoRefreshHours]);

  const applySourceSelection = async (
    payload: Pick<SettingsSavePayload, 'playlists' | 'activePlaylistId' | 'playlistUrl' | 'epgUrl'>,
    mappingsObj: Record<string, string>
  ) => {
    const playlistChanged = payload.activePlaylistId !== activePlaylistId || payload.playlistUrl !== playlistUrl;
    const sourcesChanged = playlistChanged || payload.epgUrl !== epgUrl;
    if (playlistChanged) {
      for (const timer of startupTimerIdsRef.current) window.clearTimeout(timer);
      startupTimerIdsRef.current = [];
      if (activeChannelRef.current) await handleStopPlayback();
    }

    await saveSettingsInternal(
      volume,
      Array.from(favoriteChannelIds),
      recentChannelIds,
      playlistChanged ? '' : activeChannel?.id || '',
      mappingsObj,
      payload
    );

    const nextSelection = { playlists: payload.playlists, activePlaylistId: payload.activePlaylistId };
    playlistSelectionRef.current = nextSelection;
    let nextRawChannels = rawChannels;
    if (sourcesChanged) {
      const operationId = ++sourceSyncSequenceRef.current;
      setRefreshingGuide(false);
      syncInProgressRef.current = true;
      lastSyncAttemptRef.current = 0;
      try {
        const snapshot = await window.electron.loadCache(payload.activePlaylistId).catch(() => null);
        if (operationId !== sourceSyncSequenceRef.current) return;
        const cached = restoreSourceCache(snapshot, payload.playlistUrl, payload.epgUrl);
        cachedSourcesRef.current = cached;
        nextRawChannels = cached?.channels || [];
        setRawChannels(nextRawChannels);
        setEpgGuide(cached?.guide || emptyGuide());
        setEpgTickMs(Date.now());
        setCacheStatusText(cached
          ? `Loaded cache from ${new Date(cached.savedAtUtc).toLocaleString()}.`
          : 'No cache loaded');
        const count = cached ? countEpgPrograms(cached.guide.programsByChannel) : 0;
        const expired = cached !== null && count > 0 && cached.guideEndsAtMs <= Date.now();
        setGuideStatus({
          text: expired ? 'The cached guide has expired.' : count ? `${count.toLocaleString()} cached programmes.` : 'No guide loaded',
          warning: expired, lastSuccess: expired ? cached.guideUpdatedAtUtc : null
        });
      } finally {
        if (operationId === sourceSyncSequenceRef.current) syncInProgressRef.current = false;
      }
    }
    setPlaylistSelection(nextSelection);
    // Only replace the mappings when the content actually changed: a new
    // object identity would restart live playback for an unrelated save.
    const mappingsChanged = JSON.stringify(mappingsObj) !== JSON.stringify(qualityMappings);
    if (mappingsChanged) setQualityMappings(mappingsObj);
    if (sourcesChanged || mappingsChanged) {
      const grouped = groupChannelsByQuality(nextRawChannels, mappingsObj);
      setChannels(grouped);
      setCategories(buildCategoryList(grouped));
    }
  };

  const handleSaveSettings = async (payload: SettingsSavePayload) => {
    const previousSelection = playlistSelectionRef.current;
    const prevConfiguredCount = previousSelection.playlists.filter(p => p.playlistUrl.trim()).length;
    const nextConfiguredCount = payload.playlists.filter(p => p.playlistUrl.trim()).length;
    const switchedToExistingPlaylist = payload.activePlaylistId !== previousSelection.activePlaylistId
      && previousSelection.playlists.some(p => p.id === payload.activePlaylistId && p.playlistUrl.trim());
    const mappingsObj = normalizeQualityMappings(payload.qualityMappings);
    await applySourceSelection(payload, mappingsObj);
    setAutoRefreshHours(payload.autoRefreshHours);
    setAutoplayLastChannel(payload.autoplayLastChannel);
    saveGlobalEngine(payload.globalEngine);
    setGlobalEngine(payload.globalEngine);
    setPlayback(payload.playback);
    pruneResumePositions(payload.historyRetentionDays);
    pruneShortFailures(payload.historyRetentionDays);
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

    if (nextConfiguredCount > prevConfiguredCount) {
      void window.electron.recordTelemetryFeatureEvent?.('playlist-added')?.catch(() => {});
    } else if (switchedToExistingPlaylist) {
      void window.electron.recordTelemetryFeatureEvent?.('playlist-switched')?.catch(() => {});
    }

    const retainedHistory = pruneWatchHistory(watchHistoryRef.current, payload.historyRetentionDays);
    if (retainedHistory.length !== watchHistoryRef.current.length) {
      ensureIpcSuccess(await window.electron.saveHistory(retainedHistory), 'Failed to save pruned history.');
      watchHistoryRef.current = retainedHistory;
      setWatchHistory(retainedHistory);
      setStats(computeStats(retainedHistory, { qualityMappings: mappingsObj }));
    }

  };

  const handleSaveAndRefresh = async (payload: SettingsSavePayload) => {
    await handleSaveSettings(payload);
    setIsLoading(true);
    try {
      await refreshSources(payload.activePlaylistId, payload.playlistUrl, payload.epgUrl, normalizeQualityMappings(payload.qualityMappings), { playlist: true, guide: true });
      startTransition(() => setActiveSection('Live'));
    } finally {
      setIsLoading(false);
    }
  };

  const handleTestSources = async (targetPlaylistUrl: string, targetEpgUrl: string) => {
    const playlistError = validateSourceUrl(targetPlaylistUrl, true);
    const epgError = validateSourceUrl(targetEpgUrl, false);
    if (playlistError || epgError) {
      throw new Error(playlistError || epgError || 'Invalid source URL.');
    }

    setStatusText('Testing playlist source...');
    const playlist = await downloadAndParseM3U(targetPlaylistUrl, (message) => setStatusText(message));
    if (!playlist.channels.length) throw new Error(t('The playlist contains no playable channels.'));
    const playlistMessage = t('Playlist connected: {count} channels.', { count: playlist.channels.length.toLocaleString() });
    if (!targetEpgUrl.trim()) {
      setStatusText('Source test complete.');
      return playlistMessage;
    }

    setStatusText('Testing guide source...');
    try {
      const guide = await downloadAndParseEPG(targetEpgUrl, (message) => setStatusText(message));
      const programmeCount = countEpgPrograms(guide.programsByChannel);
      if (programmeCount === 0) throw new Error('XML parsing error: no valid programmes');
      setStatusText('Source test complete.');
      return t('Sources connected: {channels} channels, {programmes} programmes.', {
        channels: playlist.channels.length.toLocaleString(), programmes: programmeCount.toLocaleString()
      });
    } catch (error) {
      setStatusText('Source test complete.');
      const guideMessage = error instanceof Error && error.message.startsWith('XML parsing error:')
        ? t('The TV guide source returned invalid XMLTV.')
        : t('The TV guide could not be downloaded.');
      const failure = new Error(`${playlistMessage} ${guideMessage}`);
      failure.name = 'GuideConnectionError';
      throw failure;
    }
  };

  const handleClearCache = async () => {
    ensureIpcSuccess(await window.electron.clearCache(), 'Failed to clear cache.');
    setCacheStatusText('No cache loaded');
    await refreshStorageInfo();
  };

  const handleClearHistory = async () => {
    await sessionFinalizeQueueRef.current;
    ensureIpcSuccess(await window.electron.clearHistory(), 'Failed to clear history.');
    clearShortFailures();
    clearResumePositions();
    watchHistoryRef.current = [];
    setWatchHistory([]);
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
        setStatusText('This programme has already started.');
        setEpgTickMs(Date.now());
        return;
      }
      const next = existing
        ? current.filter(item => item.id !== id)
        : [...current, { id, channelId: channel.id, programmeStartUtc: programme.startUtc, programmeTitle: programme.title.slice(0, 512), leadMinutes }];
      ensureIpcSuccess(await window.electron.saveReminders(next), 'Failed to save reminder.');
      setReminders(next);
      if (!existing) void window.electron.recordTelemetryFeatureEvent('reminder').catch(() => {});
      setStatusText(existing ? 'Reminder removed.' : !leadMinutes
        ? `Reminder set for the start of ${programme.title}.`
        : start - leadMinutes * 60_000 <= Date.now() ? 'Programme reminder.'
          : `Reminder set for ${leadMinutes} minutes before ${programme.title}.`);
    }).catch(() => setStatusText('Failed to save reminder.'));
  }, []);

  const handleClearFavorites = async () => {
    const kept = Array.from(favoriteChannelIds).filter(id => !channelBelongsToPlaylist(id, activePlaylistId));
    setFavoriteChannelIds(new Set(kept));
    await saveSettingsInternal(volume, kept, recentChannelIds, activeChannel?.id || '', qualityMappings);
  };

  const handleClearRecents = async () => {
    const kept = recentChannelIds.filter(id => !channelBelongsToPlaylist(id, activePlaylistId));
    setRecentChannelIds(kept);
    await saveSettingsInternal(volume, Array.from(favoriteChannelIds), kept, '', qualityMappings);
  };

  const handleImportBackup = async (password: string) => {
    const result = await window.electron.importBackup(password);
    if (!result.ok) {
      if (result.canceled) return false;
      throw new Error(result.error || 'Backup import failed.');
    }
    if (result.warnings?.length) sessionStorage.setItem('freaky-import-notice', result.warnings.join(' '));
    return true;
  };

  const playRequest = useRef(0);
  // Handle Play Channel
  const playChannel = useCallback(async (channel: Channel, saveState = true, preserveExpanded = false, explicitVariant = false) => {
    try {
      for (const timer of startupTimerIdsRef.current) window.clearTimeout(timer);
      startupTimerIdsRef.current = [];
      const source = getActivePlaylist(playlistSelectionRef.current);
      if (!channelBelongsToPlaylist(channel.id, source.id)) return;
      const request = ++playRequest.current;
      let playbackChannel: Channel;
      if (channel.archive) {
        const programme = channel.archive;
        if (source.type !== 'xtream' || !channel.streamId || !isArchiveAvailable(channel, programme, Date.now())) {
          setStatusText('Archive unavailable.');
          return;
        }
        const { duration, startUtc, durationMinutes } = archiveWindow(programme);
        const streamUrl = await window.electron.xtreamArchiveUrl(source.id, channel.streamId, startUtc, durationMinutes);
        if (playRequest.current !== request) return;
        playbackChannel = { ...channel, streamUrl, variants: undefined, duration };
      } else {
        playbackChannel = attachPlaybackVariants(channel, channels);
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
      setStatusText(`Playing ${playbackChannel.name}.`);

      // Add to recently viewed
      const updatedRecents = rememberPlaylistChannel(recentChannelIds, playbackChannel.id);
      setRecentChannelIds(updatedRecents);

      // Start new watch session
      const selectedAtUtc = new Date().toISOString();
      const sessionId = `${Date.now()}-${sha256Short(`${playbackChannel.id}|${selectedAtUtc}`).slice(0, 12)}`;
      const baseChannelName = getChannelBaseNamePreserveCase(playbackChannel.name, qualityMappings) || playbackChannel.name;
      const canonicalBaseName = getChannelBaseName(playbackChannel.name, qualityMappings) || playbackChannel.name;
      activePlaybackClock.current = createPlaybackClock();
      activeSessionTelemetryRef.current = {};
      activeSessionRef.current = {
        sessionId,
        channelId: playbackChannel.id,
        canonicalChannelId: scopePlaylistChannelId(source.id, sha256Short(`${playbackChannel.groupTitle || ''}|${canonicalBaseName}`)),
        channelName: playbackChannel.name,
        baseChannelName,
        channelGroup: playbackChannel.groupTitle || '',
        selectedAtUtc,
        startTimeUtc: selectedAtUtc,
        endTimeUtc: selectedAtUtc,
        bytesConsumed: 0,
        playingDurationMs: 0,
        bufferingDurationMs: 0,
        stallCount: 0,
        stallDurationMs: 0,
        ...(playbackChannel.archive && { isArchive: true }),
        streamMode: 'automatic',
        qualityLabel: getChannelQualityLabel(playbackChannel.name, qualityMappings)
      };
      lastBufferingStartedAtMsRef.current = null;
      setActiveSessionId(sessionId);
      setCurrentPlayStartTime(selectedAtUtc);

      if (saveState) {
        await Promise.all([
          previousSessionSave,
          saveSettingsInternal(volume, Array.from(favoriteChannelIds), updatedRecents, playbackChannel.id, qualityMappings)
        ]);
      } else {
        await previousSessionSave;
      }
    } catch {
      console.error('Play channel failed.');
      setStatusText('Playback failed. Stream could not be opened.');
    }
  }, [channels, favoriteChannelIds, playback.autoQuality, qualityMappings, recentChannelIds, saveSettingsInternal, volume]);

  const playArchive = useCallback((channel: Channel, archive: EPGProgram) => {
    void playChannel({ ...channel, archive });
  }, [playChannel]);

  const openReminderChannel = async (reminder: Reminder) => {
    const selection = playlistSelectionRef.current;
    const source = selection.playlists.find(item => channelBelongsToPlaylist(reminder.channelId, item.id));
    if (!source?.playlistUrl) {
      setStatusText('Reminder channel unavailable.');
      return;
    }
    if (!handleNavigate('Live')) return;
    try {
      let channel = playableChannelIndex.channelById.get(reminder.channelId);
      if (source.id !== selection.activePlaylistId) {
        await applySourceSelection({
          playlists: selection.playlists, activePlaylistId: source.id,
          playlistUrl: source.playlistUrl, epgUrl: source.epgUrl
        }, qualityMappings);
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
      else setStatusText('Reminder channel unavailable.');
    } catch {
      setStatusText('Reminder channel unavailable.');
    }
  };

  useEffect(() => {
    playChannelRef.current = playChannel;
  }, [playChannel]);

  // Handle Stop Playback
  const handleStopPlayback = useCallback(async () => {
    playRequest.current++;
    try {
      await window.electron.setWindowFullscreen(false);
    } catch (error) {
      console.warn('Failed to exit fullscreen while stopping playback:', error);
    }
    await finishActiveRecording();
    await endCurrentSessionRef.current();
    activeChannelRef.current = null;
    setActiveChannel(null);
    setActiveSessionId('');
    setCurrentPlayStartTime('');
    setStatusText('Playback stopped.');
    window.electron.clearDiscordActivity().catch(() => {});
  }, []);

  const handlePlaybackEvent = useCallback((sessionId: string, event: PlaybackSessionEvent) => {
    const session = activeSessionRef.current;
    if (!session || session.sessionId !== sessionId) return;

    const eventMs = Date.parse(event.atUtc);
    if (!Number.isFinite(eventMs)) return;

    if (event.type === 'metrics') {
      const current = activeSessionTelemetryRef.current;
      if (event.videoHeight !== undefined) current.videoHeight = event.videoHeight;
      if (event.videoCodec !== undefined) current.videoCodec = event.videoCodec;
      if (event.audioCodec !== undefined) current.audioCodec = event.audioCodec;
      if (event.fps !== undefined) current.fps = event.fps;
      if (event.droppedFrames !== undefined) current.droppedFrames = event.droppedFrames;
      if (event.totalVideoFrames !== undefined) current.totalVideoFrames = event.totalVideoFrames;
      if (event.adaptiveBufferLevel !== undefined) current.adaptiveBufferLevel = event.adaptiveBufferLevel;
      if (event.fallbackCount !== undefined) current.fallbackCount = event.fallbackCount;
      if (event.timeshiftUsed) current.timeshiftUsed = true;
      if (event.splitViewUsed) current.splitViewUsed = true;
      if (event.fullscreenUsed) current.fullscreenUsed = true;
      if (event.pipUsed) current.pipUsed = true;
      return;
    }

    updateWatchTiming(session, activePlaybackClock.current, lastBufferingStartedAtMsRef, event);
    if (event.type === 'failure') {
      // Record the failed attempt now, even if the viewer stays on the error
      // screen or explicitly retries and succeeds within this session.
      recordShortFailure({ ...session, endTimeUtc: event.atUtc,
        playingDurationMs: activePlaybackClock.current.elapsedAt(eventMs) }, historyRetentionDays);
    }
    if (event.type === 'playing' || event.type === 'paused' || event.type === 'failure') {
      void window.electron.setTelemetryPlaybackState({
        playing: event.type === 'playing', bytesSource: session.bytesSource
      }).catch(() => {});
    }
    if (event.type === 'ended') {
      void endCurrentSessionRef.current();
      setCurrentPlayStartTime('');
      window.electron.clearDiscordActivity().catch(() => {});
    }
  }, [historyRetentionDays]);

  // End active session and save to history file. Finalizations are serialized
  // so rapid channel zapping cannot interleave history saves (lost or
  // duplicated rows).
  const sessionFinalizeQueueRef = useRef<Promise<void>>(Promise.resolve());
  const endCurrentSession = useCallback(async () => {
    // Detach before queuing persistence: playChannel can install a new session
    // in the same turn, before this queue starts running.
    const session = activeSessionRef.current;
    if (!session) return sessionFinalizeQueueRef.current;

    session.endTimeUtc = new Date().toISOString();
    const endMs = new Date(session.endTimeUtc).getTime();
    const durationMs = activePlaybackClock.current.elapsedAt(endMs);
    session.playingDurationMs = durationMs;

    if (lastBufferingStartedAtMsRef.current !== null && Number.isFinite(endMs)) {
      const stallMs = Math.max(0, endMs - lastBufferingStartedAtMsRef.current);
      session.stallDurationMs = (session.stallDurationMs || 0) + stallMs;
      session.bufferingDurationMs = (session.bufferingDurationMs || 0) + stallMs;
      lastBufferingStartedAtMsRef.current = null;
    }

    // Apply a five-second filter to avoid noise in stats
    const completedSession = { ...session };
    const sessionMetrics = typeof activeSessionTelemetryRef !== 'undefined' ? { ...activeSessionTelemetryRef.current } : {};
    activeSessionRef.current = null;
    if (typeof activeSessionTelemetryRef !== 'undefined') activeSessionTelemetryRef.current = {};
    void window.electron.setTelemetryPlaybackState?.({ playing: false, bytesSource: completedSession.bytesSource }).catch(() => {});
    if ((durationMs >= 5000 || completedSession.failureReason) && window.electron.recordTelemetryPlaybackSession) {
      const failureCode = completedSession.failureReason
        ? (typeof classifyPlaybackFailure === 'function' ? classifyPlaybackFailure(completedSession.failureReason) : 'unknown')
        : undefined;
      void window.electron.recordTelemetryPlaybackSession({
        playingDurationMs: durationMs,
        startupLatencyMs: completedSession.startupLatencyMs,
        bufferingDurationMs: completedSession.bufferingDurationMs,
        stallCount: completedSession.stallCount,
        streamMode: completedSession.streamMode,
        bytesSource: completedSession.bytesSource,
        failureCode,
        qualityTier: completedSession.qualityLabel,
        videoHeight: sessionMetrics.videoHeight,
        videoCodec: sessionMetrics.videoCodec,
        audioCodec: sessionMetrics.audioCodec,
        fps: sessionMetrics.fps,
        droppedFrames: sessionMetrics.droppedFrames,
        totalVideoFrames: sessionMetrics.totalVideoFrames,
        adaptiveBufferLevel: sessionMetrics.adaptiveBufferLevel,
        fallbackCount: sessionMetrics.fallbackCount,
        timeshiftUsed: sessionMetrics.timeshiftUsed,
        splitViewUsed: sessionMetrics.splitViewUsed,
        fullscreenUsed: sessionMetrics.fullscreenUsed,
        pipUsed: sessionMetrics.pipUsed
      }).catch(() => {});
    }

    const run = sessionFinalizeQueueRef.current.then(async () => {
      if (durationMs >= 5000) {
        const appendedHistory = [...watchHistoryRef.current, completedSession];
        const updatedHistory = pruneWatchHistory(appendedHistory, historyRetentionDays);
        watchHistoryRef.current = updatedHistory;
        startTransition(() => setWatchHistory(updatedHistory));

        try {
          const saved = updatedHistory.length === appendedHistory.length
            ? await window.electron.appendHistory(completedSession)
            : await window.electron.saveHistory(updatedHistory);
          ensureIpcSuccess(saved, 'Failed to save history.');
        } catch (err) {
          console.error('Failed to save history:', err);
        }
      }
    });
    sessionFinalizeQueueRef.current = run.catch(() => {});
    await run;
  }, [historyRetentionDays]);

  useEffect(() => {
    endCurrentSessionRef.current = endCurrentSession;
  }, [endCurrentSession]);

  useEffect(() => window.electron.onAppBeforeClose(() => {
    if (settingsDirty && !window.confirm(t('Discard unsaved settings changes?'))) {
      window.electron.cancelAppClose();
      return;
    }
    void (async () => {
      try {
        await finishActiveRecording();
        await flushPendingVolumeSave();
        await endCurrentSessionRef.current();
      } finally {
        window.electron.confirmAppClose();
      }
    })();
  }), [flushPendingVolumeSave, settingsDirty, t]);

  const handleRecordSessionBytes = useCallback((
    sessionId: string,
    bytes: number,
    source: 'network' | 'direct-estimate' | 'proxy'
  ) => {
    const session = activeSessionRef.current;
    if (session?.sessionId === sessionId) {
      session.bytesConsumed = Math.max(0, Math.round(bytes));
      session.bytesSource = source;
      void window.electron.recordTelemetryPlaybackBytes(sessionId, session.bytesConsumed, source).catch(() => {});
    }
  }, []);

  const handleToggleFavorite = useCallback(async (channel: Channel) => {
    const updated = new Set(favoriteChannelIds);
    const variantIds = getChannelVariantIds(channel);
    const hasFavoriteVariant = variantIds.some(id => updated.has(id));

    if (hasFavoriteVariant) {
      for (const id of variantIds) {
        updated.delete(id);
      }
      setStatusText(`${channel.name} removed from favorites.`);
    } else {
      for (const id of variantIds) {
        updated.add(id);
      }
      setStatusText(`${channel.name} added to favorites.`);
      void window.electron.recordTelemetryFeatureEvent?.('favorite-added')?.catch(() => {});
    }
    setFavoriteChannelIds(updated);
    
    await saveSettingsInternal(volume, Array.from(updated), recentChannelIds, activeChannel?.id || '', qualityMappings);
  }, [activeChannel?.id, favoriteChannelIds, qualityMappings, recentChannelIds, saveSettingsInternal, volume]);

  const handleVolumeChange = useCallback((newVol: number) => {
    setVolume(newVol);
    pendingVolumeSaveRef.current = async () => {
      const result = await window.electron.patchSettings({ volume: newVol });
      if (!result.ok) throw new Error(result.error || 'Failed to save volume.');
    };

    if (volumeSaveTimerRef.current !== null) {
      window.clearTimeout(volumeSaveTimerRef.current);
    }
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

  // Channel Navigation buttons (prev / next)
  const showZapPreview = useCallback((channel: Channel) => {
    setZapPreview(channel);
    if (zapPreviewTimerRef.current !== null) window.clearTimeout(zapPreviewTimerRef.current);
    zapPreviewTimerRef.current = window.setTimeout(() => {
      setZapPreview(null);
      zapPreviewTimerRef.current = null;
    }, 2000);
  }, []);

  const tuneChannelRelative = useCallback((offset: number) => {
    if (channels.length === 0) return;

    const currentChannel = activeChannelRef.current;
    const currentIndex = currentChannel
      ? playableChannelIndex.indexById.get(currentChannel.id) ?? -1
      : -1;

    const nextIndex = getRelativeChannelIndex(currentIndex, offset, channels.length);
    const nextChannel = channels[nextIndex];
    activeChannelRef.current = nextChannel;
    void window.electron.recordTelemetryFeatureEvent?.('channel-zap')?.catch(() => {});
    showZapPreview(nextChannel);
    void playChannel(nextChannel, true, true);
  }, [channels, playableChannelIndex, playChannel, showZapPreview]);

  const handleNextChannel = useCallback(() => tuneChannelRelative(1), [tuneChannelRelative]);
  const handlePrevChannel = useCallback(() => tuneChannelRelative(-1), [tuneChannelRelative]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (effectiveActiveSection === 'YearReview') return;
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
        Boolean(activeChannelRef.current)
      );
      if (!action) return;
      event.preventDefault();
      if (action === 'prev-channel') {
        handlePrevChannel();
      } else if (action === 'next-channel') {
        handleNextChannel();
      } else if (action === 'volume-up') {
        handleVolumeChange(nextVolume(volume, 1));
      } else if (action === 'volume-down') {
        handleVolumeChange(nextVolume(volume, -1));
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [effectiveActiveSection, handleNextChannel, handlePrevChannel, handleVolumeChange, volume]);

  const handleRefreshStats = useCallback(async () => {
    setStatsError('');
    try {
      await sessionFinalizeQueueRef.current;
      const history: WatchSession[] = await window.electron.loadHistory();
      const retainedHistory = pruneWatchHistory(history, historyRetentionDays);
      const mergedHistory = [...retainedHistory];
      const now = Date.now();
      const playingDurationMs = activePlaybackClock.current.elapsedAt(now);
      if (activeSessionRef.current && playingDurationMs >= 5000) {
        const currentActive = {
          ...activeSessionRef.current,
          bufferingDurationMs: (activeSessionRef.current.bufferingDurationMs || 0)
            + Math.max(0, now - (lastBufferingStartedAtMsRef.current ?? now)),
          playingDurationMs,
          endTimeUtc: new Date(now).toISOString()
        };
        mergedHistory.push(currentActive);
      }
      watchHistoryRef.current = retainedHistory;
      setWatchHistory(retainedHistory);
      setStats(computeStats(mergedHistory, { qualityMappings }));
    } catch (error) {
      setStatsError('Unable to load statistics.');
      throw error;
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- Date labels follow the shared locale.
  }, [historyRetentionDays, qualityMappings, locale]);

  const handleCopyStatsCard = useCallback(async (png: Uint8Array) => {
    const result = await window.electron.copyStatisticsCard({ pngBytes: png });
    if (!result.ok) throw new Error(result.error || 'Failed to copy statistics image.');
  }, []);

  const handleSaveStatsCard = useCallback(async (png: Uint8Array) => {
    const result = await window.electron.saveStatisticsCard({
      pngBytes: png,
      suggestedName: `FreakyIPTV_Statistics_${new Date().toISOString().slice(0, 10)}`
    });
    if (!result.ok && !result.canceled) throw new Error(result.error || 'Failed to save statistics image.');
  }, []);

  useEffect(() => {
    if (activeSection !== 'Stats') return;
    const timeoutId = window.setTimeout(() => {
      void handleRefreshStats().catch(err => console.error('Failed to refresh statistics:', err));
    }, 0);

    return () => window.clearTimeout(timeoutId);
  }, [activeSection, handleRefreshStats]);

  const handleSidebarNavigate = useCallback((section: string) => {
    if (section === 'YearReview' && annualReview) {
      void handleOpenReview(annualReview);
      return;
    }
    handleNavigate(section);
  }, [annualReview, handleNavigate, handleOpenReview]);

  const handleHomeGreetingAction = useCallback((action: HomeGreetingAction) => {
    if (action.kind === 'play-channel') {
      const channel = playableChannelIndex.channelById.get(action.channelId);
      if (channel) {
        void playChannel(channel);
        return;
      }
      handleNavigate('Live');
      return;
    }
    handleNavigate(action.section);
  }, [handleNavigate, playChannel, playableChannelIndex]);

  const renderActiveSection = () => {
    switch (effectiveActiveSection) {
      case 'Live':
        return (
          <LiveGrid key="live" onNavigate={handleNavigate}
            channels={channels}
            categories={categories}
            activeChannel={activeChannel}
            favoriteChannelIds={favoriteChannelIds}
            onPlayChannel={playChannel}
            onToggleFavorite={handleToggleFavorite}
            getChannelEpgInfo={getChannelEpgInfo}
            qualityMappings={qualityMappings}
          />
        );
      case 'Favorites':
        return (
          <LiveGrid key="favorites" onNavigate={handleNavigate}
            channels={channels}
            categories={categories}
            activeChannel={activeChannel}
            favoriteChannelIds={favoriteChannelIds}
            onPlayChannel={playChannel}
            onToggleFavorite={handleToggleFavorite}
            getChannelEpgInfo={getChannelEpgInfo}
            showFavoritesOnly={true}
            qualityMappings={qualityMappings}
          />
        );
      case 'Guide':
        return (
          <TvGuideTab
            onPlayArchive={playArchive}
            schedules={channelProgramLookup.programs}
            nowMs={epgTickMs}
            notice={guideStatus.warning ? guideNotice : ''}
            refreshing={refreshingGuide}
            onRetry={epgUrl ? () => {
              if (syncInProgressRef.current) return;
              void refreshSources(activePlaylistId, playlistUrl, epgUrl, qualityMappings,
                { playlist: !cachedSourcesRef.current, guide: true }).catch(() => {});
            } : undefined}
            onNavigate={handleNavigate}
            channels={channels}
            qualityMappings={qualityMappings}
            onPlayChannel={playChannel}
            getChannelEpgInfo={getChannelEpgInfo}
            reminders={reminders}
            onToggleReminder={handleToggleReminder}
          />
        );
      case 'Stats':
        return stats ? (
          <Suspense fallback={<div role="status" aria-live="polite" className="app-loading-state">{t('Loading stats dashboard...')}</div>}>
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
          <div role="status" aria-live="polite" className="app-loading-state">{t('Loading stats dashboard...')}</div>
        );
      case 'Recordings':
        return <RecordingsTab resumeRecordingId={resumeRecordingId} onResumeHandled={() => setResumeRecordingId(undefined)} onBrowseChannels={() => handleNavigate('Live')} />;
      case 'YearReview':
        return annualReview?.annualData ? (
          <Suspense fallback={<div role="status" aria-live="polite" className="app-loading-state">{t('Loading year review...')}</div>}>
            <AnnualReview data={annualReview.annualData} onExit={() => handleNavigate('Home')} />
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
            cacheStatus={t(cacheStatusText)}
            guideStatus={guideNotice}
            statusText={t(statusText)}
            isLoading={isLoading}
            storageInfo={storageInfo}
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
              handleNavigate('Recordings');
            }}
            channels={channels}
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
          />
        );
    }
  };

  const sectionTitle = effectiveActiveSection === 'Home' ? 'Home' : effectiveActiveSection === 'YearReview' ? 'Year Review' : effectiveActiveSection === 'Live' ? 'Live TV' : effectiveActiveSection === 'Guide' ? 'TV Guide' : effectiveActiveSection === 'Stats' ? 'Statistics' : effectiveActiveSection;
  const hasStatusError = /failed|error|invalid|could not|unavailable/i.test(statusText);

  return (
    <div 
      className="app-shell"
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
            {t(statusText)}
          </div>
        )}
        {zapPreview && (
          <div className="zap-overlay" role="status" aria-live="polite">
            {isUsableChannelLogo(zapPreview.logoUrl) ? <img src={zapPreview.logoUrl} alt="" /> : <div className="zap-overlay-placeholder" aria-hidden="true">{getChannelInitials(zapPreview.name)}</div>}
            <div>
              <span>{getChannelQualityLabel(zapPreview.name, qualityMappings)}</span>
              <strong>{getChannelBaseNamePreserveCase(zapPreview.name, qualityMappings) || zapPreview.name}</strong>
              <small>{getChannelEpgInfo(zapPreview).program?.title || t('Live TV')}</small>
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
              <svg className="animate-spin" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="var(--accent-primary)" strokeWidth="3.5" style={{ animation: 'spin 1s linear infinite' }}>
                <circle cx="12" cy="12" r="10" stroke="rgba(255,255,255,0.1)"/>
                <path d="M4 12a8 8 0 0 1 8-8" />
              </svg>
              <span style={{ fontSize: '14px', color: 'var(--text-secondary)', fontWeight: 500 }}>
                {t('Loading cache database...')}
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
                {t('Loading player...')}
              </div>
            }
          >
            <VideoPlayer
              settingsOpen={effectiveActiveSection === 'Settings'}
              sourceId={activePlaylistId}
              globalEngine={globalEngine}
              {...playback}
              singleConnection={activeSource.type === 'xtream' && activeSource.account?.maxConnections === 1}
              channel={activeChannel}
              availableChannels={channels}
              volume={volume}
              onVolumeChange={handleVolumeChange}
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
            />
          </Suspense>
        )}
      </main>
      {showTelemetryPrompt && !isLoading && (
        <TelemetryConsentModal
          onAccept={() => void handleTelemetryConsentDecision(true)}
          onDecline={() => void handleTelemetryConsentDecision(false)}
          isSaving={savingTelemetryConsent}
        />
      )}
      <ReleaseNotesModal enabled={!isLoading && !showTelemetryPrompt} />
    </div>
  );
};

export default App;
