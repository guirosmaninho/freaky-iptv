import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyGuide, guideRefreshFailure, restoreSourceCache, retainMissingSchedules, sourceRefreshNeeds } from '../src/services/sourceCache';
import { sha256Short } from '../src/services/utils';
import type { CacheSnapshot, Channel, EPGProgram } from '../src/types';

const now = Date.parse('2026-12-02T12:00:00Z');
const iso = (hours: number) => new Date(now + hours * 3600000).toISOString();
const programme = (channelId: string, start: number, stop: number) =>
  ({ channelId, startUtc: iso(start), stopUtc: iso(stop) }) as EPGProgram;
const playlist = 'https://cache.invalid/playlist';
const epg = 'https://cache.invalid/guide';
const snapshot: CacheSnapshot = {
  schemaVersion: 1, parserVersion: 'react-ts-v1', playlistUrlHash: sha256Short(playlist), epgUrlHash: sha256Short(epg),
  savedAtUtc: iso(-1), channels: [{id: 'channel'} as Channel], programs: [programme('channel', -2, 1)],
  epgChannelDisplayNames: {}, epgNormalizedNameMap: {}
};

test('restores legacy caches, including reserved XMLTV IDs, and refreshes each source when due', () => {
  const cache = restoreSourceCache({ ...snapshot, programs: [programme('constructor', -2, 1)] }, playlist, epg)!;
  assert.equal(cache.guide.programsByChannel.constructor.length, 1);
  assert.deepEqual(sourceRefreshNeeds(cache, playlist, epg, 4, now), {playlist: false, guide: false});
  assert.deepEqual(sourceRefreshNeeds(cache, playlist, epg, 4, now + 3600000), {playlist: false, guide: true});
  assert.deepEqual(sourceRefreshNeeds(cache, playlist, epg, 4, now + 4*3600000), {playlist: true, guide: true});
  assert.deepEqual(sourceRefreshNeeds(cache, playlist, epg, 0, now + 4*3600000), {playlist: false, guide: false});
});

test('rejects data from a different source and retries an empty, failed or replaced guide', () => {
  assert.equal(restoreSourceCache(snapshot, 'other-playlist', epg), null);
  for (const [stored, url] of [[snapshot, epg + '2'], [{ ...snapshot, programs: [] }, epg],
    [{ ...snapshot, guideUpdatedAtUtc: null }, epg]] as const) {
    const cache = restoreSourceCache(stored as CacheSnapshot, playlist, url)!;
    assert.equal(cache.channels, snapshot.channels);
    assert.deepEqual(sourceRefreshNeeds(cache, playlist, url, 4, now), {playlist: false, guide: true});
  }
  assert.deepEqual(restoreSourceCache(snapshot, playlist, '')!.guide, emptyGuide());
});

test('a partial refresh retains only unexpired listings for omitted channels from the same guide', () => {
  const previous = emptyGuide();
  previous.programsByChannel['omitted'] = [programme('omitted', -5, -4), programme('omitted', -1, 1)];
  previous.programsByChannel['expired'] = [programme('expired', -3, -1)];
  previous.programsByChannel['renamed'] = [programme('renamed', -1, 1)];
  previous.displayNames = { omitted: 'Omitted', renamed: 'Old name' };
  previous.normalizedNames = { omitted: 'omitted', expired: 'expired', renamed: 'renamed' };
  const incoming = emptyGuide();
  incoming.programsByChannel['new'] = [programme('new', -1, 2)];
  incoming.displayNames = { renamed: 'New name', new: 'New' };
  const merged = retainMissingSchedules(incoming, previous, now);
  assert.deepEqual(Object.keys(merged.programsByChannel).sort(), ['new', 'omitted']);
  assert.equal(merged.programsByChannel.omitted[0], previous.programsByChannel.omitted[1]);
  assert.equal(merged.normalizedNames.omitted, 'omitted');
  assert.deepEqual(Object.keys(incoming.programsByChannel), ['new']);
});

test('restores legacy local-time listings to UTC and reorders mixed schedules for lookup', () => {
  const local = { ...programme('news', -1, 0), rawStart: '20261202120000', rawStop: '20261202130000' };
  const zoned = { ...programme('news', -0.5, 0), rawStart: '20261202113000 +0000', rawStop: '20261202120000 +0000' };
  const restored = restoreSourceCache({ ...snapshot, programs: [local, zoned] }, playlist, epg)!;
  assert.deepEqual(restored.guide.programsByChannel.news.map(entry => entry.startUtc), [iso(-0.5), iso(0)]);
  assert.equal(restored.guideEndsAtMs, now + 3600000);
  assert.equal(local.startUtc, iso(-1));
});

test('partial feeds preserve only missing catch-up entries inside each channel archive window', () => {
  const previous = emptyGuide();
  const incoming = emptyGuide();
  const channels = [1, 3].map(days => ({
    id: 'stream-' + days, name: 'Channel ' + days, streamId: String(days),
    tvgId: String(days), tvArchive: 1, tvArchiveDuration: days
  } as Channel));
  for (const id of ['1', '3', '4']) {
    previous.programsByChannel[id] = [
      programme(id, -26, -25), programme(id, -24, -23), programme(id, -22, -21),
      programme(id, -22, -21), programme(id, -1, 1)
    ];
  }
  incoming.programsByChannel['1'] = [{ ...programme('1', -22, -21), title: 'Corrected' }, programme('1', 0, 1)];
  const result = retainMissingSchedules(incoming, previous, now, channels);
  assert.deepEqual(result.programsByChannel['1'].map(item => item.startUtc), [iso(-24), iso(-22), iso(0)]);
  assert.equal(result.programsByChannel['1'][1].title, 'Corrected');
  assert.deepEqual(result.programsByChannel['3'].map(item => item.startUtc), [iso(-26), iso(-24), iso(-22), iso(-1)]);
  assert.deepEqual(result.programsByChannel['4'].map(item => item.startUtc), [iso(-1)]);
  assert.equal(incoming.programsByChannel['1'].length, 2);
  assert.equal(previous.programsByChannel['3'].length, 5);
});

test('does not attach old archive history to a different channel reusing its guide ID', () => {
  const previous = emptyGuide();
  previous.displayNames.news = 'News';
  previous.programsByChannel.news = [programme('news', -6, -5)];
  const incoming = emptyGuide();
  incoming.displayNames.news = 'Different';
  incoming.programsByChannel.news = [programme('news', -1, 1)];
  const channels = [{ id: 'stream', name: 'News', streamId: '5', tvgId: 'news', tvArchive: 1, tvArchiveDuration: 1 } as Channel];
  assert.equal(retainMissingSchedules(incoming, previous, now, channels), incoming);
});

test('guide errors explain common failures without displaying upstream secrets', () => {
  for (const [failure, expected] of [['ECONNRESET', 'closed'], ['ETIMEDOUT', 'timed out'],
    ['XML parsing error', 'invalid XMLTV'], ['HTTP 403', 'denied'], ['other', 'failed']]) {
    const text = guideRefreshFailure(new Error(failure + ' https://example.invalid/path?password=secret'));
    assert.ok(text.includes(expected));
    assert.doesNotMatch(text, /example|secret|password/);
  }
});
