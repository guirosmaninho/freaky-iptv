import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sha256Short } from '../src/services/utils';
import { channelEngineKey, createEngineAttempt, ENGINES, enginePreference, frameTimedOut, pinEngine } from '../src/services/engineFallback';

function fixture() {
  const values = new Map<string, string>();
  const store = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); }
  };
  const key = channelEngineKey('first', '42');
  const attempt = () => createEngineAttempt(key, ENGINES, 'auto', store);
  return { key, store, attempt, values };
}

test('makes one ordered pass through available engines and stops on exhaustion', () => {
  const { attempt, key, store } = fixture();
  const run = attempt();
  assert.equal(run.engine, 'direct');
  assert.equal(run.fail(), 'ffmpeg');
  assert.equal(run.fail(), 'libvlc');
  assert.equal(run.fail(), null);
  assert.equal(run.fail(), null);
  const limited = createEngineAttempt(key, ['libvlc', 'direct'], 'auto', store);
  assert.equal(limited.engine, 'direct');
  assert.equal(limited.fail(), 'libvlc');
  assert.equal(createEngineAttempt(key, [], 'auto', store).engine, null);
});

test('times out at eight seconds only when there is no decoded frame', () => {
  assert.equal(frameTimedOut(7999, false), false);
  assert.equal(frameTimedOut(8000, false), true);
  assert.equal(frameTimedOut(8000, true), false);
});

test('scopes hashed keys by source, normalizes URLs and stores no provider data', () => {
  const { values, store } = fixture();
  const key = channelEngineKey('a', 'HTTPS://EXAMPLE.INVALID:443/pass?token=private#t=1');
  assert.equal(key, channelEngineKey('a', 'https://example.invalid/pass?token=private'));
  assert.notEqual(key, channelEngineKey('b', 'https://example.invalid/pass?token=private'));
  pinEngine(key, 'libvlc', store);
  assert.doesNotMatch(JSON.stringify([...values]), /example|private|token|pass/i);
});

test('invalidates an auto choice after two consecutive failures and learns its replacement', () => {
  const { attempt, store, key } = fixture();
  const initial = attempt();
  initial.fail();
  initial.success();
  const retry = attempt();
  assert.equal(retry.engine, 'ffmpeg');
  assert.equal(retry.fail(), 'direct');
  retry.success();
  assert.equal(enginePreference(key, store)?.consecutiveFailures, 1);
  const second = attempt();
  assert.equal(second.engine, 'ffmpeg');
  assert.equal(second.fail(), 'direct');
  assert.equal(enginePreference(key, store), null);
  second.success();
  assert.equal(attempt().engine, 'direct');
});

test('successful playback resets the remembered failure count', () => {
  const { attempt, store, key } = fixture();
  attempt().success();
  attempt().fail();
  attempt().success();
  assert.equal(enginePreference(key, store)?.consecutiveFailures, 0);
});

test('respects manual pins above the global engine and protects them from stale callbacks', () => {
  const { attempt, store, key } = fixture();
  const stale = attempt();
  pinEngine(key, 'libvlc', store);
  stale.success();
  const pinned = createEngineAttempt(key, ENGINES, 'ffmpeg', store);
  assert.equal(pinned.engine, 'libvlc');
  assert.equal(pinned.fail(), null);
  assert.equal(enginePreference(key, store)?.mode, 'manual');
  pinEngine(key, 'auto', store);
  assert.equal(enginePreference(key, store), null);
  const global = createEngineAttempt(key, ENGINES, 'ffmpeg', store);
  assert.equal(global.engine, 'ffmpeg');
  assert.equal(global.fail(), null);
});

test('uses hardware conversion after a direct video failure and remembers it after the first frame', () => {
  const { attempt, key, store } = fixture();
  const run = attempt();
  assert.equal(run.fail('video'), 'ffmpeg');
  assert.equal(run.ffmpegMode, 'hardware');
  assert.equal(enginePreference(key, store), null);
  run.success();
  const retry = attempt();
  assert.equal(retry.engine, 'ffmpeg');
  assert.equal(retry.ffmpegMode, 'hardware');
  pinEngine(key, 'ffmpeg', store);
  assert.equal(attempt().ffmpegMode, 'hardware');
});

test('keeps FFmpeg copy for ordinary fallback and only makes one pass when conversion fails', () => {
  const { attempt } = fixture();
  const audio = attempt();
  assert.equal(audio.fail(), 'ffmpeg');
  assert.equal(audio.ffmpegMode, 'copy');
  const video = attempt();
  assert.equal(video.fail('video'), 'ffmpeg');
  assert.equal(video.fail(), 'libvlc');
  assert.equal(video.fail(), null);
});

test('imports a working legacy hardware preference once without bypassing a manual pin', () => {
  const { store, key, values } = fixture();
  const url = 'https://example.invalid/fixture.ts';
  // The legacy per-URL cache written by earlier versions.
  store.setItem('freaky-playback-engine-cache-v1', JSON.stringify([
    { urlHash: sha256Short(url), engine: 'proxy-hardware', rememberedAt: Date.now() }
  ]));
  const start = () => createEngineAttempt(key, ENGINES, 'auto', store, url);
  pinEngine(key, 'direct', store);
  assert.equal(start().engine, 'direct');
  pinEngine(key, 'auto', store);
  const first = start();
  assert.equal(first.engine, 'ffmpeg');
  assert.equal(first.ffmpegMode, 'hardware');
  assert.doesNotMatch(JSON.stringify([...values]), /fixture|example/);
  first.fail();
  start().fail();
  assert.equal(start().engine, 'direct');
});
