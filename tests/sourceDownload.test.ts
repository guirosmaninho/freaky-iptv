import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifySourceError, downloadSourceText, fetchGuideSource, fetchPlaylistSource, normalizeSourceValidators, sourceFailureMessage,
  type SourceDownloadOutcome, type SourceValidators
} from '../src/services/sourceDownload';

const playlistUrl = 'https://provider.invalid/get.php?username=private&password=secret';

function withBridge(api: Record<string, unknown> | undefined, run: () => Promise<void>) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: api ? { electron: api } : {} });
  return run().finally(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  });
}

test('passes validators to the host and parses only changed playlists', async () => {
  const calls: Array<SourceValidators | undefined> = [];
  let next: SourceDownloadOutcome = {
    ok: true, notModified: false, etag: '"v2"', lastModified: 'x'.repeat(200),
    text: '#EXTM3U\n#EXTINF:-1 tvg-id="a",A\nhttps://streams.invalid/a\n'
  };
  await withBridge({ downloadSourceText: async (_url: string, validators?: SourceValidators) => { calls.push(validators); return next; } }, async () => {
    const updated = await fetchPlaylistSource(playlistUrl, { validators: { etag: '"v1"', lastModified: 'bad\nvalue' } });
    assert.equal(updated.status, 'updated');
    assert.deepEqual(calls[0], { etag: '"v1"' });
    if (updated.status === 'updated') {
      assert.equal(updated.value.channels.length, 1);
      assert.deepEqual(updated.validators, { etag: '"v2"' });
    }
    next = { ok: true, notModified: true };
    assert.deepEqual(await fetchPlaylistSource(playlistUrl, { validators: { etag: '"v2"' } }), { status: 'not-modified' });
    // A 304 without validators sent is not trusted.
    assert.deepEqual(await downloadSourceText(playlistUrl), { ok: false, code: 'http' });
    next = { ok: false, code: 'too-large' };
    assert.deepEqual(await fetchGuideSource('https://provider.invalid/xmltv.php'), { status: 'failed', code: 'too-large' });
    next = { ok: true, notModified: false, text: '<tv><programme>' };
    assert.deepEqual(await fetchGuideSource('https://provider.invalid/xmltv.php'), { status: 'failed', code: 'invalid' });
    next = { ok: false, code: 'unexpected' } as unknown as SourceDownloadOutcome;
    assert.deepEqual(await downloadSourceText(playlistUrl), { ok: false, code: 'invalid' });
  });
});

test('falls back to the legacy bridge and classifies its errors without echoing them', async () => {
  await withBridge({ downloadText: async () => { throw new Error(`Request failed with HTTP 403 for ${playlistUrl}`); } }, async () => {
    const result = await downloadSourceText(playlistUrl);
    assert.deepEqual(result, { ok: false, code: 'forbidden' });
    assert.doesNotMatch(JSON.stringify(result), /secret|private/);
  });
  await withBridge({ downloadText: async () => '<tv></tv>' }, async () => {
    const guide = await fetchGuideSource('https://provider.invalid/guide.xml', { parse: { keepPastMs: 0 } });
    assert.equal(guide.status, 'updated');
  });
});

test('uses conditional fetch outside Electron', async () => {
  const originalFetch = globalThis.fetch;
  const seen: Array<Record<string, string>> = [];
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    seen.push(init?.headers as Record<string, string>);
    return seen.length === 1
      ? new Response('#EXTM3U', { status: 200, headers: { etag: '"a"' } })
      : seen.length === 2 ? new Response(null, { status: 304 }) : new Response('', { status: 404 });
  }) as typeof fetch;
  try {
    await withBridge(undefined, async () => {
      assert.deepEqual(await downloadSourceText(playlistUrl), { ok: true, notModified: false, text: '#EXTM3U', etag: '"a"' });
      assert.deepEqual(await downloadSourceText(playlistUrl, { etag: '"a"' }), { ok: true, notModified: true });
      assert.deepEqual(seen[1], { 'If-None-Match': '"a"' });
      assert.deepEqual(await downloadSourceText(playlistUrl), { ok: false, code: 'not-found' });
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('maps failures to translatable messages and validates validators', () => {
  assert.equal(classifySourceError(Object.assign(new Error('x'), { code: 'timeout' })), 'timeout');
  assert.equal(classifySourceError(new Error('Downloaded response is too large.')), 'too-large');
  assert.equal(classifySourceError(new Error('connect ECONNREFUSED')), 'network');
  assert.equal(classifySourceError(new Error('HTTP status: 500')), 'http');
  assert.equal(normalizeSourceValidators({ etag: '' }), undefined);
  assert.equal(normalizeSourceValidators('etag'), undefined);
  assert.match(sourceFailureMessage('guide', 'too-large'), /paused/);
  assert.equal(sourceFailureMessage('playlist', 'network'), 'The playlist source could not be reached.');
  assert.equal(sourceFailureMessage('guide', 'http'), 'Guide refresh failed.');
  assert.equal(sourceFailureMessage('guide', 'forbidden'), 'The guide source denied access.');
});
