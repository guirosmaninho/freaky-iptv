const http = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

// Compatibility playback is a fragmented MP4, so Chromium cannot seek by
// byte range. Seek the local MKV before starting a fresh FFmpeg transcode.
function recordingArgs(file, encoder, position = 0) {
  if (!Number.isFinite(position) || position < 0 || position > 7 * 86400) {
    throw new RangeError('Invalid recording position.');
  }
  return [
    '-hide_banner', '-loglevel', 'error',
    ...(position > 0 ? ['-ss', position.toFixed(3)] : []), '-i', file,
    '-map', '0:v:0?', '-map', '0:a:0?', '-c:v', 'libx264', '-preset', 'veryfast',
    '-pix_fmt', 'yuv420p', '-c:a', encoder, '-movflags',
    '+frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1'
  ];
}

function createRecordingPlayback({
  resolveFfmpegPath, getPreferredAacEncoder, writeCorsHeaders, localMediaTokenMatches,
  registerTrustedLocalMediaUrl, unregisterTrustedLocalMediaUrl, token
}) {
  let active;
  function stop() {
    if (!active) return;
    const { server, controller, url, children } = active;
    active = null;
    if (url) unregisterTrustedLocalMediaUrl(url);
    controller.abort();
    for (const child of children) child.kill();
    server?.closeAllConnections();
  }

  async function start(entry, position) {
    stop();
    const controller = new AbortController();
    const { signal } = controller;
    const children = new Set();
    const session = { controller, children };
    active = session;
    const args = recordingArgs(entry.absolutePath, await getPreferredAacEncoder(), position);
    signal.throwIfAborted();

    const server = http.createServer((request, response) => {
      if (request.method !== 'GET') {
        writeCorsHeaders(response, { statusCode: request.method === 'OPTIONS' ? 204 : 405 });
        response.end();
        return;
      }
      if (!localMediaTokenMatches(request) || signal.aborted) {
        response.writeHead(404);
        response.end();
        return;
      }

      const child = spawn(resolveFfmpegPath(), args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      children.add(child);
      child.stdout.once('data', () => {
        writeCorsHeaders(response, { headers: { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' } });
      });
      child.stdout.pipe(response, { end: false });
      response.once('close', () => { if (children.has(child)) child.kill(); });
      const finish = () => {
        if (!children.delete(child) || response.destroyed) return;
        if (!response.headersSent) writeCorsHeaders(response, { statusCode: 500 });
        response.end();
      };
      child.once('error', finish);
      child.once('close', finish);
    });
    session.server = server;
    const ready = once(server, 'listening', { signal });
    server.listen({ port: 0, host: '127.0.0.1', signal });
    await ready;
    signal.throwIfAborted();
    session.url = `http://127.0.0.1:${server.address().port}/recording.mp4?token=${token}`;
    registerTrustedLocalMediaUrl(session.url);
    return session.url;
  }

  return { start, stop };
}

module.exports = { createRecordingPlayback, recordingArgs };
