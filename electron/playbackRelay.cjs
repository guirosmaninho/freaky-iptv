const http = require('node:http');

const DEFAULTS = {
  idleMs: 5000,
  replayBytes: 8 * 1024 * 1024,
  reconnectDelayMs: 250,
  maxReconnectDelayMs: 30_000,
  maxPlaybackReconnects: 4,
  recorderMaxBufferedBytes: 16 * 1024 * 1024
};

function isPlaylistResponse(contentType, firstBytes) {
  if (/mpegurl/i.test(contentType || '')) return true;
  return Boolean(firstBytes && firstBytes.subarray(0, 16).toString('utf8').replace(/^\uFEFF/, '').trimStart().startsWith('#EXTM3U'));
}

/**
 * Shared loopback relays: one upstream connection per source, fanned out to
 * the player, the compatibility engine and the recorder. Some IPTV providers
 * allow one connection per account, so a recording reuses the player's relay.
 *
 * Holders keep a relay open: 'playback' (the player) and 'recording'. A relay
 * closes when its last holder releases it. A slow player pauses the upstream
 * only when no recorder is attached; a recorder never pauses it.
 */
function createPlaybackRelayService({ openUpstream, media, onBytes = () => {}, logger = console, now = () => Date.now(), options = {} }) {
  const config = { ...DEFAULTS, ...options };
  const relays = new Map();
  const relayBySourceUrl = new Map();
  let sequence = 0;

  function nextId() {
    sequence += 1;
    return `relay-${Date.now().toString(36)}-${sequence.toString(36)}`;
  }

  function hasRecorder(relay) {
    return relay.holders.has('recording') || [...relay.clients].some(client => client.isRecorder);
  }

  function close(relay) {
    if (!relay || relay.closed) return;
    relay.closed = true;
    if (relay.url) media.unregister(relay.url);
    clearTimeout(relay.idleTimer);
    clearTimeout(relay.reconnectTimer);
    relay.idleTimer = null;
    relay.reconnectTimer = null;
    for (const client of relay.clients) {
      try { if (!client.response.writableEnded) client.response.end(); } catch { /* client already gone */ }
    }
    relay.clients.clear();
    relay.blockedClients.clear();
    if (relay.upstreamResponse) {
      try { relay.upstreamResponse.destroy(); } catch { /* already destroyed */ }
      relay.upstreamResponse = null;
    }
    try { relay.server?.close(); } catch { /* not listening */ }
    try { relay.server?.closeAllConnections?.(); } catch { /* not listening */ }
    relays.delete(relay.id);
    if (relayBySourceUrl.get(relay.sourceUrl) === relay.id) relayBySourceUrl.delete(relay.sourceUrl);
    for (const waiter of relay.inputWaiters.splice(0)) waiter.reject(new Error('Playback relay closed.'));
  }

  function release(id, holder) {
    const relay = relays.get(id);
    if (!relay) return true;
    relay.holders.delete(holder);
    if (relay.holders.size === 0) close(relay);
    else scheduleIdleCheck(relay);
    return true;
  }

  function acquire(id, holder) {
    const relay = relays.get(id);
    if (!relay || relay.closed) return null;
    relay.holders.add(holder);
    clearTimeout(relay.idleTimer);
    relay.idleTimer = null;
    return relay;
  }

  /** Without clients, the upstream connection is dropped after a grace
   *  period; the relay itself stays available to its holders. */
  function scheduleIdleCheck(relay) {
    if (relay.closed || relay.clients.size > 0 || relay.holders.has('recording')) return;
    clearTimeout(relay.idleTimer);
    relay.idleTimer = setTimeout(() => {
      relay.idleTimer = null;
      if (relay.closed || relay.clients.size > 0 || relay.holders.has('recording')) return;
      if (relay.holders.size === 0) {
        close(relay);
        return;
      }
      if (relay.upstreamResponse) {
        try { relay.upstreamResponse.destroy(); } catch { /* already destroyed */ }
        relay.upstreamResponse = null;
        relay.connecting = false;
      }
    }, config.idleMs);
    relay.idleTimer.unref?.();
  }

  function appendReplay(relay, chunk) {
    relay.replayChunks.push(chunk);
    relay.replayBytes += chunk.length;
    while (relay.replayBytes > config.replayBytes && relay.replayChunks.length > 0) {
      relay.replayBytes -= relay.replayChunks.shift().length;
    }
  }

  function sendHeaders(relay, client) {
    if (client.closed || client.headersSent || !relay.headersReady) return;
    media.writeCorsHeaders(client.response, {
      statusCode: relay.statusCode >= 200 && relay.statusCode < 400 ? 200 : relay.statusCode,
      headers: { 'Content-Type': relay.contentType || 'video/MP2T', 'Cache-Control': 'no-cache' }
    });
    client.headersSent = true;
    client.response.flushHeaders?.();
    if (client.needsReplay) {
      client.needsReplay = false;
      for (const chunk of relay.replayChunks) writeToClient(relay, client, chunk);
    }
  }

  function resumeIfUnblocked(relay) {
    if (relay.blockedClients.size === 0 && relay.upstreamResponse && !relay.upstreamResponse.destroyed && relay.upstreamResponse.isPaused()) {
      relay.upstreamResponse.resume();
    }
  }

  function unblock(relay, client) {
    client.blocked = false;
    relay.blockedClients.delete(client);
    resumeIfUnblocked(relay);
  }

  /** Writes one chunk. Returns true when the upstream must pause for it. */
  function writeToClient(relay, client, chunk) {
    if (client.closed || client.response.writableEnded) return false;
    if (client.isRecorder) {
      // Never pause the source for the recorder; a stalled disk drops data
      // instead of growing memory without bound.
      if (client.response.writableLength > config.recorderMaxBufferedBytes) {
        relay.droppedRecorderBytes += chunk.length;
        return false;
      }
      client.response.write(chunk);
      return false;
    }
    if (client.blocked) {
      if (hasRecorder(relay)) relay.droppedPlayerBytes += chunk.length;
      return false;
    }
    if (client.response.write(chunk)) return false;
    client.blocked = true;
    client.response.once('drain', () => unblock(relay, client));
    // A recorder must keep receiving data: the slow player loses chunks.
    if (hasRecorder(relay)) return false;
    relay.blockedClients.add(client);
    return true;
  }

  function broadcast(relay, chunk) {
    let pause = false;
    for (const client of relay.clients) {
      sendHeaders(relay, client);
      if (!client.headersSent) continue;
      if (writeToClient(relay, client, chunk)) pause = true;
    }
    if (pause && relay.upstreamResponse && !hasRecorder(relay)) relay.upstreamResponse.pause();
  }

  function endClients(relay) {
    for (const client of relay.clients) {
      try { if (!client.response.writableEnded) client.response.end(); } catch { /* client already gone */ }
    }
    relay.clients.clear();
    relay.blockedClients.clear();
    scheduleIdleCheck(relay);
  }

  function scheduleReconnect(relay) {
    if (relay.closed || relay.reconnectTimer) return;
    const recording = relay.holders.has('recording');
    if (relay.clients.size === 0 && !recording) {
      scheduleIdleCheck(relay);
      return;
    }
    // The player owns the next engine/quality once transport recovery is
    // exhausted. A recording keeps reconnecting until its own bound fails it.
    if (!recording && (!relay.autoReconnect || relay.reconnectFailures >= config.maxPlaybackReconnects)) {
      endClients(relay);
      return;
    }
    const delay = Math.min(config.reconnectDelayMs * 2 ** relay.reconnectFailures, config.maxReconnectDelayMs);
    relay.reconnectTimer = setTimeout(() => {
      relay.reconnectTimer = null;
      startUpstream(relay);
    }, delay);
  }

  function settleInputWaiters(relay) {
    if (!relay.inputInspected) return;
    for (const waiter of relay.inputWaiters.splice(0)) waiter.resolve({ isPlaylist: relay.isPlaylist, statusCode: relay.statusCode });
  }

  function startUpstream(relay) {
    if (relay.closed || relay.connecting || relay.upstreamResponse) return;
    relay.connecting = true;
    openUpstream(relay.sourceUrl).then(response => {
      if (relay.closed) {
        response.destroy();
        return;
      }
      relay.upstreamResponse = response;
      relay.statusCode = response.statusCode || 502;
      relay.contentType = response.headers['content-type'] || 'video/MP2T';
      relay.headersReady = true;
      relay.connecting = false;
      relay.lastError = null;
      relay.connectedAt = now();
      for (const client of relay.clients) sendHeaders(relay, client);

      let settled = false;
      const reconnect = error => {
        if (settled) return;
        settled = true;
        if (relay.upstreamResponse === response) relay.upstreamResponse = null;
        relay.connecting = false;
        relay.blockedClients.clear();
        // An empty 200 or an early EOF is not proof of a healthy stream.
        relay.reconnectFailures += 1;
        if (error) {
          relay.lastError = 'Upstream stream interrupted.';
          logger.warn('Playback relay upstream interrupted.');
        }
        if (!relay.inputInspected) {
          relay.inputInspected = true;
          relay.isPlaylist = isPlaylistResponse(relay.contentType, null);
          settleInputWaiters(relay);
        }
        // A new connection can start at a different transport-stream
        // boundary. Do not prepend stale replay data to late consumers.
        relay.replayChunks = [];
        relay.replayBytes = 0;
        scheduleReconnect(relay);
      };

      response.on('data', chunk => {
        if (now() - relay.connectedAt >= 10_000) relay.reconnectFailures = 0;
        relay.bytesDownloaded += chunk.length;
        relay.lastDataAt = now();
        onBytes(chunk.length, relay);
        if (!relay.inputInspected) {
          relay.inputInspected = true;
          relay.isPlaylist = isPlaylistResponse(relay.contentType, chunk);
          settleInputWaiters(relay);
        }
        appendReplay(relay, chunk);
        broadcast(relay, chunk);
      });
      response.once('error', reconnect);
      response.once('end', () => reconnect(null));
      response.once('close', () => reconnect(null));
    }).catch(() => {
      relay.lastError = 'Upstream stream unavailable.';
      relay.connecting = false;
      relay.reconnectFailures += 1;
      logger.warn('Playback relay could not open upstream.');
      scheduleReconnect(relay);
    });
  }

  function handleClient(relay, request, response) {
    if (media.rejectUnlessAuthorized(request, response)) return;
    clearTimeout(relay.idleTimer);
    relay.idleTimer = null;
    let isRecorder = false;
    try {
      isRecorder = new URL(request.url || '/', 'http://127.0.0.1/').searchParams.get('consumer') === 'recording';
    } catch { /* malformed URL: treat as a player */ }
    const client = { response, headersSent: false, closed: false, blocked: false, needsReplay: relay.headersReady, isRecorder };
    relay.clients.add(client);
    // A recorder joining a paused upstream must not wait for the player.
    if (isRecorder) {
      for (const blocked of relay.blockedClients) blocked.blocked = true;
      relay.blockedClients.clear();
      resumeIfUnblocked(relay);
    }
    sendHeaders(relay, client);
    startUpstream(relay);
    response.once('close', () => {
      client.closed = true;
      relay.clients.delete(client);
      unblock(relay, client);
      scheduleIdleCheck(relay);
    });
  }

  /** Starts or reuses the relay for sourceUrl and adds holder to it. */
  function start(sourceUrl, { autoReconnect = true, holder = 'playback' } = {}) {
    const existing = relays.get(relayBySourceUrl.get(sourceUrl));
    if (existing && !existing.closed) {
      existing.holders.add(holder);
      clearTimeout(existing.idleTimer);
      existing.idleTimer = null;
      if (holder === 'playback') existing.autoReconnect = autoReconnect === true;
      return Promise.resolve(existing);
    }
    const relay = {
      id: nextId(),
      sourceUrl,
      url: null,
      server: null,
      clients: new Set(),
      blockedClients: new Set(),
      holders: new Set([holder]),
      upstreamResponse: null,
      connecting: false,
      headersReady: false,
      statusCode: 200,
      contentType: 'video/MP2T',
      bytesDownloaded: 0,
      droppedPlayerBytes: 0,
      droppedRecorderBytes: 0,
      lastDataAt: 0,
      connectedAt: 0,
      replayChunks: [],
      replayBytes: 0,
      lastError: null,
      idleTimer: null,
      reconnectTimer: null,
      reconnectFailures: 0,
      autoReconnect: autoReconnect === true,
      inputInspected: false,
      isPlaylist: false,
      inputWaiters: [],
      closed: false
    };
    return new Promise((resolve, reject) => {
      const server = http.createServer((request, response) => handleClient(relay, request, response));
      server.on('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        if (!address || typeof address !== 'object') {
          server.close();
          reject(new Error('Could not start playback relay.'));
          return;
        }
        relay.server = server;
        relay.url = `http://127.0.0.1:${address.port}/source?token=${media.token}`;
        media.register(relay.url);
        relays.set(relay.id, relay);
        relayBySourceUrl.set(sourceUrl, relay.id);
        resolve(relay);
      });
    });
  }

  /** Opens the upstream if needed and reports whether it is a playlist, so
   *  native consumers never receive a provider playlist with remote URLs. */
  function inspectInput(relay, timeoutMs = 10_000) {
    if (relay.closed) return Promise.reject(new Error('Playback relay closed.'));
    if (relay.inputInspected) return Promise.resolve({ isPlaylist: relay.isPlaylist, statusCode: relay.statusCode });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        relay.inputWaiters = relay.inputWaiters.filter(waiter => waiter.resolve !== done);
        scheduleIdleCheck(relay);
        reject(new Error('Playback relay input timed out.'));
      }, timeoutMs);
      const done = value => { clearTimeout(timer); resolve(value); };
      relay.inputWaiters.push({ resolve: done, reject: error => { clearTimeout(timer); reject(error); } });
      startUpstream(relay);
    });
  }

  return {
    acquire,
    closeAll: () => { for (const relay of [...relays.values()]) close(relay); },
    /** Drops one kind of holder everywhere, e.g. every player when the window closes. */
    releaseAll: holder => { for (const relay of [...relays.values()]) release(relay.id, holder); },
    get: id => relays.get(id) || null,
    inspectInput,
    recorderUrl: relay => `${relay.url}&consumer=recording`,
    release,
    start,
    traffic: id => relays.get(id)?.bytesDownloaded || 0,
    size: () => relays.size
  };
}

module.exports = { createPlaybackRelayService, isPlaylistResponse };
