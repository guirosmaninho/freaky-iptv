import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  displayProgrammeTitle, guideRetentionWindow, parseEPG, parseXmlTvDate, UNTITLED_PROGRAMME_TITLE
} from '../src/services/epgParser';
import { countParserIssues, MAX_PARSER_ISSUES } from '../src/services/parserIssues';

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

it('keeps only parsed UTC times and marks untitled programmes for translation', () => {
  const guide = parseEPG('<tv><programme channel="a" start="20261202120000 +0100" stop="20261202130000 +0100"><title> </title></programme></tv>');
  const [programme] = guide.programsByChannel.a;
  assert.equal('rawStart' in programme, false);
  assert.equal('rawStop' in programme, false);
  assert.equal(programme.startUtc, '2026-12-02T11:00:00.000Z');
  assert.equal(programme.title, UNTITLED_PROGRAMME_TITLE);
  assert.equal(displayProgrammeTitle(programme.title, text => `pt:${text}`), 'pt:Untitled programme');
  assert.equal(displayProgrammeTitle('News', text => `pt:${text}`), 'News');
});

it('trims programmes outside the retention window after inferring stops', () => {
  const nowMs = Date.parse('2026-12-10T12:00:00Z');
  const guide = parseEPG(`<tv>
    <programme channel="a" start="20261201100000" stop="20261201110000"><title>Too old</title></programme>
    <programme channel="a" start="20261209100000" stop="20261209110000"><title>Catch-up</title></programme>
    <programme channel="a" start="20261210110000"><title>Now</title></programme>
    <programme channel="a" start="20261210130000" stop="20261210140000"><title>Next</title></programme>
    <programme channel="a" start="20261230130000" stop="20261230140000"><title>Too far</title></programme>
    <programme channel="old" start="20261101100000" stop="20261101110000"><title>Gone</title></programme>
  </tv>`, { nowMs, keepPastMs: 2 * 86_400_000, keepFutureMs: 7 * 86_400_000 });
  assert.deepEqual(guide.programsByChannel.a.map(p => p.title), ['Catch-up', 'Now', 'Next']);
  assert.equal(guide.programsByChannel.a[1].stopUtc, '2026-12-10T13:00:00.000Z');
  assert.equal(Object.hasOwn(guide.programsByChannel, 'old'), false);
});

it('derives the retention window from the longest catch-up offer', () => {
  const window = guideRetentionWindow([{ tvArchive: 1, tvArchiveDuration: 7 }, { tvArchive: 0, tvArchiveDuration: 30 }, {}], 1000);
  assert.deepEqual(window, { nowMs: 1000, keepPastMs: 7 * 86_400_000, keepFutureMs: 16 * 86_400_000 });
  assert.equal(guideRetentionWindow([], 0).keepPastMs, 86_400_000);
});

it('caps stored XMLTV issues and reports the total', () => {
  const broken = Array.from({ length: MAX_PARSER_ISSUES + 10 }, () => '<programme start="20261202120000"/>').join('');
  const guide = parseEPG(`<tv>${broken}</tv>`);
  assert.equal(guide.issues.length, MAX_PARSER_ISSUES + 1);
  assert.equal(countParserIssues(guide.issues), MAX_PARSER_ISSUES + 10);
});
