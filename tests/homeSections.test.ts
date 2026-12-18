import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frequentlyWatched, homeLayout, liveNowChannels, loadHomeLayout, moveSection, saveHomeLayout, upcomingProgrammes } from '../src/services/homeSections';
import { clearResumePositions, pruneResumePositions, readResumePositions, recordingPosition, resolveResumePositions,
  saveArchivePosition, saveRecordingPosition, updateRecordingIdentity } from '../src/services/resume';
import { createChannelEpgReader } from '../src/services/epgSchedule';
import type { Channel, EPGProgram, RecordingEntry, Reminder, WatchSession } from '../src/types';

const now = Date.parse('2026-03-29T12:00:00Z');
const at = (minutes: number) => new Date(now + minutes * 60000).toISOString();
const channel: Channel = {
  id: 'source:1', name: 'News', streamId: '1', tvgId: 'news', attributes: {}, groupTitle: '', logoUrl: '',
  streamUrl: 'https://private.invalid/channel', tvArchive: 1, tvArchiveDuration: 1, duration: -1
};
const variant = { ...channel, id: 'source:2' };
const group = { ...channel, variants: [channel, variant] };
const other = { ...channel, id: 'other:1' };
const programme = (start: number): EPGProgram => ({
  title: 'Private programme', subTitle: '', description: '', category: '', iconUrl: '', rawStart: '', rawStop: '',
  channelId: 'news', startUtc: at(start), stopUtc: at(start + 30)
});
const entry: RecordingEntry = { name: 'Private recording.mkv', id: 'private-id', bytes: 42, modifiedAtUtc: at(-3), status: 'ready' };

function setup() {
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'window', {
    configurable: true, value: {
      localStorage: {
        getItem: (key: string) => values.get(key),
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key)
      }
    }
  });
  return values;
}

test('home sections preserve visibility and order, ignore duplicates and add missing sections', () => {
  setup();
  const original = homeLayout([{ id: 'next', visible: false }, { id: 'next' }, { id: 'bogus' }, null]);
  const updated = moveSection(original, 0, 1);
  assert.equal(original[0].id, 'next');
  assert.equal(updated.length, 7);
  assert.deepEqual(updated[1], { id: 'next', visible: false });
  saveHomeLayout(updated);
  assert.deepEqual(loadHomeLayout(), updated);
  assert.equal(moveSection(updated, 0, -1), updated);
});

test('frequent channels merge quality variants, ignore failed zaps and rank by plays then watch time', () => {
  const session = (channelId: string, playingDurationMs: number): WatchSession => ({
    channelId, playingDurationMs, channelName: 'News', channelGroup: '', startTimeUtc: at(-10), endTimeUtc: at(-1), bytesConsumed: 0
  });
  const third = { ...channel, id: 'source:3' };
  const history = [session(variant.id, 5000), session(channel.id, 10000), session(third.id, 6000),
    session(third.id, 6000), session(third.id, 0), session(other.id, 900000)];
  assert.deepEqual(frequentlyWatched([third, group], history), [group, third]);
});

test('upcoming reminders prefer the selected variant, respect source identity and skip past programmes', () => {
  const fav = programme(60);
  const local = { ...channel, id: 'source:4' };
  const soon = programme(5);
  const schedules = new Map([[channel.id, [fav]], [variant.id, [fav]], [local.id, [programme(-15), soon]]]);
  const reminder = (id: string, start: number): Reminder => ({
    id, channelId: id, programmeTitle: 'News', programmeStartUtc: at(start), leadMinutes: 10
  });
  const reminders = [reminder(variant.id, 60), reminder(local.id, -15), reminder(other.id, 5)];
  const result = upcomingProgrammes([group, local], [group], reminders, schedules, now, createChannelEpgReader(schedules, now));
  assert.deepEqual(result.next.map(item => item.channel.id), [variant.id]);
  assert.deepEqual(result.soon.map(item => [item.channel.id, item.reminder]), [[variant.id, true], [local.id, false]]);
});

