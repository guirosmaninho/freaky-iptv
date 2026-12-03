import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseEPG, parseXmlTvDate } from '../src/services/epgParser';

describe('XMLTV parsing', () => {
  it('rejects impossible dates, offsets outside fourteen hours, and trailing content', () => {
    assert.equal(parseXmlTvDate('20260230090000 +0000'), null);
    assert.equal(parseXmlTvDate('20260101120000 +1460'), null);
    assert.equal(parseXmlTvDate('20260101120000 +1401'), null);
    assert.equal(parseXmlTvDate('20260101120000Z trailing'), null);
    assert.equal(parseXmlTvDate('20260101120000 +0000'), '2026-01-01T12:00:00.000Z');
  });

  it('fails an invalid XML document instead of replacing a valid guide with an empty one', () => {
    assert.throws(() => parseEPG('<tv><programme>'), /XML parsing error/i);
  });
});

it('reads UTC listings with minute precision and infers missing stops from the same channel', () => {
  const guide = parseEPG(`<tv>
    <programme channel="a" start="202612021230"><title>Midday</title></programme>
    <programme channel="b" start="202612021200" stop="202612021330"><title>Other channel</title></programme>
    <programme channel="a" start="202612021100"><title>News</title></programme>
    <programme channel="a" start="20261202140000" stop="20261202150000"><title>Afternoon</title></programme>
    <programme channel="a" start="202612021500"><title>Unknown end</title></programme>
  </tv>`);
  assert.deepEqual(guide.programsByChannel.a.map(p => [p.title, p.startUtc, p.stopUtc]), [
    ['News', '2026-12-02T11:00:00.000Z', '2026-12-02T12:30:00.000Z'],
    ['Midday', '2026-12-02T12:30:00.000Z', '2026-12-02T14:00:00.000Z'],
    ['Afternoon', '2026-12-02T14:00:00.000Z', '2026-12-02T15:00:00.000Z']
  ]);
  assert.equal(guide.issues.length, 1);
});
