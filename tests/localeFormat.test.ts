import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatBitrate, formatBytes, formatCount, formatDateTime, formatDuration, formatHourOfDay, formatPercent, formatSeconds
} from '../src/services/localeFormat';

const nbsp = (value: string) => value.replace(/[\u00a0\u202f]/g, ' ');

test('formats byte sizes and bit rates in the given locale', () => {
  assert.equal(formatBytes(0, 'en-US'), '0 MB');
  assert.equal(formatBytes(512 * 1024 * 1024, 'en-US'), '512.0 MB');
  assert.equal(formatBytes(1024 ** 3, 'en-US'), '1.00 GB');
  assert.equal(nbsp(formatBytes(1.5 * 1024 ** 2, 'pt-PT')), '1,5 MB');
  assert.equal(formatBytes(300 * 1024, 'en-US'), '300 kB');
  assert.equal(formatBytes(Number.NaN, 'en-US'), '0 MB');
  assert.equal(formatBitrate(2500, 'en-US'), '2.5 Mb/s');
  assert.equal(formatBitrate(800, 'en-US'), '800 kb/s');
  assert.equal(nbsp(formatBitrate(2500, 'pt-PT')), '2,5 Mb/s');
});

test('formats durations, seconds, counts and percentages', () => {
  assert.equal(formatDuration(65 * 60_000, 'en-US'), '1h 5m');
  assert.equal(formatDuration(15 * 60_000, 'en-US'), '15m');
  assert.equal(formatDuration(40_000, 'en-US'), '40s');
  assert.equal(nbsp(formatDuration(65 * 60_000, 'pt-PT')), '1 h 5 min');
  assert.equal(formatSeconds(1.5, 'en-US'), '1.5s');
  assert.equal(nbsp(formatSeconds(1.5, 'pt-PT')), '1,5 s');
  assert.equal(formatCount(12345, 'en-US'), '12,345');
  assert.equal(formatPercent(40, 'en-US'), '40%');
  assert.equal(formatPercent(40, 'pt-PT'), new Intl.NumberFormat('pt-PT', { style: 'percent' }).format(0.4));
});

test('formats hours of the day with the locale clock', () => {
  assert.equal(nbsp(formatHourOfDay(18, 'en-US')), '6 PM');
  assert.equal(formatHourOfDay(18, 'pt-PT'), '18:00');
  assert.equal(formatHourOfDay(0, 'pt-PT'), '00:00');
});

test('formats dates and rejects missing or invalid values', () => {
  assert.equal(formatDateTime(undefined, 'en-US'), null);
  assert.equal(formatDateTime('not a date', 'en-US'), null);
  const value = '2026-03-04T05:06:00Z';
  assert.equal(formatDateTime(value, 'pt-PT'), new Date(value).toLocaleString('pt-PT', { dateStyle: 'medium', timeStyle: 'short' }));
});
