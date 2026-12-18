const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { once } = require('node:events');
const { pathToFileURL } = require('node:url');
const { after, before, describe, it } = require('node:test');
const { createSourceDownloader } = require('../electron/textDownload.cjs');
const { createLocalSourceRegistry } = require('../electron/localSources.cjs');

let server;
let origin;
const requests = [];
const playlist = '#EXTM3U\n#EXTINF:-1,Ação\nhttps://stream.invalid/1.ts\n';

before(async () => {
  server = http.createServer((request, response) => {
    requests.push({ url: request.url, headers: request.headers });
    switch (request.url) {
      case '/gzip':
        response.writeHead(200, { 'Content-Encoding': 'gzip', ETag: '"v1"', 'Last-Modified': 'Wed, 01 Jan 2026 00:00:00 GMT' });
        return response.end(zlib.gzipSync(playlist));
      case '/brotli':
        response.writeHead(200, { 'Content-Encoding': 'br' });
        return response.end(zlib.brotliCompressSync(playlist));
      case '/conditional':
        if (request.headers['if-none-match'] === '"v1"') return response.writeHead(304).end();
        response.writeHead(200, { ETag: '"v1"' });
        return response.end(playlist);
      case '/unauthorized': return response.writeHead(401).end('token=secret');
      case '/forbidden': return response.writeHead(403).end();
      case '/missing': return response.writeHead(404).end();
      case '/error': return response.writeHead(500).end();
      case '/large':
        response.writeHead(200);
        return response.end(Buffer.alloc(4096, 0x41));
      case '/bomb':
        response.writeHead(200, { 'Content-Encoding': 'gzip' });
        return response.end(zlib.gzipSync(Buffer.alloc(8192, 0x41)));
      case '/slow': return undefined;
      default:
        response.writeHead(200);
        return response.end(playlist);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

const resolveTarget = async hostname => ({ address: hostname, family: 4 });

describe('source text downloads', () => {
  const downloader = createSourceDownloader({ resolveTarget, maxBytes: 1024, maxDecodedBytes: 2048, timeoutMs: 300 });

  it('asks for compressed text and decodes gzip and brotli', async () => {
    const gzip = await downloader.downloadSourceText(`${origin}/gzip`);
    assert.deepEqual(gzip, { ok: true, notModified: false, text: playlist, etag: '"v1"', lastModified: 'Wed, 01 Jan 2026 00:00:00 GMT' });
    assert.equal(requests.at(-1).headers['accept-encoding'], 'gzip, deflate, br');
    assert.equal((await downloader.downloadSourceText(`${origin}/brotli`)).text, playlist);
  });

  it('sends validators and reports an unchanged source', async () => {
    assert.deepEqual(await downloader.downloadSourceText(`${origin}/conditional`, { etag: '"v1"', lastModified: 'Wed, 01 Jan 2026 00:00:00 GMT' }),
      { ok: true, notModified: true });
    assert.equal(requests.at(-1).headers['if-none-match'], '"v1"');
    assert.equal(requests.at(-1).headers['if-modified-since'], 'Wed, 01 Jan 2026 00:00:00 GMT');
    const fresh = await downloader.downloadSourceText(`${origin}/conditional`);
    assert.equal(fresh.notModified, false);
    assert.equal(requests.at(-1).headers['if-none-match'], undefined);
  });

  it('returns structured error codes without URLs or provider text', async () => {
    for (const [route, code] of [['unauthorized', 'unauthorized'], ['forbidden', 'forbidden'], ['missing', 'not-found'],
      ['error', 'http'], ['large', 'too-large'], ['bomb', 'too-large'], ['slow', 'timeout']]) {
      assert.deepEqual(await downloader.downloadSourceText(`${origin}/${route}`), { ok: false, code }, route);
    }
    assert.deepEqual(await downloader.downloadSourceText('ftp://example.invalid/list.m3u'), { ok: false, code: 'invalid' });
    assert.deepEqual(await downloader.downloadSourceText('not a url'), { ok: false, code: 'invalid' });
    const blocked = createSourceDownloader({ resolveTarget: async () => { throw new Error('Private and local network destinations are blocked.'); } });
    assert.deepEqual(await blocked.downloadSourceText(`${origin}/`), { ok: false, code: 'network' });
    await assert.rejects(downloader.downloadUrlText(`${origin}/unauthorized`), error => {
      assert.equal(error.message, 'Source download failed.');
      assert.equal(error.code, 'unauthorized');
      return true;
    });
    assert.equal(await downloader.downloadUrlText(`${origin}/`), playlist);
  });

  it('reads approved local files with the same caps and inflates .gz guides', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-local-download-'));
    try {
      const guide = path.join(root, 'guide.xml.gz');
      fs.writeFileSync(guide, zlib.gzipSync('<tv></tv>'));
      const big = path.join(root, 'big.m3u');
      fs.writeFileSync(big, Buffer.alloc(2048, 0x41));
      let approved = [];
      const registry = createLocalSourceRegistry({ getApprovedPaths: () => approved, setApprovedPaths: next => { approved = next; } });
      const local = createSourceDownloader({ resolveTarget, readApprovedLocalFile: registry.readApproved, maxBytes: 1024 });
      const guideUrl = pathToFileURL(fs.realpathSync.native(guide)).href;
      assert.deepEqual(await local.downloadSourceText(guideUrl), { ok: false, code: 'invalid' });
      assert.equal((await registry.approve(guide, 'guide')).ok, true);
      assert.deepEqual(await local.downloadSourceText(guideUrl), { ok: true, notModified: false, text: '<tv></tv>' });
      approved.push(fs.realpathSync.native(big));
      assert.deepEqual(await local.downloadSourceText(pathToFileURL(fs.realpathSync.native(big)).href), { ok: false, code: 'too-large' });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
