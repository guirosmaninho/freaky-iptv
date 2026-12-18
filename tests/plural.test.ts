import assert from 'node:assert/strict';
import test from 'node:test';
import { plural, pluralCategory, pluralKey } from '../src/services/plural';

const forms = { one: '{count} channel', other: '{count} channels' };

test('selects CLDR plural forms per locale and formats the count', () => {
  assert.equal(plural('en-US', 1, forms), '1 channel');
  assert.equal(plural('en-US', 0, forms), '0 channels');
  assert.equal(plural('en-US', 12345, forms), '12,345 channels');
  assert.equal(plural('pt-PT', 1, { one: '{count} canal', other: '{count} canais' }), '1 canal');
  assert.equal(plural('pt-PT', 2500, { one: '{count} canal', other: '{count} canais' }), '2500 canais');
  assert.equal(pluralCategory('pt-PT', 0), 'other');
  assert.equal(plural('en-US', 1, { other: 'items' }), 'items');
});

test('falls back to English rules for an invalid locale tag', () => {
  assert.equal(plural('not a locale!', 1, forms), '1 channel');
});

test('chooses the English key for notices translated later', () => {
  const forms = { one: '{count} programme loaded.', other: '{count} programmes loaded.' };
  assert.equal(pluralKey(1, forms), forms.one);
  assert.equal(pluralKey(0, forms), forms.other);
  assert.equal(pluralKey(2, forms), forms.other);
  // European Portuguese uses the singular for exactly 1 as well.
  assert.equal(pluralCategory('pt-PT', 1), 'one');
});
