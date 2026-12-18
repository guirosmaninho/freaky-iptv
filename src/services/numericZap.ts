import type { Channel } from '../types';

/** Keyboard zapping waits this long after the last key before tuning. */
export const ZAP_DWELL_MS = 220;
/** Held keys repeat quickly; step at most this often while a key is held. */
export const ZAP_REPEAT_STEP_MS = 120;
/** A typed channel number is tuned after this pause. */
export const NUMERIC_ZAP_TIMEOUT_MS = 1200;
/** Default digit limit: `tvg-chno` values have at most six digits. */
export const NUMERIC_ZAP_MAX_DIGITS = 6;

/** The digit of a plain digit key (top row or numpad), else null. */
export function zapDigit(event: { key: string; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }): string | null {
  if (event.altKey || event.ctrlKey || event.metaKey) return null;
  return /^[0-9]$/.test(event.key) ? event.key : null;
}

/**
 * Append a digit without leading zeros. Numbers longer than `maxDigits` (the
 * digits of the largest channel number) are rejected, never shifted: the
 * entry keeps one extra digit, which matches no channel, and further digits
 * are ignored. So 10001 never becomes 0001.
 */
export function appendZapDigit(buffer: string, digit: string, maxDigits = NUMERIC_ZAP_MAX_DIGITS): string {
  const next = (buffer + digit).replace(/^0+/, '');
  const limit = Math.max(1, Math.floor(maxDigits));
  if (next.length <= limit) return next;
  return buffer.length > limit ? buffer : next;
}

const declaredNumber = (channel: Channel): number | null => {
  const value = channel.attributes?.['tvg-chno']?.trim();
  if (!value || !/^\d{1,6}$/.test(value)) return null;
  const number = Number(value);
  return number > 0 ? number : null;
};

/** The channel number: its `tvg-chno` attribute, else its 1-based position in the list. */
export const channelNumber = (channel: Channel, index: number) => declaredNumber(channel) ?? index + 1;

const numberIndexes = new WeakMap<readonly Channel[], Map<number, Channel>>();
const maxNumbers = new WeakMap<readonly Channel[], number>();

/** Largest channel number in a list (declared or positional). Cached per immutable list. */
export function maxChannelNumber(channels: readonly Channel[]): number {
  let max = maxNumbers.get(channels);
  if (max === undefined) {
    max = 0;
    for (let position = 0; position < channels.length; position++) {
      const value = channelNumber(channels[position], position);
      if (value > max) max = value;
    }
    maxNumbers.set(channels, max);
  }
  return max;
}

/** How many digits a typed channel number may have for this list. */
export const zapDigitLimit = (channels: readonly Channel[]) => Math.max(1, String(maxChannelNumber(channels)).length);

/** Channel for a typed number. Channel lists are immutable, so the index is cached per list. */
export function findChannelByNumber(channels: readonly Channel[], number: number): Channel | null {
  if (!Number.isInteger(number) || number <= 0) return null;
  let index = numberIndexes.get(channels);
  if (!index) {
    index = new Map();
    channels.forEach((channel, position) => {
      const value = channelNumber(channel, position);
      if (!index!.has(value)) index!.set(value, channel);
    });
    numberIndexes.set(channels, index);
  }
  return index.get(number) ?? null;
}

/**
 * Whether a held (repeating) zap key may move one more step. Fresh key presses
 * always step; repeats are limited so a held key does not race through the list.
 */
export function acceptZapStep(repeat: boolean, lastStepAtMs: number | null, nowMs: number): boolean {
  if (!repeat || lastStepAtMs === null) return true;
  return nowMs - lastStepAtMs >= ZAP_REPEAT_STEP_MS;
}
