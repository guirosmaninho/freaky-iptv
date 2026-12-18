import assert from 'node:assert/strict';
import test from 'node:test';
import { applyChannelVisibility, groupKey, hiddenChannelPredicate, toggleHiddenChannel } from '../src/services/channelVisibility';
import { buildPlayableChannelIndex } from '../src/services/channelCollection';
import { decidePlaybackAccess, resolveAutoplayChannel, type PlaybackOrigin } from '../src/services/playbackAccess';
import type { Channel } from '../src/types';

const channel = (id: string, groupTitle: string, name = id): Channel => ({
  id, tvgId: '', name, logoUrl: '', groupTitle, streamUrl: `https://example.test/${id}`, duration: -1, attributes: {}
});

const origins: PlaybackOrigin[] = ['user', 'zap', 'autoplay'];

test('unrestricted channels always play', () => {
  for (const origin of origins) {
    for (const lockEnabled of [false, true]) {
      assert.equal(decidePlaybackAccess({ restricted: false, lockEnabled, unlocked: false, showHidden: false, origin }), 'allow');
    }
  }
});

test('with the lock on, restricted channels need the PIN and autoplay never plays them', () => {
  assert.equal(decidePlaybackAccess({ restricted: true, lockEnabled: true, unlocked: false, showHidden: false, origin: 'user' }), 'unlock');
  assert.equal(decidePlaybackAccess({ restricted: true, lockEnabled: true, unlocked: false, showHidden: false, origin: 'zap' }), 'unlock');
  assert.equal(decidePlaybackAccess({ restricted: true, lockEnabled: true, unlocked: false, showHidden: true, origin: 'autoplay' }), 'deny');
  assert.equal(decidePlaybackAccess({ restricted: true, lockEnabled: true, unlocked: true, showHidden: false, origin: 'user' }), 'allow');
  assert.equal(decidePlaybackAccess({ restricted: true, lockEnabled: true, unlocked: true, showHidden: false, origin: 'autoplay' }), 'allow');
});

test('with the lock off, explicit requests play and autoplay skips hidden channels unless they are shown', () => {
  assert.equal(decidePlaybackAccess({ restricted: true, lockEnabled: false, unlocked: false, showHidden: false, origin: 'user' }), 'allow');
  assert.equal(decidePlaybackAccess({ restricted: true, lockEnabled: false, unlocked: false, showHidden: false, origin: 'autoplay' }), 'deny');
  assert.equal(decidePlaybackAccess({ restricted: true, lockEnabled: false, unlocked: false, showHidden: true, origin: 'autoplay' }), 'allow');
});

test('startup autoplay resolves the last channel against the visible collection only', () => {
  const kids = channel('p1:kids', 'Kids');
  const adult = channel('p1:adult', 'Late');
  const film = channel('p1:film', 'Films', 'Film');
  const all = [kids, adult, film];
  const hiddenChannelIds = toggleHiddenChannel([], 'p1', film, true);
  const visible = applyChannelVisibility(all, {
    playlistId: 'p1', hiddenGroupKeys: [groupKey('p1', 'Late')], hiddenChannelIds, showHidden: false
  });
  const visibleIds = buildPlayableChannelIndex(visible).channelById;
  // The last watched channel is hidden by its group, the next recent one by a channel restriction.
  assert.equal(resolveAutoplayChannel(['p1:adult', 'p1:film', 'p1:kids'], all, visibleIds)?.id, 'p1:kids');
  assert.equal(resolveAutoplayChannel(['p1:adult', 'p1:film'], all, visibleIds), null);
  assert.equal(resolveAutoplayChannel([undefined, ''], all, visibleIds), null);

  // The gate checks again at playback time: a hidden channel is restricted for every origin.
  const restricted = hiddenChannelPredicate('p1', [groupKey('p1', 'Late')], hiddenChannelIds);
  assert.equal(restricted(adult), true);
  assert.equal(restricted(film), true);
  assert.equal(restricted(kids), false);
});
