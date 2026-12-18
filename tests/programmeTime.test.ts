import assert from 'node:assert/strict';
import test from 'node:test';
import { formatProgrammeTime, parseXmlTvDate } from '../src/services/programmeTime';

test('parses XMLTV timestamps with and without offsets', () => {
  assert.equal(parseXmlTvDate('20261202120000'), '2026-12-02T12:00:00.000Z');
  assert.equal(parseXmlTvDate('202612021200'), '2026-12-02T12:00:00.000Z');
  assert.equal(parseXmlTvDate('20261202120000 Z'), '2026-12-02T12:00:00.000Z');
  assert.equal(parseXmlTvDate('20261202120000 +0100'), '2026-12-02T11:00:00.000Z');
  assert.equal(parseXmlTvDate('20261202120000 -05:30'), '2026-12-02T17:30:00.000Z');
  assert.equal(parseXmlTvDate(' 20261202120000 +1400 '), '2026-12-01T22:00:00.000Z');
});

test('rejects malformed dates, impossible calendar values and offsets', () => {
  for (const value of ['', '2026120212', '20261302120000', '20260230120000', '20261202246000', '20261202120000 +1430',
    '20261202120000 +0160', '20261202120000 CET']) {
    assert.equal(parseXmlTvDate(value), null, value);
  }
});

test('formats programme times per locale and ignores invalid input', () => {
  const iso = '2026-12-02T15:05:00.000Z';
  const expected = new Intl.DateTimeFormat('pt-PT', { hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
  assert.equal(formatProgrammeTime(iso, 'pt-PT'), expected);
  assert.equal(formatProgrammeTime('not a date', 'en-US'), '');
});
