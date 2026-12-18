import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CACHE_PARSER_VERSION, CacheUnreadableError, canAutoRefreshSource, createCacheSnapshot, decodeCacheSnapshot, emptyGuide, encodeCacheSnapshot,
  guideRefreshFailure, nextRefreshDelay, planAutomaticRefresh, readStoredCacheSnapshot, recordSourceRefresh, restoreSourceCache,
  retainMissingSchedules, sourceRefreshNeeds, type CachedSources
} from '../src/services/sourceCache';
import { notModifiedGuideStatus } from '../src/hooks/useSourceSync';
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

test('v2 snapshots round-trip as UTF-8 bytes without legacy or UI-only fields', () => {
  const channel = {
    id: 'scoped:1', name: 'Canal Ação 📺', tvgId: 'news', logoUrl: '', groupTitle: 'News', streamUrl: 'https://streams.invalid/1',
    duration: -1, attributes: { 'tvg-id': 'news', 'tvg-name': 'Canal', 'group-title': 'News', 'tvg-logo': '' },
    isFavorite: true, contentRevision: 'abc'
  } as Channel & { isFavorite: boolean };
  channel.variants = [channel];
  const guide = emptyGuide();
  guide.programsByChannel.news = [{ ...programme('news', -1, 1), title: 'Notícias', rawStart: '20261202110000', rawStop: '' }];
  guide.displayNames.news = 'News';
  guide.normalizedNames.news = 'news';
  const snapshot = createCacheSnapshot({
    playlistUrl: playlist, epgUrl: epg, channels: [channel], savedAtUtc: iso(0), guide, guideUpdatedAtUtc: iso(0),
    guideEndsAtMs: 0, playlistValidators: { etag: '"v1"' }, guideValidators: { lastModified: 'Wed, 02 Dec 2026 12:00:00 GMT' }
  });
  assert.equal(snapshot.parserVersion, CACHE_PARSER_VERSION);
  const bytes = encodeCacheSnapshot(snapshot);
  assert.ok(bytes instanceof Uint8Array);
  const decoded = decodeCacheSnapshot(bytes)!;
  assert.deepEqual(decoded.channels[0], {
    id: 'scoped:1', name: 'Canal Ação 📺', tvgId: 'news', logoUrl: '', groupTitle: 'News', streamUrl: 'https://streams.invalid/1',
    duration: -1, attributes: { 'tvg-name': 'Canal' }
  });
  assert.equal('rawStart' in decoded.programs[0], false);
  assert.equal(decoded.programs[0].title, 'Notícias');
  // Live objects are not modified by encoding.
  assert.equal(channel.attributes['tvg-id'], 'news');
  const restored = restoreSourceCache(decoded, playlist, epg)!;
  assert.equal(restored.guide.programsByChannel.news.length, 1);
  assert.deepEqual(restored.playlistValidators, { etag: '"v1"' });
  assert.deepEqual(restored.guideValidators, { lastModified: 'Wed, 02 Dec 2026 12:00:00 GMT' });
  assert.equal(restoreSourceCache(decoded, playlist, epg + '2')!.guideValidators, undefined);
});

test('empty, corrupt or foreign bytes decode to null', () => {
  assert.equal(decodeCacheSnapshot(null), null);
  assert.equal(decodeCacheSnapshot(new Uint8Array()), null);
  assert.equal(decodeCacheSnapshot(new TextEncoder().encode('{"channels":')), null);
  assert.equal(decodeCacheSnapshot(new Uint8Array([0xff, 0xfe, 0x7b, 0x7d])), null);
  assert.equal(decodeCacheSnapshot(new TextEncoder().encode('[1,2]')), null);
  const legacy = decodeCacheSnapshot(new TextEncoder().encode(JSON.stringify({ ...snapshot, programs: undefined })))!;
  assert.deepEqual(legacy.programs, []);
  assert.equal(restoreSourceCache(legacy, playlist, epg)!.channels.length, 1);
  assert.equal(restoreSourceCache({ ...snapshot, parserVersion: 'react-ts-v0' }, playlist, epg), null);
});

test('large snapshots encode in chunks and stay valid JSON', () => {
  const channels = Array.from({ length: 5_001 }, (_, index) => ({ id: `c${index}`, name: `Channel ${index}`, attributes: {} } as Channel));
  const decoded = decodeCacheSnapshot(encodeCacheSnapshot({ ...snapshot, channels }))!;
  assert.equal(decoded.channels.length, 5_001);
  assert.equal(decoded.channels[5_000].id, 'c5000');
});

