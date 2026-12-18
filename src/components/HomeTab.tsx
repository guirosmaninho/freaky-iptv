import React, { memo, useCallback, useMemo, useState } from 'react';
import type { AvailableReview, Channel, EPGProgram, Reminder, WatchSession } from '../types';
import type { HomeGreeting, HomeGreetingAction } from '../services/homeGreeting';
import { ContinueWatching, HomeCustomizer, ProgrammeSection, type ContinueWatchingProps, type ReminderAction } from './HomeSections';
import { frequentlyWatched, liveNowChannels, loadHomeLayout, saveHomeLayout, sectionTitles, upcomingProgrammes } from '../services/homeSections';
import { displayProgrammeTitle } from '../services/epgShared';
import { plural } from '../services/plural';
import { ChannelCard } from './ChannelCard';
import { ReviewBanner } from './ReviewBanner';
import { useI18n } from '../hooks/useI18n';
import '../navigation.css';

interface HomeTabProps extends ContinueWatchingProps {
  hasPlaylist?: boolean;
  watchHistory: WatchSession[];
  reminders: Reminder[];
  onToggleReminder: ReminderAction;
  greeting: HomeGreeting | null;
  recentChannels: Channel[];
  activeChannel: Channel | null;
  favoriteChannelIds: Set<string>;
  onPlayChannel: (channel: Channel) => void;
  onToggleFavorite: (channel: Channel) => void;
  getChannelEpgInfo: (channel: Channel) => { program: EPGProgram | null; progress: number; upcoming: EPGProgram[] };
  onNavigate: (section: string) => void;
  onGreetingAction: (action: HomeGreetingAction) => void;
  qualityMappings?: Record<string, string>;
  displayedReview: AvailableReview | null;
  isDisplayedReviewOpened: boolean;
  onOpenReview: (review: AvailableReview) => void;
  onDismissReview: (review: AvailableReview) => void;
  /** First run: a playlist file dropped on Home was approved by the host. */
  onAddLocalPlaylist?: (source: { url: string; name: string }) => void;
}

