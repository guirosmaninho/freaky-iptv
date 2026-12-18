import assert from 'node:assert/strict';
import test from 'node:test';
import {
  errorNotice, errorNoticeFrom, infoNotice, isAlertNotice, renderNotice, sameNotice, sourceFailureNotice, successNotice, warningNotice
} from '../src/services/notices';
import { translate } from '../src/services/i18n';
import { ptPtCatalogue } from '../src/services/i18nCatalogue';

const english = (text: string, params?: Record<string, string | number>) => translate(text, 'en-US', params);
const portuguese = (text: string, params?: Record<string, string | number>) => {
  const target = (ptPtCatalogue as Record<string, string>)[text] ?? text;
  return target.replace(/\{(\w+)\}/g, (placeholder, name: string) => params && Object.hasOwn(params, name) ? String(params[name]) : placeholder);
};

test('notices keep the catalogue key and parameters separate from the rendered text', () => {
  const notice = infoNotice('Playing {channel}.', { channel: 'Sport {HD}' });
  assert.deepEqual(notice, { key: 'Playing {channel}.', params: { channel: 'Sport {HD}' }, tone: 'info' });
  assert.equal(renderNotice(notice, english), 'Playing Sport {HD}.');
  assert.equal(renderNotice(notice, portuguese), 'A reproduzir Sport {HD}.');
  assert.deepEqual(successNotice('Ready'), { key: 'Ready', tone: 'success' });
});

test('only error notices are alerts', () => {
  assert.equal(isAlertNotice(errorNotice('Playback failed. Stream could not be opened.')), true);
  assert.equal(isAlertNotice(warningNotice('The cached guide has expired.')), false);
  assert.equal(isAlertNotice(infoNotice('Playback stopped.')), false);
  assert.equal(isAlertNotice(successNotice('Ready')), false);
});

test('download failure codes map to explicit translated messages', () => {
  const codes = ['too-large', 'timeout', 'unauthorized', 'forbidden', 'not-found', 'http', 'network', 'invalid'] as const;
  for (const kind of ['playlist', 'guide'] as const) {
    for (const code of codes) {
      const notice = sourceFailureNotice(kind, code);
      assert.equal(notice.tone, 'error');
      assert.ok(Object.hasOwn(ptPtCatalogue, notice.key), `${kind}/${code}: ${notice.key} needs a pt-PT translation`);
    }
  }
  assert.equal(sourceFailureNotice('guide', 'timeout', 'warning').tone, 'warning');
  assert.equal(sourceFailureNotice('playlist', 'unauthorized').key, 'The playlist source denied access.');
});

test('compares notices by key, tone and parameters', () => {
  assert.equal(sameNotice(infoNotice('Playing {channel}.', { channel: 'A' }), infoNotice('Playing {channel}.', { channel: 'A' })), true);
  assert.equal(sameNotice(infoNotice('Playing {channel}.', { channel: 'A' }), infoNotice('Playing {channel}.', { channel: 'B' })), false);
  assert.equal(sameNotice(infoNotice('Ready'), successNotice('Ready')), false);
});

test('wraps thrown errors with a fallback', () => {
  assert.deepEqual(errorNoticeFrom(new Error('Failed to save cache.'), 'Refresh failed.'), { key: 'Failed to save cache.', tone: 'error' });
  assert.deepEqual(errorNoticeFrom('nope', 'Refresh failed.'), { key: 'Refresh failed.', tone: 'error' });
});
