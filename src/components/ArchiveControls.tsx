import { useState } from 'react';
import { useI18n } from '../hooks/useI18n';
import { formatArchiveTime } from '../services/archivePlayback';

export function ArchiveControls({ duration, position, onSeek, compact }: {
  duration: number;
  position: number;
  onSeek: (position: number) => void;
  compact?: boolean;
}) {
  const { t } = useI18n();
  const [preview, setPreview] = useState<number | null>(null);
  const value = preview ?? position;
  const elapsed = formatArchiveTime(value);
  const total = formatArchiveTime(duration);
  return (
    <div className={compact ? 'compact-progress-row' : 'live-timeshift-controls'}>
      <strong>{t('Archive')}</strong>
      <input type="range" min={0} max={duration} step={1} value={value}
        className="player-range live-timeshift-range"
        aria-label={t('Archive position')} aria-valuetext={elapsed + ' / ' + total}
        style={{ '--range-fill': (value / duration * 100) + '%' } as React.CSSProperties}
        onPointerDown={event => {
          event.currentTarget.setPointerCapture(event.pointerId);
          setPreview(value);
        }}
        onPointerUp={event => {
          setPreview(null);
          onSeek(event.currentTarget.valueAsNumber);
        }}
        onPointerCancel={() => setPreview(null)}
        onChange={event => {
          if (preview === null) onSeek(event.currentTarget.valueAsNumber);
          else setPreview(event.currentTarget.valueAsNumber);
        }}
      />
      <span className={compact ? 'compact-time' : undefined}>{elapsed} / {total}</span>
    </div>
  );
}
