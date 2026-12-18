const crypto = require('node:crypto');
const http = require('node:http');
const { once } = require('node:events');
const { spawn: spawnProcess } = require('node:child_process');
const { getFfmpegProbeArgs, getFfmpegProxyModes, getNextFfmpegProxyMode } = require('./platformCore.cjs');
const { USER_AGENTS } = require('./hostConstants.cjs');
const { NETWORK_PROTOCOL_WHITELIST } = require('./recordingService.cjs');

const LIBVLC_STARTUP_TIMEOUT_MS = process.platform === 'darwin' ? 60_000 : 7000;
const MAX_LIBVLC_BUFFERED_BYTES = 8 * 1024 * 1024;

function ffmpegProxyArgs({ platform, audioEncoder, mode, inputUrl }) {
  const modes = getFfmpegProxyModes(platform, audioEncoder);
  const selectedMode = modes[mode] || modes.copy;
  return {
    label: selectedMode.label,
    args: [
      '-hide_banner',
      '-loglevel', 'warning',
      // +genpts regenerates PTS; discardcorrupt is not used because it drops
      // valid frames from live IPTV streams with minor TS issues.
      '-fflags', '+genpts',
      ...getFfmpegProbeArgs(platform, mode),
      '-protocol_whitelist', NETWORK_PROTOCOL_WHITELIST,
      '-user_agent', USER_AGENTS.vlc,
      // The local relay and player own bounded retries. Let EOF drain the
      // decoder instead of making FFmpeg loop a finite input indefinitely.
      '-rw_timeout', '10000000',
      ...(selectedMode.inputArgs || []),
      '-i', inputUrl,
      ...selectedMode.args,
      '-sn',
      '-dn',
      '-f', 'mpegts',
      '-mpegts_flags', '+resend_headers',
      '-flush_packets', '1',
      'pipe:1'
    ]
  };
}

/**
 * Compatibility engines: an FFmpeg remux/transcode and the LibVLC helper.
 * Both read only loopback input (a TS relay, or a native proxy that rewrites
 * playlists), and their output is served from a token-protected listener
 * bound by this process to port 0.
 */
