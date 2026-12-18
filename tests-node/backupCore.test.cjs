const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { describe, it } = require('node:test');

const {
  decryptBackup,
  encryptBackup,
  mergeImportedData,
  validateBackupPayload,
  validateBackupPassword
} = require('../electron/backupCore.cjs');

describe('encrypted backups', () => {
  it('round trips a payload without storing plaintext credentials', async () => {
    const payload = {
      schemaVersion: 1,
      createdAtUtc: '2026-06-20T10:00:00.000Z',
      settings: { playlistUrl: 'https://provider.test/list?token=secret' },
      history: []
    };

    const envelope = await encryptBackup(payload, 'correct horse battery staple');
    const serialized = JSON.stringify(envelope);

    assert.doesNotMatch(serialized, /provider\.test|secret/);
    assert.deepEqual(await decryptBackup(envelope, 'correct horse battery staple'), payload);
    await assert.rejects(() => decryptBackup(envelope, 'wrong password'), /could not be opened/i);
  });

  it('writes version 3 envelopes with a 2^17 scrypt work factor', async () => {
    const envelope = await encryptBackup({ schemaVersion: 2, settings: {}, history: [] }, 'correct horse battery staple');
    assert.equal(envelope.version, 3);
    assert.deepEqual({ N: envelope.kdf.N, r: envelope.kdf.r, p: envelope.kdf.p }, { N: 131072, r: 8, p: 1 });
  });

  it('still opens version 2 envelopes and rejects mismatched work factors', async () => {
    const payload = { schemaVersion: 2, settings: { hiddenGroupKeys: ['legacy\nNews'] }, history: [], reminders: [] };
    const password = 'version two password';
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const key = crypto.scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()]);
    const envelope = {
      format: 'FreakyIPTVBackup', version: 2,
      kdf: { name: 'scrypt', N: 16384, r: 8, p: 1, salt: salt.toString('base64') },
      cipher: { name: 'aes-256-gcm', iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64') },
      ciphertext: ciphertext.toString('base64')
    };
    assert.deepEqual(await decryptBackup(envelope, password), payload);
    await assert.rejects(() => decryptBackup({ ...envelope, version: 3 }, password), /could not be opened/i);
    await assert.rejects(() => decryptBackup({ ...envelope, kdf: { ...envelope.kdf, N: 1 << 22 } }, password), /could not be opened/i);
  });

  it('bounds the new collection settings in imported backups', () => {
    const base = { schemaVersion: 2, history: [] };
    assert.throws(() => validateBackupPayload({ ...base, settings: { hiddenChannelIds: Array(20001).fill('x') } }), /could not be opened/i);
    assert.throws(() => validateBackupPayload({ ...base, settings: { groupOrder: ['x'.repeat(601)] } }), /could not be opened/i);
    assert.ok(validateBackupPayload({ ...base, settings: { hiddenGroupKeys: ['list\nNews'], groupOrder: [] } }));
  });

  it('requires passwords with at least ten characters', () => {
    assert.equal(validateBackupPassword('short'), false);
    assert.equal(validateBackupPassword('0123456789'), true);
  });

  it('rejects authenticated content changes with a generic error', async () => {
    const envelope = await encryptBackup({ schemaVersion: 1, settings: {}, history: [] }, 'correct-password');
    envelope.ciphertext = `${envelope.ciphertext.slice(0, -4)}AAAA`;
    await assert.rejects(() => decryptBackup(envelope, 'correct-password'), /could not be opened/i);
  });

  it('rejects unsupported schemas and malformed collections', () => {
    assert.throws(() => validateBackupPayload({ schemaVersion: 3, settings: {}, history: [] }), /could not be opened/i);
    assert.throws(() => validateBackupPayload({ schemaVersion: 1, settings: {}, history: 'invalid' }), /could not be opened/i);
  });
});

describe('mergeImportedData', () => {
  it('replaces normal settings while merging favorites, recents and history', () => {
    const current = {
      settings: {
        playlistUrl: 'old',
        favoriteChannelIds: ['a'],
        recentlyViewedChannelIds: ['old', 'shared'],
        openedReviewIds: ['weekly:2026-W20'],
        dismissedReviewIds: ['weekly:2026-W19'],
        volume: 20
      },
      history: [{ sessionId: 'existing', channelId: 'a' }]
    };
    const imported = {
      settings: {
        playlistUrl: 'new',
        favoriteChannelIds: ['b', 'a'],
        recentlyViewedChannelIds: ['new', 'shared'],
        openedReviewIds: ['monthly:2026-05'],
        dismissedReviewIds: ['monthly:2026-04'],
        volume: 80
      },
      history: [
        { sessionId: 'existing', channelId: 'a' },
        { sessionId: 'imported', channelId: 'b' }
      ]
    };

    const result = mergeImportedData(current, imported);

    assert.equal(result.settings.playlistUrl, 'new');
    assert.equal(result.settings.volume, 80);
    assert.deepEqual(result.settings.favoriteChannelIds, ['b', 'a']);
    assert.deepEqual(result.settings.recentlyViewedChannelIds, ['new', 'shared', 'old']);
    assert.deepEqual(result.settings.openedReviewIds, ['monthly:2026-05', 'weekly:2026-W20']);
    assert.deepEqual(result.settings.dismissedReviewIds, ['monthly:2026-04', 'weekly:2026-W19']);
    assert.deepEqual(result.history.map(item => item.sessionId), ['existing', 'imported']);
  });
});

