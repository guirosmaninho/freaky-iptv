import assert from 'node:assert/strict';
import test from 'node:test';
import { historyRetentionCutoffIso, historyRetentionCutoffMs, pruneWatchHistory } from '../src/services/historyRetention';
import type { WatchSession } from '../src/types';

const now = Date.parse('2026-12-17T12:00:00Z');
const session = (startTimeUtc: string): WatchSession => ({
  channelId: 'c', channelName: 'C', channelGroup: '', startTimeUtc, endTimeUtc: startTimeUtc, bytesConsumed: 0
});

test('cutoff follows the retention setting and is null when unlimited', () => {
  assert.equal(historyRetentionCutoffMs(0, now), null);
  assert.equal(historyRetentionCutoffIso(-1, now), null);
  assert.equal(historyRetentionCutoffIso(30, now), '2026-11-17T12:00:00.000Z');
});

test('prunes by start time like the host and keeps identity when nothing changes', () => {
  const kept = session('2026-12-01T00:00:00.000Z');
  const history = [session('2026-11-17T11:59:59.000Z'), kept, session('not a date'), session('2026-11-17T12:00:00.000Z')];
  assert.deepEqual(pruneWatchHistory(history, 30, now), [kept, history[3]]);
  const current = [kept];
  assert.equal(pruneWatchHistory(current, 30, now), current);
  assert.equal(pruneWatchHistory(history, 0, now), history);
});
