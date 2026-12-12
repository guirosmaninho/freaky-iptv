import { test } from 'node:test';
import assert from 'node:assert/strict';
import { archiveListings, isArchiveAvailable, supportsArchive } from '../src/services/archiveGuide';
import type { Channel, EPGProgram } from '../src/types';

const now = Date.parse('2026-03-29T12:00:00Z');
const channel: Channel = {
  id: 'provider:1', name: 'News', streamId: '1', tvgId: 'news', attributes: {},
  tvArchive: 1, tvArchiveDuration: 1, duration: -1, groupTitle: '', streamUrl: '', logoUrl: ''
};

const programme = (startHours: number, stopHours: number): EPGProgram => ({
  title: 'News', subTitle: '', description: '', category: '', iconUrl: '', rawStart: '', rawStop: '',
  channelId: 'news', startUtc: new Date(now + startHours * 3600000).toISOString(),
  stopUtc: new Date(now + stopHours * 3600000).toISOString()
});

test('archive eligibility requires a completed programme within the entire rolling UTC window', () => {
  assert.equal(isArchiveAvailable(channel, programme(-24, -23), now), true);
  assert.equal(isArchiveAvailable(channel, programme(-25, -23), now), false);
  assert.equal(isArchiveAvailable(channel, programme(-1, 0), now), true);
  assert.equal(isArchiveAvailable(channel, programme(-1, 1), now), false);
  assert.equal(isArchiveAvailable(channel, programme(-1, -1), now), false);
  assert.equal(isArchiveAvailable(channel, programme(1, 2), now), false);
});

test('channels without archive metadata or a stream ID cannot open catch-up', () => {
  for (const disabled of [{ tvArchive: 0 as const }, { streamId: '' }, { tvArchiveDuration: 0 }, { tvArchiveDuration: Infinity }]) {
    const source = { ...channel, ...disabled };
    assert.equal(supportsArchive(source), false);
    assert.equal(isArchiveAvailable(source, programme(-1, 0), now), false);
  }
});

test('archive listings respect source IDs and choose the best available quality for each programme', () => {
  const alternate = { ...channel, id: 'provider:2', streamId: '2', tvArchiveDuration: 2 };
  const group = { ...channel, variants: [channel, alternate] };
  const schedule = [programme(-49, -48), programme(-30, -29), programme(-2, 1), programme(-1, 0)];
  const other = { ...channel, id: 'other:1' };
  const schedules = new Map([[group.id, schedule], [other.id, [programme(-3, -2)]]]);
  const listings = archiveListings([group, other], schedules, now);
  assert.deepEqual(listings.map(item => item.channel.id), [group.id, other.id, alternate.id]);
  assert.equal(listings[0].programme, schedule[3]);
  assert.equal(listings[2].programme, schedule[1]);
  assert.equal(supportsArchive({ ...group, tvArchive: 0 }), true);
  assert.equal(archiveListings([channel], new Map([[other.id, schedule]]), now).length, 0);
});
