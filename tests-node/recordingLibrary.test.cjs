const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { it } = require('node:test');
const { createRecordingLibrary } = require('../electron/recordingLibrary.cjs');
const { createRecordingPlayback, recordingArgs } = require('../electron/recordingPlayback.cjs');

it('returns the stable resume identifier after a rename and invalidates the previous directory', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'freaky-library-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'First.mkv'), 'local fixture');
  await fs.writeFile(path.join(root, 'Other.mkv'), 'another fixture');
  await fs.writeFile(path.join(root, 'Not a video.txt'), '');
  const library = createRecordingLibrary({
    getDirectory: () => root, dataStore: { setRecordings() {} }
  });
  const result = await library.scanRecordings();
  assert.equal(result.length, 2);
  assert.equal(JSON.stringify(result).includes(root), false);
  const original = result.find(item => item.name === 'First.mkv');
  assert.equal((await library.rename(original.id, 'Other.mkv')).ok, false);
  const renamed = await library.rename(original.id, 'Second');
  assert.equal(renamed.ok, true);
  assert.notEqual(renamed.id, original.id);
  assert.throws(() => library.resolveRecordingId(original.id));
  assert.equal((await library.lookup(renamed.id)).relativePath, 'Second.mkv');
  assert.equal((await library.scanRecordings()).find(item => item.name === 'Second.mkv').id, renamed.id);
  library.onDirectoryChanged(path.join(root, 'elsewhere'));
  assert.throws(() => library.resolveRecordingId(renamed.id));
  await assert.rejects(library.lookup('Second.mkv'), /Invalid recording id/);
});

it('seeks before transcoding a resumed MKV and rejects invalid positions', () => {
  assert.ok(!recordingArgs('a.mkv', 'aac').includes('-ss'));
  const args = recordingArgs('a.mkv', 'aac', 42.375);
  assert.deepEqual(args.slice(args.indexOf('-ss'), args.indexOf('-i') + 2), ['-ss', '42.375', '-i', 'a.mkv']);
  for (const invalid of [-1, '12', NaN, Infinity, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => recordingArgs('a.mkv', 'aac', invalid), /Invalid recording position/);
  }
});

it('cancels compatibility playback while the native encoder probe is pending', async () => {
  const probe = Promise.withResolvers();
  const playback = createRecordingPlayback({ getPreferredAacEncoder: () => probe.promise });
  const result = playback.start({ absolutePath: 'a.mkv' }, 12);
  playback.stop();
  probe.resolve('aac');
  await assert.rejects(result, { name: 'AbortError' });
});
