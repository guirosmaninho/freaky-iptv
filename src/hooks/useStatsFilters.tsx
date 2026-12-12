import { useMemo, useState } from 'react';
import { useI18n } from './useI18n';
import type { PlaylistSource } from '../types';
import { computeStats, toLocalDateKey, type ComputedStats } from '../services/statsCalculator';
import { channelBelongsToPlaylist } from '../services/playlistSources';
import {
  emptyStatsFilters, filterShortFailures, loadShortFailures, localStatsRange, matchesStatsChannel, summarizePlayback
} from '../services/playbackQuality';

export function useStatsFilters(
  snapshot: ComputedStats,
  playlists: Pick<PlaylistSource, 'name' | 'id'>[],
  qualityMappings: Record<string, string>,
  historyRetentionDays = 0
) {
  const { t, locale } = useI18n();
  const [filters, setFilters] = useState(emptyStatsFilters);
  const isFiltered = Object.values(filters).some(Boolean);
  const { failures, names } = useMemo(() => {
    const failures = loadShortFailures(historyRetentionDays);
    const names = new Map<string, string>();
    const label = (key: string, name: string) => {
      const playlist = playlists.find(source => channelBelongsToPlaylist(key, source.id));
      const title = name || t('Unknown channel');
      return playlist && playlists.length > 1 ? title + ' · ' + playlist.name : title;
    };
    for (const row of failures) names.set(row.key, label(row.key, row.name));
    for (const session of snapshot.sessions) {
      names.set(session.statChannelKey, label(session.statChannelKey, session.statChannelName));
    }
    return { failures, names };
  }, [snapshot, playlists, t, historyRetentionDays]);
  const channels = useMemo(() => [...names]
    .filter(([key]) => !filters.playlist || channelBelongsToPlaylist(key, filters.playlist))
    .sort((a, b) => a[1].localeCompare(b[1], locale)),
  [names, filters.playlist, locale]);
  const stats = useMemo(() => {
    if (!isFiltered) return snapshot;
    return computeStats(snapshot.sessions.filter(session => matchesStatsChannel(session.statChannelKey, filters)), {
      ...localStatsRange(filters), qualityMappings
    });
  }, [snapshot, filters, qualityMappings, isFiltered]);
  const quality = useMemo(() => summarizePlayback(stats.sessions, filterShortFailures(failures, filters)),
    [stats, failures, filters]);
  const today = toLocalDateKey(new Date());
  const controls = (
    <div role="group" aria-label={t('Statistics filters')} className="stats-filters">
      <label>{t('Playlist')}
        <select aria-label={t('Playlist')} value={filters.playlist} onChange={event => setFilters({ ...filters, playlist: event.target.value, channel: '' })}>
          <option value="">{t('All playlists')}</option>
          {playlists.map(playlist => <option key={playlist.id} value={playlist.id}>{playlist.name}</option>)}
        </select>
      </label>
      <label>{t('Channel')}
        <select aria-label={t('Channel')} value={filters.channel} onChange={event => setFilters({ ...filters, channel: event.target.value })}>
          <option value="">{t('All channels')}</option>
          {channels.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
      </label>
      <label>{t('From date')}
        <input type="date" value={filters.from} max={filters.to || today} onChange={event => {
          const from = event.target.value;
          if (event.target.validity.valid) setFilters({ ...filters, from });
        }} />
      </label>
      <label>{t('To date')}
        <input type="date" value={filters.to} min={filters.from} max={today} onChange={event => {
          const to = event.target.value;
          if (event.target.validity.valid) setFilters({ ...filters, to });
        }} />
      </label>
      <button type="button" className="btn-secondary" disabled={!isFiltered} onClick={() => setFilters(emptyStatsFilters)}>
        {t('Reset filters')}
      </button>
    </div>
  );
  return { stats, controls, quality, names, dateFiltered: Boolean(filters.from || filters.to) };
}
