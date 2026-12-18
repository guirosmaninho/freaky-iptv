const assert = require('node:assert/strict');
const { it } = require('node:test');
const { HOST_PT_PT, createHostI18n, resolveHostLocale } = require('../electron/hostI18n.cjs');

it('resolves the app language like the renderer', () => {
  assert.equal(resolveHostLocale('en', ['pt-PT']), 'en-US');
  assert.equal(resolveHostLocale('pt-PT', ['en-GB']), 'pt-PT');
  assert.equal(resolveHostLocale('system', ['pt-BR']), 'pt-PT');
  assert.equal(resolveHostLocale('system', ['fr-FR', 'en-GB']), 'en-US');
  assert.equal(resolveHostLocale('system', ['cs-CZ']), 'en-US');
  assert.equal(resolveHostLocale('system', []), 'en-US');
});

it('translates native dialog copy and follows setting and system changes', () => {
  let system = ['en-US'];
  const i18n = createHostI18n({ systemLanguages: () => system });
  assert.equal(i18n.t('Export backup'), 'Export backup');
  system = ['pt-PT'];
  assert.equal(i18n.t('Export backup'), 'Exportar cópia de segurança');
  i18n.setLanguage('en');
  assert.equal(i18n.t('Export backup'), 'Export backup');
  i18n.setLanguage('pt-PT');
  assert.equal(i18n.locale(), 'pt-PT');
  assert.equal(i18n.t('Freaky IPTV · {time}', { time: '21:30' }), 'Freaky IPTV · 21:30');
  assert.equal(i18n.t('Unknown host text'), 'Unknown host text');
  i18n.setLanguage('not-a-language');
  assert.equal(i18n.locale(), 'pt-PT', 'invalid values fall back to the system language');
});

it('formats notification times in the app locale', () => {
  const i18n = createHostI18n();
  const date = new Date(2026, 0, 1, 18, 5);
  i18n.setLanguage('pt-PT');
  assert.equal(i18n.formatTime(date), '18:05');
  i18n.setLanguage('en');
  assert.match(i18n.formatTime(date), /^06:05\sPM$/);
});

it('has a Portuguese value for every host message', () => {
  for (const [key, value] of Object.entries(HOST_PT_PT)) {
    assert.ok(value.trim(), key);
    assert.deepEqual(value.match(/\{\w+\}/g) ?? [], key.match(/\{\w+\}/g) ?? [], key);
  }
});
