const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { afterEach, it } = require('node:test');
const { createLocalSourceRegistry } = require('../electron/localSources.cjs');

const roots = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

function setup(maxBytes = 1024) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-local-sources-')));
  roots.push(root);
  let approved = [];
  let writes = 0;
  const registry = createLocalSourceRegistry({
    getApprovedPaths: () => approved,
    setApprovedPaths: next => { approved = next; writes += 1; },
    maxBytes
  });
  return { root, registry, approved: () => approved, writes: () => writes };
}

it('approves picked playlists and guides by extension and returns a file URL', async () => {
  const { root, registry, approved } = setup();
  const playlist = path.join(root, 'Canais Ação.m3u8');
  fs.writeFileSync(playlist, '#EXTM3U\n');
  const result = await registry.approve(playlist, 'playlist');
  assert.deepEqual(result, { ok: true, url: pathToFileURL(playlist).href, name: 'Canais Ação.m3u8' });
  assert.deepEqual(approved(), [playlist]);
  assert.equal(registry.isApprovedUrl(result.url), true);
  assert.equal(registry.isApprovedUrl(`${result.url}?other=1`), false);
  assert.equal(registry.isApprovedUrl(pathToFileURL(path.join(root, 'other.m3u')).href), false);
  assert.equal((await registry.readApproved(result.url)).toString(), '#EXTM3U\n');

  const guide = path.join(root, 'guide.xml');
  fs.writeFileSync(guide, '<tv/>');
  assert.equal((await registry.approve(guide, 'playlist')).ok, false, 'guides are not playlists');
  assert.equal((await registry.approve(guide, 'guide')).ok, true);
});

it('refuses directories, oversized files, relative paths and unknown kinds', async () => {
  const { root, registry, writes } = setup(16);
  fs.mkdirSync(path.join(root, 'folder.m3u'));
  fs.writeFileSync(path.join(root, 'big.m3u'), Buffer.alloc(32));
  for (const [file, kind] of [[path.join(root, 'folder.m3u'), 'playlist'], [path.join(root, 'big.m3u'), 'playlist'],
    ['relative.m3u', 'playlist'], [path.join(root, 'missing.m3u'), 'playlist'], [path.join(root, 'big.m3u'), 'other']]) {
    const result = await registry.approve(file, kind);
    assert.equal(result.ok, false, file);
    assert.equal(typeof result.error, 'string');
    assert.ok(!result.error.includes(root));
  }
  assert.equal(writes(), 0);
});

it('stores the canonical path of a link and refuses a path swapped for a link after approval', async () => {
  const { root, registry, approved } = setup();
  const target = path.join(root, 'real.m3u');
  fs.writeFileSync(target, '#EXTM3U\n');
  const link = path.join(root, 'link.m3u');
  fs.symlinkSync(target, link);
  const result = await registry.approve(link, 'playlist');
  assert.equal(result.url, pathToFileURL(target).href);
  assert.deepEqual(approved(), [target]);

  const secret = path.join(root, 'secret.txt');
  fs.writeFileSync(secret, 'private');
  fs.rmSync(target);
  fs.symlinkSync(secret, target);
  await assert.rejects(registry.readApproved(result.url), /changed after approval/);
});

function swappingFileSystem(onOpen, onRead) {
  return {
    ...fs,
    promises: {
      ...fs.promises,
      async open(...args) {
        await onOpen?.();
        const handle = await fs.promises.open(...args);
        return new Proxy(handle, {
          get(target, property) {
            if (property === 'read' || property === 'readFile') {
              return async (...readArgs) => {
                const result = await target[property](...readArgs);
                onRead?.(property === 'read' ? result.bytesRead : result.length);
                return result;
              };
            }
            const value = target[property];
            return typeof value === 'function' ? value.bind(target) : value;
          }
        });
      }
    }
  };
}

function registryWith(fileSystem, approved, maxBytes = 1024) {
  return createLocalSourceRegistry({ getApprovedPaths: () => approved, setApprovedPaths: () => {}, maxBytes, fileSystem });
}

it('refuses a file replaced between the approval check and the open', async () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-local-swap-')));
  roots.push(root);
  const playlist = path.join(root, 'list.m3u');
  fs.writeFileSync(playlist, '#EXTM3U\n');
  const other = path.join(root, 'other.m3u');
  fs.writeFileSync(other, '#EXTM3U\n#private\n');
  const registry = registryWith(swappingFileSystem(() => fs.renameSync(other, playlist)), [playlist]);
  await assert.rejects(registry.readApproved(pathToFileURL(playlist).href), /changed after approval/);
});

it('refuses a link swapped in just before the open', { skip: process.platform === 'win32' }, async () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-local-link-')));
  roots.push(root);
  const playlist = path.join(root, 'list.m3u');
  fs.writeFileSync(playlist, '#EXTM3U\n');
  const secret = path.join(root, 'secret.m3u');
  fs.writeFileSync(secret, 'private');
  const registry = registryWith(swappingFileSystem(() => { fs.rmSync(playlist); fs.symlinkSync(secret, playlist); }), [playlist]);
  await assert.rejects(registry.readApproved(pathToFileURL(playlist).href), /changed after approval/);
});

it('stops reading a file that grows past the cap after its size was checked', async () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-local-grow-')));
  roots.push(root);
  const playlist = path.join(root, 'list.m3u');
  fs.writeFileSync(playlist, '#EXTM3U\n');
  let read = 0;
  let grown = false;
  const fileSystem = swappingFileSystem(null, bytes => { read += bytes; });
  const realOpen = fileSystem.promises.open;
  fileSystem.promises.open = async (...args) => {
    const handle = await realOpen(...args);
    const stat = handle.stat.bind(handle);
    return new Proxy(handle, {
      get(target, property) {
        if (property === 'stat') {
          return async (...statArgs) => {
            const stats = await stat(...statArgs);
            if (!grown) { grown = true; fs.appendFileSync(playlist, Buffer.alloc(64 * 1024)); }
            return stats;
          };
        }
        return target[property];
      }
    });
  };
  const registry = registryWith(fileSystem, [playlist], 1024);
  await assert.rejects(registry.readApproved(pathToFileURL(playlist).href), /too large/);
  assert.ok(read <= 1025, `read ${read} bytes`);
});
