import assert from 'node:assert/strict';
import test from 'node:test';
import { NUMERIC_ZAP_TIMEOUT_MS, ZAP_DWELL_MS } from '../src/services/numericZap';
import { createZapScheduler, ZAP_PREVIEW_MS, type ZapTimers } from '../src/services/zapScheduler';

/** Manual clock: timers run only when `advance` passes their deadline. */
function fakeTimers() {
  let now = 0;
  let nextId = 1;
  const pending = new Map<number, { at: number; callback: () => void }>();
  const timers: ZapTimers = {
    set: (callback, delayMs) => {
      const id = nextId++;
      pending.set(id, { at: now + delayMs, callback });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clear: id => { pending.delete(id as unknown as number); }
  };
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = [...pending.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      pending.delete(due[0]);
      now = due[1].at;
      due[1].callback();
    }
    now = end;
  };
  return { timers, advance, pendingCount: () => pending.size };
}

function setup(options: { playing?: () => boolean; visible?: Set<string> } = {}) {
  const clock = fakeTimers();
  const tuned: string[] = [];
  const previews: Array<string | null> = [];
  const digits: string[] = [];
  const visible = options.visible ?? new Set(['1', '2', '3']);
  const scheduler = createZapScheduler<string>({
    timers: clock.timers,
    showPreview: channel => previews.push(channel),
    showDigits: value => digits.push(value),
    digitLimit: () => 3,
    findByNumber: number => visible.has(String(number)) ? String(number) : null,
    resolveTarget: channel => (options.playing?.() ?? true) && visible.has(channel) ? channel : null,
    tune: channel => tuned.push(channel)
  });
  return { scheduler, clock, tuned, previews, digits, visible };
}

test('a typed channel number is tuned after the pause', () => {
  const { scheduler, clock, tuned } = setup();
  scheduler.digit('2');
  clock.advance(NUMERIC_ZAP_TIMEOUT_MS - 1);
  assert.deepEqual(tuned, []);
  clock.advance(1);
  assert.deepEqual(tuned, ['2']);
});

test('stopping playback cancels a pending numeric zap, so the player does not reopen', () => {
  const { scheduler, clock, tuned, digits, previews } = setup();
  scheduler.digit('3');
  clock.advance(NUMERIC_ZAP_TIMEOUT_MS / 2);
  scheduler.cancel(); // Stop pressed before the timeout.
  clock.advance(NUMERIC_ZAP_TIMEOUT_MS * 2);
  assert.deepEqual(tuned, []);
  assert.equal(digits.at(-1), '');
  assert.equal(previews.at(-1), null);
  assert.equal(clock.pendingCount(), 0);
});

test('a manual selection cancels the dwell and the preview of a pending step', () => {
  const { scheduler, clock, tuned, previews } = setup();
  scheduler.schedule('2');
  assert.equal(scheduler.pendingTarget(), '2');
  scheduler.cancel();
  assert.equal(scheduler.pendingTarget(), null);
  clock.advance(ZAP_DWELL_MS + ZAP_PREVIEW_MS);
  assert.deepEqual(tuned, []);
  assert.deepEqual(previews, ['2', null]);
});

test('delayed targets are revalidated before tuning', () => {
  let playing = true;
  const { scheduler, clock, tuned, visible } = setup({ playing: () => playing });
  scheduler.schedule('2');
  visible.delete('2'); // Hidden again (relock) before the dwell ended.
  clock.advance(ZAP_DWELL_MS);
  assert.deepEqual(tuned, []);

  scheduler.digit('1');
  playing = false; // Playback ended without a cancel.
  clock.advance(NUMERIC_ZAP_TIMEOUT_MS);
  assert.deepEqual(tuned, []);

  playing = true;
  scheduler.schedule('3');
  clock.advance(ZAP_DWELL_MS);
  assert.deepEqual(tuned, ['3']);
});

test('only the last stepped channel is tuned and the preview clears after its delay', () => {
  const { scheduler, clock, tuned, previews } = setup();
  scheduler.schedule('1');
  clock.advance(ZAP_DWELL_MS - 10);
  scheduler.schedule('2');
  clock.advance(ZAP_DWELL_MS);
  assert.deepEqual(tuned, ['2']);
  clock.advance(ZAP_PREVIEW_MS);
  assert.deepEqual(previews, ['1', '2', null]);
});
