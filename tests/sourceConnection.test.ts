import assert from 'node:assert/strict';
import { it } from 'node:test';
import { testSourceConnection } from '../src/hooks/useSourceSync';
import type { SourceFetchResult } from '../src/services/sourceDownload';
import type { EpgGuide, M3UPlaylist } from '../src/types';
import type { Notice } from '../src/services/notices';

const t = (message: string, params: Record<string, unknown> = {}) =>
  message.replace(/\{(\w+)\}/g, (_match, key) => String(params[key] ?? `{${key}}`));

const playlist = { status: 'updated', value: { channels: [{}, {}] } } as unknown as SourceFetchResult<M3UPlaylist>;
const guide = { status: 'updated', value: { programsByChannel: { news: [{}, {}, {}] } } } as unknown as SourceFetchResult<EpgGuide>;

function sourceTest(guideResult: SourceFetchResult<EpgGuide> = guide, playlistResult: SourceFetchResult<M3UPlaylist> = playlist) {
  const notices: Notice[] = [];
  const run = (playlistUrl: string, guideUrl: string) => testSourceConnection(playlistUrl, guideUrl, {
    notify: notice => notices.push(notice),
    t,
    fetchPlaylist: async () => playlistResult,
    fetchGuide: async () => guideResult
  });
  return { run, notices };
}

it('identifies a working playlist when the guide response is invalid', async () => {
  await assert.rejects(sourceTest({ status: 'failed', code: 'invalid' }).run('https://example.test/list.m3u', 'https://example.test/guide.xml'), error => {
    assert.equal((error as Error).message, 'Playlist connected: 2 channels. The TV guide source returned invalid XMLTV.');
    assert.equal((error as Error).name, 'GuideConnectionError');
    return true;
  });
});

it('treats a guide without programmes as invalid XMLTV', async () => {
  const empty = { status: 'updated', value: { programsByChannel: {} } } as unknown as SourceFetchResult<EpgGuide>;
  await assert.rejects(sourceTest(empty).run('https://example.test/list.m3u', 'https://example.test/guide.xml'),
    /Playlist connected: 2 channels\. The TV guide source returned invalid XMLTV\./);
});

it('reports only the playlist when no optional guide is configured', async () => {
  assert.equal(await sourceTest().run('https://example.test/list.m3u', ''), 'Playlist connected: 2 channels.');
});

it('keeps provider details out of guide download failures and names the failure', async () => {
  await assert.rejects(sourceTest({ status: 'failed', code: 'timeout' }).run('https://example.test/list.m3u', 'https://example.test/guide.xml'), error => {
    assert.equal((error as Error).message, 'Playlist connected: 2 channels. The guide source timed out.');
    return true;
  });
});

it('maps playlist failure codes to explicit messages', async () => {
  await assert.rejects(sourceTest(guide, { status: 'failed', code: 'unauthorized' }).run('https://example.test/list.m3u', ''),
    /^Error: The playlist source denied access\.$/);
});

it('reports successful counts for both sources', async () => {
  const { run, notices } = sourceTest();
  assert.equal(await run('https://example.test/list.m3u', 'https://example.test/guide.xml'), 'Sources connected: 2 channels, 3 programmes.');
  assert.deepEqual(notices.map(notice => notice.key), ['Testing playlist source…', 'Testing guide source…', 'Source test complete.']);
});

it('rejects invalid URLs before downloading', async () => {
  await assert.rejects(sourceTest().run('not a url', ''), /Enter a valid URL\./);
});
