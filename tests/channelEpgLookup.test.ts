import assert from 'node:assert/strict';
import test from 'node:test';
import { buildChannelProgramLookup, computeChannelProgramLookup } from '../src/services/channelEpgLookup';
import type { Channel, EpgGuide, EPGProgram } from '../src/types';

const channel = (id: string, name: string, tvgId: string): Channel => ({
  id, name, tvgId, logoUrl: '', groupTitle: 'Portugal', streamUrl: '', duration: 0, attributes: {}
});
const schedule = [{ title: 'Goucha' } as EPGProgram];
const guide: EpgGuide = {
  programsByChannel: { 'TVIInt.pt': schedule, 'RTP.pt': schedule },
  displayNames: { 'TVIInt.pt': 'PT: TVE Internacional', 'RTP.pt': 'PT: RTP 1' },
  normalizedNames: { pttveinternacional: 'TVIInt.pt', ptrtp1hd: 'RTP.pt' },
  issues: []
};

test('withholds an XMLTV ID shared by distinct channels, including name fallback', () => {
  const result = buildChannelProgramLookup([
    channel('tvi', 'PT: TVI Internacional', 'TVIInt.pt'),
    channel('tve', 'PT: TVE Internacional', 'TVIInt.pt')
  ], guide);
  assert.deepEqual(result.programs.get('tvi'), []);
  assert.deepEqual(result.programs.get('tve'), []);
  assert.ok(result.ambiguousIds.has('tvi'));
  assert.ok(result.ambiguousIds.has('tve'));
});

test('allows equivalent quality variants to share the same schedule', () => {
  const hd = channel('hd', 'PT: RTP 1 HD', 'RTP.pt');
  const full = channel('fhd', 'PT: RTP 1 Full HD', 'RTP.pt');
  const result = buildChannelProgramLookup([{ ...hd, variants: [hd, full] }], guide);
  assert.equal(result.programs.get('hd'), schedule);
  assert.equal(result.programs.get('fhd'), schedule);
  assert.equal(result.ambiguousIds.size, 0);
});

test('does not bypass a conflicting ID through a display-name lookup', () => {
  const result = buildChannelProgramLookup([
    channel('tvi', 'PT: TVI Internacional', 'TVIInt.pt'),
    channel('tve', 'PT: TVE Internacional', 'TVIInt.pt'),
    channel('fallback', 'PT: TVE Internacional', '')
  ], guide);
  assert.deepEqual(result.programs.get('fallback'), []);
  assert.ok(result.ambiguousIds.has('fallback'));
});

test('uses a safe alternative ID when another variant points at a conflicting ID', () => {
  const tvi = channel('tvi', 'PT: TVI Internacional', 'TVIInt.pt');
  const alternate = channel('alternate', 'PT: TVI Internacional HD', 'RTP.pt');
  const result = buildChannelProgramLookup([
    { ...tvi, variants: [tvi, alternate] },
    channel('tve', 'PT: TVE Internacional', 'TVIInt.pt')
  ], guide);
  assert.equal(result.programs.get('tvi'), schedule);
  assert.equal(result.ambiguousIds.has('tvi'), false);
  assert.equal(result.ambiguousIds.has('tve'), true);
});

test('treats Canal and Canal+ as distinct channels even if their source IDs match', () => {
  const result = buildChannelProgramLookup([
    channel('plain', 'PT: Canal HD', 'RTP.pt'),
    channel('plus', 'PT: Canal+ Full HD', 'RTP.pt')
  ], guide);
  assert.deepEqual(result.programs.get('plain'), []);
  assert.deepEqual(result.programs.get('plus'), []);
  assert.equal(result.ambiguousIds.has('plain'), true);
  assert.equal(result.ambiguousIds.has('plus'), true);
});

test('still shares a schedule between quality variants of a plus channel', () => {
  const hd = channel('plus-hd', 'PT: Canal+ HD', 'RTP.pt');
  const full = channel('plus-full', 'PT: Canal+ Full HD', 'RTP.pt');
  const result = buildChannelProgramLookup([{ ...hd, variants: [hd, full] }], guide);
  assert.equal(result.programs.get('plus-hd'), schedule);
  assert.equal(result.programs.get('plus-full'), schedule);
  assert.equal(result.ambiguousIds.size, 0);
});

test('restores a shared guide when its ID and display name both identify the channel', () => {
  const id = 'sporttv1.pt';
  const full = channel('fhd', 'PT: Sport TV 1 Full HD', id);
  const hd = channel('hd', 'PT: Sport TV 1 HD', id);
  const result = buildChannelProgramLookup([
    { ...full, variants: [full, hd] },
    channel('hq', 'PT: Sport TV 1 HQ', id),
    channel('alias', 'PT: ⚡Sport Tv ⛑️', id),
    channel('foreign', 'ES: Sport TV 1', id)
  ], {
    programsByChannel: { [id]: schedule },
    displayNames: { [id]: 'PT: Sport TV 1 Full HD' },
    normalizedNames: { ptsporttv1fullhd: id },
    issues: []
  });

  assert.equal(result.programs.get('fhd'), schedule);
  assert.equal(result.programs.get('hd'), schedule);
  assert.equal(result.programs.get('hq'), schedule);
  assert.deepEqual([...result.ambiguousIds], ['alias', 'foreign']);
});

test('uses the playlist guide name when the displayed channel label is different', () => {
  const alias = channel('alias', 'Preset 1', '');
  alias.attributes['tvg-name'] = 'PT: RTP 1 HD';
  assert.equal(buildChannelProgramLookup([alias], guide).programs.get('alias'), schedule);
});

test('reuses the latest lookup for identical inputs and recomputes for new identities', () => {
  const channels = [channel('rtp', 'PT: RTP 1', 'RTP.pt')];
  const mappings = { HD: 'hd' };
  const first = buildChannelProgramLookup(channels, guide, mappings);
  assert.equal(buildChannelProgramLookup(channels, guide, mappings), first);
  assert.notEqual(buildChannelProgramLookup([...channels], guide, mappings), first);
  assert.notEqual(buildChannelProgramLookup(channels, { ...guide }, mappings), first);
  const uncached = computeChannelProgramLookup(channels, guide, mappings);
  assert.notEqual(uncached, first);
  assert.deepEqual([...uncached.programs], [...first.programs]);
});

test('grouped primaries are indexed once with their variants', () => {
  const hd = channel('hd', 'PT: RTP 1 HD', 'RTP.pt');
  const sd = channel('sd', 'PT: RTP 1 SD', '');
  const primary: Channel = { ...hd };
  primary.variants = [primary, sd];
  const result = buildChannelProgramLookup([primary], guide);
  assert.equal(result.programs.get('hd'), schedule);
  assert.equal(result.programs.get('sd'), schedule);
  assert.equal(result.programs.size, 2);
});
