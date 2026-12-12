import { useMemo } from 'react';
import { useI18n } from '../hooks/useI18n';
import { formatDuration, type ComputedStats, type HeatCell } from '../services/statsCalculator';

function buildWeeks(cells: HeatCell[], locale: string) {
  const month = new Intl.DateTimeFormat(locale, { month: 'short' });
  const weeks = [];
  for (let start = 0; start < cells.length; start += 7) {
    const days = cells.slice(start, start + 7);
    // Each column starts on Sunday. Mark the first one of each month.
    const date = days[0].date;
    const label = date.getDate() <= 7 ? month.format(date) : '';
    weeks.push({ days, label });
  }
  return weeks;
}

function navigateChart(event: React.KeyboardEvent<HTMLDivElement>, weekSize = 1) {
  const offset = new Map([
    ['ArrowLeft', -weekSize], ['ArrowRight', weekSize], ['ArrowUp', -1], ['ArrowDown', 1]
  ]).get(event.key);
  if (!offset) return;
  event.preventDefault();
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="listitem"]'));
  const current = items.indexOf(event.target as HTMLElement);
  items[current + offset]?.focus();
}

function tooltipPlacement(index: number, length: number) {
  if (index < length / 5) return 'right';
  if (index >= length * 4 / 5) return 'left';
}

export function StatsActivity({ stats }: { stats: ComputedStats }) {
  const { t, locale } = useI18n();
  const weeks = useMemo(() => buildWeeks(stats.heatmapCells, locale), [stats.heatmapCells, locale]);
  const lastDay = stats.heatmapCells.at(-1);

  return (
    <>
      <div className="stats-distribution-grid">
        <section className="stats-panel">
          <div className="stats-panel-header">
            <h3>{t('Watch time by hour')}</h3>
            <span>{t('Peak')} <strong>{stats.peakHour}</strong></span>
          </div>
          <div className="stats-hour-chart" role="list" onKeyDown={event => navigateChart(event)} aria-label={t('Hourly activity distribution')}>
            {stats.hourBars.map(bar => (
              <span
                className="stats-hour-bar-shell"
                key={bar.hour}
                data-tooltip={bar.tooltip}
                data-tooltip-placement={tooltipPlacement(bar.hour, stats.hourBars.length)}
                aria-label={bar.tooltip}
                role="listitem"
                tabIndex={bar.hour === 0 ? 0 : -1}
              >
                <span className="stats-hour-bar" data-peak={bar.label === stats.peakHour}
                  style={{ height: `${bar.fraction * 100}%` }} />
                {(bar.hour % 6 === 0 || bar.hour === 23) && (
                  <span className="stats-hour-label" aria-hidden="true">{bar.label}</span>
                )}
              </span>
            ))}
          </div>
        </section>

        <section className="stats-panel">
          <div className="stats-panel-header">
            <h3>{t('Watch time by weekday')}</h3>
            <span>{t('Peak')} <strong>{stats.peakDay}</strong></span>
          </div>
          <div className="stats-week-list">
            {stats.dayBars.map(day => (
              <div className="stats-week-row" key={day.dayName}>
                <span>{day.dayName}</span>
                <div className="stats-week-track">
                  <span data-peak={day.dayName === stats.peakDay} style={{ width: `${day.fraction * 100}%` }} />
                </div>
                <strong>{day.totalMs > 0 ? formatDuration(day.totalMs) : '0m'}</strong>
              </div>
            ))}
          </div>
        </section>
      </div>

      <section className="stats-panel stats-heatmap-panel">
        <div className="stats-panel-header">
          <h3>{t('Daily activity')}</h3>
          <span>{stats.heatmapStartMonth} – {stats.heatmapEndMonth}</span>
          <div className="stats-heatmap-legend" aria-hidden="true">
            {t('Less')}
            {[0, .25, .5, .75, 1].map(level => (
              <i key={level} style={{ '--activity-level': level } as React.CSSProperties} />
            ))}
            {t('More')}
          </div>
        </div>
        <div className="stats-heatmap">
          <div className="stats-heatmap-days" aria-hidden="true">
            {stats.dayBars.map(({ dayName }, index) => <span key={dayName}>{index % 2 ? dayName : ''}</span>)}
          </div>
          <div className="stats-heatmap-weeks" role="list" onKeyDown={event => navigateChart(event, 7)} aria-label={t('Daily activity for the last year')}>
            {weeks.map(({ days, label }, index) => (
              <div className="stats-heatmap-week" key={days[0].dateString} role="presentation">
                {label && <span className="stats-month" aria-hidden="true">{label}</span>}
                {days.map(cell => (
                  <span
                    role="listitem"
                    className="stats-heatmap-cell"
                    key={cell.dateString}
                    tabIndex={cell === lastDay ? 0 : -1}
                    data-tooltip={cell.tooltip}
                    data-tooltip-placement={tooltipPlacement(index, weeks.length)}
                    aria-label={cell.tooltip}
                    style={{ '--activity-level': cell.intensity } as React.CSSProperties}
                  />
                ))}
              </div>
            ))}
          </div>
        </div>
      </section>
    </>
  );
}
