import { formatProgrammeTime as formatTime } from '../services/programmeTime';
import { getUpcomingOverlapFlags } from '../services/epgSchedule';
import { archiveListings, supportsArchive } from '../services/archiveGuide';
import React, { memo, useCallback, useDeferredValue, useMemo, useState } from 'react';
import type { Channel, EPGProgram, Reminder } from '../types';
import { useI18n } from '../hooks/useI18n';
import { useNavigationState } from '../hooks/useNavigationState';
import { useVirtualCollection } from '../hooks/useVirtualCollection';
import { channelMatchesQuery, filterChannelsByQuery, normalizeSearchText, programmeMatchesQuery } from '../services/searchText';
import { displayProgrammeTitle } from '../services/epgShared';
import { ProgrammeDetailDialog } from './ProgrammeDetailDialog';
import { getChannelBaseNamePreserveCase } from '../services/utils';
import { getChannelInitials, isUsableChannelLogo } from '../services/channelArtwork';
import { groupDisplayName } from '../services/channelVisibility';
import '../navigation.css';
import './archiveGuide.css';

// Keep in sync with .navigation-guide .tv-guide-row in navigation.css.
const GUIDE_ROW_HEIGHT = 112;

interface TvGuideTabProps {
  notice: string;
  refreshing: boolean;
  onRetry?: () => void;
  channels: Channel[];
  qualityMappings?: Record<string, string>;
  onNavigate: (section: string) => void;
  onPlayChannel: (channel: Channel) => void;
  onPlayArchive: (channel: Channel, programme: EPGProgram) => void;
  schedules: ReadonlyMap<string, EPGProgram[]>;
  nowMs: number;
  getChannelEpgInfo: (channel: Channel) => { program: EPGProgram | null; progress: number; upcoming: EPGProgram[]; ambiguous?: boolean };
  reminders: Reminder[];
  onToggleReminder: (channel: Channel, programme: EPGProgram, leadMinutes: Reminder['leadMinutes']) => void;
}

interface TvGuideRowProps {
  channel: Channel;
  qualityMappings?: Record<string, string>;
  onPlayChannel: (channel: Channel) => void;
  logoFailed: boolean;
  onLogoError: (channelId: string) => void;
  program: EPGProgram | null;
  progress: number;
  upcoming: EPGProgram[];
  ambiguous?: boolean;
  reminders: Reminder[];
  onToggleReminder: (channel: Channel, programme: EPGProgram) => void;
  onOpenProgramme: (channel: Channel, programme: EPGProgram) => void;
}

