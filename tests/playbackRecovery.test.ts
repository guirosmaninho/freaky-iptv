import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createLiveRecovery, nextQualityChannel, playbackVariantKey, preferredQualityChannel, qualityChoice, qualityGroupKey, rememberQuality
} from '../src/services/playbackRecovery';
import { channelEngineKey, createEngineAttempt, ENGINES, enginePreference, migrateEnginePreference, pinEngine } from '../src/services/engineFallback';
import type { Channel } from '../src/types';

function fixture() {
  const values = new Map<string, string>();
  const store = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); }
  };
  const variants: Channel[] = ['FHD', 'HD', 'SD', 'Backup'].map((quality, index) => ({
    id: 'id' + index, name: 'Demo ' + quality, groupTitle: 'Test', duration: -1,
    tvgId: '', logoUrl: '', attributes: {}, streamUrl: 'https://example.invalid/' + index + '.ts?token=sample'
  }));
  for (const variant of variants) variant.variants = variants;
  const [fhd, hd, sd, backup] = variants;
  const groupKey = qualityGroupKey('source', fhd);
  return { values, store, fhd, hd, sd, backup, groupKey };
}

test('reuses preferences across credential and token rotations while keeping source and stream identity', () => {
  const a = channelEngineKey('s1', 'HTTPS://example.invalid/live/a/b/123.ts?token=old&channel=1&quality=hd#part');
  const b = channelEngineKey('s1', 'https://example.invalid/live/c/d/123.ts?quality=hd&channel=1&sig=new&expires=99');
  assert.equal(a, b);
  assert.notEqual(a, channelEngineKey('s2', 'https://example.invalid/live/a/b/123.ts?channel=1&quality=hd'));
  assert.notEqual(a, channelEngineKey('s1', 'https://example.invalid/live/a/b/123.ts?channel=2&quality=hd'));
  assert.notEqual(a, channelEngineKey('s1', 'https://example.invalid/live/a/b/123.ts?channel=1&quality=sd'));
});

test('migrates manual pins from exact URL hashes, including when smart learning is disabled', () => {
  const { store, fhd } = fixture();
  const old = channelEngineKey('s', fhd.streamUrl, true);
  const key = playbackVariantKey('s', fhd);
  assert.notEqual(old, key);
  pinEngine(old, 'ffmpeg', store);
  migrateEnginePreference(key, old, store);
  assert.equal(enginePreference(old, store), null);
  const pinned = createEngineAttempt(key, ENGINES, 'auto', store, undefined, false);
  assert.equal(pinned.engine, 'ffmpeg');
  assert.equal(pinned.fail(), null);
  assert.equal(enginePreference(key, store)?.mode, 'manual');
});

test('only learns recognised codecs, never sensitive arbitrary metadata, and can disable learning', () => {
  const { store, values } = fixture();
  const run = createEngineAttempt('key', ENGINES, 'auto', store);
  run.fail('video');
  run.success({ videoCodec: 'avc1.42E01E', audioCodec: 'https://example.invalid/?password=secret' });
  assert.equal(enginePreference('key', store)?.videoCodec, 'avc1.42E01E');
  assert.doesNotMatch(JSON.stringify([...values]), /password|example|secret/);
  const disabled = createEngineAttempt('key', ENGINES, 'auto', store, undefined, false);
  assert.equal(disabled.engine, 'direct');
  disabled.success();
  assert.equal(enginePreference('key', store)?.engine, 'ffmpeg');
});

test('steps down once per distinct variant, stops at backup and leaves archive requests unchanged', () => {
  const { fhd, hd, sd, backup } = fixture();
  assert.equal(nextQualityChannel('source', fhd), hd);
  assert.equal(nextQualityChannel('source', hd), sd);
  assert.equal(nextQualityChannel('source', sd), backup);
  assert.equal(nextQualityChannel('source', backup), null);
  const duplicate = { ...hd, streamUrl: fhd.streamUrl.replace('sample', 'updated') };
  assert.equal(nextQualityChannel('source', { ...fhd, variants: [fhd, duplicate, sd] }), sd);
  assert.equal(nextQualityChannel('source', { ...fhd, archive: {} as Channel['archive'] }), null);
});

test('remembers the last decoded quality per source, isolates pins and offers a reset', () => {
  const { store, fhd, hd, sd, groupKey, values } = fixture();
  const choose = (source = 'source', auto = true) => preferredQualityChannel(source, fhd, undefined, auto, store);
  assert.equal(groupKey, qualityGroupKey('source', hd));
  rememberQuality(groupKey, playbackVariantKey('source', hd), 'auto', store);
  assert.equal(choose(), hd);
  assert.equal(choose('source', false), fhd);
  assert.equal(choose('other'), fhd);
  rememberQuality(groupKey, playbackVariantKey('source', sd), 'manual', store);
  rememberQuality(groupKey, playbackVariantKey('source', hd), 'auto', store);
  assert.equal(choose(), sd);
  assert.equal(choose('source', false), sd);
  assert.doesNotMatch(JSON.stringify([...values]), /example|token|sample|demo/i);
  rememberQuality(groupKey, null, 'auto', store);
  assert.equal(choose(), fhd);
  assert.equal(qualityChoice(groupKey, store), null);
});

test('does not retry a dead startup, limits repeated short disconnects and rearms after stable playback', () => {
  const run = createLiveRecovery();
  assert.equal(run.reconnectDelay(), null);
  run.playing(0, 0);
  assert.equal(run.reconnectDelay(), 1000);
  run.playing(2000, 0);
  assert.equal(run.reconnectDelay(), 3000);
  run.playing(6000, 0);
  assert.equal(run.reconnectDelay(), null);
  run.playing(7000, 0);
  assert.equal(run.frozen(97_000, 90, false), false);
  assert.equal(run.reconnectDelay(), 1000);
});

test('detects frozen playback after 12 seconds while allowing seeks, intentional pauses and adaptive buffering', () => {
  const run = createLiveRecovery();
  run.playing(0, 1);
  assert.equal(run.frozen(8000, 1, false), false);
  assert.equal(run.frozen(15_000, 1, true), false);
  assert.equal(run.frozen(21_000, 1, false), false);
  assert.equal(run.frozen(25_000, 2, false), false);
  assert.equal(run.frozen(37_000, 2, false), true);
});

test('only downgrades on three recent interruptions within one minute', () => {
  const run = createLiveRecovery();
  assert.equal(run.stalled(100), false);
  assert.equal(run.stalled(201), false);
  assert.equal(run.stalled(65_000), false);
  assert.equal(run.stalled(72_000), false);
  assert.equal(run.stalled(77_000), true);
});
