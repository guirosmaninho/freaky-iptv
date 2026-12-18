import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createPlaybackClock } from '../src/services/playbackClock';
import { finalizeActiveSession, type WatchSessionBridge, type WatchSessionRefs } from '../src/hooks/useWatchSession';
import type { WatchSession } from '../src/types';

const session = (id: string, startedMsAgo = 10_000): WatchSession => ({
  sessionId: id, channelId: id, channelName: id, channelGroup: '',
  startTimeUtc: new Date(Date.now() - startedMsAgo).toISOString(),
  playbackStartedAtUtc: new Date(Date.now() - startedMsAgo).toISOString(),
  endTimeUtc: '', bytesConsumed: 1024
});

const runningClock = (value: WatchSession) => {
  const clock = createPlaybackClock();
  clock.start(Date.parse(value.startTimeUtc));
  return clock;
};

const createRefs = (active: WatchSession | null): WatchSessionRefs => ({
  activeSessionRef: { current: active },
  activeSessionTelemetryRef: { current: {} },
  activePlaybackClock: { current: active ? runningClock(active) : createPlaybackClock() },
  lastBufferingStartedAtMsRef: { current: null },
  watchHistoryRef: { current: [] },
  sessionFinalizeQueueRef: { current: Promise.resolve() }
});

const bridgeFor = (saved: WatchSession[], pruned: string[], blocked?: Promise<void>): WatchSessionBridge => ({
  appendHistory: async (value: WatchSession) => {
    saved.push(value);
    if (saved.length === 1 && blocked) await blocked;
    return true;
  },
  pruneHistory: async (cutoff: string) => {
    pruned.push(cutoff);
    return true;
  },
  setTelemetryPlaybackState: async () => true,
  recordTelemetryPlaybackSession: async () => true
});

it('captures the outgoing session before a channel switch replaces the active session', async () => {
  const outgoing = session('outgoing');
  const incoming = session('incoming');
  const refs = createRefs(outgoing);
  const saved: WatchSession[] = [];
  let releaseSave!: () => void;
  const blockedSave = new Promise<void>(resolve => { releaseSave = resolve; });
  const histories: WatchSession[][] = [];
  const finish = () => finalizeActiveSession(refs, {
    historyRetentionDays: 365, onHistoryChange: history => histories.push(history), bridge: bridgeFor(saved, [], blockedSave)
  });

  const firstSave = finish();
  let flushFinished = false;
  const flush = finish().then(() => { flushFinished = true; });
  refs.activeSessionRef.current = incoming;
  refs.activePlaybackClock.current = runningClock(incoming);
  await Promise.resolve();
  assert.equal(flushFinished, false, 'closing without an active session still waits for queued writes');
  assert.deepEqual(saved.map(value => value.sessionId), ['outgoing']);
  releaseSave();
  await Promise.all([firstSave, flush]);
  assert.equal(refs.activeSessionRef.current, incoming, 'finalizing the old session must not clear the new session');
  assert.deepEqual(saved.map(value => value.sessionId), ['outgoing']);
  assert.ok(saved[0].playingDurationMs! >= 10000);
  await finish();
  await finish();
  assert.deepEqual(saved.map(value => value.sessionId), ['outgoing', 'incoming'], 'each session is saved once in order');
  assert.deepEqual(histories.at(-1)!.map(value => value.sessionId), ['outgoing', 'incoming']);
});

it('appends only and deletes old rows by start time instead of rewriting history', async () => {
  const old = session('old', 40 * 86_400_000);
  const refs = createRefs(session('current'));
  refs.watchHistoryRef.current = [old];
  const saved: WatchSession[] = [];
  const pruned: string[] = [];
  await finalizeActiveSession(refs, { historyRetentionDays: 30, onHistoryChange: () => {}, bridge: bridgeFor(saved, pruned) });
  assert.deepEqual(saved.map(value => value.sessionId), ['current']);
  assert.equal(pruned.length, 1);
  assert.ok(Date.parse(pruned[0]) > Date.parse(old.startTimeUtc));
  assert.deepEqual(refs.watchHistoryRef.current.map(value => value.sessionId), ['current']);
});

it('leaves short sessions out of history but closes an open stall', async () => {
  const short = session('short', 1000);
  const refs = createRefs(short);
  refs.lastBufferingStartedAtMsRef.current = Date.now() - 500;
  const saved: WatchSession[] = [];
  await finalizeActiveSession(refs, { historyRetentionDays: 365, onHistoryChange: () => {}, bridge: bridgeFor(saved, []) });
  assert.deepEqual(saved, []);
  assert.equal(refs.activeSessionRef.current, null);
  assert.equal(refs.lastBufferingStartedAtMsRef.current, null);
  assert.ok((short.stallDurationMs ?? 0) >= 500);
});