const TvGuideRowComponent: React.FC<TvGuideRowProps> = ({
  channel,
  qualityMappings,
  onPlayChannel,
  logoFailed,
  onLogoError,
  program,
  progress,
  upcoming,
  ambiguous,
  reminders,
  onToggleReminder,
  onOpenProgramme
}) => {
  const { t, locale } = useI18n();
  const displayName = getChannelBaseNamePreserveCase(channel.name, qualityMappings) || channel.name;
  const reminderId = (programme: EPGProgram) => `${channel.id}\u0000${programme.startUtc}`;
  const reminderButton = (programme: EPGProgram) => {
    const isReminderSet = reminders.some(reminder => reminder.id === reminderId(programme));

    return (
      <button
        type="button"
        className={`player-ghost-button tv-guide-reminder-button${isReminderSet ? ' is-active' : ''}`}
        onClick={(event) => { event.stopPropagation(); onToggleReminder(channel, programme); }}
        aria-pressed={isReminderSet}
        aria-label={t(isReminderSet ? 'Remove reminder for {programme}' : 'Set reminder for {programme}', { programme: displayProgrammeTitle(programme.title, t) })}
      >
        {t(isReminderSet ? 'Reminder set' : 'Remind me')}
      </button>
    );
  };
  const overlapFlags = getUpcomingOverlapFlags(program, upcoming);
  const renderUpcomingCell = (upcomingProgram: EPGProgram | undefined, label: string, overlaps: boolean, className = '') => (
    <div className={`tv-guide-cell tv-guide-upcoming ${className}`}>
      {upcomingProgram ? (
        <>
          <button type="button" className="tv-guide-programme-button" aria-haspopup="dialog"
            onClick={(event) => { event.stopPropagation(); onOpenProgramme(channel, upcomingProgram); }}>
            <span className="sr-only">{label}</span>
            <span className="tv-guide-program-title" title={displayProgrammeTitle(upcomingProgram.title, t)}>
              {displayProgrammeTitle(upcomingProgram.title, t)}
            </span>
            <span className="tv-guide-program-time">
              {formatTime(upcomingProgram.startUtc, locale)} – {formatTime(upcomingProgram.stopUtc, locale)}
            </span>
          </button>
          {overlaps && <span className="tv-guide-overlap" title={t('The source provides overlapping programme times.')}>
            {t('Schedule overlap')}
          </span>}
          {reminderButton(upcomingProgram)}
        </>
      ) : (
        <span className="tv-guide-empty" aria-label={t('No upcoming programme')}>—</span>
      )}
    </div>
  );

  return (
    <div
      className="tv-guide-grid tv-guide-row glass-card"
      onClick={() => onPlayChannel(channel)}
    >
      <button
        type="button"
        className="tv-guide-channel navigation-guide-play"
        aria-label={t('Play {channel}', { channel: displayName })}
        onClick={(event) => { event.stopPropagation(); onPlayChannel(channel); }}
      >
        <div className="tv-guide-logo">
          {isUsableChannelLogo(channel.logoUrl) && !logoFailed ? (
            <img
              src={channel.logoUrl}
              alt=""
              loading="lazy"
              decoding="async"
              onError={() => onLogoError(channel.id)}
            />
          ) : (
            <span>{getChannelInitials(channel.name)}</span>
          )}
        </div>

        <div className="tv-guide-channel-text">
          <span className="tv-guide-channel-name" title={displayName}>
            {displayName}
          </span>
        </div>
      </button>

      <div className="tv-guide-cell tv-guide-current">
        {program ? (
          <button type="button" className="tv-guide-programme-button" aria-haspopup="dialog"
            onClick={(event) => { event.stopPropagation(); onOpenProgramme(channel, program); }}>
            <span className="sr-only">{t('Now airing')}</span>
            <span className="tv-guide-program-title tv-guide-program-title--current" title={displayProgrammeTitle(program.title, t)}>
              {displayProgrammeTitle(program.title, t)}
            </span>
            <span className="tv-guide-progress" aria-hidden="true">
              <span style={{ width: `${progress}%` }} />
            </span>
            <span className="tv-guide-program-time">
              {formatTime(program.startUtc, locale)} – {formatTime(program.stopUtc, locale)}
            </span>
          </button>
        ) : (
          <span className={`tv-guide-empty${ambiguous ? ' tv-guide-empty--ambiguous' : ''}`}>{t(ambiguous ? 'Schedule unavailable: ambiguous channel identifier' : 'No schedule available')}</span>
        )}
      </div>

      {renderUpcomingCell(upcoming[0], t('Next'), overlapFlags[0])}
      {renderUpcomingCell(upcoming[1], t('After that'), overlapFlags[1], 'tv-guide-later-2')}
      {renderUpcomingCell(upcoming[2], t('Later'), overlapFlags[2], 'tv-guide-later-3')}
    </div>
  );
};

const areUpcomingEqual = (a: EPGProgram[], b: EPGProgram[]) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
};

const TvGuideRow = memo(TvGuideRowComponent, (prevProps, nextProps) => {
  return (
    prevProps.logoFailed === nextProps.logoFailed &&
    prevProps.ambiguous === nextProps.ambiguous &&
    prevProps.program === nextProps.program &&
    Math.round(prevProps.progress) === Math.round(nextProps.progress) &&
    prevProps.channel.id === nextProps.channel.id &&
    prevProps.channel.name === nextProps.channel.name &&
    prevProps.channel.logoUrl === nextProps.channel.logoUrl &&
    prevProps.channel.groupTitle === nextProps.channel.groupTitle &&
    prevProps.qualityMappings === nextProps.qualityMappings &&
    prevProps.reminders === nextProps.reminders &&
    prevProps.onPlayChannel === nextProps.onPlayChannel &&
    prevProps.onLogoError === nextProps.onLogoError &&
    prevProps.onToggleReminder === nextProps.onToggleReminder &&
    prevProps.onOpenProgramme === nextProps.onOpenProgramme &&
    areUpcomingEqual(prevProps.upcoming, nextProps.upcoming)
  );
});

