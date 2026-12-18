import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPlaybackClock } from '../src/services/playbackClock';
import { resumeWatchTiming, suspendWatchTiming, updateWatchTiming, type WaitingRef } from '../src/services/watchTiming';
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

test('a short resumption counts as viewing but not as a second outage', () => {
  const clock = createPlaybackClock();
  const waiting = { current: null };
  const session: WatchSession = { channelId: 'fixture', channelName: 'Fixture', channelGroup: '',
    bytesConsumed: 0, startTimeUtc: '', endTimeUtc: '' };
  const at = (ms: number) => new Date(ms).toISOString();
  const play = (ms: number) => updateWatchTiming(session, clock, waiting,
    { type: 'playing', atUtc: at(ms), streamMode: 'direct', startupLatencyMs: 0 });
  play(0);
  updateWatchTiming(session, clock, waiting, { type: 'stalled', atUtc: at(1000) });
  play(3000);
  updateWatchTiming(session, clock, waiting, { type: 'stalled', atUtc: at(3160), continuation: true });
  play(5160);
  assert.equal(session.stallCount, 1);
  assert.equal(session.bufferingDurationMs, 4000);
  assert.equal(clock.elapsedAt(5160), 1160);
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

test('sleep is neither watch time nor buffering, and waking does not add a stall', () => {
  const clock = createPlaybackClock();
  const waiting: WaitingRef = { current: null };
  const session: WatchSession = { channelId: 'fixture', channelName: 'Fixture', channelGroup: '',
    bytesConsumed: 0, startTimeUtc: '', endTimeUtc: '' };
  const at = (ms: number) => new Date(ms).toISOString();
  updateWatchTiming(session, clock, waiting, { type: 'playing', atUtc: at(0), streamMode: 'direct', startupLatencyMs: 0 });
  suspendWatchTiming(session, clock, waiting, 60_000);
  updateWatchTiming(session, clock, waiting, { type: 'stalled', atUtc: at(61_000) });
  resumeWatchTiming(clock, waiting, 3_600_000);
  assert.equal(clock.elapsedAt(3_600_000), 60_000);
  assert.equal(session.stallCount || 0, 0);

  updateWatchTiming(session, clock, waiting, { type: 'playing', atUtc: at(3_601_000), streamMode: 'direct', startupLatencyMs: 0 });
  updateWatchTiming(session, clock, waiting, { type: 'buffering-start', atUtc: at(3_611_000) });
  suspendWatchTiming(session, clock, waiting, 3_612_000);
  resumeWatchTiming(clock, waiting, 7_200_000);
  updateWatchTiming(session, clock, waiting, { type: 'playing', atUtc: at(7_203_000), streamMode: 'direct', startupLatencyMs: 0 });
  assert.equal(session.stallCount, 1);
  assert.equal(session.bufferingDurationMs, 4_000);
  assert.equal(clock.elapsedAt(7_204_000), 71_000);
});

test('playback that resumes during a suspended stall counts as watching only after waking', () => {
  const clock = createPlaybackClock();
  const waiting: WaitingRef = { current: null };
  const session: WatchSession = { channelId: 'fixture', channelName: 'Fixture', channelGroup: '',
    bytesConsumed: 0, startTimeUtc: '', endTimeUtc: '' };
  const at = (ms: number) => new Date(ms).toISOString();
  updateWatchTiming(session, clock, waiting, { type: 'playing', atUtc: at(0), streamMode: 'direct', startupLatencyMs: 0 });
  // 10 s watching, then a stall that is still open when the computer sleeps 1 s later.
  updateWatchTiming(session, clock, waiting, { type: 'buffering-start', atUtc: at(10_000) });
  suspendWatchTiming(session, clock, waiting, 11_000);
  // The stream recovers while asleep; the app wakes an hour later and runs 10 s more.
  updateWatchTiming(session, clock, waiting, { type: 'playing', atUtc: at(20_000), streamMode: 'direct', startupLatencyMs: 0 });
  resumeWatchTiming(clock, waiting, 3_600_000);
  const end = 3_610_000;
  updateWatchTiming(session, clock, waiting, { type: 'paused', atUtc: at(end) });
  const watched = clock.elapsedAt(end);
  const buffering = session.bufferingDurationMs || 0;
  assert.equal(watched, 20_000);
  assert.equal(buffering, 1_000);
  // 21 s awake: watching and buffering never overlap.
  assert.equal(watched + buffering, 21_000);
  assert.equal(session.stallCount, 1);
});