const HomeTabComponent: React.FC<HomeTabProps> = ({
  hasPlaylist = true,
  channels,
  watchHistory,
  schedules,
  nowMs,
  reminders,
  onToggleReminder,
  onResumeArchive,
  onResumeRecording,
  greeting,
  recentChannels,
  activeChannel,
  favoriteChannelIds,
  onPlayChannel,
  onToggleFavorite,
  getChannelEpgInfo,
  onNavigate,
  onGreetingAction,
  qualityMappings,
  displayedReview,
  isDisplayedReviewOpened,
  onOpenReview,
  onDismissReview,
  onAddLocalPlaylist
}) => {
  const { t, locale } = useI18n();
  const isChannelFavorite = useCallback((channel: Channel) => {
    if (favoriteChannelIds.has(channel.id)) return true;
    return (channel.variants || []).some(variant => favoriteChannelIds.has(variant.id));
  }, [favoriteChannelIds]);

  const favorites = useMemo(() => channels.filter(isChannelFavorite), [channels, isChannelFavorite]);
  const [layout, setLayout] = useState(loadHomeLayout);
  const frequent = useMemo(() => frequentlyWatched(channels, watchHistory), [channels, watchHistory]);
  const { next, soon } = useMemo(() => upcomingProgrammes(
    channels, favorites, reminders, schedules, nowMs, getChannelEpgInfo, recentChannels
  ), [channels, favorites, reminders, schedules, nowMs, getChannelEpgInfo, recentChannels]);
  const liveNow = useMemo(
    () => liveNowChannels(channels, favorites, recentChannels, channel => Boolean(getChannelEpgInfo(channel).program)),
    [channels, favorites, getChannelEpgInfo, recentChannels]
  );
  const [dropState, setDropState] = useState<{ active: boolean; error: string }>({ active: false, error: '' });
  const acceptsDrop = !hasPlaylist && Boolean(onAddLocalPlaylist);
  const dropHandlers = acceptsDrop ? {
    onDragOver: (event: React.DragEvent) => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      if (!dropState.active) setDropState({ active: true, error: '' });
    },
    onDragLeave: (event: React.DragEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropState(current => ({ ...current, active: false }));
    },
    onDrop: (event: React.DragEvent) => {
      const file = event.dataTransfer.files[0];
      if (!file) return;
      event.preventDefault();
      setDropState({ active: false, error: '' });
      void window.electron.approveDroppedSource(file, 'playlist').then(result => {
        if (result.ok && result.url) onAddLocalPlaylist?.({ url: result.url, name: result.name || '' });
        else if (!result.canceled) setDropState({ active: false, error: result.error || 'Unable to use this file.' });
      }).catch(() => setDropState({ active: false, error: 'Unable to use this file.' }));
    }
  } : {};

  const renderChannel = (channel: Channel) => {
    const { program, progress } = getChannelEpgInfo(channel);
    const isActive = activeChannel
      ? activeChannel.id === channel.id || (channel.variants?.some(v => v.id === activeChannel.id) ?? false)
      : false;
    return (
      <ChannelCard
        key={channel.id}
        channel={channel}
        isActive={isActive}
        isFavorite={isChannelFavorite(channel)}
        onPlay={onPlayChannel}
        onToggleFavorite={onToggleFavorite}
        currentProgram={program}
        currentProgress={progress}
        activeChannelId={activeChannel?.id}
        qualityMappings={qualityMappings}
      />
    );
  };

  const sections = {
    resume: <ContinueWatching channels={channels} schedules={schedules} nowMs={nowMs}
      onResumeArchive={onResumeArchive} onResumeRecording={onResumeRecording} />,
    next: <ProgrammeSection title={sectionTitles.next} items={next} onPlay={onPlayChannel}
      onToggleReminder={onToggleReminder} nowMs={nowMs} />,
    soon: <ProgrammeSection title={sectionTitles.soon} items={soon} onPlay={onPlayChannel}
      onToggleReminder={onToggleReminder} nowMs={nowMs} />,
    frequent: frequent.length > 0 && <section className="content-section home-frequent">
      <div className="section-heading"><h3>{t(sectionTitles.frequent)}</h3></div>
      <div className="channel-grid channel-grid--recent">{frequent.map(renderChannel)}</div>
    </section>,
    favorites: <section className="content-section home-favorites-section">
      <div className="section-heading">
        <div><h3>{t('Favourites')}</h3></div>
        {favorites.length > 0 && <button type="button" className="btn-secondary" onClick={() => onNavigate('Favorites')}>{t('View all favourites')}</button>}
      </div>
      {favorites.length > 0 ? (
        <div className="channel-grid channel-grid--recent">{favorites.slice(0, 6).map(renderChannel)}</div>
      ) : (
        <div className="home-inline-empty"><span>{t('No favourite channels yet.')}</span><button type="button" className="btn-secondary" onClick={() => onNavigate('Live')}>{t('Browse channels')}</button></div>
      )}
    </section>,

    live: liveNow.length > 0 && <section className="content-section home-now-section">
      <div className="section-heading">
        <div><h3>{t('Live now')}</h3></div>
        <button type="button" className="btn-secondary" onClick={() => onNavigate('Guide')}>{t('Open TV guide')}</button>
      </div>
      <div className="channel-grid channel-grid--recent">{liveNow.map(renderChannel)}</div>
    </section>,

    recent: <section className="content-section">
      <div className="section-heading">
        <div>
          <h3>{t('Recently viewed')}</h3>
        </div>
        <span className="section-count" aria-label={plural(locale, recentChannels.length, { one: t('{count} channel'), other: t('{count} channels') })}>{recentChannels.length.toLocaleString(locale)}</span>
      </div>

      {recentChannels.length > 0 ? (
        <div className="channel-grid channel-grid--recent">
          {recentChannels.map(renderChannel)}
        </div>
      ) : (
        <div className="empty-state">
          <strong>{t('No recent channels')}</strong>
          <button type="button" className="btn-secondary" onClick={() => onNavigate('Live')}>{t('Browse channels')}</button>
        </div>
      )}
    </section>,
  };

  return (
    <div className={`home-page ${hasPlaylist ? 'home-page--ready' : 'home-page--first-run'} animate-fade`}>
      <section
        className={`home-greeting-hero${dropState.active ? ' is-drop-target' : ''}`}
        data-greeting-id={greeting?.id}
        aria-labelledby="home-greeting-title"
        aria-busy={hasPlaylist && !greeting}
        {...dropHandlers}
      >
        {!hasPlaylist && <div className="home-greeting-brand" data-greeting-content>
          <img src={`${import.meta.env.BASE_URL}cat_icon.png`} alt="Freaky IPTV" decoding="async" />
        </div>}
        <div className="home-greeting-copy" data-greeting-content>
          {hasPlaylist && <span className="home-date">{new Date().toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' })}</span>}
          <h2 id="home-greeting-title">{hasPlaylist ? t('Home') : 'Freaky IPTV'}</h2>
          {/* The play action already names the channel; show it only when there is no play action. */}
          {hasPlaylist && greeting?.highlight && greeting.action.kind !== 'play-channel' && <p className="home-greeting-summary">{greeting.highlight}</p>}
          {hasPlaylist && greeting?.programTitle && <p className="home-current-program">
            {t('On now: {programme}', { programme: displayProgrammeTitle(greeting.programTitle, t) })}
          </p>}
          {acceptsDrop && dropState.error && <p className="home-drop-error" role="alert">{t(dropState.error)}</p>}
        </div>
        {!hasPlaylist ? (
          <button type="button" className="btn-primary home-greeting-action" onClick={() => onNavigate('Settings')}>
            {t('Add playlist')} <span aria-hidden="true">→</span>
          </button>
        ) : greeting && (
          <button
            type="button"
            className="btn-secondary home-greeting-action"
            onClick={() => onGreetingAction(greeting.action)}
            data-greeting-content
          >
            {greeting.action.kind === 'play-channel' && (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M7 4.5v15L19 12 7 4.5Z" />
              </svg>
            )}
            {greeting.action.label}
            {greeting.action.kind === 'navigate' && <span aria-hidden="true">→</span>}
          </button>
        )}
      </section>

      {displayedReview && (
        <ReviewBanner
          review={displayedReview}
          isOpened={isDisplayedReviewOpened}
          onOpen={onOpenReview}
          onDismiss={onDismissReview}
        />
      )}

      {hasPlaylist && <HomeCustomizer layout={layout} onChange={updated => {
        setLayout(updated);
        saveHomeLayout(updated);
      }} />}
      {layout.map(({ id, visible }) => visible && (hasPlaylist || id === 'resume')
        ? <React.Fragment key={id}>{sections[id]}</React.Fragment> : null)}
    </div>
  );
};

export const HomeTab = memo(HomeTabComponent);
