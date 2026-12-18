import { useEffect, useState } from 'react';
import { useI18n } from '../../hooks/useI18n';
import type { RecordingState } from '../../types';
import { formatBytes } from '../../services/localeFormat';

const formatRecordingDuration = (startedAtUtc: string | null, now: number) => {
  if (!startedAtUtc) return '00:00';
  const seconds = Math.max(0, Math.floor((now - Date.parse(startedAtUtc)) / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  return hours > 0
    ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`
    : `${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`;
};

// A leaf with its own clock: the elapsed time re-renders this line only. Start
// and stop are announced by the player's notice, not every second here.
export function RecordingStatus({ state }: { state: RecordingState }) {
  const { t, locale } = useI18n();
  const [now, setNow] = useState(() => Date.now());
  const recording = state.status === 'recording';

  useEffect(() => {
    if (!recording) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [recording]);

  return (
    <span className="player-recording-status">
      {state.status === 'finalizing'
        ? t('Finalising')
        : state.reconnecting ? t('Reconnecting recording…') : formatRecordingDuration(state.startedAtUtc, now)}
      {state.bytes > 0 && <> · {formatBytes(state.bytes, locale)}</>}
    </span>
  );
}
