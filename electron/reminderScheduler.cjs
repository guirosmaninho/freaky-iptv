const MAX_TIMEOUT = 0x7fffffff;
const MINUTE = 60_000;

function reminderDeadline(reminder, now) {
  const start = Date.parse(reminder.programmeStartUtc);
  if (!(start > now) || reminder.notifiedAtUtc || ![0, 5, 10, 15, 30].includes(reminder.leadMinutes)) return null;
  const preferred = start - reminder.leadMinutes * MINUTE;
  return Math.max(now, preferred);
}

// Serialize edits and delivery so a save from a stale renderer cannot lose a
// delivery marker. The marker also survives restarts during the lead window.
function createReminderScheduler(store, dispatch) {
  const timers = new Map();
  let reminders = [];
  let queue = Promise.resolve();
  function enqueue(action) {
    const result = queue.then(action);
    queue = result.catch(() => {});
    return result;
  }

  function check(timer) {
    if (timers.get(timer.id) !== timer) return;
    clearTimeout(timer.handle);
    const remaining = timer.due - Date.now();
    if (remaining > 0) {
      timer.handle = setTimeout(() => check(timer), Math.min(remaining, MAX_TIMEOUT));
      return;
    }
    void enqueue(async () => {
      if (timers.get(timer.id) !== timer) return;
      timers.delete(timer.id);
      const item = reminders.find(entry => entry.id === timer.id);
      // Do not announce a programme missed while the computer was asleep.
      if (!item || item.notifiedAtUtc || Date.now() >= Date.parse(item.programmeStartUtc) + MINUTE) return;
      const delivered = { ...item, notifiedAtUtc: new Date().toISOString() };
      reminders = reminders.map(entry => entry === item ? delivered : entry);
      dispatch(delivered);
      await store.saveReminders(reminders);
    }).catch(() => console.warn('Could not persist a programme reminder notification.'));
  }

  function arm(next) {
    reminders = next;
    const pending = new Set(timers.keys());
    for (const reminder of next) {
      const current = timers.get(reminder.id);
      if (current && !reminder.notifiedAtUtc && current.start === reminder.programmeStartUtc && current.lead === reminder.leadMinutes) {
        pending.delete(reminder.id);
        continue;
      }
      const due = reminderDeadline(reminder, Date.now());
      if (due === null) continue;
      const timer = { id: reminder.id, start: reminder.programmeStartUtc, lead: reminder.leadMinutes, due };
      if (current) clearTimeout(current.handle);
      pending.delete(timer.id);
      timers.set(timer.id, timer);
      check(timer);
    }
    for (const id of pending) {
      clearTimeout(timers.get(id).handle);
      timers.delete(id);
    }
  }

  const upcoming = items => items.filter(item => Date.parse(item.programmeStartUtc) > Date.now());
  return {
    load: () => enqueue(async () => {
      const stored = await store.loadReminders();
      const next = upcoming(stored);
      arm(next);
      if (next.length !== stored.length) await store.saveReminders(next);
      return next;
    }),
    save: items => enqueue(async () => {
      const delivered = new Map(reminders.filter(item => item.notifiedAtUtc).map(item => [item.id, item]));
      const next = upcoming(items).map(item => {
        const previous = delivered.get(item.id);
        return previous?.programmeStartUtc === item.programmeStartUtc ? previous : item;
      });
      await store.saveReminders(next);
      arm(next);
      return true;
    }),
    resume: () => { for (const timer of timers.values()) check(timer); }
  };
}

module.exports = { createReminderScheduler, reminderDeadline };
