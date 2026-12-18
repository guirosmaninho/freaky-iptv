const assert = require('node:assert/strict');
const { test } = require('node:test');
const http = require('node:http');
const { once } = require('node:events');
const { testXtream, loadXtream, liveUrl, archiveUrl, xmltvUrl, validateXtreamSource } = require('../electron/xtreamClient.cjs');
const { sanitizeCrashText } = require('../electron/telemetryCore.cjs');

const profile = {
  id: 'provider', serverUrl: 'https://unit.invalid/panel/', username: 'mock+viewer', password: 'mock/pass&word', container: 'ts'
};
const secret = /mock|unit\.invalid|player_api\.php|viewer|pass&word/i;

async function fixture(t) {
  const calls = [];
  const replies = {
    account: {
      user_info: { auth: 1, status: 'Active', exp_date: '4102444800', max_connections: '1', active_cons: '0',
        username: profile.username, password: profile.password },
      server_info: { timezone: 'Europe/Prague' }
    },
    get_live_categories: [{ category_id: '7', category_name: 'News' }],
    get_live_streams: [
      { stream_id: 42, num: 12, category_id: 7, stream_icon: 'https://images.invalid/news.png', name: 'News HD',
        epg_channel_id: 'news.example', tv_archive: '1', tv_archive_duration: '5' },
      { stream_id: '43', category_id: '8', name: 'Other' },
      { stream_id: 42, name: 'Duplicate' }, { stream_id: '../44' }, null
    ]
  };
  const server = http.createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url, 'http://localhost');
    if (request.method !== 'GET' || pathname !== '/panel/player_api.php' ||
        searchParams.get('username') !== profile.username || searchParams.get('password') !== profile.password) {
      return response.writeHead(401).end();
    }
    const action = searchParams.get('action') || 'account';
    calls.push(action);
    const reply = replies[action];
    response.end(typeof reply === 'string' ? reply : JSON.stringify(reply));
  });
  const ready = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await ready;
  t.after(() => { server.close(); server.closeAllConnections(); });
  const source = { ...profile, serverUrl: `http://127.0.0.1:${server.address().port}/panel/` };
  const read = async url => (await fetch(url)).text();
  return { calls, replies, source, read };
}

test('Xtream authenticates by GET and returns only account metadata', async t => {
  const { calls, source, read } = await fixture(t);
  const account = await testXtream(source, read);
  assert.doesNotMatch(JSON.stringify(account), secret);
  assert.deepEqual(account, { status: 'Active', maxConnections: 1, activeCons: 0, expDate: 4102444800, timezone: 'Europe/Prague' });
  assert.deepEqual(calls, ['account']);
});

test('Xtream joins categories and stream IDs, maps guide and archive fields, and skips duplicates', async t => {
  const { calls, source, read } = await fixture(t);
  const { channels } = await loadXtream(source, read);
  assert.deepEqual(calls.sort(), ['account', 'get_live_categories', 'get_live_streams']);
  assert.equal(channels.length, 2);
  const { streamUrl, ...metadata } = channels[0];
  assert.ok(streamUrl === liveUrl(source, 42));
  assert.deepEqual(metadata, {
    id: 'xtream-42', streamId: '42', categoryId: '7', name: 'News HD', groupTitle: 'News', duration: -1,
    epgChannelId: 'news.example', tvgId: 'news.example', logoUrl: 'https://images.invalid/news.png',
    tvArchive: 1, tvArchiveDuration: 5, attributes: { 'stream-id': '42', 'tvg-chno': '12' }
  });
  assert.equal(channels[1].attributes['tvg-chno'], undefined);
  assert.equal(channels[1].tvArchive, 0);
  assert.equal(channels[1].tvArchiveDuration, 0);
  assert.equal(channels[1].groupTitle, '');
});

test('Xtream rejects unauthenticated and expired accounts before fetching channels', async t => {
  const { calls, replies, source, read } = await fixture(t);
  const user = replies.account.user_info;
  user.auth = 0;
  await assert.rejects(loadXtream(source, read), /authentication failed/);
  user.auth = '1';
  user.exp_date = '100';
  assert.equal((await testXtream(source, read)).status, 'Expired');
  await assert.rejects(loadXtream(source, read), /inactive/);
  user.exp_date = null;
  user.status = 'Banned';
  await assert.rejects(loadXtream(source, read), /inactive/);
  assert.ok(calls.every(call => call === 'account'));
});

test('Xtream uses separate path and query escaping for live streams and XMLTV', () => {
  assert.ok(liveUrl(profile, 42) === 'https://unit.invalid/panel/live/mock%2Bviewer/mock%2Fpass%26word/42.ts');
  assert.ok(liveUrl({ ...profile, container: 'm3u8' }, '42').endsWith('/42.m3u8'));
  const guide = new URL(xmltvUrl(profile));
  assert.equal(guide.pathname, '/panel/xmltv.php');
  assert.ok(guide.searchParams.get('username') === profile.username && guide.searchParams.get('password') === profile.password);
});

