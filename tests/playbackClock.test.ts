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
