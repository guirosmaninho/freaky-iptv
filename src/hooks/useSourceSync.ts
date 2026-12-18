import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import type { Channel, EPGProgram, EpgGuide } from '../types';
import { getLocale } from '../services/i18n';
import { plural, pluralKey } from '../services/plural';
import {
  createCacheSnapshot, emptyGuide, encodeCacheSnapshot, guideEndsAt, planAutomaticRefresh, readStoredCacheSnapshot, recordSourceRefresh,
  restoreSourceCache, retainMissingSchedules, type CachedSources, type SourceCacheSnapshot, type SourceRefreshState
} from '../services/sourceCache';
import { fetchGuideSource, fetchPlaylistSource, type SourceDownloadFailureCode } from '../services/sourceDownload';
import { guideRetentionWindow } from '../services/epgShared';
import { countParserIssues } from '../services/parserIssues';
import { groupChannelsByQuality } from '../services/channelCollection';
import { getActivePlaylist, resolvePlaylistSelection, scopePlaylistChannelId, type PlaylistSelection } from '../services/playlistSources';
import { validateSourceUrl } from '../services/settingsValidation';
import {
  errorNotice, errorNoticeFrom, infoNotice, sourceFailureNotice, successNotice, warningNotice, type Notice, type NoticeParams
} from '../services/notices';

export const countEpgPrograms = (programsByChannel: Record<string, EPGProgram[]>) => {
  let count = 0;
  for (const list of Object.values(programsByChannel)) count += list.length;
  return count;
};

export interface GuideStatus {
  notice: Notice;
  /** When the shown guide is older than a failed refresh: the time of the last success. */
  lastSuccess?: string | null;
}

type RefreshNeeds = { playlist: boolean; guide: boolean };

const formatCount = (count: number) => count.toLocaleString(getLocale());
const formatDateTime = (iso: string) => new Date(iso).toLocaleString(getLocale());

const cachedGuideStatus = (cached: CachedSources | null, emptyText: string): GuideStatus => {
  const count = cached ? countEpgPrograms(cached.guide.programsByChannel) : 0;
  const expired = cached !== null && count > 0 && cached.guideEndsAtMs <= Date.now();
  if (expired) return { notice: warningNotice('The cached guide has expired.'), lastSuccess: cached.guideUpdatedAtUtc };
  return { notice: count ? infoNotice(pluralKey(count, { one: '{count} cached programme.', other: '{count} cached programmes.' }), { count: formatCount(count) }) : infoNotice(emptyText), lastSuccess: null };
};

const programmesLoadedNotice = (count: number) =>
  infoNotice(pluralKey(count, { one: '{count} programme loaded.', other: '{count} programmes loaded.' }), { count: formatCount(count) });

/**
 * Guide status after a 304 for the cached guide. A valid answer replaces any
 * earlier failure notice; an expired guide stays a warning.
 */
export function notModifiedGuideStatus(guide: EpgGuide, guideEndsAtMs: number, nowMs: number, guideUpdatedAtUtc: string | null):
  { status: GuideStatus; failed: boolean } {
  if (guideEndsAtMs <= nowMs) {
    return { status: { notice: warningNotice('The cached guide has expired.'), lastSuccess: guideUpdatedAtUtc }, failed: true };
  }
  return { status: { notice: programmesLoadedNotice(countEpgPrograms(guide.programsByChannel)), lastSuccess: null }, failed: false };
}

/** The saved channel list exists but could not be read (contract C1). */
export const CACHE_UNREADABLE_NOTICE = 'The saved channel list could not be read. Synchronise the playlist to load it again.';

const cacheLoadedNotice = (cached: CachedSources) => infoNotice('Loaded cache from {date}.', { date: formatDateTime(cached.savedAtUtc) });

/**
 * Settings → "Test sources": downloads and parses both sources once, without
 * caching. Returns the translated summary or throws a translated error.
 */
