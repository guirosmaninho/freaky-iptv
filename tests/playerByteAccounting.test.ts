import assert from 'node:assert/strict';
import test from 'node:test';
import { countedSessionBytes } from '../src/hooks/usePlayerPlaybackStats';

test('counts a reused relay only from the bytes it had when this session attached', () => {
  // A recording kept the relay open with 50 MB already transferred.
  const counter = { offset: 0, baseline: 50_000_000 };
  assert.equal(countedSessionBytes(counter, 50_000_000), 0);
  assert.equal(countedSessionBytes(counter, 52_000_000), 2_000_000);
});

test('continues the session total across engine attempts without counting earlier bytes twice', () => {
  // First attempt read 3 MB; the reconnect opens a fresh relay that counts from zero.
  const retry = { offset: 3_000_000, baseline: 0 };
  assert.equal(countedSessionBytes(retry, 1_000_000), 4_000_000);
  // A counter below its baseline (a host restart of the relay) never subtracts.
  assert.equal(countedSessionBytes({ offset: 3_000_000, baseline: 10 }, 5), 3_000_000);
});
