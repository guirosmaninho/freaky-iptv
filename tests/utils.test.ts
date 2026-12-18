import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { contentHash, getChannelBaseName, getChannelBaseNamePreserveCase, getChannelQualityLabel, sha256Short } from '../src/services/utils';

test('sha256Short matches SHA-256 for text without surrogates, across block boundaries', () => {
  const samples = ['', 'a', 'news.pt|https://streams.invalid/1.ts', 'Canal Ação ✓ 東京', 'x'.repeat(55), 'y'.repeat(56),
    'z'.repeat(64), 'é'.repeat(300)];
  for (const value of samples) {
    assert.equal(sha256Short(value), createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 16), value.slice(0, 20));
  }
});

test('sha256Short keeps the historical per-code-unit encoding for surrogates', () => {
  // Persisted channel and history ids depend on these exact values.
  assert.equal(sha256Short('📺 Canal'), '3698a0488ff12d02');
  assert.equal(sha256Short('\uD83D'), '7586f70fb89addbc');
  assert.equal(sha256Short('a\uDC00b'), 'b9c1f778664338e8');
  assert.equal(sha256Short(`${'x'.repeat(200)}🎬`), '4d273da5f4e2351e');
});

test('contentHash is a stable 16-digit fingerprint', () => {
  assert.match(contentHash('abc'), /^[0-9a-f]{16}$/);
  assert.equal(contentHash('abc'), contentHash('abc'));
  assert.notEqual(contentHash('abc'), contentHash('abd'));
  assert.notEqual(contentHash(''), contentHash('\u0000'));
});

test('quality stripping keeps sequential keyword semantics and memoises per mapping set', () => {
  const mappings = { HD: 'hd tv, hd', FHD: 'full hd, fhd' };
  // Results must equal the pre-memoisation implementation (checked against it when written).
  assert.equal(getChannelBaseName('News Full HD', { FHD: 'full hd', HD: 'hd' }), 'news');
  assert.equal(getChannelBaseName('PT: News (HD)', mappings), 'news');
  assert.equal(getChannelBaseName('Música HD | ', mappings), 'musica');
  assert.equal(getChannelBaseNamePreserveCase('PT - Música HD', mappings), 'Música');
  assert.equal(getChannelBaseNamePreserveCase('PT - Música HD', { ...mappings }), 'Música');
  assert.equal(getChannelBaseName('HDTV Channel', mappings), 'hdtv channel');
  assert.equal(getChannelBaseName('Kanal ＨＤ', { HD: 'ｈｄ' }), 'kanal');
  assert.equal(getChannelQualityLabel('News 1080p'), 'FHD');
  assert.equal(getChannelQualityLabel('News'), 'Source');
});
