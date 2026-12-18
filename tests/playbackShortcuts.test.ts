import assert from 'node:assert/strict';
import { test } from 'node:test';
import { controlOwnsShortcutKey, PLAYER_SHORTCUTS, playerShortcutAction } from '../src/services/playbackShortcuts';
import { sleepTimerDeadline, sleepTimerMinutesLeft } from '../src/services/playbackSleepTimer';
import { describeTracks, NO_PLAYBACK_TRACKS, sameTracks } from '../src/services/playbackTracks';
import { ptPtCatalogue } from '../src/services/i18nCatalogue';

const key = (value: string, modifiers: Partial<Record<'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey', boolean>> = {}) => ({
  key: value, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...modifiers
});

test('maps player keys and leaves modified keys to the app', () => {
  assert.equal(playerShortcutAction(key(' ')), 'toggle-play');
  assert.equal(playerShortcutAction(key('k')), 'toggle-play');
  assert.equal(playerShortcutAction(key('F')), 'fullscreen');
  assert.equal(playerShortcutAction(key('m')), 'mute');
  assert.equal(playerShortcutAction(key('ArrowLeft')), 'rewind');
  assert.equal(playerShortcutAction(key('ArrowRight')), 'forward');
  // Shift+Arrow zaps channels and arrow up/down change the volume at app level.
  assert.equal(playerShortcutAction(key('ArrowRight', { shiftKey: true })), null);
  assert.equal(playerShortcutAction(key('ArrowUp')), null);
  assert.equal(playerShortcutAction(key('f', { metaKey: true })), null);
});

test('focused controls keep their own keys', () => {
  assert.equal(controlOwnsShortcutKey('toggle-play', { tagName: 'BUTTON' }), true);
  assert.equal(controlOwnsShortcutKey('mute', { tagName: 'BUTTON' }), false);
  assert.equal(controlOwnsShortcutKey('rewind', { tagName: 'INPUT', type: 'range' }), true);
  assert.equal(controlOwnsShortcutKey('rewind', { tagName: 'DIV', role: 'menuitemradio' }), true);
  assert.equal(controlOwnsShortcutKey('toggle-play', { tagName: 'VIDEO' }), true);
  assert.equal(controlOwnsShortcutKey('toggle-play', { tagName: 'DIV' }), false);
  assert.equal(controlOwnsShortcutKey('fullscreen', null), false);
});

test('every listed shortcut has Portuguese copy', () => {
  const catalogue: Readonly<Record<string, string>> = ptPtCatalogue;
  for (const shortcut of PLAYER_SHORTCUTS) {
    assert.ok(catalogue[shortcut.label], shortcut.label);
    for (const name of shortcut.keys) if (name.length > 1) assert.ok(catalogue[name], name);
  }
});

test('computes sleep timer deadlines from a fixed duration or the programme end', () => {
  const now = Date.parse('2026-01-01T20:00:00Z');
  assert.equal(sleepTimerDeadline(30, now), now + 30 * 60_000);
  assert.equal(sleepTimerDeadline('programme-end', now, '2026-01-01T20:45:00Z'), now + 45 * 60_000);
  assert.equal(sleepTimerDeadline('programme-end', now, '2026-01-01T19:45:00Z'), null);
  assert.equal(sleepTimerDeadline('programme-end', now, null), null);
  assert.equal(sleepTimerMinutesLeft(now + 61_000, now), 2);
  assert.equal(sleepTimerMinutesLeft(now + 1000, now), 1);
  assert.equal(sleepTimerMinutesLeft(now - 1000, now), 0);
});

test('labels audio and subtitle tracks with distinct names', () => {
  const tracks = describeTracks([{ name: 'English' }, { lang: 'pt' }, {}, { name: 'English' }], 'en-US', index => `Track ${index}`);
  assert.deepEqual(tracks.map(track => track.label), ['English (1)', 'Portuguese', 'Track 3', 'English (4)']);
  assert.equal(describeTracks([{ lang: 'pt' }], 'pt-PT', index => `Faixa ${index}`)[0].label, 'português');
  assert.equal(sameTracks(NO_PLAYBACK_TRACKS, { ...NO_PLAYBACK_TRACKS }), true);
  assert.equal(sameTracks(NO_PLAYBACK_TRACKS, { ...NO_PLAYBACK_TRACKS, subtitleId: 0 }), false);
});
