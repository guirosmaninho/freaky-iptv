import type { EPGProgram } from '../types';

// Xtream requests address whole minutes. Keep the remaining seconds for the
// local player, and calculate the programme length from absolute instants.
export function archiveWindow(programme: Pick<EPGProgram, 'startUtc' | 'stopUtc'>, position = 0) {
  const start = Date.parse(programme.startUtc);
  const end = Date.parse(programme.stopUtc);
  const duration = (end - start) / 1000;
  if (!Number.isFinite(duration) || duration <= 0) throw new RangeError('Invalid archive duration.');
  const target = Math.max(0, Math.min(position, duration - 0.1));
  const minute = Math.floor((start + target * 1000) / 60_000) * 60_000;
  const offset = (minute - start) / 1000;
  return {
    duration,
    offset,
    target,
    localPosition: target - offset,
    startUtc: new Date(minute).toISOString(),
    durationMinutes: Math.ceil((end - minute) / 60_000)
  };
}

export function formatArchiveTime(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  return (hours ? hours + ':' : '') + pad(minutes) + ':' + pad(Math.floor(seconds % 60));
}
