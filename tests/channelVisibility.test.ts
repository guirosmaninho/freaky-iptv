import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyChannelVisibility, buildGroupEntries, channelRestrictionKey, groupKey, hiddenChannelPredicate, mergeVisibilityPatch, moveGroup,
  restrictionKeysForChannel, toggleHiddenChannel, visibleCategories, VISIBILITY_LIMITS, VisibilityLimitError, type ChannelVisibilityLists
} from '../src/services/channelVisibility';
import { parseM3U } from '../src/services/m3uParser';
import { groupPreferenceKey } from '../src/services/settingsValidation';
import type { Channel } from '../src/types';

const channel = (id: string, groupTitle: string, variants?: Channel[]): Channel => ({
  id, tvgId: '', name: id, logoUrl: '', groupTitle, streamUrl: `https://example.test/${id}`, duration: -1, attributes: {},
  ...(variants && { variants })
});

const channels = [
  channel('p1:a', 'News'), channel('p1:b', 'Sport'), channel('p1:c', 'News'), channel('p1:d', 'Kids'), channel('p1:e', '')
];

test('group keys are source scoped and match the settings key format', () => {
  assert.equal(groupKey('p1', 'News'), 'p1\nNews');
  assert.equal(groupKey('p1', 'News'), groupPreferenceKey('p1', 'News'));
  assert.notEqual(groupKey('p1', 'News'), groupKey('p2', 'News'));
});

test('builds group entries in user order, then natural order, with counts and hidden flags', () => {
  const entries = buildGroupEntries(channels, 'p1', [groupKey('p1', 'Kids'), groupKey('p2', 'News')], [groupKey('p1', 'Sport'), 'p1\nMissing', groupKey('p2', 'News')]);
  assert.deepEqual(entries, [
    { key: 'p1\nSport', title: 'Sport', hidden: false, count: 1 },
    { key: 'p1\nKids', title: 'Kids', hidden: true, count: 1 },
    { key: 'p1\nNews', title: 'News', hidden: false, count: 2 }
  ]);
  assert.deepEqual(visibleCategories(entries, false), ['All channels', 'Sport', 'News']);
  assert.deepEqual(visibleCategories(entries, true), ['All channels', 'Sport', 'Kids', 'News']);
});

const key = (id: string) => channelRestrictionKey('p1', { tvgId: '', name: id });

test('returns the same collection when nothing is hidden or hidden items are shown', () => {
  const none = { playlistId: 'p1', hiddenGroupKeys: [], hiddenChannelIds: [], showHidden: false };
  assert.equal(applyChannelVisibility(channels, none), channels);
  const shown = { playlistId: 'p1', hiddenGroupKeys: [groupKey('p1', 'News')], hiddenChannelIds: [key('p1:b')], showHidden: true };
  assert.equal(applyChannelVisibility(channels, shown), channels);
  const otherSource = { playlistId: 'p1', hiddenGroupKeys: [groupKey('p2', 'News')], hiddenChannelIds: [], showHidden: false };
  assert.equal(applyChannelVisibility(channels, otherSource), channels);
  const otherSourceChannel = {
    playlistId: 'p1', hiddenGroupKeys: [], hiddenChannelIds: [channelRestrictionKey('p2', channels[0])], showHidden: false
  };
  assert.equal(applyChannelVisibility(channels, otherSourceChannel), channels);
});

test('hides groups of the active source and channels by any variant restriction', () => {
  const hd = channel('p1:x-hd', 'Movies');
  const grouped = channel('p1:x', 'Movies', [channel('p1:x', 'Movies'), hd]);
  const list = [...channels, grouped];
  const visible = applyChannelVisibility(list, {
    playlistId: 'p1', hiddenGroupKeys: [groupKey('p1', 'News')], hiddenChannelIds: [key('p1:x-hd'), key('p1:d')], showHidden: false
  });
  assert.deepEqual(visible.map(item => item.id), ['p1:b', 'p1:e']);
  assert.deepEqual(restrictionKeysForChannel('p1', grouped), [key('p1:x'), key('p1:x-hd')]);
  assert.deepEqual(restrictionKeysForChannel('p1', channels[0]), [key('p1:a')]);
});

test('restriction keys are source scoped, use the tvg-id or the normalised name and ignore stream URLs', () => {
  assert.equal(channelRestrictionKey('p1', { tvgId: 'news.pt', name: 'News HD' }), 'p1\ntvg:news.pt');
  assert.equal(channelRestrictionKey('p1', { tvgId: '', name: '  Новости   HD ' }), 'p1\nname:новости hd');
  assert.notEqual(channelRestrictionKey('p1', { tvgId: 'a', name: '' }), channelRestrictionKey('p2', { tvgId: 'a', name: '' }));
  const long = channelRestrictionKey('p1', { tvgId: 'x'.repeat(5000), name: '' });
  assert.ok(long.startsWith('p1\nsha:') && long.length <= 1024);
});

test('a hidden channel stays hidden when its stream token changes', () => {
  const download = (token: string) => parseM3U(
    `#EXTM3U\n#EXTINF:-1 tvg-id="adult.one" group-title="Films",Adult One\nhttps://provider.test/live/1.ts?token=${token}\n` +
    `#EXTINF:-1 group-title="Films",Late Film\nhttps://provider.test/live/2.ts?token=${token}\n` +
    `#EXTINF:-1 group-title="Films",Cartoons\nhttps://provider.test/live/3.ts?token=${token}\n`,
    'https://provider.test/list.m3u'
  ).channels;
  const before = download('aaa');
  let hidden: string[] = [];
  hidden = toggleHiddenChannel(hidden, 'p1', before[0], true);
  hidden = toggleHiddenChannel(hidden, 'p1', before[1], true);
  const after = download('bbb');
  assert.notEqual(after[0].id, before[0].id, 'fixture: the channel id follows the stream URL');
  const visible = applyChannelVisibility(after, { playlistId: 'p1', hiddenGroupKeys: [], hiddenChannelIds: hidden, showHidden: false });
  assert.deepEqual(visible.map(item => item.name), ['Cartoons']);
});