test('automatic refresh backs off 5, 15 and 60 minutes, then returns to the configured period', () => {
  const minute = 60_000;
  assert.equal(nextRefreshDelay(0, 4), 4 * 3_600_000);
  assert.deepEqual([1, 2, 3, 4, 9].map(failures => nextRefreshDelay(failures, 4)), [5 * minute, 15 * minute, 60 * minute, 4 * 3_600_000, 4 * 3_600_000]);
  assert.equal(nextRefreshDelay(3, 0.5), 30 * minute);
  assert.equal(nextRefreshDelay(1, 0), null);

  let state = recordSourceRefresh(null, playlist, now, 'network');
  assert.equal(JSON.stringify(state).includes('cache.invalid'), false);
  assert.equal(canAutoRefreshSource(state, playlist, 4, now + 4 * minute), false);
  assert.equal(canAutoRefreshSource(state, playlist, 4, now + 5 * minute), true);
  state = recordSourceRefresh(state, playlist, now, 'timeout');
  assert.equal(state.failures, 2);
  assert.equal(canAutoRefreshSource(state, playlist, 4, now + 10 * minute), false);
  assert.equal(canAutoRefreshSource(state, playlist, 0, now + 10 * 3_600_000), false);
  assert.equal(canAutoRefreshSource(state, playlist + '/other', 4, now), true);
  state = recordSourceRefresh(state, playlist, now);
  assert.deepEqual({ failures: state.failures, blocked: state.blocked }, { failures: 0, blocked: null });
  assert.equal(canAutoRefreshSource(state, playlist, 4, now), true);
});

test('a too-large source stops automatic refresh until the source changes', () => {
  const state = recordSourceRefresh(null, epg, now, 'too-large');
  assert.equal(state.blocked, 'too-large');
  assert.equal(canAutoRefreshSource(state, epg, 4, now + 365 * 86_400_000), false);
  assert.equal(canAutoRefreshSource(state, epg + '?v=2', 4, now), true);
  assert.equal(recordSourceRefresh(state, epg + '?v=2', now, 'network').failures, 1);
});

test('stored bytes that do not decode are unreadable, not a missing cache', () => {
  assert.equal(readStoredCacheSnapshot(null), null);
  assert.equal(readStoredCacheSnapshot(new Uint8Array()), null);
  assert.throws(() => readStoredCacheSnapshot(new TextEncoder().encode('not a snapshot')), CacheUnreadableError);
  assert.throws(() => readStoredCacheSnapshot(new TextEncoder().encode('{"channels":[]}')), CacheUnreadableError);
  assert.equal(readStoredCacheSnapshot(encodeCacheSnapshot(snapshot))!.channels.length, 1);
});

const minute = 60_000;
const noStates = { playlist: null, guide: null };

test('cold-start failures follow the source backoff', () => {
  // First load without a cache runs at once.
  assert.deepEqual(planAutomaticRefresh({ cache: null, playlistUrl: playlist, epgUrl: epg, autoRefreshHours: 24, nowMs: now, states: noStates }),
    { playlist: true, guide: true });
  // An unavailable playlist is not retried every 5 minutes: 5, then 15 minutes.
  let states = { playlist: recordSourceRefresh(null, playlist, now, 'network'), guide: null };
  const plan = (at: number, hours = 24) => planAutomaticRefresh({ cache: null, playlistUrl: playlist, epgUrl: epg, autoRefreshHours: hours, nowMs: at, states });
  assert.deepEqual(plan(now + 4 * minute), { playlist: false, guide: false });
  assert.deepEqual(plan(now + 5 * minute), { playlist: true, guide: true });
  states = { playlist: recordSourceRefresh(states.playlist, playlist, now + 5 * minute, 'network'), guide: null };
  assert.equal(plan(now + 10 * minute).playlist, false);
  assert.equal(plan(now + 20 * minute).playlist, true);
  // Without automatic refreshes, a failed cold start still retries on the backoff.
  assert.equal(plan(now + 20 * minute, 0).playlist, true);
  // An oversized playlist stops automatic retries until the source changes.
  states = { playlist: recordSourceRefresh(null, playlist, now, 'too-large'), guide: null };
  assert.deepEqual(plan(now + 365 * 86_400_000), { playlist: false, guide: false });
});

test('a valid 304 clears the guide warning and the guide is not checked again until due', () => {
  const cache: CachedSources = {
    playlistUrl: playlist, epgUrl: epg, channels: snapshot.channels, savedAtUtc: iso(-1), guide: emptyGuide(),
    guideUpdatedAtUtc: iso(-1), guideEndsAtMs: now + 3_600_000
  };
  // An earlier failure, then a successful conditional validation.
  let guideState = recordSourceRefresh(null, epg, now - 10 * minute, 'network');
  assert.equal(planAutomaticRefresh({ cache, playlistUrl: playlist, epgUrl: epg, autoRefreshHours: 24, nowMs: now, states: { playlist: null, guide: guideState } }).guide, true);
  guideState = recordSourceRefresh(guideState, epg, now);
  for (const at of [now + 5 * minute, now + 10 * minute, now + 30 * minute]) {
    assert.equal(planAutomaticRefresh({ cache: { ...cache, guideUpdatedAtUtc: new Date(now).toISOString() }, playlistUrl: playlist, epgUrl: epg,
      autoRefreshHours: 24, nowMs: at, states: { playlist: null, guide: guideState } }).guide, false);
  }
  const guide = emptyGuide();
  guide.programsByChannel.channel = [programme('channel', -1, 1)];
  const checked = notModifiedGuideStatus(guide, now + 3_600_000, now, iso(0));
  assert.equal(checked.failed, false);
  assert.equal(checked.status.notice.tone, 'info');
  assert.equal(checked.status.lastSuccess, null);
  const expired = notModifiedGuideStatus(guide, now - 1, now, iso(0));
  assert.equal(expired.failed, true);
  assert.equal(expired.status.notice.tone, 'warning');
});