const TvGuideTabComponent: React.FC<TvGuideTabProps> = ({
  notice,
  refreshing,
  onRetry,
  channels,
  qualityMappings,
  onPlayChannel,
  onPlayArchive,
  schedules,
  nowMs,
  onNavigate,
  getChannelEpgInfo,
  reminders,
  onToggleReminder
}) => {
  const { t, locale } = useI18n();
  const { state, updateState, saveScrollTop, initialScrollTop } = useNavigationState('guide');
  const { searchText, selectedCategory, reminderLeadMinutes } = state;
  const [showArchive, setShowArchive] = useState(false);
  const hasArchive = useMemo(() => channels.some(supportsArchive), [channels]);
  const browsingArchive = showArchive && hasArchive;
  const archiveDate = useMemo(() => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }), [locale]);
  const [logoFailedMap, setLogoFailedMap] = useState<Record<string, boolean>>({});
  const [detail, setDetail] = useState<{ channel: Channel; programme: EPGProgram } | null>(null);
  const handleOpenProgramme = useCallback((channel: Channel, programme: EPGProgram) => setDetail({ channel, programme }), []);
  const categories = useMemo(() => [...new Set(['All channels', ...channels.map(channel => channel.groupTitle).filter(Boolean)])], [channels]);
  const effectiveSelectedCategory = categories.includes(selectedCategory) ? selectedCategory : 'All channels';
  const deferredSearchText = useDeferredValue(searchText);
  const normalizedSearchText = useMemo(
    () => normalizeSearchText(deferredSearchText.trim()),
    [deferredSearchText]
  );

  const handleLogoError = useCallback((channelId: string) => {
    setLogoFailedMap(prev => ({ ...prev, [channelId]: true }));
  }, []);

  const handleRowToggleReminder = useCallback(
    (channel: Channel, programme: EPGProgram) => onToggleReminder(channel, programme, reminderLeadMinutes),
    [onToggleReminder, reminderLeadMinutes]
  );

  const categoryChannels = useMemo(() => effectiveSelectedCategory === 'All channels'
    ? channels : channels.filter(channel => channel.groupTitle === effectiveSelectedCategory), [channels, effectiveSelectedCategory]);
  const filteredChannels = useMemo(() => {
    if (browsingArchive) return [];
    if (!normalizedSearchText) return categoryChannels;
    return filterChannelsByQuery(categoryChannels, deferredSearchText, undefined, {
      scope: 'guide', key: getChannelEpgInfo,
      alsoMatch: (channel, query) => {
        const epg = getChannelEpgInfo(channel);
        return programmeMatchesQuery(epg.program, query) || (epg.upcoming?.some(item => programmeMatchesQuery(item, query)) ?? false);
      }
    }).channels;
  }, [browsingArchive, categoryChannels, deferredSearchText, getChannelEpgInfo, normalizedSearchText]);

  const listings = useMemo(() => browsingArchive ? archiveListings(channels, schedules, nowMs) : [],
    [browsingArchive, channels, schedules, nowMs]);
  const filteredListings = useMemo(() => listings.filter(({ channel, programme }) =>
    (effectiveSelectedCategory === 'All channels' || channel.groupTitle === effectiveSelectedCategory) &&
    (!normalizedSearchText || channelMatchesQuery(channel, normalizedSearchText) || programmeMatchesQuery(programme, normalizedSearchText))
  ), [listings, effectiveSelectedCategory, normalizedSearchText]);

  const { scrollContainerRef, handleScroll, resetScroll, handleFocusCapture, handleBlurCapture, virtualized, window: virtualWindow } = useVirtualCollection({
    itemCount: browsingArchive ? filteredListings.length : filteredChannels.length,
    itemHeight: browsingArchive ? 82 : GUIDE_ROW_HEIGHT,
    gap: 8,
    leadingHeight: browsingArchive ? 0 : 42,
    initialScrollTop,
    onScrollTop: top => { if (!browsingArchive) saveScrollTop(top); }
  });

  const renderArchive = (index: number, top?: number) => {
    const { channel, programme, start } = filteredListings[index];
    return (
      <div key={`${channel.id}:${start}:${programme.stopUtc}:${programme.title}`} role="listitem"
        aria-posinset={index + 1} aria-setsize={filteredListings.length} data-virtual-index={index}
        className={virtualized ? 'navigation-virtual-guide-row' : undefined}
        style={top === undefined ? undefined : { top }}>
        <button type="button" className="archive-guide-row"
          aria-label={t('Play archive: {programme}', { programme: displayProgrammeTitle(programme.title, t) })}
          aria-describedby={`archive-channel-${index} archive-time-${index}`}
          onClick={() => onPlayArchive(channel, programme)}>
          <span id={`archive-channel-${index}`} className="tv-guide-channel-name" title={channel.name}>{channel.name}</span>
          <span className="archive-guide-details">
            <span className="tv-guide-program-title" title={displayProgrammeTitle(programme.title, t)}>{displayProgrammeTitle(programme.title, t)}</span>
            <span id={`archive-time-${index}`} className="tv-guide-program-time">
              {archiveDate.format(start)} · {formatTime(programme.startUtc, locale)} – {formatTime(programme.stopUtc, locale)}
            </span>
          </span>
          <span className="archive-guide-badge">
            <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
              <path d="M1 0 9 5 1 10Z" />
            </svg>
            {t('Archive')}
          </span>
        </button>
      </div>
    );
  };

  const renderRow = (channel: Channel, index: number, top?: number) => {
    const { program, progress, upcoming, ambiguous } = getChannelEpgInfo(channel);
    return (
      <div
        key={channel.id}
        role="listitem"
        aria-posinset={index + 1}
        aria-setsize={filteredChannels.length}
        data-virtual-index={index}
        className={virtualized ? 'navigation-virtual-guide-row' : undefined}
        style={top === undefined ? undefined : { top }}
      >
        <TvGuideRow
          channel={channel}
          qualityMappings={qualityMappings}
          onPlayChannel={onPlayChannel}
          logoFailed={Boolean(logoFailedMap[channel.id])}
          onLogoError={handleLogoError}
          program={program}
          progress={progress}
          upcoming={upcoming}
          ambiguous={ambiguous}
          reminders={reminders}
          onToggleReminder={handleRowToggleReminder}
          onOpenProgramme={handleOpenProgramme}
        />
      </div>
    );
  };

  return (
    <div className="tv-guide-tab navigation-guide animate-fade">
      <div className="tv-guide-toolbar">
        <div className="tv-guide-heading">
          <h2 className="tv-guide-title">{t('TV Guide')}</h2>
        </div>

        <div className="tv-guide-search">
          <input
            type="search"
            aria-label={t('Search TV guide channels or programmes')}
            className="text-input"
            placeholder={t('Search channels or programmes…')}
            value={searchText}
            onChange={(event) => {
              const nextValue = event.target.value;
              if (!searchText.trim() && nextValue.trim()) {
                void window.electron.recordTelemetryFeatureEvent?.('search-used')?.catch(() => {});
              }
              resetScroll();
              updateState({ searchText: nextValue, scrollTop: 0 });
            }}
          />
          <div className="tv-guide-search-icon" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
          </div>
        </div>
        {!browsingArchive && <label className="field-label">
          {t('Reminder')}
          <select value={reminderLeadMinutes} onChange={(event) => updateState({ reminderLeadMinutes: Number(event.target.value) as Reminder['leadMinutes'] })} className="text-input">
            {[0, 5, 10, 15, 30].map(minutes => <option key={minutes} value={minutes}>{minutes === 0 ? t('At start') : t('{minutes} min before', { minutes })}</option>)}
          </select>
        </label>}
      </div>

      {notice && <div className="guide-refresh-notice" role="status">
        <span>{notice}</span>
        {onRetry && <button type="button" className="btn-secondary" onClick={onRetry} disabled={refreshing}>
          {t(refreshing ? 'Refreshing…' : 'Retry guide')}
        </button>}
      </div>}
      <div className="navigation-guide-filters">
        <label htmlFor="guide-category" className="field-label">{t('Category')}</label>
        <select id="guide-category" className="text-input" value={effectiveSelectedCategory} onChange={(event) => { resetScroll(); updateState({ selectedCategory: event.target.value, scrollTop: 0 }); }}>
          {categories.map(category => <option key={category} value={category}>{category === 'All channels' ? t('All channels') : groupDisplayName(category, t)}</option>)}
        </select>
        {hasArchive && (
          <button type="button" className="btn-secondary archive-toggle" aria-pressed={browsingArchive}
            onClick={() => { resetScroll(); setShowArchive(!browsingArchive); }}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 4v6h6M3 10a9 9 0 1 1 2 8M12 7v5l3 2" />
            </svg>
            {t(browsingArchive ? 'Back to live guide' : 'Catch-up')}
          </button>
        )}
      </div>

      <div className="tv-guide-scroll" onScroll={handleScroll} ref={scrollContainerRef} onFocusCapture={handleFocusCapture} onBlurCapture={handleBlurCapture}>
        {browsingArchive && filteredListings.length ? (
          <div className={virtualized ? 'navigation-virtual-collection' : 'tv-guide-list'} role="list" aria-label={t('Catch-up')}
            style={virtualized ? { height: virtualWindow.totalHeight } : undefined}>
            {virtualized ? virtualWindow.rows.map(row => renderArchive(row.startIndex, row.top))
              : filteredListings.map((_, index) => renderArchive(index))}
          </div>
        ) : filteredChannels.length > 0 ? (
          <>
            <div className="tv-guide-grid tv-guide-header-row" aria-hidden="true">
              <span>{t('Channel')}</span>
              <span>{t('Now airing')}</span>
              <span>{t('Next')}</span>
              <span className="tv-guide-later-2">{t('After that')}</span>
              <span className="tv-guide-later-3">{t('Later')}</span>
            </div>

            <div className={virtualized ? 'navigation-virtual-collection navigation-virtual-guide' : 'tv-guide-list'} role="list" aria-label={t('Channel schedules')} style={virtualized ? { height: virtualWindow.totalHeight } : undefined}>
              {virtualized
                ? virtualWindow.rows.map(row => renderRow(filteredChannels[row.startIndex], row.startIndex, row.top))
                : filteredChannels.map((channel, index) => renderRow(channel, index))}
            </div>
          </>
        ) : (
          <div className="tv-guide-empty-state">
            <strong>{t(browsingArchive ? 'No archived programmes found.' : channels.length ? 'No matching channels found.' : 'No channels available.')}</strong>
            <button type="button" className="btn-secondary" onClick={() => {
              if (!channels.length) { onNavigate('Settings'); return; }
              if (!listings.length) setShowArchive(false);
              resetScroll();
              updateState({ searchText: '', selectedCategory: 'All channels', scrollTop: 0 });
            }}>{t(browsingArchive && !listings.length ? 'Back to live guide' : channels.length ? 'Clear filters' : 'Add playlist')}</button>
          </div>
        )}
      </div>
      {detail && (
        <ProgrammeDetailDialog
          programme={detail.programme}
          channelName={getChannelBaseNamePreserveCase(detail.channel.name, qualityMappings) || detail.channel.name}
          onPlayChannel={() => onPlayChannel(detail.channel)}
          onClose={() => setDetail(null)}
        />
      )}
    </div>
  );
};

export const TvGuideTab = memo(TvGuideTabComponent);
