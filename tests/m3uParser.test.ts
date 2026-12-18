import assert from 'node:assert/strict';
import test from 'node:test';
import { parseM3U } from '../src/services/m3uParser';
import { countParserIssues, MAX_PARSER_ISSUES } from '../src/services/parserIssues';
import { normalizeKey, sha256Short } from '../src/services/utils';

const playlist = (...lines: string[]) => ['#EXTM3U', ...lines].join('\n');

test('parses names, metadata and stable source-derived ids', () => {
  const text = '\uFEFF' + playlist(
    '#EXTINF:-1 tvg-id="news.pt" tvg-name="PT: News HD" tvg-logo="https://logos.invalid/news.png" group-title="News",PT: News HD',
    'https://streams.invalid/live/1.ts',
    '#extinf:-1 group-title="Films",Cinema',
    'http://streams.invalid/live/2.ts'
  );
  const result = parseM3U(text, 'source-hash');
  assert.equal(result.sourceUrlHash, 'source-hash');
  assert.deepEqual(result.issues, []);
  assert.equal(result.channels.length, 2);
  const [news, cinema] = result.channels;
  assert.equal(news.name, 'PT: News HD');
  assert.equal(news.tvgId, 'news.pt');
  assert.equal(news.logoUrl, 'https://logos.invalid/news.png');
  assert.equal(news.groupTitle, 'News');
  assert.equal(news.duration, -1);
  // Persisted ids must never change: tvg-id or normalised name, plus the stream URL.
  assert.equal(news.id, sha256Short('news.pt|https://streams.invalid/live/1.ts'));
  assert.equal(cinema.id, sha256Short(`${normalizeKey('Cinema')}|http://streams.invalid/live/2.ts`));
  assert.equal(cinema.groupTitle, 'Films');
});

test('keeps only attributes that are not already channel fields', () => {
  const [channel] = parseM3U(playlist(
    '#EXTINF:-1 tvg-id="a" tvg-name="Alias" tvg-logo="https://logos.invalid/a.png" group-title="G" catchup="default" __proto__="x",A',
    'https://streams.invalid/a'
  ), 'h').channels;
  assert.deepEqual({ ...channel.attributes }, { 'tvg-name': 'Alias', catchup: 'default', ['__proto__']: 'x' });
  assert.equal(Object.getPrototypeOf(channel.attributes), null);
  assert.equal(channel.attributes['tvg-name'], 'Alias');
});

test('reports malformed entries without keeping unsafe URLs', () => {
  const result = parseM3U(playlist(
    'https://streams.invalid/orphan',
    '#EXTINF:-1 tvg-logo="javascript:alert(1)",Logo test',
    'https://streams.invalid/logo',
    '#EXTINF:-1,Bad scheme',
    'rtmp://streams.invalid/live',
    '#EXTINF:-1 group-title="Open,Quote',
    'https://streams.invalid/quote',
    '#EXTINF:-1 tvg-id="x" tvg-id="y",Duplicate',
    'https://streams.invalid/duplicate',
    '#EXTINF:-1,Dangling'
  ), 'h');
  assert.deepEqual(result.channels.map(channel => channel.name), ['Logo test', 'streams.invalid', 'Duplicate']);
  assert.equal(result.channels[0].logoUrl, '');
  assert.equal(result.channels[2].tvgId, 'y');
  const messages = result.issues.map(issue => issue.message);
  assert.ok(messages.includes('Stream URL found without preceding EXTINF metadata.'));
  assert.ok(messages.includes('Invalid or unsupported stream URL.'));
  assert.ok(messages.includes("Duplicate attribute 'tvg-id' used; the last value wins."));
  assert.ok(messages.includes('EXTINF metadata was not followed by a stream URL.'));
});

test('treats Unicode spaces like the regex whitespace class and parses the duration', () => {
  const [channel] = parseM3U(playlist('#EXTINF:30\u00a0tvg-id="u"\u3000group-title="Sport",Sport', 'https://streams.invalid/s'), 'h').channels;
  assert.equal(channel.duration, 30);
  assert.equal(channel.tvgId, 'u');
  assert.equal(channel.groupTitle, 'Sport');
});

test('bounds stored issues and keeps the total count', () => {
  const orphanLines = Array.from({ length: MAX_PARSER_ISSUES + 50 }, (_, index) => `https://streams.invalid/${index}`);
  const result = parseM3U(playlist(...orphanLines), 'h');
  assert.equal(result.issues.length, MAX_PARSER_ISSUES + 1);
  assert.equal(countParserIssues(result.issues), MAX_PARSER_ISSUES + 50);
  assert.equal(result.issues.at(-1)?.message, '50 further issues were not listed.');
});
