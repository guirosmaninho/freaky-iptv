const assert = require('node:assert/strict');
const { it } = require('node:test');
const { mkdtemp, rm } = require('node:fs/promises');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { createDataStore } = require('../electron/dataStore.cjs');
const { decodePlaylistSettings, encodePlaylistSettings, applyLegacyPlaylistEdit, validatePlaylistSettings } = require('../electron/playlistProfiles.cjs');

const obfuscate = value => value ? Buffer.from(value).toString('base64') : '';
const reveal = value => Buffer.from(value).toString();
const decode = value => Buffer.from(value, 'base64').toString();
const original = {
  id: 'legacy', name: 'Main', playlistUrl: 'https://provider.test/main?token=main-secret', epgUrl: ''
};
const secondary = {
  id: 'sports', name: 'Sports', playlistUrl: 'https://second.test/playlist', epgUrl: 'https://second.test/guide?token=guide-secret'
};

it('retains the original playlist and guide when reading older settings', async () => {
  const selection = await decodePlaylistSettings({ PlaylistUrl: original.playlistUrl, EpgUrl: secondary.epgUrl }, reveal);
  assert.equal(selection.activePlaylistId, 'legacy');
  assert.equal(selection.playlists.length, 1);
  assert.equal(selection.playlistUrl, original.playlistUrl);
  assert.equal(selection.epgUrl, secondary.epgUrl);
});

it('encrypts each saved URL and restores the selected playlist separately from inactive ones', async () => {
  const settings = { playlists: [original, secondary], activePlaylistId: secondary.id };
  const encoded = await encodePlaylistSettings(settings, obfuscate);
  assert.doesNotMatch(JSON.stringify(encoded), /provider\.test|second\.test|main-secret|guide-secret/);
  assert.deepEqual(await decodePlaylistSettings(encoded, decode), {
    ...settings, playlistUrl: secondary.playlistUrl, epgUrl: secondary.epgUrl
  });
});

it('rejects duplicate IDs, unsafe URLs and a missing active playlist', () => {
  assert.throws(() => validatePlaylistSettings({ playlists: [original, { ...secondary, id: original.id }], activePlaylistId: 'legacy' }));
  assert.throws(() => validatePlaylistSettings({ playlists: [{ ...original, playlistUrl: 'file:///secret' }], activePlaylistId: 'legacy' }));
  assert.throws(() => validatePlaylistSettings({ playlists: [original], activePlaylistId: 'missing' }));
});

it('accepts a local file source only when the host approved that exact file', () => {
  const local = { ...original, playlistUrl: 'file:///Users/viewer/Lists/main.m3u', epgUrl: 'file:///Users/viewer/Lists/guide.xml.gz' };
  const settings = { playlists: [local], activePlaylistId: 'legacy' };
  assert.throws(() => validatePlaylistSettings(settings));
  assert.throws(() => validatePlaylistSettings(settings, { isApprovedLocalUrl: url => url === local.playlistUrl }));
  const approved = new Set([local.playlistUrl, local.epgUrl]);
  validatePlaylistSettings(settings, { isApprovedLocalUrl: url => approved.has(url) });
});

it('preserves edits from a caller that changes the previous top-level URLs', () => {
  const previous = { playlists: [original, secondary], activePlaylistId: original.id, playlistUrl: original.playlistUrl, epgUrl: '' };
  const oldClient = { ...previous, playlistUrl: 'https://provider.test/new', epgUrl: secondary.epgUrl };
  const updated = applyLegacyPlaylistEdit(oldClient, previous);
  assert.deepEqual(updated.playlists, [{ ...original, playlistUrl: oldClient.playlistUrl, epgUrl: oldClient.epgUrl }, secondary]);
  assert.deepEqual(applyLegacyPlaylistEdit({ playlistUrl: oldClient.playlistUrl, epgUrl: oldClient.epgUrl }, previous), updated);
});

it('keeps an explicit playlist selection or profile edit ahead of stale top-level URLs', () => {
  const previous = { playlists: [original, secondary], activePlaylistId: original.id, playlistUrl: original.playlistUrl, epgUrl: '' };
  const switched = { ...previous, activePlaylistId: secondary.id };
  const edited = { ...previous, playlists: [{ ...original, playlistUrl: secondary.playlistUrl }, secondary] };
  assert.equal(applyLegacyPlaylistEdit(switched, previous), switched);
  assert.equal(applyLegacyPlaylistEdit(edited, previous), edited);
});

it('keeps independent snapshots and clears all playlist caches when requested', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'freaky-playlist-cache-'));
  const store = createDataStore({ dataDir: dir });
  try {
    await store.init();
    const wrap = key => `v2:safeStorage:${obfuscate(key)}`;
    const unwrap = value => decode(value.slice('v2:safeStorage:'.length));
    await store.setCache({ channels: ['legacy'] }, undefined, wrap);
    await store.setCache({ channels: ['sports'] }, 'sports', wrap);
    assert.deepEqual(await store.getCache(undefined, unwrap), { channels: ['legacy'] });
    assert.deepEqual(await store.getCache('sports', unwrap), { channels: ['sports'] });
    await store.clearCache();
    assert.equal(await store.getCache(undefined, unwrap), null);
    assert.equal(await store.getCache('sports', unwrap), null);
  } finally {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
