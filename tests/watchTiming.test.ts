import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPlaybackClock } from '../src/services/playbackClock';
import { updateWatchTiming } from '../src/services/watchTiming';
import { playbackOptions } from '../src/services/playbackOptions';
import { createNormalizer } from '../src/hooks/useVolumeNormalization';
import type { WatchSession } from '../src/types';

test('watching, stalls, failures and explicit pauses are disjoint during recovery', () => {
  const clock = createPlaybackClock();
  const waiting = { current: null };
  const session: WatchSession = { channelId: 'fixture', channelName: 'Fixture', channelGroup: '',
    bytesConsumed: 0, startTimeUtc: '', endTimeUtc: '' };
  const at = (seconds: number) => new Date(seconds * 1000).toISOString();
  const play = (seconds: number) => updateWatchTiming(session, clock, waiting,
    { type: 'playing', atUtc: at(seconds), streamMode: 'hardware', startupLatencyMs: seconds * 1000 });
  play(1);
  updateWatchTiming(session, clock, waiting, { type: 'stalled', atUtc: at(4) });
  updateWatchTiming(session, clock, waiting, { type: 'buffering-start', atUtc: at(5) });
  updateWatchTiming(session, clock, waiting, { type: 'failure', atUtc: at(7), reason: 'network token=fixture' });
  assert.equal(session.failureReason, 'network');
  play(10);
  updateWatchTiming(session, clock, waiting, { type: 'paused', atUtc: at(12) });
  assert.equal(clock.elapsedAt(15000), 5000);
  assert.equal(session.bufferingDurationMs, 3000);
  assert.equal(session.stallCount, 1);
  assert.equal(session.failureReason, undefined);
  assert.equal(session.startupLatencyMs, 1000);
  assert.equal(session.bytesSource, 'proxy');
});

test('older profiles retain original audio and opt into bounded recovery', () => {
  assert.deepEqual(playbackOptions(), { normalizeVolume: false, autoQuality: true, smartEngine: true, autoReconnect: true });
  const explicit = { normalizeVolume: true, autoQuality: false, smartEngine: false, autoReconnect: false };
  assert.deepEqual(playbackOptions(explicit), explicit);
});

test('normalization bypass restores the original audio route without changing mute or volume', () => {
  const video = { volume: 0.6, muted: true } as HTMLVideoElement;
  const destination = {};
  const compressor = { threshold: {}, knee: {}, ratio: { value: 1 }, attack: {}, release: {}, connect() {}, disconnect() {} };
  let output: unknown;
  const source = { connect(node: unknown) { output = node; }, disconnect() { output = null; } };
  const context = { destination, createMediaElementSource: () => source, createDynamicsCompressor: () => compressor,
    close: async () => {} } as unknown as AudioContext;
  const graph = createNormalizer(video, context);
  graph.setEnabled(true);
  assert.equal(output, compressor);
  assert.ok(compressor.ratio.value > 1);
  graph.setEnabled(false);
  assert.equal(output, destination);
  assert.equal(video.volume, 0.6);
  assert.equal(video.muted, true);
  graph.close();
  assert.equal(output, null);
});