test('Xtream archive uses provider wall time across DST jumps, offset timestamps and repeated hours', () => {
  const source = { ...profile, account: { timezone: 'Europe/Prague' } };
  const at = instant => archiveUrl(source, 42, instant, 45);
  assert.ok(at('2026-03-29T00:59:00Z').endsWith('/45/2026-03-29:01-59/42.ts'));
  assert.ok(at('2026-03-29T01:00:00Z').endsWith('/45/2026-03-29:03-00/42.ts'));
  assert.ok(at('2026-03-29T03:00:00+02:00') === at('2026-03-29T01:00:00Z'));
  // The provider path has no UTC offset field for an ambiguous autumn wall time.
  assert.ok(at('2026-10-25T00:15:00Z') === at('2026-10-25T01:15:00Z'));
});

test('Xtream archive defaults to UTC at midnight if provider time zone is invalid', async t => {
  const { replies, source, read } = await fixture(t);
  replies.account.server_info.timezone = 'Unknown/Zone';
  const account = await testXtream(source, read);
  assert.equal(account.timezone, 'UTC');
  const url = archiveUrl({ ...profile, account }, '42', '2026-10-24T20:00:00-04:00', 60);
  assert.ok(url === 'https://unit.invalid/panel/timeshift/mock%2Bviewer/mock%2Fpass%26word/60/2026-10-25:00-00/42.ts');
});

test('Xtream rejects unsafe server URLs, path segments and timezone-free archive timestamps', () => {
  for (const patch of [
    { serverUrl: 'file:///local' }, { serverUrl: 'https://user:pass@unit.invalid/' }, { serverUrl: 'https://unit.invalid/?password=x' },
    { password: '..' }, { username: ' ' }, { password: '\n' }, { container: 'mp4' }
  ]) assert.throws(() => validateXtreamSource({ ...profile, ...patch }), TypeError);
  assert.throws(() => liveUrl(profile, '../123'), /Invalid/);
  assert.throws(() => archiveUrl(profile, 42, '2026-03-29T03:00:00', 20), /Invalid/);
  assert.throws(() => archiveUrl(profile, 42, '2026-03-29T03:00:00Z', 0), /Invalid/);
});

test('Xtream redacts credentials from errors, logs and crash reports even when the provider echoes them', async t => {
  const { source, read, replies } = await fixture(t);
  const logs = [];
  for (const method of ['log', 'error', 'warn', 'debug']) t.mock.method(console, method, (...args) => logs.push(args));
  replies.account = `invalid ${source.username} ${source.password}`;
  function sanitized(error) {
    assert.doesNotMatch(error.stack + JSON.stringify(error), secret);
    assert.equal(error.cause, undefined);
    return true;
  }
  await assert.rejects(testXtream(source, read), sanitized);
  await assert.rejects(testXtream(profile, async url => { throw new Error(url); }), sanitized);
  assert.throws(() => xmltvUrl({ ...profile, serverUrl: 'mock-unparseable' }), sanitized);
  const diagnostic = [liveUrl(profile, 42), xmltvUrl(profile), archiveUrl(profile, 42, '2026-02-01T10:00:00Z', 30)].join(' ');
  assert.doesNotMatch(sanitizeCrashText(diagnostic), secret);
  assert.deepEqual(logs, []);
});

test('Xtream filters provider secrets from cached and shareable channel metadata', async t => {
  const { source, read, replies } = await fixture(t);
  replies.get_live_categories[0].category_name = source.username;
  Object.assign(replies.get_live_streams[0], {
    name: source.password, stream_icon: liveUrl(profile, 42), epg_channel_id: xmltvUrl(source)
  });
  const { channels } = await loadXtream(source, read);
  const { streamUrl, ...metadata } = channels[0];
  assert.ok(streamUrl);
  assert.doesNotMatch(JSON.stringify(metadata), secret);
  assert.equal(metadata.logoUrl, '');
});

test('builds Xtream channels in a worker thread and falls back when the worker is unavailable', async () => {
  const path = require('node:path');
  const { createXtreamChannelBuilder } = require('../electron/xtreamParser.cjs');
  const { buildXtreamChannels } = require('../electron/xtreamClient.cjs');
  const source = { serverUrl: 'https://xtream.invalid', username: 'viewer', password: 'secret-pass', container: 'ts' };
  const categories = JSON.stringify([{ category_id: '1', category_name: 'News' }]);
  const streams = JSON.stringify([{ stream_id: 7, name: 'Seven', category_id: '1', tv_archive: 1, tv_archive_duration: '2' }]);
  const expected = buildXtreamChannels(source, categories, streams);
  const inWorker = createXtreamChannelBuilder({ workerPath: path.join(__dirname, '..', 'electron', 'xtreamWorker.cjs') });
  assert.deepEqual(await inWorker(source, categories, streams), expected);
  await assert.rejects(inWorker(source, '{', streams), error => error.message === 'Could not read Xtream data.');
  const missing = createXtreamChannelBuilder({ workerPath: path.join(__dirname, 'missing-worker.cjs') });
  assert.deepEqual(await missing(source, categories, streams), expected);
  assert.equal(expected[0].groupTitle, 'News');
});