export async function testSourceConnection(
  targetPlaylistUrl: string,
  targetEpgUrl: string,
  deps: {
    notify: (notice: Notice) => void;
    t: (text: string, params?: NoticeParams) => string;
    fetchPlaylist?: typeof fetchPlaylistSource;
    fetchGuide?: typeof fetchGuideSource;
  }
): Promise<string> {
  const { notify, t } = deps;
  const fetchPlaylist = deps.fetchPlaylist ?? fetchPlaylistSource;
  const fetchGuide = deps.fetchGuide ?? fetchGuideSource;
  // The host decides which local files are approved; it refuses the others.
  const localFilesAllowed = { isApprovedLocalSource: () => true };
  const playlistError = validateSourceUrl(targetPlaylistUrl, true, localFilesAllowed);
  const epgError = validateSourceUrl(targetEpgUrl, false, localFilesAllowed);
  if (playlistError || epgError) throw new Error(t(playlistError || epgError || 'Invalid source URL.'));

  const progress = (message: string) => notify(infoNotice(message));
  notify(infoNotice('Testing playlist source…'));
  const playlistResult = await fetchPlaylist(targetPlaylistUrl, { onProgress: progress });
  if (playlistResult.status !== 'updated') {
    notify(infoNotice('Source test complete.'));
    throw new Error(t(sourceFailureNotice('playlist', playlistResult.status === 'failed' ? playlistResult.code : 'invalid').key));
  }
  const playlist = playlistResult.value;
  if (!playlist.channels.length) throw new Error(t('The playlist contains no playable channels.'));
  const channelCount = plural(getLocale(), playlist.channels.length, { one: t('{count} channel'), other: t('{count} channels') });
  const playlistMessage = t('Playlist connected: {channels}.', { channels: channelCount });
  if (!targetEpgUrl.trim()) {
    notify(infoNotice('Source test complete.'));
    return playlistMessage;
  }

  notify(infoNotice('Testing guide source…'));
  const guideResult = await fetchGuide(targetEpgUrl, { onProgress: progress });
  notify(infoNotice('Source test complete.'));
  const programmeCount = guideResult.status === 'updated' ? countEpgPrograms(guideResult.value.programsByChannel) : 0;
  if (guideResult.status === 'updated' && programmeCount > 0) {
    return t('Sources connected: {channels}, {programmes}.', {
      channels: channelCount,
      programmes: plural(getLocale(), programmeCount, { one: t('{count} programme'), other: t('{count} programmes') })
    });
  }
  const code: SourceDownloadFailureCode = guideResult.status === 'failed' ? guideResult.code : 'invalid';
  const guideMessage = code === 'invalid' ? t('The TV guide source returned invalid XMLTV.') : t(sourceFailureNotice('guide', code).key);
  const failure = new Error(`${playlistMessage} ${guideMessage}`);
  failure.name = 'GuideConnectionError';
  throw failure;
}

/**
 * Playlist and guide sources: the active selection, the cached snapshot,
 * conditional refreshes with per-source backoff, and refreshes after waking.
 */
