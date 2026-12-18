import assert from 'node:assert/strict';
import { test } from 'node:test';
import { APP_SHORTCUTS } from '../src/services/appShortcuts';
import { PLAYER_SHORTCUTS } from '../src/services/playbackShortcuts';
import { ptPtCatalogue } from '../src/services/i18nCatalogue';

test('every app shortcut has an action name, keys and Portuguese copy', () => {
  const catalogue: Readonly<Record<string, string>> = ptPtCatalogue;
  assert.ok(APP_SHORTCUTS.length > 0);
  for (const shortcut of APP_SHORTCUTS) {
    assert.ok(shortcut.keys.length > 0, shortcut.action);
    assert.ok(catalogue[shortcut.action], shortcut.action);
    for (const name of shortcut.keys) if (name.length > 1) assert.ok(catalogue[name], name);
  }
});

test('the help dialog lists each action once across app and player shortcuts', () => {
  const actions = [...APP_SHORTCUTS.map(item => item.action), ...PLAYER_SHORTCUTS.map(item => item.label)];
  assert.equal(new Set(actions).size, actions.length);
  assert.ok(APP_SHORTCUTS.some(item => item.keys.includes('?')), 'the help shortcut is listed');
});
