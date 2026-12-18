import { appendZapDigit, NUMERIC_ZAP_TIMEOUT_MS, ZAP_DWELL_MS } from './numericZap';

/** How long the zap preview stays after the last zapping key. */
export const ZAP_PREVIEW_MS = 2000;

type TimerId = ReturnType<typeof setTimeout>;

export interface ZapTimers {
  set: (callback: () => void, delayMs: number) => TimerId;
  clear: (id: TimerId) => void;
}

export interface ZapSchedulerOptions<C> {
  timers?: ZapTimers;
  showPreview: (channel: C | null) => void;
  showDigits: (digits: string) => void;
  /** Digits allowed for a typed number (see zapDigitLimit). */
  digitLimit: () => number;
  findByNumber: (number: number) => C | null;
  /**
   * Revalidates a delayed target right before it is tuned: returns the
   * channel to tune, or null when playback stopped or the channel is no
   * longer in the visible list.
   */
  resolveTarget: (channel: C) => C | null;
  tune: (channel: C) => void;
}

/**
 * Keyboard zapping timers: the dwell before tuning a stepped channel, the
 * typed channel number and the preview. `cancel` drops every pending zap; call
 * it on stop, manual selection, source change and relock.
 */
export function createZapScheduler<C>(options: ZapSchedulerOptions<C>) {
  const timers: ZapTimers = options.timers ?? {
    set: (callback, delayMs) => setTimeout(callback, delayMs),
    clear: id => clearTimeout(id)
  };
  let dwellTimer: TimerId | null = null;
  let digitsTimer: TimerId | null = null;
  let previewTimer: TimerId | null = null;
  let target: C | null = null;
  let digits = '';

  const clear = (id: TimerId | null) => { if (id !== null) timers.clear(id); };

  const preview = (channel: C) => {
    options.showPreview(channel);
    clear(previewTimer);
    previewTimer = timers.set(() => {
      previewTimer = null;
      options.showPreview(null);
    }, ZAP_PREVIEW_MS);
  };

  return {
    /** The channel that a pending dwell will tune, if any. */
    pendingTarget: () => target,

    /** The preview follows every key at once; only the channel still shown after the dwell is tuned. */
    schedule(channel: C) {
      target = channel;
      preview(channel);
      clear(dwellTimer);
      dwellTimer = timers.set(() => {
        dwellTimer = null;
        const pending = target;
        target = null;
        const resolved = pending === null ? null : options.resolveTarget(pending);
        if (resolved !== null) options.tune(resolved);
      }, ZAP_DWELL_MS);
    },

    digit(digit: string) {
      digits = appendZapDigit(digits, digit, options.digitLimit());
      options.showDigits(digits);
      clear(digitsTimer);
      digitsTimer = null;
      if (!digits) return;
      digitsTimer = timers.set(() => {
        digitsTimer = null;
        const number = Number(digits);
        digits = '';
        options.showDigits('');
        const found = options.findByNumber(number);
        const resolved = found === null ? null : options.resolveTarget(found);
        if (resolved === null) return;
        preview(resolved);
        options.tune(resolved);
      }, NUMERIC_ZAP_TIMEOUT_MS);
    },

    /** Drop the pending dwell, typed number and preview. */
    cancel() {
      clear(dwellTimer);
      clear(digitsTimer);
      clear(previewTimer);
      dwellTimer = digitsTimer = previewTimer = null;
      target = null;
      if (digits) {
        digits = '';
        options.showDigits('');
      }
      options.showPreview(null);
    },

    dispose() {
      clear(dwellTimer);
      clear(digitsTimer);
      clear(previewTimer);
      dwellTimer = digitsTimer = previewTimer = null;
    }
  };
}

export type ZapScheduler<C> = ReturnType<typeof createZapScheduler<C>>;
