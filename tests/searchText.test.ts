import assert from 'node:assert/strict';
import test from 'node:test';
import {
  channelMatchesQuery, channelSearchText, filterChannelsByQuery, normalizeSearchText, programmeMatchesQuery, programmeSearchText
} from '../src/services/searchText';
import type { Channel, EPGProgram } from '../src/types';

const channel = (id: string, name: string) => ({ id, name } as Channel);

test('normalises case and accents and caches per immutable object', () => {
  assert.equal(normalizeSearchText('Ação ÉPICA'), 'acao epica');
  const item = channel('a', 'Canal Ação');
  assert.equal(channelSearchText(item), 'canal acao');
  (item as { name: string }).name = 'Changed';
  assert.equal(channelSearchText(item), 'canal acao', 'collections are immutable, so the cached text is reused');
  const programme = { title: 'Telejornal Édição' } as EPGProgram;
  assert.equal(programmeSearchText(programme), 'telejornal edicao');
  assert.equal(channelMatchesQuery(channel('b', 'SIC Notícias'), 'noticias'), true);
  assert.equal(programmeMatchesQuery(null, ''), false);
  assert.equal(programmeMatchesQuery(programme, 'jornal'), true);
});

test('narrows the previous result when the query extends it', () => {
  const channels = [channel('1', 'Sport TV 1'), channel('2', 'Sporting TV'), channel('3', 'Eleven Sports'), channel('4', 'News')];
  const first = filterChannelsByQuery(channels, ' Sport ');
  assert.deepEqual(first.channels.map(item => item.id), ['1', '2', '3']);
  let scanned = 0;
  const counting = (target: Channel) => { scanned++; return target.id === 'never'; };
  const narrowed = filterChannelsByQuery(channels, 'sporti', first, { alsoMatch: counting });
  assert.deepEqual(narrowed.channels.map(item => item.id), ['2']);
  assert.equal(scanned, 2, 'only previous matches are scanned');
  assert.equal(filterChannelsByQuery(channels, 'sporti', narrowed), narrowed);
  const widened = filterChannelsByQuery(channels, 'spor', narrowed);
  assert.deepEqual(widened.channels.map(item => item.id), ['1', '2', '3']);
  const otherKey = filterChannelsByQuery(channels, 'sporting', first, { key: 'tick-2' });
  assert.deepEqual(otherKey.channels.map(item => item.id), ['2']);
  assert.deepEqual(filterChannelsByQuery(channels, '').channels, channels);
});

test('remembers the latest result per collection and scope when no previous result is passed', () => {
  const channels = [channel('1', 'Alpha'), channel('2', 'Alphabet'), channel('3', 'Beta'), channel('4', 'Gamma')];
  let scanned = 0;
  const count = () => { scanned++; return false; };
  filterChannelsByQuery(channels, 'alp', undefined, { scope: 'live', alsoMatch: count });
  scanned = 0;
  const result = filterChannelsByQuery(channels, 'alpha', undefined, { scope: 'live', alsoMatch: count });
  assert.deepEqual(result.channels.map(item => item.id), ['1', '2']);
  assert.equal(scanned, 0, 'only previous matches are scanned and both match by name');
  filterChannelsByQuery(channels, 'alphab', undefined, { scope: 'guide', alsoMatch: count });
  assert.equal(scanned, 3, 'another scope does not reuse the live result');
  scanned = 0;
  filterChannelsByQuery(channels, 'alphab', null, { scope: 'live', alsoMatch: count });
  assert.equal(scanned, 3, 'null forces a full scan');
  scanned = 0;
  filterChannelsByQuery(channels, 'alphab', undefined, { alsoMatch: count });
  assert.equal(scanned, 3, 'without a scope nothing is remembered');
});

test('uses the extra matcher and does not narrow from a truncated result', () => {
  const channels = [channel('1', 'One'), channel('2', 'Two'), channel('3', 'Three')];
  const limited = filterChannelsByQuery(channels, 'o', null, { limit: 1 });
  assert.deepEqual(limited.channels.map(item => item.id), ['1']);
  assert.equal(limited.complete, false);
  const extended = filterChannelsByQuery(channels, 'tw', limited);
  assert.deepEqual(extended.channels.map(item => item.id), ['2']);
  const byProgramme = filterChannelsByQuery(channels, 'film', null, { alsoMatch: item => item.id === '3' });
  assert.deepEqual(byProgramme.channels.map(item => item.id), ['3']);
});
