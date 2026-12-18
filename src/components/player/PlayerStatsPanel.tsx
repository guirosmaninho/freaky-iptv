import { useI18n } from '../../hooks/useI18n';
import { formatBitrate, formatBytes, formatSeconds } from '../../services/localeFormat';
import type { PlaybackStats } from './playerTypes';

const CONNECTION_SPEED_SCALE_KBPS = 25_000;


interface PlayerStatsPanelProps {
  stats: PlaybackStats;
  compact: boolean;
  onClose: () => void;
}

// Display only: byte accounting and session metrics never depend on this panel.
export function PlayerStatsPanel({ stats, compact, onClose }: PlayerStatsPanelProps) {
  const { t, locale } = useI18n();
  const peak = Math.max(1, ...stats.networkHistory);
  const resolution = stats.width > 0 && stats.height > 0 ? `${stats.width}×${stats.height}` : t('Unavailable');
  const fps = stats.fps > 0 ? t('{count} fps', { count: stats.fps.toLocaleString(locale) }) : t('Unavailable');
  const unknown = t('Unknown');
  const activity = formatBitrate(stats.networkActivityKbps, locale);
  return (
    <div
      className={`player-stats-panel ${compact ? 'player-stats-panel--compact' : ''}`}
      role="region"
      aria-label={t('Playback statistics')}
    >
      <div className="player-stats-header">
        <span>{t('Playback statistics')}</span>
        <button type="button" onClick={onClose} aria-label={t('Close playback statistics')}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true" focusable="false">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </div>
      <div className="player-stats-details">
        <span>{t('Viewport / frames')}</span>
        <strong>{resolution} · {fps} · {t('{count} dropped', { count: stats.droppedFrames.toLocaleString(locale) })}</strong>
        <span>{t('Current bitrate')}</span>
        <strong>{stats.bitrateKbps === null ? t('Measuring') : formatBitrate(stats.bitrateKbps, locale)}</strong>
        <span>{t('Codecs')}</span>
        <strong>{stats.videoCodec || unknown} / {stats.audioCodec || unknown}</strong>
        <span>{t('Transferred')}</span>
        <strong>{formatBytes(stats.readBytes, locale)}</strong>
      </div>

      <div className="player-stats-live-metrics">
        <div className="player-stats-meter-row">
          <span>{t('Connection speed')}</span>
          <div className="player-stats-speed-track" aria-hidden="true">
            <i style={{ width: `${Math.min(100, (stats.connectionSpeedKbps / CONNECTION_SPEED_SCALE_KBPS) * 100)}%` }} />
          </div>
          <strong>{formatBitrate(stats.connectionSpeedKbps, locale)}</strong>
        </div>
        <div className="player-stats-meter-row">
          <span>{t('Network activity')}</span>
          <div className="player-network-chart" role="img" aria-label={t('Network activity: {activity}', { activity })}>
            {stats.networkHistory.map((sample, index) => (
              <i key={`${index}-${sample}`} style={{ height: `${Math.max(3, (sample / peak) * 100)}%` }} />
            ))}
          </div>
          <strong>{activity}</strong>
        </div>
        <div className="player-stats-meter-row">
          <span>{t('Buffer health')}</span>
          <div className="player-buffer-health" aria-hidden="true">
            <i style={{ width: `${stats.bufferPercent}%` }} />
          </div>
          <strong>{formatSeconds(stats.bufferHealth, locale)}</strong>
        </div>
      </div>
    </div>
  );
}
