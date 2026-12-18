import assert from 'node:assert/strict';
import test from 'node:test';
import {
  quantizeLiveTimeline,
  sameLiveTimeline,
  getBufferedSeekTime,
  getForwardTarget,
  getLiveTimeline,
  getRewindTarget,
  isAtLiveEdge,
  LIVE_EDGE_SNAP_SECONDS,
  LIVE_REWIND_DISABLED_HLS_BACK_BUFFER_SECONDS,
  LIVE_REWIND_DISABLED_MPEGTS_MAX_BACKWARD_SECONDS,
  LIVE_REWIND_DISABLED_MPEGTS_MIN_BACKWARD_SECONDS,
  LIVE_REWIND_SECONDS,
  LIVE_REWIND_WINDOW_SECONDS
} from '../src/services/liveTimeshift';
import { applyHlsRuntimeProfile, applyMpegTsRuntimeProfile, buildHlsBufferConfig, buildMpegTsBufferConfig } from '../src/services/playbackStartupPolicy';

const ranges = (...pairs: [number, number][]): TimeRanges => ({
  length: pairs.length,
  start: index => pairs[index][0],
  end: index => pairs[index][1]
});

test('limits the rewind window to locally buffered video and the configured maximum', () => {
  assert.deepEqual(getLiveTimeline(ranges([20, 200]), 150, 195), {
    start: 195 - LIVE_REWIND_WINDOW_SECONDS, end: 195, position: 150
  });
  assert.equal(getLiveTimeline(ranges(), 0, 0), null);
  assert.equal(getLiveTimeline(ranges([20, 24]), 20, 20), null);
});

test('keeps the live slider within the latest buffered edge', () => {
  assert.deepEqual(getLiveTimeline(ranges([40, 100]), 1, 150), {
    start: 40, end: 99.9, position: 40
  });
});

test('seeks to the nearest playable frame across a buffered gap', () => {
  const buffer = ranges([10, 30], [40, 65]);
  assert.equal(getBufferedSeekTime(buffer, 22), 22);
  assert.equal(getBufferedSeekTime(buffer, 30.5), 29.9);
  assert.equal(getBufferedSeekTime(buffer, 38), 40);
  assert.equal(getBufferedSeekTime(buffer, 2), 10);
  assert.equal(getBufferedSeekTime(buffer, 65), 64.9);
  assert.equal(getBufferedSeekTime(ranges(), 22), null);
});

test('holds deliberate delay through adaptive profile changes and restores normal live sync afterwards', () => {
  const hls = { config: buildHlsBufferConfig(0) };
  const mpegTsConfig = buildMpegTsBufferConfig(0);
  const mpegts = { _player_engine: { _config: mpegTsConfig } };

  applyHlsRuntimeProfile(hls, 1, 2, true);
  applyMpegTsRuntimeProfile(mpegts, 1, 2, true);
  assert.equal(hls.config.maxLiveSyncPlaybackRate, 1);
  assert.equal(hls.config.liveMaxLatencyDuration, Infinity);
  assert.equal(mpegTsConfig.liveSync, false);
  assert.equal(mpegTsConfig.liveBufferLatencyChasing, false);
  assert.equal(mpegTsConfig.liveSyncTargetLatency, 10);

  applyHlsRuntimeProfile(hls, 1);
  applyMpegTsRuntimeProfile(mpegts, 1);
  assert.ok(hls.config.maxLiveSyncPlaybackRate > 1);
  assert.ok(Number.isFinite(hls.config.liveMaxLatencyDuration));
  assert.equal(mpegTsConfig.liveSync, true);
  assert.equal(mpegTsConfig.liveBufferLatencyChasing, true);
});

