export type SleepTimerChoice = 15 | 30 | 60 | 90 | 'programme-end';

export const SLEEP_TIMER_MINUTES: readonly (15 | 30 | 60 | 90)[] = [15, 30, 60, 90];

/** When the timer elapses, or null when the choice has no deadline (no programme end in the future). */
export function sleepTimerDeadline(choice: SleepTimerChoice, now: number, programmeStopUtc?: string | null): number | null {
  if (choice !== 'programme-end') return now + choice * 60_000;
  const stop = programmeStopUtc ? Date.parse(programmeStopUtc) : Number.NaN;
  return Number.isFinite(stop) && stop > now ? stop : null;
}

/** Whole minutes left, rounded up so the last minute reads 1. */
export function sleepTimerMinutesLeft(deadline: number, now: number): number {
  return Math.max(0, Math.ceil((deadline - now) / 60_000));
}
