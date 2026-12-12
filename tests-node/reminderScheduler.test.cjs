const assert = require('node:assert/strict');
const test = require('node:test');
const { createReminderScheduler, reminderDeadline } = require('../electron/reminderScheduler.cjs');

const minute = 60_000;
const now = Date.parse('2026-03-29T00:55:00Z');
const reminder = (minutes, leadMinutes, id = 'channel') => ({
  id, channelId: id, programmeStartUtc: new Date(now + minutes * minute).toISOString(),
  programmeTitle: 'Programme', leadMinutes
});

function fixture(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  let rows = [];
  const notifications = [];
  const store = {
    loadReminders: async () => structuredClone(rows),
    saveReminders: async items => { rows = structuredClone(items); }
  };
  const make = () => createReminderScheduler(store, item => notifications.push(item));
  return { notifications, make, scheduler: make() };
}

test('reminders falling within the lead window fire immediately, once across edits and a restart', async t => {
  const { scheduler, notifications, make } = fixture(t);
  const fiveMinutesAway = reminder(5, 10);
  await scheduler.save([fiveMinutesAway]);
  const [delivered] = await scheduler.load();
  assert.equal(notifications.length, 1);
  assert.equal(Date.parse(delivered.notifiedAtUtc), now);
  await scheduler.save([fiveMinutesAway]);
  const restarted = make();
  await restarted.load();
  t.mock.timers.tick(5 * minute);
  assert.deepEqual(await restarted.load(), []);
  assert.equal(notifications.length, 1);
});

test('zero lead fires at programme start and a cancelled reminder stays cancelled', async t => {
  const { scheduler, notifications } = fixture(t);
  const first = reminder(5, 0, 'playlist1:news');
  const second = reminder(15, 10, 'playlist2:news');
  await scheduler.save([first, second]);
  await scheduler.save([first]);
  t.mock.timers.tick(5 * minute - 1);
  assert.equal(notifications.length, 0);
  t.mock.timers.tick(1);
  await scheduler.load();
  assert.deepEqual(notifications.map(item => item.channelId), ['playlist1:news']);
});

test('long waits rearm, and waking up delivers only reminders for programmes still ahead', async t => {
  const { scheduler, notifications } = fixture(t);
  const far = 50 * 24 * 60;
  await scheduler.save([reminder(far, 5), reminder(10, 5, 'expired')]);
  t.mock.timers.setTime(now + (far - 2) * minute);
  scheduler.resume();
  await scheduler.load();
  assert.deepEqual(notifications.map(item => item.id), ['channel']);
});

test('rejects invalid and past programmes, and uses the selected lead across the DST boundary', () => {
  for (const item of [reminder(0, 0), reminder(-1, 0), reminder(15, 7), { ...reminder(5, 5), programmeStartUtc: 'invalid' }]) {
    assert.equal(reminderDeadline(item, now), null);
  }
  assert.equal(reminderDeadline(reminder(15, 5), now), now + 10 * minute);
});
