import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  clearShortFailures, emptyStatsFilters, filterShortFailures, loadShortFailures, localStatsRange,
  matchesStatsChannel, pruneShortFailures, recordShortFailure, summarizePlayback
} from '../src/services/playbackQuality';
import { computeStats } from '../src/services/statsCalculator';
import type { WatchSession } from '../src/types';

const sample: WatchSession = {
  channelId: '0123456789abcdef',
  channelName: 'News HD',
  channelGroup: 'Group',
  startTimeUtc: new Date(2026, 11, 12, 12, 0).toISOString(),
  endTimeUtc: new Date(2026, 11, 12, 13, 0).toISOString(),
  playingDurationMs: 3600000, qualityLabel: 'HD', streamMode: 'hls',
  startupLatencyMs: 2500, bufferingDurationMs: 1000, bytesConsumed: 2048, bytesSource: 'network'
};

describe('local playback quality', () => {
  it('counts failures without turning them into viewing history and ranks channels across playlists', () => {
    const stats = computeStats([sample, { ...sample, failureReason: 'timeout' }]);
    const quality = summarizePlayback(stats.sessions, [
      { key: sample.channelId, at: 1, name: 'News' },
      { key: 'other:' + sample.channelId, at: 2, name: 'News' }
    ]);
    assert.equal(stats.totalSessions, '2');
    assert.equal(quality.attempts, 4);
    assert.equal(quality.successes, 1);
    assert.deepEqual(quality.topFailures, [[sample.channelId, 2], ['other:' + sample.channelId, 1]]);
  });

  it('ranks engine efficiency by waiting fraction, quality by watch time, and skips unavailable measurements', () => {
    const stats = computeStats([
      sample,
      { ...sample, playingDurationMs: 1000000, qualityLabel: '4K', startupLatencyMs: 500, bufferingDurationMs: 1000, streamMode: 'libvlc', bytesSource: 'direct-estimate' },
      { ...sample, playingDurationMs: 1000000, qualityLabel: '4K', startupLatencyMs: 300, bufferingDurationMs: 0, streamMode: 'hardware', bytesSource: 'proxy', bytesConsumed: 4096 },
      { ...sample, playingDurationMs: 1000000, qualityLabel: '4K', startupLatencyMs: undefined, bufferingDurationMs: undefined, streamMode: 'automatic', bytesSource: 'legacy' }
    ]);
    const quality = summarizePlayback(stats.sessions, []);
    assert.equal(quality.bestEngine?.engine, 'FFmpeg');
    assert.equal(quality.mostWatchedQuality, 'HD');
    assert.equal(quality.bufferingMs, 2000);
    assert.equal(quality.startupMs, 1100);
    assert.equal(quality.bytesPerHour, 6144 * 3600000 / 4600000);
    assert.equal(summarizePlayback([], []).bytesPerHour, undefined);
    assert.equal(summarizePlayback([], []).bestEngine, undefined);
  });

  it('uses local calendar boundaries, including the end day, and keeps source-specific IDs separate', () => {
    const filters = { ...emptyStatsFilters, playlist: 'legacy', from: '2026-03-29', to: '2026-03-29' };
    const start = new Date(2026, 2, 29).getTime();
    const end = new Date(2026, 2, 30).getTime();
    assert.deepEqual(localStatsRange(filters), { rangeStart: start, rangeEnd: end });
    const row = { key: sample.channelId, at: end - 1, name: 'News' };
    assert.deepEqual(filterShortFailures([row, { ...row, at: end }, { ...row, key: 'b:' + sample.channelId }], filters), [row]);
    assert.equal(matchesStatsChannel('b:' + sample.channelId, { ...emptyStatsFilters, channel: sample.channelId }), false);
  });

  it('clips watch metrics, measured traffic and the card to the same custom period', () => {
    const range = localStatsRange({ ...emptyStatsFilters, from: '2026-12-11', to: '2026-12-11' });
    const stats = computeStats([
      sample,
      { ...sample, startTimeUtc: new Date(2026, 11, 11, 23, 30).toISOString() }
    ], range);
    assert.equal(stats.totalWatchTime, '30m');
    assert.equal(stats.shareCard.totalWatchTime, '30m');
    assert.equal(stats.shareCard.heatmapCells.length, 1);
    assert.equal(stats.sessions[0].statBytes, 1024);
    assert.equal(summarizePlayback(stats.sessions, []).bufferingMs, 500);
  });

  it('keeps older retained sessions on the card when only an end date is selected', () => {
    const range = localStatsRange({ ...emptyStatsFilters, to: '2026-12-11' });
    const stats = computeStats([
      sample,
      { ...sample, startTimeUtc: new Date(2023, 11, 11, 12).toISOString() }
    ], range);
    assert.equal(stats.totalWatchTime, '1h 0m');
    assert.equal(stats.shareCard.totalWatchTime, stats.totalWatchTime);
  });

  it('stores only scoped keys, safe labels and timestamps and honors retention and clearing', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    let data = '';
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: () => data,
        setItem: (_key: string, value: string) => { data = value; },
        removeItem: () => { data = ''; }
      }
    });
    try {
      const failure = {
        ...sample, channelName: 'https://provider.invalid/live/private-name/private-pass/1', failureReason: 'secret-token',
        playingDurationMs: 0, endTimeUtc: new Date().toISOString()
      };
      recordShortFailure({ ...failure, failureReason: '' }, 0);
      recordShortFailure({ ...failure, playingDurationMs: 5000 }, 0);
      assert.equal(data, '');
      recordShortFailure(failure, 0);
      recordShortFailure({ ...failure, endTimeUtc: new Date(Date.now() - 3 * 86400000).toISOString() }, 0);
      assert.equal(loadShortFailures().length, 2);
      assert.doesNotMatch(data, /provider|private|secret/);
      pruneShortFailures(1);
      assert.equal(loadShortFailures().length, 1);
      clearShortFailures();
      assert.equal(data, '');
      data = 'invalid';
      assert.deepEqual(loadShortFailures(), []);
    } finally {
      if (original) Object.defineProperty(globalThis, 'localStorage', original);
      else Reflect.deleteProperty(globalThis, 'localStorage');
    }
  });
});
