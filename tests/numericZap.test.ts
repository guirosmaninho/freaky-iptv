import assert from 'node:assert/strict';
import test from 'node:test';
import {
  acceptZapStep, appendZapDigit, channelNumber, findChannelByNumber, maxChannelNumber, NUMERIC_ZAP_MAX_DIGITS, ZAP_DWELL_MS, ZAP_REPEAT_STEP_MS,
  zapDigit, zapDigitLimit
} from '../src/services/numericZap';
import type { Channel } from '../src/types';

const channel = (id: string, chno?: string): Channel => ({
  id, tvgId: '', name: id, logoUrl: '', groupTitle: '', streamUrl: '', duration: -1,
  attributes: chno === undefined ? {} : { 'tvg-chno': chno }
});

test('reads plain digit keys only', () => {
  assert.equal(zapDigit({ key: '7' }), '7');
  assert.equal(zapDigit({ key: '0' }), '0');
  assert.equal(zapDigit({ key: '7', ctrlKey: true }), null);
  assert.equal(zapDigit({ key: '7', metaKey: true }), null);
  assert.equal(zapDigit({ key: 'a' }), null);
  assert.equal(zapDigit({ key: 'F1' }), null);
});

test('builds channel numbers without leading zeros and with a digit limit', () => {
  assert.equal(appendZapDigit('', '0'), '');
  assert.equal(appendZapDigit('', '1'), '1');
  assert.equal(appendZapDigit('1', '0'), '10');
  let buffer = '';
  for (const digit of '12345678') buffer = appendZapDigit(buffer, digit);
  // Overflow is rejected instead of shifting into a different number.
  assert.equal(buffer, '1234567');
  assert.equal(buffer.length, NUMERIC_ZAP_MAX_DIGITS + 1);
  assert.equal(appendZapDigit('12', '3', 3), '123');
  assert.equal(appendZapDigit('123', '4', 3), '1234');
  assert.equal(appendZapDigit('1234', '5', 3), '1234');
});

test('five-digit channel numbers select their own channel in a 100,000-channel list', () => {
  const list = Array.from({ length: 100_000 }, (_, index) => channel(`c${index + 1}`));
  assert.equal(maxChannelNumber(list), 100_000);
  assert.equal(zapDigitLimit(list), 6);
  let buffer = '';
  for (const digit of '10001') buffer = appendZapDigit(buffer, digit, zapDigitLimit(list));
  assert.equal(buffer, '10001');
  assert.equal(findChannelByNumber(list, Number(buffer))?.id, 'c10001');
  // Digits past the largest number match no channel instead of shifting the number.
  for (const digit of '00000') buffer = appendZapDigit(buffer, digit, zapDigitLimit(list));
  assert.equal(buffer, '1000100');
  assert.equal(findChannelByNumber(list, Number(buffer)), null);
});

test('the digit limit follows the largest declared or positional channel number', () => {
  assert.equal(zapDigitLimit([]), 1);
  assert.equal(zapDigitLimit([channel('a'), channel('b')]), 1);
  assert.equal(zapDigitLimit([channel('a', '101'), channel('b')]), 3);
  assert.equal(zapDigitLimit([channel('a', '999999')]), 6);
  const small = [channel('a'), channel('b'), channel('c')];
  let buffer = '';
  for (const digit of '123') buffer = appendZapDigit(buffer, digit, zapDigitLimit(small));
  assert.equal(buffer, '12');
  assert.equal(findChannelByNumber(small, Number(buffer)), null);
});

test('uses tvg-chno when present, else the 1-based position', () => {
  assert.equal(channelNumber(channel('a', '101'), 0), 101);
  assert.equal(channelNumber(channel('a', ' 7 '), 4), 7);
  assert.equal(channelNumber(channel('a', 'x1'), 4), 5);
  assert.equal(channelNumber(channel('a', '0'), 4), 5);
  assert.equal(channelNumber(channel('a'), 2), 3);
});

test('finds the first channel with a number', () => {
  const list = [channel('a'), channel('b', '101'), channel('c'), channel('d', '1')];
  assert.equal(findChannelByNumber(list, 1)?.id, 'a');
  assert.equal(findChannelByNumber(list, 101)?.id, 'b');
  assert.equal(findChannelByNumber(list, 3)?.id, 'c');
  assert.equal(findChannelByNumber(list, 2), null);
  assert.equal(findChannelByNumber(list, 0), null);
  assert.equal(findChannelByNumber([], 1), null);
});

test('limits held-key repeats but always accepts fresh presses', () => {
  assert.ok(ZAP_DWELL_MS >= 200 && ZAP_DWELL_MS <= 250);
  assert.equal(acceptZapStep(false, 1000, 1001), true);
  assert.equal(acceptZapStep(true, null, 1000), true);
  assert.equal(acceptZapStep(true, 1000, 1000 + ZAP_REPEAT_STEP_MS - 1), false);
  assert.equal(acceptZapStep(true, 1000, 1000 + ZAP_REPEAT_STEP_MS), true);
});
