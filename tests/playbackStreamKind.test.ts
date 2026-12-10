import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getPlaybackStreamKind } from '../src/services/playbackStreamKind';

test('selects a browser playback engine from a channel URL without using credentials or unrelated query parameters', () => {
  assert.equal(getPlaybackStreamKind('https://video.example/live/CHANNEL.M3U8?token=redacted'), 'hls');
  assert.equal(getPlaybackStreamKind('https://video.example/live/channel?format=m3u8'), 'hls');
  assert.equal(getPlaybackStreamKind('https://video.example/clip.mp4?token=redacted#start'), 'native');
  assert.equal(getPlaybackStreamKind('https://video.example/live/channel?token=some.m3u8'), 'mpegts');
  assert.equal(getPlaybackStreamKind('https://video.example/live/channel.ts'), 'mpegts');
});

test('does not open local files or malformed stream URLs in the secondary player', () => {
  assert.equal(getPlaybackStreamKind('file:///private/recording.mp4'), null);
  assert.equal(getPlaybackStreamKind('not a stream URL'), null);
});