test('computes rewind targets and detects live-edge scrubbing thresholds', () => {
  const timeline = { start: 40, end: 100, position: 100 };
  assert.equal(getRewindTarget(timeline), 100 - LIVE_REWIND_SECONDS);
  assert.equal(getRewindTarget({ start: 40, end: 100, position: 44 }), 40);
  assert.equal(getRewindTarget({ start: 40, end: 100, position: 40.5 }), null);
  assert.equal(getRewindTarget(timeline, 0), null);

  assert.equal(isAtLiveEdge(timeline, 100), true);
  assert.equal(isAtLiveEdge(timeline, 100 - LIVE_EDGE_SNAP_SECONDS), true);
  assert.equal(isAtLiveEdge(timeline, 100 - LIVE_EDGE_SNAP_SECONDS - 0.1), false);
  assert.equal(isAtLiveEdge(timeline, Number.NaN), false);

  assert.deepEqual(getForwardTarget({ start: 40, end: 100, position: 70 }), { position: 80, goLive: false });
  assert.deepEqual(getForwardTarget({ start: 40, end: 100, position: 90 }), { position: 100, goLive: true });
  assert.deepEqual(getForwardTarget({ start: 40, end: 100, position: 95 }), { position: 100, goLive: true });
  assert.deepEqual(getForwardTarget({ start: 40, end: 100, position: 89.6 }), { position: 99.6, goLive: true });
  assert.equal(getForwardTarget(timeline, 0), null);
});

test('drops back-buffer cache and disables delayed playback when live rewind is turned off', () => {
  const hlsEnabled = buildHlsBufferConfig(0, true, true);
  assert.equal(hlsEnabled.backBufferLength, LIVE_REWIND_WINDOW_SECONDS);
  assert.equal(hlsEnabled.maxLiveSyncPlaybackRate, 1);

  const hlsDisabled = buildHlsBufferConfig(0, true, false);
  assert.equal(hlsDisabled.backBufferLength, LIVE_REWIND_DISABLED_HLS_BACK_BUFFER_SECONDS);
  assert.ok(hlsDisabled.maxLiveSyncPlaybackRate > 1);
  assert.ok(Number.isFinite(hlsDisabled.liveMaxLatencyDuration));

  const mpegTsEnabled = buildMpegTsBufferConfig(0, true);
  assert.equal(mpegTsEnabled.autoCleanupMaxBackwardDuration, LIVE_REWIND_WINDOW_SECONDS);
  assert.equal(mpegTsEnabled.autoCleanupMinBackwardDuration, LIVE_REWIND_WINDOW_SECONDS - 30);

  const mpegTsDisabled = buildMpegTsBufferConfig(0, false);
  assert.equal(mpegTsDisabled.autoCleanupMaxBackwardDuration, LIVE_REWIND_DISABLED_MPEGTS_MAX_BACKWARD_SECONDS);
  assert.equal(mpegTsDisabled.autoCleanupMinBackwardDuration, LIVE_REWIND_DISABLED_MPEGTS_MIN_BACKWARD_SECONDS);

  const hls = { config: buildHlsBufferConfig(0, true, true) };
  const mpegTsRuntime = buildMpegTsBufferConfig(0, true);
  const mpegts = { _player_engine: { _config: mpegTsRuntime } };
  applyHlsRuntimeProfile(hls, 1, 2, true, false);
  applyMpegTsRuntimeProfile(mpegts, 1, 2, true, false);
  assert.equal(hls.config.backBufferLength, LIVE_REWIND_DISABLED_HLS_BACK_BUFFER_SECONDS);
  assert.ok(hls.config.maxLiveSyncPlaybackRate > 1);
  assert.equal(mpegTsRuntime.autoCleanupMaxBackwardDuration, LIVE_REWIND_DISABLED_MPEGTS_MAX_BACKWARD_SECONDS);
  assert.equal(mpegTsRuntime.autoCleanupMinBackwardDuration, LIVE_REWIND_DISABLED_MPEGTS_MIN_BACKWARD_SECONDS);
  assert.equal(mpegTsRuntime.liveSync, true);
  assert.equal(mpegTsRuntime.liveBufferLatencyChasing, true);
});

test('quantizes the displayed live timeline so sub-step clock changes do not re-render', () => {
  const a = quantizeLiveTimeline({ start: 10.01, end: 130.12, position: 125.06 });
  const b = quantizeLiveTimeline({ start: 10.04, end: 130.1, position: 125.1 });
  assert.deepEqual(a, { start: 10, end: 130, position: 125 });
  assert.equal(sameLiveTimeline(a, b), true);
  assert.equal(sameLiveTimeline(a, quantizeLiveTimeline({ start: 10, end: 130.5, position: 125 })), false);
  assert.equal(sameLiveTimeline(null, null), true);
  assert.equal(sameLiveTimeline(a, null), false);
});
