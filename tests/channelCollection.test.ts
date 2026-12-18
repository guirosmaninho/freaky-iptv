import assert from 'node:assert/strict';
import test from 'node:test';
import {
  attachPlaybackVariants, buildCategoryList, buildPlayableChannelIndex, getChannelVariantIds, groupChannelsByQuality,
  isChannelFavorite
} from '../src/services/channelCollection';
import type { Channel } from '../src/types';

const channel = (id: string, name: string, groupTitle = 'News', streamUrl = `https://streams.invalid/${id}`): Channel => ({
  id, name, groupTitle, streamUrl, tvgId: '', logoUrl: '', duration: -1, attributes: {}
});

test('groups quality variants by group and base name, best quality first and stable within a quality', () => {
  const raw = [
    channel('sd', 'PT: News SD'), channel('fhd', 'PT: News FHD'), channel('hd-a', 'News HD'), channel('hd-b', 'News 720p'),
    channel('other-group', 'News HD', 'Sport'), channel('copy', 'Copy', 'News', 'https://streams.invalid/fhd'),
    channel('plain', 'Weather')
  ];
  const grouped = groupChannelsByQuality(raw);
  assert.deepEqual(grouped.map(item => item.id), ['fhd', 'other-group', 'plain']);
  const news = grouped[0];
  assert.deepEqual(news.variants?.map(item => item.id), ['fhd', 'hd-a', 'hd-b', 'sd']);
  assert.equal(news.variants?.[0], news);
  for (const variant of news.variants || []) {
    assert.equal(variant.variants, news.variants);
    assert.equal(variant.contentRevision, news.contentRevision);
  }
  assert.match(news.contentRevision || '', /^[0-9a-f]{16}$/);
  // The raw collection is never mutated.
  assert.equal(raw[0].variants, undefined);
  assert.equal(raw[0].contentRevision, undefined);
});

test('content revisions change with rendered details only', () => {
  const first = groupChannelsByQuality([channel('a', 'News HD')])[0].contentRevision;
  assert.equal(groupChannelsByQuality([channel('a', 'News HD')])[0].contentRevision, first);
  assert.notEqual(groupChannelsByQuality([{ ...channel('a', 'News HD'), logoUrl: 'https://logos.invalid/a.png' }])[0].contentRevision, first);
});

test('indexes, favourites and playback variants resolve every variant id', () => {
  const grouped = groupChannelsByQuality([channel('hd', 'News HD'), channel('sd', 'News SD'), channel('w', 'Weather', 'Info')]);
  assert.deepEqual(buildCategoryList(grouped), ['All channels', 'Info', 'News']);
  assert.deepEqual(getChannelVariantIds(grouped[0]), ['hd', 'sd']);
  assert.equal(isChannelFavorite(grouped[0], new Set(['sd'])), true);
  assert.equal(isChannelFavorite(grouped[1], new Set(['sd'])), false);
  const { channelById, indexById } = buildPlayableChannelIndex(grouped);
  assert.equal(channelById.get('sd'), grouped[0]);
  assert.equal(indexById.get('w'), 1);
  const attached = attachPlaybackVariants(channel('sd', 'News SD'), grouped);
  assert.equal(attached.id, 'sd');
  assert.equal(attached.variants, grouped[0].variants);
  const single = channel('w', 'Weather', 'Info');
  assert.equal(attachPlaybackVariants(single, grouped), single);
});
