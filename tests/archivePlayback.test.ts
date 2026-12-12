import assert from 'node:assert/strict';
import { test } from 'node:test';
import { archiveWindow, formatArchiveTime } from '../src/services/archivePlayback';

test('archive seeks request the covering minute and preserve the exact programme offset across DST', () => {
  const programme = { startUtc: '2026-10-25T02:52:30+02:00', stopUtc: '2026-10-25T03:02:45+01:00' };
  const initial = archiveWindow(programme);
  assert.equal(initial.duration, 4215);
  assert.equal(initial.durationMinutes, 71);
  assert.equal(initial.localPosition, 30);
  const seek = archiveWindow(programme, 1234);
  assert.equal(seek.startUtc, '2026-10-25T01:13:00.000Z');
  assert.equal(seek.durationMinutes, 50);
  assert.equal(seek.localPosition, 4);
  assert.equal(seek.offset + seek.localPosition, 1234);
  assert.equal(formatArchiveTime(seek.duration), '1:10:15');
});

test('archive seeks stay inside the programme and reject invalid intervals', () => {
  const programme = { startUtc: '2026-12-10T12:00Z', stopUtc: '2026-12-10T12:30Z' };
  assert.equal(archiveWindow(programme, -5).target, 0);
  assert.equal(archiveWindow(programme, 1900).durationMinutes, 1);
  assert.equal(formatArchiveTime(6.7), '00:06');
  assert.throws(() => archiveWindow({ ...programme, stopUtc: programme.startUtc }), RangeError);
});
