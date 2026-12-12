import assert from 'node:assert/strict';
import { it } from 'node:test';
import { normalizeXtreamSource, rememberPlaylistChannel, scopePlaylistChannelId } from '../src/services/playlistSources';

it('preserves existing channel IDs and distinguishes the same stream on a second playlist', () => {
  assert.equal(scopePlaylistChannelId('legacy', 'abc'), 'abc');
  assert.equal(scopePlaylistChannelId('sports', 'abc'), 'sports:abc');
  assert.equal(scopePlaylistChannelId('news', 'abc'), 'news:abc');
});

it('limits recents per playlist and retains the other playlist’s recent channels', () => {
  const sports = Array.from({ length: 24 }, (_, i) => `sports:${i}`);
  assert.deepEqual(rememberPlaylistChannel(['main', ...sports], 'sports:24'), [
    'sports:24', 'main', ...sports.slice(0, 23)
  ]);
  assert.deepEqual(rememberPlaylistChannel(['sports:1', 'news:1', 'sports:2'], 'sports:2'), [
    'sports:2', 'sports:1', 'news:1'
  ]);
});

it('separates Xtream cache identities and respects custom XMLTV sources', () => {
  const profile = normalizeXtreamSource({
    id: 'one', name: 'Test', playlistUrl: '', epgUrl: '',
    serverUrl: 'https://provider.invalid/base/', username: 'test user', password: 'a&b'
  });
  assert.equal(profile.epgUrl, 'https://provider.invalid/base/xmltv.php?username=test+user&password=a%26b');
  assert.doesNotMatch(profile.playlistUrl, /provider|user|password/);
  assert.notEqual(normalizeXtreamSource({ ...profile, container: 'm3u8' }).playlistUrl, profile.playlistUrl);
  assert.notEqual(normalizeXtreamSource({ ...profile, id: 'two' }).playlistUrl, profile.playlistUrl);
  const epgOverride = 'https://guide.invalid/guide.xml';
  assert.equal(normalizeXtreamSource({ ...profile, epgOverride }).epgUrl, epgOverride);
});
