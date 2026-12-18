import { useI18n } from '../hooks/useI18n';
import { plural } from '../services/plural';
import { formatBytes, formatDuration } from '../services/statsCalculator';
import type { summarizePlayback } from '../services/playbackQuality';
import './playbackStatistics.css';

interface PlaybackStatisticsProps {
  quality: ReturnType<typeof summarizePlayback>;
  names: Map<string, string>;
}

export function PlaybackStatistics({ quality, names }: PlaybackStatisticsProps) {
  const { t, locale } = useI18n();
  const { attempts, successes, startupMs, bufferingMs, bestEngine, mostWatchedQuality, bytesPerHour, topFailures } = quality;
  const seconds = (ms: number) => new Intl.NumberFormat(locale, { style: 'unit', unit: 'second', unitDisplay: 'narrow', maximumFractionDigits: 2 }).format(ms / 1000);
  const percent = (ratio: number) => ratio.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 });
  return (
    <section className="stats-panel stats-quality" aria-labelledby="stats-quality-title">
      <div className="stats-panel-header">
        <h3 id="stats-quality-title">{t('Playback quality')}</h3>
        <span>{plural(locale, attempts, { one: t('{count} playback attempt'), other: t('{count} playback attempts') })}</span>
      </div>
      {attempts > 0 ? (
        <dl>
          <div><dt>{t('Success rate')}</dt><dd>{percent(successes / attempts)}</dd></div>
          <div><dt>{t('Average startup')}</dt><dd>{startupMs === undefined ? '—' : seconds(startupMs)}</dd></div>
          <div><dt>{t('Time buffering')}</dt><dd>{bufferingMs >= 60000 ? formatDuration(bufferingMs) : seconds(bufferingMs)}</dd></div>
          <div>
            <dt>{t('Most efficient engine')}</dt>
            <dd>{bestEngine ? t(bestEngine.engine) : '—'}</dd>
            {bestEngine && <small>{t('{value} waiting for video', { value: percent(bestEngine.waitFraction) })}</small>}
          </div>
          <div><dt>{t('Most watched quality')}</dt><dd>{mostWatchedQuality ? t(mostWatchedQuality) : '—'}</dd></div>
          <div><dt>{t('Measured data per hour')}</dt><dd>{bytesPerHour ? formatBytes(bytesPerHour) : '—'}</dd></div>
        </dl>
      ) : <p>{t('No playback attempts in this period.')}</p>}
      {topFailures.length > 0 && (
        <div className="stats-failures">
          <h4>{t('Channels with the most failures')}</h4>
          <ol>
            {topFailures.map(([key, count]) => (
              <li key={key}>
                <span title={names.get(key)}>{names.get(key)}</span>
                <strong>{count.toLocaleString(locale)}</strong>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}
