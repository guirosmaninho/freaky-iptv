import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getPlaybackStreamKind, playbackStreamKindOrDefault } from '../src/services/playbackStreamKind';

test('selects a browser playback engine from a channel URL without using credentials or unrelated query parameters', () => {
  assert.equal(getPlaybackStreamKind('https://video.example/live/CHANNEL.M3U8?token=redacted'), 'hls');
  assert.equal(getPlaybackStreamKind('https://video.example/live/channel?format=m3u8'), 'hls');
  assert.equal(getPlaybackStreamKind('https://video.example/live/channel?output=HLS'), 'hls');
  assert.equal(getPlaybackStreamKind('https://video.example/live/index.m3u8/segment'), 'hls');
  assert.equal(getPlaybackStreamKind('https://video.example/play/m3u8/12345'), 'hls');
  assert.equal(getPlaybackStreamKind('https://video.example/clip.mp4?token=redacted#start'), 'native');
  assert.equal(getPlaybackStreamKind('https://video.example/clip.WEBM'), 'native');
  assert.equal(getPlaybackStreamKind('https://video.example/live/channel?token=some.m3u8'), 'mpegts');
  assert.equal(getPlaybackStreamKind('https://video.example/live/channel?sig=abcm3u8def'), 'mpegts');
  assert.equal(getPlaybackStreamKind('https://video.example/live/channel.ts'), 'mpegts');
  assert.equal(getPlaybackStreamKind('https://video.example/live/user/pass/1234'), 'mpegts');
});

test('does not open local files or malformed stream URLs in the secondary player', () => {
  assert.equal(getPlaybackStreamKind('file:///private/recording.mp4'), null);
  assert.equal(getPlaybackStreamKind('not a stream URL'), null);
});

test('the primary player treats unclassified sources as transport streams', () => {
  assert.equal(playbackStreamKindOrDefault('rtmp://video.example/live'), 'mpegts');
  assert.equal(playbackStreamKindOrDefault('https://video.example/live.m3u8'), 'hls');
});
