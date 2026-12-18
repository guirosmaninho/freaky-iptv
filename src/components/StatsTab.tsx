import { useI18n } from '../hooks/useI18n';
import { useEffect, useRef, useState } from 'react';
import { formatDuration, type ComputedStats } from '../services/statsCalculator';
import { createStatsCardObjectUrl, renderStatsCard } from '../services/statsCardRenderer';
import type { PlaylistSource } from '../types';
import { StatsActivity } from './StatsActivity';
import { PlaybackStatistics } from './PlaybackStatistics';
import { useStatsFilters } from '../hooks/useStatsFilters';
import { plural } from '../services/plural';
import './statsTab.css';

interface StatsTabProps {
  stats: ComputedStats;
  playlists: Pick<PlaylistSource, 'name' | 'id'>[];
  qualityMappings: Record<string, string>;
  historyRetentionDays?: number;
  onRefreshStats: () => Promise<void>;
  onCopyStatsCard?: (png: Uint8Array) => Promise<void>;
  onSaveStatsCard?: (png: Uint8Array) => Promise<void>;
}

export const StatsTab: React.FC<StatsTabProps> = ({
  stats: snapshot, playlists, qualityMappings, historyRetentionDays, onRefreshStats, onCopyStatsCard, onSaveStatsCard
}) => {
  const { t, locale } = useI18n();
  const { stats, controls, quality, names, dateFiltered } = useStatsFilters(snapshot, playlists, qualityMappings, historyRetentionDays);
  const [activeListTab, setActiveListTab] = useState<'allTime' | 'lastMonth'>('allTime');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [cardPng, setCardPng] = useState<Uint8Array | null>(null);
  const [cardPreviewUrl, setCardPreviewUrl] = useState('');
  const [cardError, setCardError] = useState('');
  const [isGeneratingCard, setIsGeneratingCard] = useState(false);
  const shareButton = useRef<HTMLButtonElement>(null);
  const preview = useRef<HTMLDialogElement>(null);
  const topChannels = activeListTab === 'allTime' ? stats.topChannelsAllTime : stats.topChannelsLastMonth;

  useEffect(() => {
    if (!cardPreviewUrl) return;
    preview.current?.showModal();
    return () => URL.revokeObjectURL(cardPreviewUrl);
  }, [cardPreviewUrl]);

  const createCard = async () => {
    if (isGeneratingCard) return;
    setIsGeneratingCard(true);
    setCardError('');
    try {
      const png = await renderStatsCard(stats.shareCard);
      setCardPng(png);
      setCardPreviewUrl(createStatsCardObjectUrl(png));
    } catch (error) {
      setCardError(error instanceof Error ? error.message : 'Unable to create the statistics image.');
    } finally {
      setIsGeneratingCard(false);
    }
  };

  const copyCard = async () => {
    if (!cardPng) return;
    setCardError('');
    try {
      if (onCopyStatsCard) await onCopyStatsCard(cardPng);
      else await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([cardPng.slice().buffer], { type: 'image/png' }) })]);
    } catch (error) {
      setCardError(error instanceof Error ? error.message : 'Unable to copy the statistics image.');
    }
  };

  const saveCard = async () => {
    if (!cardPng) return;
    setCardError('');
    try {
      if (onSaveStatsCard) await onSaveStatsCard(cardPng);
      else {
        const anchor = document.createElement('a');
        anchor.href = cardPreviewUrl;
        anchor.download = 'freaky-iptv-stats.png';
        anchor.click();
      }
    } catch (error) {
      setCardError(error instanceof Error ? error.message : 'Unable to save the statistics image.');
    }
  };

  const refreshStats = async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    setCardError('');
    try {
      await onRefreshStats();
    } catch (error) {
      setCardError(error instanceof Error ? error.message : 'Unable to load statistics.');
    } finally {
      setIsRefreshing(false);
    }
  };

  const selectAdjacentTab = () => {
    const nextTab = activeListTab === 'allTime' ? 'lastMonth' : 'allTime';
    setActiveListTab(nextTab);
    window.requestAnimationFrame(() => {
      document.getElementById(nextTab === 'allTime' ? 'stats-tab-all' : 'stats-tab-month')?.focus();
    });
  };

  const summaryCards = [
    {
      label: 'Total watch time',
      icon: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M12 6v6l4 2',
      value: stats.totalWatchTime,
      meta: t('{value} this month', { value: stats.monthWatchTime })
    },
    {
      label: 'Measured data',
      value: stats.totalDataFormatted,
      meta: t('{value} this month', { value: stats.monthDataFormatted }),
      detail: stats.unmeasuredSessionCount > 0
        ? plural(locale, stats.unmeasuredSessionCount, {
          one: t('{count} session without reliable byte count ({duration})', { duration: stats.unmeasuredWatchTime }),
          other: t('{count} sessions without reliable byte count ({duration})', { duration: stats.unmeasuredWatchTime })
        })
        : undefined,
      icon: 'M7 3v18m-5-5 5 5 5-5M17 21V3m-5 5 5-5 5 5'
    },
    {
      label: 'Sessions',
      value: stats.totalSessions,
      meta: t('Average: {duration} per session', { duration: stats.avgSessionLength }),
      icon: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M10 8l6 4-6 4z'
    },
    {
      label: 'Longest session',
      value: stats.longestSession,
      meta: stats.longestSessionChannel || t('No session recorded'),
      detail: stats.longestSessionStartedAt ? t('Started {date}', { date: stats.longestSessionStartedAt }) : undefined,
      icon: 'M20.5 13.5a8.5 8.5 0 1 1-17 0 8.5 8.5 0 1 1 17 0 M10 2h4M12 2v3M18 7l2-2M12 13.5l3-4'
    }
  ];

  return (
    <div className="stats-page animate-fade">
      <div className="stats-inner">
        <div className="stats-header">
          <div className="stats-heading">
            <h2>{t('Statistics')}</h2>
          </div>

          <div className="stats-actions">
            <button className="btn-secondary" aria-label={t(isRefreshing ? 'Refreshing…' : 'Refresh statistics')} onClick={refreshStats} type="button" disabled={isRefreshing} aria-busy={isRefreshing}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
                <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67" />
              </svg>
              <span>{t(isRefreshing ? 'Refreshing…' : 'Refresh')}</span>
            </button>
            <button ref={shareButton} className="btn-primary" aria-label={t(isGeneratingCard ? 'Sharing…' : 'Share statistics')} onClick={createCard} type="button" disabled={isGeneratingCard} aria-busy={isGeneratingCard}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
                <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
                <polyline points="16 6 12 2 8 6" />
                <line x1="12" y1="2" x2="12" y2="15" />
              </svg>
              <span>{t(isGeneratingCard ? 'Sharing…' : 'Share')}</span>
            </button>
          </div>
        </div>

        {controls}
        {!cardPreviewUrl && cardError && <p role="alert">{t(cardError)}</p>}
        <section className="stats-summary-grid" aria-label={t("Statistics summary")}>
          {summaryCards.map(card => (
            <article className="stats-summary-card" key={card.label}>
              <span className="stats-card-label">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d={card.icon} />
                </svg>
                {t(card.label)}
                {card.detail && (
                  <span className="stats-info" tabIndex={0} role="img" aria-label={card.detail}
                    data-tooltip={card.detail} data-tooltip-placement="left">i</span>
                )}
              </span>
              <strong className="stats-card-value">{card.value}</strong>
              <span className="stats-card-meta" title={card.meta}>{card.meta}</span>
            </article>
          ))}
        </section>

        {stats.sessions.length > 0 && <StatsActivity stats={stats} />}

        <div className="stats-details">
          <section className="stats-panel stats-top-panel">
            <div className="stats-top-header">
              <h3>{t('Top channels')}</h3>

              <div className="stats-segmented-control" role="tablist" aria-label={t("Top channel period")}>
                <button
                  id="stats-tab-all"
                  type="button"
                  role="tab"
                  aria-selected={activeListTab === 'allTime'}
                  aria-controls="stats-top-panel"
                  tabIndex={activeListTab === 'allTime' ? 0 : -1}
                  onClick={() => setActiveListTab('allTime')}
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                      event.preventDefault();
                      selectAdjacentTab();
                    }
                  }}
                >{t(dateFiltered ? 'Selected period' : 'All time')}</button>
                <button
                  id="stats-tab-month"
                  type="button"
                  role="tab"
                  aria-selected={activeListTab === 'lastMonth'}
                  aria-controls="stats-top-panel"
                  tabIndex={activeListTab === 'lastMonth' ? 0 : -1}
                  onClick={() => setActiveListTab('lastMonth')}
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                      event.preventDefault();
                      selectAdjacentTab();
                    }
                  }}
                >{t('This month')}</button>
              </div>
            </div>

            <div className="stats-top-list" id="stats-top-panel" role="tabpanel" aria-labelledby={activeListTab === 'allTime' ? 'stats-tab-all' : 'stats-tab-month'}>
              {topChannels.length > 0 ? (
                topChannels.map((entry, index) => (
                  <article className="stats-top-row" key={`${entry.name}-${index}`}>
                    <div className="stats-top-row-main">
                      <span className="stats-top-rank">{index + 1}</span>
                      <span className="stats-top-name" title={entry.name}>{entry.name}</span>
                      <span className="stats-top-group" title={entry.group}>{entry.group || t('Uncategorised')}</span>
                    </div>

                    <div className="stats-top-row-meta">
                      <span>{formatDuration(entry.totalTimeMs)}</span>
                      <span>{plural(locale, entry.sessionCount, { one: t('{count} session'), other: t('{count} sessions') })}</span>
                    </div>

                    <div className="stats-top-progress" aria-hidden="true">
                      <span style={{ width: `${entry.barFraction * 100}%` }} />
                    </div>
                  </article>
                ))
              ) : (
                <div className="stats-empty-state">{t("No history recorded for this period.")}</div>
              )}
            </div>
          </section>
          <PlaybackStatistics quality={quality} names={names} />
        </div>
      </div>
      {cardPreviewUrl && cardPng && (
        <dialog
          ref={preview}
          className="stats-preview"
          aria-labelledby="stats-card-dialog-title"
          onClose={() => {
            setCardPreviewUrl('');
            setCardPng(null);
            setCardError('');
            shareButton.current?.focus();
          }}
          onMouseDown={event => {
            if (event.target === event.currentTarget) preview.current?.close();
          }}
        >
          <section>
            <div className="stats-panel-header">
              <h3 id="stats-card-dialog-title">{t("Share viewing statistics")}</h3>
              <button className="btn-secondary" type="button" onClick={() => preview.current?.close()} aria-label={t("Close image preview")}>{t("Close")}</button>
            </div>
            <img src={cardPreviewUrl} alt={t("Preview of the Freaky IPTV viewing statistics card")} />
            {cardError && <p role="alert">{t(cardError)}</p>}
            <div className="stats-actions">
              <button className="btn-secondary" type="button" onClick={copyCard}>{t("Copy image")}</button>
              <button className="btn-primary" type="button" onClick={saveCard}>{t("Save PNG")}</button>
            </div>
          </section>
        </dialog>
      )}
    </div>
  );
};