test('archive resume resolves only the matching source, variant and unexpired guide time without persisting private data', () => {
  const storage = setup();
  const archive = programme(-60);
  const schedules = new Map([[channel.id, [archive]], [variant.id, [archive]], [other.id, [archive]]]);
  saveArchivePosition(channel, 120);
  assert.deepEqual(readResumePositions(), []);
  saveArchivePosition({ ...variant, archive }, 120.8);
  assert.doesNotMatch([...storage.values()].join(''), /private|source:|https/i);
  const positions = readResumePositions();
  assert.equal(positions[0].position, 120);
  assert.deepEqual(resolveResumePositions(positions, [other], schedules, [], now), []);
  assert.deepEqual(resolveResumePositions(positions, [group], schedules, [], now + 86400000), []);
  const target = resolveResumePositions(positions, [group], schedules, [], now)[0];
  assert.ok(target.kind === 'archive');
  assert.equal(target.channel.id, variant.id);
  saveArchivePosition({ ...variant, archive }, 1790);
  assert.deepEqual(readResumePositions(), []);
});

test('recording resume handles compatibility offsets, renamed, missing and replaced files and clearing history', () => {
  const storage = setup();
  saveRecordingPosition(entry, 55, Infinity);
  assert.doesNotMatch([...storage.values()].join(''), /private|mkv/i);
  assert.equal(recordingPosition(entry), 55);
  assert.equal(recordingPosition({ ...entry, bytes: 123 }), 0);
  assert.deepEqual(resolveResumePositions(readResumePositions(), [], new Map(), [], now), []);
  updateRecordingIdentity(entry, 'renamed');
  const renamed = { ...entry, id: 'renamed' };
  assert.equal(recordingPosition(renamed), 55);
  updateRecordingIdentity(renamed);
  assert.deepEqual(readResumePositions(), []);
  saveRecordingPosition(entry, 40, 100);
  clearResumePositions();
  assert.equal(storage.size, 0);
});

test('resume entries observe retention limits and tolerate unavailable or corrupt storage', () => {
  const storage = setup();
  saveRecordingPosition(entry, 40, 100);
  const key = [...storage.keys()][0];
  storage.set(key, JSON.stringify([{ ...readResumePositions()[0], updatedMs: 1 }]));
  pruneResumePositions(0);
  assert.equal(readResumePositions().length, 1);
  pruneResumePositions(1);
  assert.equal(readResumePositions().length, 0);
  storage.set(key, 'malformed');
  assert.deepEqual(readResumePositions(), []);
  Reflect.deleteProperty(globalThis, 'window');
  assert.doesNotThrow(() => saveRecordingPosition(entry, 3, 10));
});

test('live now excludes favourites and prefers recently viewed channels', () => {
  const lineup = Array.from({ length: 10 }, (_, index) => ({ ...channel, id: `source:live-${index}` }));
  const favorites = [lineup[0], lineup[1]];
  const recent = [lineup[7], lineup[0]];
  const live = liveNowChannels(lineup, favorites, recent, item => item.id !== 'source:live-3');
  assert.deepEqual(live.map(item => item.id), ['source:live-7', 'source:live-2', 'source:live-4', 'source:live-5', 'source:live-6', 'source:live-8']);
  assert.equal(live.some(item => favorites.includes(item)), false);
});

test('upcoming programmes read favourites, recents and reminders first and stop scanning when full', () => {
  const lineup = Array.from({ length: 500 }, (_, index) => ({ ...channel, id: `source:many-${index}` }));
  const reads = new Set<string>();
  const read = (item: Channel) => {
    reads.add(item.id);
    return { upcoming: [programme(item.id === 'source:many-400' ? 50 : 10)] };
  };
  const favorites = [lineup[400]];
  const recent = [lineup[450]];
  const result = upcomingProgrammes(lineup, favorites, [], new Map(), now, read, recent);
  assert.deepEqual(result.next.map(item => item.channel.id), ['source:many-400']);
  assert.equal(result.soon.length, 6);
  assert.equal(result.soon[0].channel.id, 'source:many-450');
  assert.ok(reads.has('source:many-450'));
  assert.ok(reads.size <= 8, `read ${reads.size} channels`);
});