export function useSourceSync(options: {
  qualityMappings: Record<string, string>;
  autoRefreshHours: number;
  notify: (notice: Notice) => void;
  onStorageChanged: () => void;
}) {
  const { qualityMappings, autoRefreshHours } = options;
  const [playlistSelection, setPlaylistSelectionState] = useState(resolvePlaylistSelection);
  const playlistSelectionRef = useRef(playlistSelection);
  const activeSource = getActivePlaylist(playlistSelection);
  const { id: activePlaylistId, playlistUrl, epgUrl } = activeSource;

  const [rawChannels, setRawChannels] = useState<Channel[]>([]);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [epgGuide, setEpgGuide] = useState<EpgGuide>(emptyGuide);
  const [epgTickMs, setEpgTickMs] = useState(() => Date.now());
  const [sourcesReady, setSourcesReady] = useState(false);
  const [cacheNotice, setCacheNotice] = useState<Notice>(() => infoNotice('No cache loaded'));
  const [guideStatus, setGuideStatus] = useState<GuideStatus>(() => ({ notice: infoNotice('No guide loaded') }));
  const [refreshingGuide, setRefreshingGuide] = useState(false);

  const cachedSourcesRef = useRef<CachedSources | null>(null);
  const syncInProgressRef = useRef(false);
  const lastSyncAttemptRef = useRef(0);
  const sourceSyncSequenceRef = useRef(0);
  const sourceRefreshStateRef = useRef<{ playlist: SourceRefreshState | null; guide: SourceRefreshState | null }>({ playlist: null, guide: null });
  const callbacksRef = useRef({ notify: options.notify, onStorageChanged: options.onStorageChanged });

  useEffect(() => {
    callbacksRef.current = { notify: options.notify, onStorageChanged: options.onStorageChanged };
  }, [options.notify, options.onStorageChanged]);

  const setPlaylistSelection = useCallback((selection: PlaylistSelection) => {
    playlistSelectionRef.current = selection;
    setPlaylistSelectionState(selection);
  }, []);

  /** Allow one immediate retry of every source (the user changed something). */
  const resetRefreshBackoff = useCallback(() => {
    sourceRefreshStateRef.current = { playlist: null, guide: null };
  }, []);

  const showChannels = useCallback((list: Channel[], mappings: Record<string, string>) => {
    const grouped = groupChannelsByQuality(list, mappings);
    setRawChannels(list);
    setChannels(grouped);
    return grouped;
  }, []);

  /** Rebuild quality groups after the mappings changed. */
  const regroupChannels = useCallback((list: Channel[], mappings: Record<string, string>) => {
    setChannels(groupChannelsByQuality(list, mappings));
  }, []);

  /** Startup: adopt the decoded snapshot of the active playlist. Returns the restored sources. */
  const restoreStartupCache = useCallback((snapshot: SourceCacheSnapshot | null, sourcePlaylistUrl: string, sourceEpgUrl: string,
    mappings: Record<string, string>) => {
    const cached = restoreSourceCache(snapshot, sourcePlaylistUrl, sourceEpgUrl);
    cachedSourcesRef.current = cached;
    let grouped: Channel[] = [];
    if (cached) {
      grouped = showChannels(cached.channels, mappings);
      setEpgGuide(cached.guide);
      setCacheNotice(cacheLoadedNotice(cached));
      setGuideStatus(cachedGuideStatus(cached, 'No cached guide programmes.'));
    } else {
      setCacheNotice(infoNotice('No valid cache matching current settings found.'));
    }
    setSourcesReady(true);
    return { cached, grouped };
  }, [showChannels]);

  const refreshSources = useCallback(async (
    targetPlaylistId: string, targetPlaylistUrl: string, targetEpgUrl: string, mappings: Record<string, string>, needs: RefreshNeeds
  ) => {
    const operationId = ++sourceSyncSequenceRef.current;
    const isCurrent = () => sourceSyncSequenceRef.current === operationId &&
      playlistSelectionRef.current.activePlaylistId === targetPlaylistId;
    const notify = (notice: Notice) => { if (isCurrent()) callbacksRef.current.notify(notice); };
    const progress = (message: string) => notify(infoNotice(message));
    const source = getActivePlaylist(playlistSelectionRef.current);
    const previous = cachedSourcesRef.current?.playlistUrl === targetPlaylistUrl ? cachedSourcesRef.current : null;
    const previousGuide = previous?.epgUrl === targetEpgUrl ? previous : null;
    let channelList = previous?.channels;
    let savedAtUtc = previous?.savedAtUtc || '';
    let guide = previousGuide?.guide || emptyGuide();
    let guideUpdatedAtUtc = previousGuide?.guideUpdatedAtUtc ?? null;
    let guideEndsAtMs = previousGuide?.guideEndsAtMs ?? 0;
    let playlistValidators = previous?.playlistValidators;
    let guideValidators = previousGuide?.guideValidators;
    let playlistFailure: Notice | null = null;
    let guideFailure: Notice | null = null;
    const recordRefresh = (kind: 'playlist' | 'guide', url: string, failure?: SourceDownloadFailureCode) => {
      sourceRefreshStateRef.current[kind] = recordSourceRefresh(sourceRefreshStateRef.current[kind], url, Date.now(), failure);
    };
    syncInProgressRef.current = true;
    lastSyncAttemptRef.current = Date.now();
    setRefreshingGuide(Boolean(needs.guide && targetEpgUrl));
    try {
      if (needs.playlist) {
        if (source.type === 'xtream') {
          try {
            const playlist = await window.electron.loadXtream(targetPlaylistId);
            if (!isCurrent()) return;
            const selection = playlistSelectionRef.current;
            setPlaylistSelection({ ...selection, playlists: selection.playlists.map(item =>
              item.id === targetPlaylistId ? { ...item, account: playlist.account } : item) });
            if (!playlist.channels.length) throw new Error('Empty playlist');
            channelList = playlist.channels.map(channel => ({ ...channel, id: scopePlaylistChannelId(targetPlaylistId, channel.id) }));
            playlistValidators = undefined;
            savedAtUtc = new Date().toISOString();
            recordRefresh('playlist', targetPlaylistUrl);
            setCacheNotice(infoNotice('Playlist refreshed at {time}. {count} warnings.', {
              time: new Date().toLocaleTimeString(getLocale()), count: formatCount(0)
            }));
          } catch {
            if (!isCurrent()) return;
            playlistFailure = errorNotice('Playlist refresh failed.');
            recordRefresh('playlist', targetPlaylistUrl, 'network');
            setCacheNotice(playlistFailure);
          }
        } else {
          const result = await fetchPlaylistSource(targetPlaylistUrl, { validators: previous?.playlistValidators, onProgress: progress });
          if (!isCurrent()) return;
          if (result.status === 'updated' && result.value.channels.length) {
            channelList = result.value.channels.map(channel => ({ ...channel, id: scopePlaylistChannelId(targetPlaylistId, channel.id) }));
            playlistValidators = result.validators;
            savedAtUtc = new Date().toISOString();
            recordRefresh('playlist', targetPlaylistUrl);
            const warningCount = countParserIssues(result.value.issues);
            setCacheNotice(infoNotice(pluralKey(warningCount, {
              one: 'Playlist refreshed at {time}. {count} warning.', other: 'Playlist refreshed at {time}. {count} warnings.'
            }), { time: new Date().toLocaleTimeString(getLocale()), count: formatCount(warningCount) }));
          } else if (result.status === 'not-modified' && previous) {
            // Same channels, confirmed fresh: an earlier failure notice no longer applies.
            savedAtUtc = new Date().toISOString();
            recordRefresh('playlist', targetPlaylistUrl);
            setCacheNotice(infoNotice('Playlist checked at {time}. No changes.', { time: new Date().toLocaleTimeString(getLocale()) }));
          } else {
            const code: SourceDownloadFailureCode = result.status === 'failed' ? result.code : 'invalid';
            playlistFailure = sourceFailureNotice('playlist', code);
            recordRefresh('playlist', targetPlaylistUrl, code);
            setCacheNotice(playlistFailure);
          }
        }
      }
      if (!channelList?.length) throw new Error('No channels could be loaded. Check your playlist sources and network connection.');

      if (needs.guide && targetEpgUrl) {
        const now = Date.now();
        const result = await fetchGuideSource(targetEpgUrl, {
          validators: previousGuide?.guideValidators, onProgress: progress, parse: guideRetentionWindow(channelList, now)
        });
        if (!isCurrent()) return;
        if (result.status === 'updated') {
          const latest = guideEndsAt(result.value);
          if (latest <= now && !channelList.some(channel => channel.tvArchive &&
            latest > now - (channel.tvArchiveDuration || 0) * 86_400_000)) {
            guideFailure = warningNotice('The guide source has no current or upcoming programmes.');
            recordRefresh('guide', targetEpgUrl, 'invalid');
          } else {
            guide = retainMissingSchedules(result.value, guide, now, channelList, mappings);
            guideEndsAtMs = guideEndsAt(guide);
            guideUpdatedAtUtc = new Date(now).toISOString();
            guideValidators = result.validators;
            recordRefresh('guide', targetEpgUrl);
            setGuideStatus({ notice: programmesLoadedNotice(countEpgPrograms(guide.programsByChannel)) });
          }
        } else if (result.status === 'not-modified' && previousGuide) {
          guideUpdatedAtUtc = new Date(now).toISOString();
          const checked = notModifiedGuideStatus(guide, guideEndsAtMs, now, guideUpdatedAtUtc);
          if (checked.failed) {
            guideFailure = checked.status.notice;
            // Back off instead of asking again every minute.
            recordRefresh('guide', targetEpgUrl, 'invalid');
          } else {
            recordRefresh('guide', targetEpgUrl);
            setGuideStatus(checked.status);
          }
        } else {
          const code: SourceDownloadFailureCode = result.status === 'failed' ? result.code : 'invalid';
          guideFailure = sourceFailureNotice('guide', code, 'warning');
          recordRefresh('guide', targetEpgUrl, code);
        }
        if (guideFailure) setGuideStatus({ notice: guideFailure, lastSuccess: guideUpdatedAtUtc });
      } else if (!targetEpgUrl) {
        setGuideStatus({ notice: infoNotice('No guide URL configured.') });
      }

      if (channelList !== previous?.channels) showChannels(channelList, mappings);
      setEpgGuide(guide);
      setEpgTickMs(Date.now());
      const updated: CachedSources = {
        playlistUrl: targetPlaylistUrl, epgUrl: targetEpgUrl, channels: channelList, savedAtUtc,
        guide, guideUpdatedAtUtc, guideEndsAtMs, playlistValidators, guideValidators
      };
      if (channelList !== previous?.channels || guide !== previous?.guide ||
          guideUpdatedAtUtc !== previous?.guideUpdatedAtUtc || savedAtUtc !== previous?.savedAtUtc) {
        // Update first: a failed write must not make the next check download data that is already in memory.
        cachedSourcesRef.current = updated;
        const saved = await window.electron.saveCacheBytes(encodeCacheSnapshot(createCacheSnapshot(updated)), targetPlaylistId);
        if (!isCurrent()) return;
        if (!saved) setCacheNotice(errorNotice('Failed to save cache.'));
        callbacksRef.current.onStorageChanged();
      }
      const failure = playlistFailure ?? guideFailure;
      notify(failure ?? successNotice(pluralKey(channelList.length, {
        one: 'Refresh complete. {count} channel available.', other: 'Refresh complete. {count} channels available.'
      }), { count: formatCount(channelList.length) }));
    } catch (error) {
      if (!isCurrent()) return;
      notify(errorNoticeFrom(error, 'Refresh failed. Check your network connection.'));
      throw error;
    } finally {
      if (isCurrent()) {
        syncInProgressRef.current = false;
        setRefreshingGuide(false);
      }
    }
  }, [setPlaylistSelection, showChannels]);

  /**
   * Switch to the cache of another source selection (Settings save, reminder
   * on another playlist). Returns the raw channels now shown, or null when a
   * newer operation superseded this one.
   */
  const loadSelectionCache = useCallback(async (target: { activePlaylistId: string; playlistUrl: string; epgUrl: string }) => {
    const operationId = ++sourceSyncSequenceRef.current;
    setRefreshingGuide(false);
    syncInProgressRef.current = true;
    lastSyncAttemptRef.current = 0;
    resetRefreshBackoff();
    try {
      let unreadable = false;
      const snapshot = await window.electron.loadCacheBytes(target.activePlaylistId).then(readStoredCacheSnapshot).catch(() => {
        unreadable = true;
        return null;
      });
      if (operationId !== sourceSyncSequenceRef.current) return null;
      const cached = restoreSourceCache(snapshot, target.playlistUrl, target.epgUrl);
      cachedSourcesRef.current = cached;
      const list = cached?.channels || [];
      setRawChannels(list);
      setEpgGuide(cached?.guide || emptyGuide());
      setEpgTickMs(Date.now());
      if (unreadable) {
        const notice = errorNotice(CACHE_UNREADABLE_NOTICE);
        setCacheNotice(notice);
        callbacksRef.current.notify(notice);
      } else {
        setCacheNotice(cached ? cacheLoadedNotice(cached) : infoNotice('No cache loaded'));
      }
      setGuideStatus(cachedGuideStatus(cached, 'No guide loaded'));
      return list;
    } finally {
      if (operationId === sourceSyncSequenceRef.current) syncInProgressRef.current = false;
    }
  }, [resetRefreshBackoff]);

  const clearCache = useCallback(async () => {
    if (!await window.electron.clearCache()) throw new Error('Failed to clear cache.');
    setCacheNotice(infoNotice('No cache loaded'));
  }, []);

  /** TV Guide "Retry": refresh the guide only (and the playlist when nothing is cached). */
  const retryGuide = useCallback(() => {
    if (syncInProgressRef.current || !epgUrl) return;
    void refreshSources(activePlaylistId, playlistUrl, epgUrl, qualityMappings,
      { playlist: !cachedSourcesRef.current, guide: true }).catch(() => {});
  }, [activePlaylistId, epgUrl, playlistUrl, qualityMappings, refreshSources]);

  const checkSourceRefresh = useEffectEvent(() => {
    if (syncInProgressRef.current) return;
    const now = Date.now();
    // Safety floor between automatic attempts; the backoff below decides per source.
    if (lastSyncAttemptRef.current && now - lastSyncAttemptRef.current < 5 * 60000) return;
    const needs = planAutomaticRefresh({
      cache: cachedSourcesRef.current, playlistUrl, epgUrl, autoRefreshHours, nowMs: now, states: sourceRefreshStateRef.current
    });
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

  // After waking, allow a source check right away (the per-source backoff still applies).
  useEffect(() => window.electron.onPowerStateChange?.(state => {
    if (state === 'resume') lastSyncAttemptRef.current = 0;
  }), []);

  return {
    playlistSelection, playlistSelectionRef, setPlaylistSelection, activeSource, activePlaylistId, playlistUrl, epgUrl,
    rawChannels, channels, epgGuide, epgTickMs, setEpgTickMs, sourcesReady, cacheNotice, guideStatus, refreshingGuide,
    cachedSourcesRef, syncInProgressRef,
    restoreStartupCache, refreshSources, loadSelectionCache, regroupChannels, resetRefreshBackoff, clearCache, retryGuide
  };
}
