import type { Channel, EPGProgram, RecordingEntry } from '../types';
import { isArchiveAvailable } from './archiveGuide';
import { sha256Short } from './utils';

const STORAGE_KEY = 'freaky-resume:v1';
const MAX_ENTRIES = 24;
const listeners = new Set<() => void>();

// Resume metadata never includes programme titles, filenames or streaming URLs.
// Resolve the opaque key against the current library and guide before playback.
export interface ResumePosition {
  key: string;
  startMs: number | null;
  position: number;
  duration: number;
  updatedMs: number;
}

export function readResumePositions(): ResumePosition[] {
  try {
    const data = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '[]');
    if (!Array.isArray(data)) return [];
    return data.filter(item => item && typeof item.key === 'string' && /^[a-f0-9]{16}$/.test(item.key)
      && (item.startMs === null || Number.isFinite(item.startMs))
      && Number.isFinite(item.position) && item.position > 0
      && Number.isFinite(item.duration) && item.duration >= 0
      && Number.isFinite(item.updatedMs)).slice(0, MAX_ENTRIES)
      .map(({ key, startMs, position, duration, updatedMs }) => ({ key, startMs, position, duration, updatedMs }));
  } catch {
    return [];
  }
}

export function subscribeResumePositions(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function writePositions(positions: ResumePosition[]) {
  try {
    if (positions.length) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(positions.slice(0, MAX_ENTRIES)));
    else window.localStorage.removeItem(STORAGE_KEY);
    for (const listener of listeners) listener();
  } catch {
    // Storage can be disabled or full. Never interrupt playback.
  }
}

export function clearResumePositions() {
  writePositions([]);
}

export function pruneResumePositions(retentionDays: number) {
  if (retentionDays <= 0) return;
  const cutoff = Date.now() - retentionDays * 86400000;
  const saved = readResumePositions();
  const retained = saved.filter(item => item.updatedMs >= cutoff);
  if (saved.length !== retained.length) writePositions(retained);
}

function save(key: string, startMs: number | null, seconds: number, duration: number) {
  if (!Number.isFinite(seconds) || seconds < 0 || !Number.isFinite(duration) || duration < 0) return;
  const position = Math.floor(seconds);
  const items = readResumePositions();
  const index = items.findIndex(item => item.key === key && item.startMs === startMs);
  // Suppress startup noise and remove titles played through the final 5% (max 20 s).
  if (duration > 0 && seconds >= duration - Math.min(20, duration * 0.05)) {
    if (index < 0) return;
    items.splice(index, 1);
  } else {
    if (position < 1 || (index === 0 && items[index].position === position)) return;
    if (index >= 0) items.splice(index, 1);
    items.unshift({ key, startMs, position, duration, updatedMs: Date.now() });
  }
  writePositions(items);
}

export function saveArchivePosition(channel: Channel, position: number) {
  if (!channel.archive) return;
  const startMs = Date.parse(channel.archive.startUtc);
  const duration = (Date.parse(channel.archive.stopUtc) - startMs) / 1000;
  if (duration > 0) save(sha256Short(channel.id), startMs, position, duration);
}

export function recordingKey(entry: RecordingEntry) {
  // A file subsequently created at the same path must not inherit the old offset.
  return sha256Short(JSON.stringify([entry.id, entry.bytes, entry.modifiedAtUtc]));
}

export function recordingPosition(entry: RecordingEntry) {
  const key = recordingKey(entry);
  return readResumePositions().find(item => item.startMs === null && item.key === key)?.position || 0;
}

export function saveRecordingPosition(entry: RecordingEntry, position: number, duration: number) {
  // A fragmented compatibility stream may not advertise its final duration.
  save(recordingKey(entry), null, position, Number.isFinite(duration) ? duration : 0);
}

export function updateRecordingIdentity(entry: RecordingEntry, newId?: string) {
  const key = recordingKey(entry);
  const items = readResumePositions();
  const index = items.findIndex(item => item.startMs === null && item.key === key);
  if (index < 0) return;
  if (newId) items[index].key = recordingKey({ ...entry, id: newId });
  else items.splice(index, 1);
  writePositions(items);
}

// The player updates its position every few seconds. Reuse the index for the
// immutable channel collection so a tick does not hash thousands of variants.
const archivesByCollection = new WeakMap<Channel[], Map<string, Channel>>();

function archiveIndex(channels: Channel[]) {
  const cached = archivesByCollection.get(channels);
  if (cached) return cached;
  const indexed = new Map<string, Channel>();
  for (const group of channels) {
    for (const channel of group.variants?.length ? group.variants : [group]) {
      if (channel.tvArchive === 1) indexed.set(sha256Short(channel.id), channel);
    }
  }
  archivesByCollection.set(channels, indexed);
  return indexed;
}

type ResumeTarget = ResumePosition & (
  | { kind: 'archive'; channel: Channel; programme: EPGProgram }
  | { kind: 'recording'; recording: RecordingEntry }
);

export function resolveResumePositions(
  positions: ResumePosition[], channels: Channel[], schedules: ReadonlyMap<string, EPGProgram[]>,
  recordings: RecordingEntry[], nowMs: number
): ResumeTarget[] {
  if (!positions.length) return [];
  const files = new Map(recordings.map(entry => [recordingKey(entry), entry]));
  const result: ResumeTarget[] = [];
  for (const item of positions) {
    if (item.startMs === null) {
      const recording = files.get(item.key);
      if (recording?.status === 'ready') result.push({ ...item, kind: 'recording', recording });
    } else {
      const channel = archiveIndex(channels).get(item.key);
      if (!channel) continue;
      const programme = schedules.get(channel.id)?.find(entry => Date.parse(entry.startUtc) === item.startMs);
      if (!programme || !isArchiveAvailable(channel, programme, nowMs)) continue;
      const duration = (Date.parse(programme.stopUtc) - item.startMs) / 1000;
      if (item.position < duration) result.push({ ...item, duration, kind: 'archive', channel, programme });
    }
  }
  return result;
}