test('moves a group within the full order and ignores moves past either end', () => {
  const entries = buildGroupEntries(channels, 'p1', [], []);
  assert.deepEqual(entries.map(entry => entry.title), ['Kids', 'News', 'Sport']);
  assert.deepEqual(moveGroup(entries, 'p1\nSport', -1), ['p1\nKids', 'p1\nSport', 'p1\nNews']);
  assert.deepEqual(moveGroup(entries, 'p1\nKids', -1), ['p1\nKids', 'p1\nNews', 'p1\nSport']);
  assert.deepEqual(moveGroup(entries, 'p1\nSport', 1), ['p1\nKids', 'p1\nNews', 'p1\nSport']);
});

test('merges a group change for the active playlist and keeps other playlists', () => {
  const current = {
    hiddenGroupKeys: ['p1\nNews', 'p2\nNews'],
    groupOrder: ['p2\nKids', 'p1\nSport', 'p1\nNews'],
    hiddenChannelIds: ['p1\nname:a', 'p2\nname:a']
  };
  assert.deepEqual(mergeVisibilityPatch(current, { groupVisibility: { key: 'p1\nKids', hidden: true } }, 'p1'),
    { hiddenGroupKeys: ['p1\nNews', 'p2\nNews', 'p1\nKids'] });
  assert.deepEqual(mergeVisibilityPatch(current, { groupVisibility: { key: 'p1\nNews', hidden: false } }, 'p1'), { hiddenGroupKeys: ['p2\nNews'] });
  assert.deepEqual(mergeVisibilityPatch(current, { groupVisibility: { key: 'p2\nKids', hidden: true } }, 'p1'), {});
  assert.deepEqual(mergeVisibilityPatch(current, { groupOrder: ['p1\nNews', 'p1\nSport'] }, 'p1'), { groupOrder: ['p2\nKids', 'p1\nNews', 'p1\nSport'] });
  assert.deepEqual(mergeVisibilityPatch(current, {}, 'p1'), {});
});

test('hiding a group keeps the restriction of a group missing from the current download', () => {
  // "Adults" is hidden but absent from today's download.
  let lists: ChannelVisibilityLists = { hiddenGroupKeys: [groupKey('p1', 'Adults')], groupOrder: [groupKey('p1', 'Adults'), groupKey('p1', 'Sport')], hiddenChannelIds: [] };
  const entries = buildGroupEntries(channels, 'p1', lists.hiddenGroupKeys, lists.groupOrder);
  assert.equal(entries.some(entry => entry.title === 'Adults'), false);
  lists = { ...lists, ...mergeVisibilityPatch(lists, { groupVisibility: { key: groupKey('p1', 'Kids'), hidden: true } }, 'p1') };
  lists = { ...lists, ...mergeVisibilityPatch(lists, { groupOrder: moveGroup(entries, groupKey('p1', 'Sport'), 1) }, 'p1') };
  assert.deepEqual(lists.hiddenGroupKeys, [groupKey('p1', 'Adults'), groupKey('p1', 'Kids')]);
  assert.ok(lists.groupOrder.includes(groupKey('p1', 'Adults')));
  const returned = [...channels, channel('p1:z', 'Adults')];
  const visible = applyChannelVisibility(returned, { playlistId: 'p1', ...lists, showHidden: false });
  assert.equal(visible.some(item => item.groupTitle === 'Adults'), false);
});

test('refuses to hide past the host limit instead of evicting existing restrictions', () => {
  const full = Array.from({ length: VISIBILITY_LIMITS.hiddenChannelIds }, (_, index) => `p2\nname:${index}`);
  assert.throws(() => toggleHiddenChannel(full, 'p1', channel('p1:new', 'News'), true), VisibilityLimitError);
  // Showing a channel again still works at the limit.
  const atLimit = [...full.slice(1), key('p1:new')];
  assert.equal(toggleHiddenChannel(atLimit, 'p1', channel('p1:new', 'News'), false).length, VISIBILITY_LIMITS.hiddenChannelIds - 1);
  const groups = Array.from({ length: VISIBILITY_LIMITS.hiddenGroupKeys }, (_, index) => `p2\nGroup ${index}`);
  assert.throws(() => mergeVisibilityPatch({ hiddenGroupKeys: groups, groupOrder: [], hiddenChannelIds: [] },
    { groupVisibility: { key: 'p1\nNews', hidden: true } }, 'p1'), (error: unknown) =>
    error instanceof VisibilityLimitError && error.list === 'hiddenGroupKeys');
});

test('hides and shows a channel with its variants and recognises hidden channels', () => {
  const grouped = channel('p1:x', 'Movies', [channel('p1:x', 'Movies'), channel('p1:x-hd', 'Movies')]);
  const hidden = toggleHiddenChannel([key('p1:a')], 'p1', grouped, true);
  assert.deepEqual(hidden, [key('p1:a'), key('p1:x'), key('p1:x-hd')]);
  assert.deepEqual(toggleHiddenChannel(hidden, 'p1', grouped, false), [key('p1:a')]);
  const isHidden = hiddenChannelPredicate('p1', [groupKey('p1', 'News')], [key('p1:x-hd')]);
  assert.equal(isHidden(grouped), true);
  assert.equal(isHidden(channels[0]), true);
  assert.equal(isHidden(channels[1]), false);
  assert.equal(isHidden(channels[4]), false);
});