describe('local references in backups', () => {
  const { removeUnapprovedLocalValues } = require('../electron/backupCore.cjs');
  const { validatePlaylistSettings } = require('../electron/playlistProfiles.cjs');
  const password = 'correct horse battery staple';
  const approvedList = 'file:///Users/viewer/approved.m3u';
  const approvedGuide = 'file:///Users/viewer/approved.xml';
  const approved = new Set([approvedList, approvedGuide]);
  const options = {
    isApprovedLocalUrl: url => approved.has(url),
    isApprovedRecordingDirectory: () => true,
    defaultRecordingDirectory: '/Users/viewer/Movies'
  };
  const payload = settings => ({ schemaVersion: 2, createdAtUtc: '2026-06-20T10:00:00.000Z', settings, history: [], reminders: [] });

  it('opens a backup with approved local playlists and guides and keeps them on this device', async () => {
    const settings = {
      activePlaylistId: 'local',
      playlistUrl: approvedList,
      epgUrl: approvedGuide,
      playlists: [
        { id: 'local', name: 'Local', type: 'm3u', playlistUrl: approvedList, epgUrl: approvedGuide },
        { id: 'web', name: 'Web', playlistUrl: 'https://provider.test/list', epgUrl: '' }
      ]
    };
    const opened = await decryptBackup(await encryptBackup(payload(settings), password), password);
    const warnings = removeUnapprovedLocalValues(opened.settings, options);
    assert.deepEqual(warnings, []);
    assert.equal(opened.settings.playlists[0].playlistUrl, approvedList);
    validatePlaylistSettings(opened.settings, { isApprovedLocalUrl: options.isApprovedLocalUrl });
  });

  it('imports a backup whose playlists are all unapproved local files and rebuilds the selection', async () => {
    const settings = {
      activePlaylistId: 'second',
      playlistUrl: 'file:///Users/other/second.m3u',
      epgUrl: 'file:///Users/other/guide.xml',
      playlists: [
        { id: 'first', name: 'First', type: 'm3u', playlistUrl: 'file:///Users/other/first.m3u', epgUrl: '' },
        { id: 'second', name: 'Second', type: 'm3u', playlistUrl: 'file:///Users/other/second.m3u', epgUrl: 'file:///Users/other/guide.xml' }
      ]
    };
    const opened = await decryptBackup(await encryptBackup(payload(settings), password), password);
    const warnings = removeUnapprovedLocalValues(opened.settings, options);
    assert.equal(warnings.length, 1);
    assert.deepEqual(opened.settings.playlists, [{ id: 'second', name: 'Second', type: 'm3u', playlistUrl: '', epgUrl: '' }]);
    assert.equal(opened.settings.activePlaylistId, 'second');
    assert.deepEqual([opened.settings.playlistUrl, opened.settings.epgUrl], ['', '']);
    validatePlaylistSettings(opened.settings, { isApprovedLocalUrl: options.isApprovedLocalUrl });
  });

  it('drops unapproved local playlists and XMLTV overrides, moving the active selection to a kept one', async () => {
    const settings = {
      activePlaylistId: 'gone',
      playlists: [
        { id: 'gone', name: 'Gone', type: 'm3u', playlistUrl: 'file:///Users/other/gone.m3u', epgUrl: '' },
        { id: 'web', name: 'Web', playlistUrl: 'https://provider.test/list', epgUrl: 'file:///Users/other/guide.xml' }
      ]
    };
    const opened = await decryptBackup(await encryptBackup(payload(settings), password), password);
    removeUnapprovedLocalValues(opened.settings, options);
    assert.deepEqual(opened.settings.playlists.map(item => [item.id, item.epgUrl]), [['web', '']]);
    assert.equal(opened.settings.activePlaylistId, 'web');
    assert.equal(opened.settings.playlistUrl, 'https://provider.test/list');
    validatePlaylistSettings(opened.settings, { isApprovedLocalUrl: options.isApprovedLocalUrl });
  });

  it('still rejects malformed local references in the backup structure', async () => {
    const settings = { activePlaylistId: 'a', playlists: [{ id: 'a', name: 'A', playlistUrl: 'file:', epgUrl: 'javascript:alert(1)' }] };
    await assert.rejects(decryptBackup(await encryptBackup(payload(settings), password), password), /could not be opened/);
  });
});