function createProxyService({
  media,
  relays,
  startNativeProxyInput,
  resolveTarget,
  resolveFfmpegPath,
  getPreferredAacEncoder,
  findLibVlcHelper,
  spawn = spawnProcess,
  platform = process.platform,
  env = process.env,
  logger = console
}) {
  let current = null;
  let bytesDownloaded = 0;

  function stop(id) {
    const proxy = current;
    if (!proxy || (id !== undefined && id !== proxy.id)) return;
    current = null;
    proxy.controller.abort();
    for (const server of proxy.servers) {
      if (server.freakyIptvTrustedUrl) media.unregister(server.freakyIptvTrustedUrl);
      server.close();
      server.closeAllConnections();
    }
    for (const child of proxy.children) {
      child.stdin?.end();
      child.kill();
    }
    if (proxy.relayId) relays.release(proxy.relayId, `proxy:${proxy.id}`);
  }

  async function listen(proxy, server) {
    const { signal } = proxy.controller;
    signal.throwIfAborted();
    const ready = once(server, 'listening', { signal });
    proxy.servers.add(server);
    server.listen({ port: 0, host: '127.0.0.1', signal });
    await ready;
    signal.throwIfAborted();
    return server.address().port;
  }

  async function publish(proxy, server) {
    const port = await listen(proxy, server);
    proxy.controller.signal.throwIfAborted();
    const trustedUrl = `http://127.0.0.1:${port}/stream?token=${media.token}`;
    server.freakyIptvTrustedUrl = trustedUrl;
    media.register(trustedUrl);
    return { ok: true, url: trustedUrl, proxyId: proxy.id };
  }

  /** A shared relay is only used for transport streams: a playlist body would
   *  make the native engine fetch provider segment URLs directly. */
  async function selectInput(proxy, url, relayId) {
    const sharedRelay = relayId ? relays.get(relayId) : null;
    if (relayId && (!sharedRelay || sharedRelay.sourceUrl !== url)) throw new Error('The playback relay is no longer available.');
    if (sharedRelay) {
      relays.acquire(sharedRelay.id, `proxy:${proxy.id}`);
      proxy.relayId = sharedRelay.id;
      const input = await relays.inspectInput(sharedRelay).catch(() => ({ isPlaylist: false }));
      if (!input.isPlaylist) return sharedRelay.url;
      relays.release(sharedRelay.id, `proxy:${proxy.id}`);
      proxy.relayId = null;
    }
    bytesDownloaded = 0;
    return startNativeProxyInput(url, {
      listen: server => listen(proxy, server),
      resolveTarget,
      signal: proxy.controller.signal,
      onBytes: count => { if (current === proxy) bytesDownloaded += count; }
    });
  }

  function startLibVlcProcess(proxy, helper, inputUrl, stdoutMode, extraEnv = {}) {
    const child = spawn(helper, stdoutMode ? ['--stdout'] : [], {
      env: { ...env, IPTV_PROXY_SOURCE_URL: inputUrl, ...extraEnv },
      windowsHide: true,
      stdio: ['pipe', stdoutMode ? 'pipe' : 'ignore', 'ignore']
    });
    proxy.children.add(child);
    child.on('error', () => {});
    child.once('close', () => proxy.children.delete(child));
    return child;
  }

  /** Serves the helper's standard output to every client with per-client
   *  backpressure; the helper pauses only while all clients are blocked. */
  async function serveLibVlcStdout(proxy, child) {
    const clients = new Set();
    let header = null;
    child.stdout.on('data', chunk => {
      if (!header) header = chunk.subarray(0, Math.min(chunk.length, 188 * 7));
      let anyReady = clients.size === 0;
      for (const client of clients) {
        if (client.blocked) continue;
        if (client.response.writableLength > MAX_LIBVLC_BUFFERED_BYTES) continue;
        if (!client.response.write(chunk)) {
          client.blocked = true;
          client.response.once('drain', () => {
            client.blocked = false;
            child.stdout.resume();
          });
        } else {
          anyReady = true;
        }
      }
      if (!anyReady) child.stdout.pause();
    });
    child.stdout.once('end', () => { for (const client of clients) client.response.end(); });
    const server = http.createServer((request, response) => {
      if (media.rejectUnlessAuthorized(request, response)) return;
      media.writeCorsHeaders(response, { headers: { 'Content-Type': 'video/MP2T', 'Cache-Control': 'no-cache' } });
      const client = { response, blocked: false };
      clients.add(client);
      if (header) response.write(header);
      child.stdout.resume();
      response.once('close', () => {
        clients.delete(client);
        child.stdout.resume();
      });
    });
    return publish(proxy, server);
  }

  async function waitForFirstOutput(proxy, child) {
    const { signal } = proxy.controller;
    const timeout = AbortSignal.timeout(LIBVLC_STARTUP_TIMEOUT_MS);
    const combined = AbortSignal.any([signal, timeout]);
    child.stdout.pause();
    const readable = once(child.stdout, 'readable', { signal: combined }).then(() => 'data');
    const exited = once(child, 'exit', { signal: combined }).then(([code]) => ({ code }));
    // The losing promise rejects when the timeout fires later.
    readable.catch(() => {});
    exited.catch(() => {});
    let result = await Promise.race([readable, exited]);
    // End of output also signals 'readable'; only buffered bytes count.
    if (result === 'data' && child.stdout.readableLength === 0) result = await exited;
    if (result !== 'data') {
      const error = new Error('LibVLC exited before producing output.');
      error.exitCode = result.code;
      throw error;
    }
  }

  async function startLegacyLibVlc(proxy, helper, inputUrl) {
    // Helpers built before --stdout existed need a port reserved for them.
    const port = await new Promise((resolve, reject) => {
      const probe = require('node:net').createServer();
      probe.unref();
      probe.once('error', reject);
      probe.listen(0, '127.0.0.1', () => {
        const value = probe.address().port;
        probe.close(() => resolve(value));
      });
    });
    const outputKey = crypto.randomBytes(24).toString('hex');
    const child = startLibVlcProcess(proxy, helper, inputUrl, false, { IPTV_PROXY_PORT: String(port), IPTV_PROXY_OUTPUT_KEY: outputKey });
    const deadline = Date.now() + LIBVLC_STARTUP_TIMEOUT_MS;
    const output = `http://127.0.0.1:${port}/${outputKey}/stream`;
    for (;;) {
      proxy.controller.signal.throwIfAborted();
      if (current !== proxy || child.exitCode !== null || child.signalCode) throw new Error('LibVLC exited before opening its endpoint.');
      const connected = await new Promise(resolve => {
        const socket = require('node:net').connect(port, '127.0.0.1');
        socket.setTimeout(500);
        socket.once('connect', () => { socket.end(); resolve(true); });
        socket.once('timeout', () => { socket.destroy(); resolve(false); });
        socket.once('error', () => resolve(false));
      });
      if (connected) break;
      if (Date.now() >= deadline) throw new Error('Timed out waiting for LibVLC.');
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    const server = http.createServer((request, response) => {
      if (media.rejectUnlessAuthorized(request, response)) return;
      const upstream = http.get(output, upstreamResponse => {
        media.writeCorsHeaders(response, { statusCode: upstreamResponse.statusCode || 200, headers: { 'Content-Type': 'video/MP2T', 'Cache-Control': 'no-cache' } });
        upstreamResponse.pipe(response);
      });
      upstream.on('error', () => {
        if (!response.headersSent) media.writeCorsHeaders(response, { statusCode: 502 });
        response.end();
      });
      response.on('close', () => upstream.destroy());
    });
    return publish(proxy, server);
  }

  async function startLibVlc(proxy, inputUrl) {
    const helper = findLibVlcHelper();
    if (!helper) throw new Error('LibVLC unavailable.');
    const child = startLibVlcProcess(proxy, helper, inputUrl, true);
    try {
      await waitForFirstOutput(proxy, child);
    } catch (error) {
      if (error.exitCode !== 2) throw error;
      return startLegacyLibVlc(proxy, helper, inputUrl);
    }
    return serveLibVlcStdout(proxy, child);
  }

  async function startFfmpeg(proxy, inputUrl, requestedMode) {
    const audioEncoder = await getPreferredAacEncoder();
    proxy.controller.signal.throwIfAborted();
    const server = http.createServer((request, response) => {
      if (media.rejectUnlessAuthorized(request, response)) return;
      if (current !== proxy) {
        response.writeHead(405).end();
        return;
      }
      let responseSent = false;
      let activeProcess = null;
      const run = mode => {
        if (request.socket.destroyed || current !== proxy) return;
        const { label, args } = ffmpegProxyArgs({ platform, audioEncoder, mode, inputUrl });
        logger.log(`[FFmpeg proxy] Spawning FFmpeg mode: ${label}`);
        const child = spawn(resolveFfmpegPath(), args, { windowsHide: true });
        activeProcess = child;
        proxy.children.add(child);
        child.once('close', () => proxy.children.delete(child));
        child.stdout.on('data', chunk => {
          if (!responseSent) {
            media.writeCorsHeaders(response, { headers: { 'Content-Type': 'video/MP2T', 'Cache-Control': 'no-cache' } });
            responseSent = true;
          }
          if (!response.write(chunk)) {
            child.stdout.pause();
            response.once('drain', () => child.stdout.resume());
          }
        });
        // Native diagnostics may contain the private relay token.
        child.stderr.resume();
        const retryOrEnd = failed => {
          if (failed && !responseSent && !request.socket.destroyed && current === proxy) {
            const nextMode = getNextFfmpegProxyMode(platform, mode);
            if (nextMode) {
              logger.warn(`[FFmpeg proxy] ${label} failed before output, retrying ${nextMode}.`);
              run(nextMode);
              return;
            }
          }
          if (!response.writableEnded) response.end();
        };
        child.on('exit', code => {
          logger.log(`[FFmpeg proxy] Process (${label}) exited with code ${code}`);
          retryOrEnd(code !== 0 && code !== null);
        });
        child.on('error', () => retryOrEnd(true));
      };
      response.on('close', () => activeProcess?.kill());
      run(requestedMode);
    });
    return publish(proxy, server);
  }

  async function start(url, options = {}) {
    stop();
    const proxy = { id: crypto.randomUUID(), controller: new AbortController(), servers: new Set(), children: new Set(), relayId: null };
    current = proxy;
    try {
      const inputUrl = await selectInput(proxy, url, options.relayId);
      proxy.controller.signal.throwIfAborted();
      if (options.mode === 'libvlc') return await startLibVlc(proxy, inputUrl);
      const requestedMode = options.mode === 'hardware'
        ? (platform === 'darwin' ? 'hardware-videotoolbox' : 'hardware-d3d11')
        : 'copy';
      return await startFfmpeg(proxy, inputUrl, requestedMode);
    } catch {
      stop(proxy.id);
      return { ok: false, errorCode: 'proxy', error: 'The compatibility video engine could not start.' };
    }
  }

  return {
    start,
    stop,
    traffic: () => (current?.relayId ? relays.traffic(current.relayId) : bytesDownloaded)
  };
}

module.exports = { createProxyService, ffmpegProxyArgs };
