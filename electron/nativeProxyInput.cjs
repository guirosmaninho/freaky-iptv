const crypto = require('node:crypto');
const http = require('node:http');
const { pipeline } = require('node:stream/promises');
const { openStreamingHttpRequest } = require('./streamingHttpCore.cjs');

const MAX_PLAYLIST_BYTES = 4 * 1024 * 1024;
const MAX_RESOURCES = 32_768;

// Native demuxers resolve HLS segments, variants and encryption keys themselves.
// Give them private loopback URLs so every actual fetch follows the host's network policy.
async function startNativeProxyInput(sourceUrl, { listen, resolveTarget, signal, onBytes }) {
  const secret = crypto.randomBytes(24).toString('hex');
  const routes = new Map();
  const byUrl = new Map();
  let nextId = 0;
  let port;
  let rootPath;
  function localUrl(value, base) {
    const remote = new URL(value, base);
    if (!['http:', 'https:'].includes(remote.protocol)) throw new Error('Unsupported media resource.');
    let route = byUrl.get(remote.href);
    if (!route) {
      // Preserve common extensions for native demuxers that filter segment types.
      const suffix = /\.[a-z0-9]{1,5}$/i.exec(remote.pathname)?.[0] || '';
      route = `/${secret}/${nextId++}${suffix}`;
      byUrl.set(remote.href, route);
    }
    routes.delete(route);
    routes.set(route, remote.href);
    if (routes.size > MAX_RESOURCES) {
      const oldest = routes.keys().next().value;
      byUrl.delete(routes.get(oldest));
      routes.delete(oldest);
    }
    return `http://127.0.0.1:${port}${route}`;
  }
  async function serve(req, res) {
    const remote = req.url === rootPath ? sourceUrl : routes.get(req.url);
    if (!remote || req.method !== 'GET') return res.writeHead(404).end();
    const range = req.headers.range;
    if (range && !/^bytes=\d*-\d*$/.test(range)) return res.writeHead(416).end();
    const input = await openStreamingHttpRequest(remote, { resolveTarget, range, signal, timeoutMs: 10_000 });
    if (res.destroyed || signal.aborted) {
      input.destroy();
      return;
    }
    res.once('close', () => input.destroy());
    if (input.statusCode < 200 || input.statusCode >= 300) {
      input.destroy();
      return res.writeHead(502).end();
    }
    const mime = input.headers['content-type'] || 'application/octet-stream';
    // Providers sometimes serve an extensionless HLS manifest as octet-stream.
    const iterator = input[Symbol.asyncIterator]();
    const prefix = [];
    let prefixBytes = 0;
    while (prefixBytes < 10) {
      const first = await iterator.next();
      if (first.done) break;
      prefix.push(first.value);
      prefixBytes += first.value.length;
    }
    const header = Buffer.concat(prefix);
    const playlist = /mpegurl/i.test(mime) || /\.m3u8?$/i.test(new URL(input.finalUrl).pathname) ||
      header.subarray(0, 10).toString('utf8').replace(/^\uFEFF/, '').startsWith('#EXTM3U');
    // DASH, HDS and Smooth Streaming manifests carry absolute segment URLs
    // that are not rewritten here, so a native demuxer would fetch them
    // directly. Only HLS playlists and media bodies are relayed.
    const textStart = header.subarray(0, 64).toString('utf8').replace(/^\uFEFF/, '').trimStart();
    if (!playlist && (/dash\+xml|f4m|vnd\.ms-sstr/i.test(mime) || /\.(?:mpd|f4m|ism|isml)$/i.test(new URL(input.finalUrl).pathname) ||
        /^<(?:\?xml|MPD|manifest|SmoothStreamingMedia)\b/i.test(textStart))) {
      input.destroy();
      res.writeHead(415).end();
      return;
    }
    async function* body() {
      onBytes(header.length);
      yield header;
      for await (const chunk of iterator) {
        onBytes(chunk.length);
        yield chunk;
      }
    }
    if (playlist) {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of body()) {
        bytes += chunk.length;
        if (bytes > MAX_PLAYLIST_BYTES) throw new Error('Media playlist is too large.');
        chunks.push(chunk);
      }
      const rewritten = Buffer.concat(chunks).toString('utf8').split(/\r?\n/).map(line => {
        if (!line.trim()) return '';
        if (!line.startsWith('#')) return localUrl(line.trim(), input.finalUrl);
        return line.replace(/([:,](?:[A-Z-]*URI))="([^"]+)"/g, (_attribute, key, value) =>
          `${key}="${localUrl(value, input.finalUrl)}"`);
      }).join('\n');
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-store' }).end(rewritten);
      return;
    }
    const headers = { 'Content-Type': mime };
    for (const key of ['content-length', 'content-range', 'accept-ranges']) {
      if (input.headers[key]) headers[key] = input.headers[key];
    }
    res.writeHead(input.statusCode, headers);
    await pipeline(body(), res);
  }
  const server = http.createServer((req, res) => {
    serve(req, res).catch(() => {
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end();
    });
  });
  port = await listen(server);
  const root = localUrl(sourceUrl);
  // A long-running live playlist may reference many segments. Its root remains
  // addressable across reloads even after old segment routes are evicted.
  rootPath = new URL(root).pathname;
  return root;
}

module.exports = { startNativeProxyInput };
