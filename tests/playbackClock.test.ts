import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createPlaybackClock } from '../src/services/playbackClock';

it('omits pauses from watch time while the same stream remains open', () => {
  const clock = createPlaybackClock();
  clock.pause(1_000);
  assert.equal(clock.elapsedAt(2_000), 0);

  clock.start(2_000);
  clock.start(3_000);
  clock.pause(6_000);
  clock.pause(7_000);
  assert.equal(clock.elapsedAt(8_000), 4_000);

  clock.start(10_000);
  assert.equal(clock.elapsedAt(12_000), 6_000);
});

it('stops counting during system sleep and resumes only if playback was running', () => {
  const clock = createPlaybackClock();
  clock.start(0);
  clock.suspend(10_000);
  assert.equal(clock.isSuspended(), true);
  assert.equal(clock.elapsedAt(3_600_000), 10_000);
  clock.start(20_000);
  clock.resume(3_600_000);
  assert.equal(clock.elapsedAt(3_605_000), 15_000);

  const paused = createPlaybackClock();
  paused.start(0);
  paused.pause(1_000);
  paused.suspend(2_000);
  paused.resume(9_000);
  assert.equal(paused.elapsedAt(10_000), 1_000);
});

it('discards heartbeat gaps longer than the limit', () => {
  const clock = createPlaybackClock({ maxHeartbeatGapMs: 30_000 });
  clock.start(0);
  clock.heartbeat(5_000);
  clock.heartbeat(10_000);
  // The renderer froze or the laptop slept without a power event.
  assert.equal(clock.elapsedAt(600_000), 10_000);
  clock.heartbeat(600_000);
  clock.heartbeat(605_000);
  assert.equal(clock.elapsedAt(610_000), 20_000);
  clock.pause(610_000);
  assert.equal(clock.elapsedAt(900_000), 20_000);

  const plain = createPlaybackClock();
  plain.start(0);
  assert.equal(plain.elapsedAt(600_000), 600_000, 'event-only clocks keep counting without heartbeats');
});
