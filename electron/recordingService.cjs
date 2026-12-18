const fs = require('node:fs');
const { once } = require('node:events');
const { spawn: spawnProcess } = require('node:child_process');
const { USER_AGENTS } = require('./hostConstants.cjs');

const MIN_FREE_BYTES = 1024 * 1024 * 1024;
// Loopback HTTP only: the input is always a host relay or native proxy, and
// FFmpeg must not follow a playlist to file:, concat: or other protocols.
const NETWORK_PROTOCOL_WHITELIST = 'http,tcp,crypto';

function isPlaylistUrl(urlText) {
  try {
    return /\.m3u8?$/i.test(new URL(urlText).pathname);
  } catch {
    return false;
  }
}

function recordingArgs({ inputUrl, outputPath, userAgent = USER_AGENTS.vlc }) {
  return [
    '-hide_banner', '-loglevel', 'warning',
    '-protocol_whitelist', NETWORK_PROTOCOL_WHITELIST,
    '-user_agent', userAgent,
    '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '4',
    '-i', inputUrl, '-map', '0:v:0?', '-map', '0:a:0?', '-c', 'copy', '-sn', '-dn', '-f', 'matroska', outputPath
  ];
}

async function freeBytes(directory, statfs = fs.promises.statfs) {
  const stats = await statfs(directory);
  return Number(stats.bavail) * Number(stats.bsize);
}

/**
 * Source recordings. FFmpeg only ever reads a loopback URL: the player's
 * relay, a relay created for the recording, or a native proxy input for HLS
 * playlists, so provider URLs and credentials never reach its arguments or
 * its diagnostics.
 */
function createRecordingService({
  relays,
  startNativeInput,
  assertSourceAllowed,
  resolveFfmpegPath,
  getDirectory,
  prepareDirectory,
  createOutputPath,
  onState = () => {},
  onTelemetry = () => {},
  spawn = spawnProcess,
  statfs = fs.promises.statfs,
  stat = fs.promises.stat,
  now = () => Date.now(),
  options = {}
}) {
  const config = {
    minFreeBytes: MIN_FREE_BYTES,
    watchdogMs: 2000,
    progressMs: 1000,
    reconnectingAfterMs: 8000,
    failAfterMs: 120_000,
    relayInspectTimeoutMs: 15_000,
    stopTimeoutMs: 4000,
    ...options
  };
  let state = { status: 'idle', mode: null, path: null, startedAtUtc: null, bytes: 0, error: null, reconnecting: false };
  let active = null;
  let stopPromise = null;

  function publicState(source = state) {
    const { path: _path, ...safe } = source;
    return { ...safe };
  }

  function setState(patch) {
    state = { ...state, ...patch };
    const safe = publicState();
    onState(safe);
    return safe;
  }

  /** Side-effect free: reads the current file size without broadcasting. */
  async function getState() {
    if (!state.path || (state.status !== 'recording' && state.status !== 'finalizing')) return publicState();
    try {
      return publicState({ ...state, bytes: (await stat(state.path)).size });
    } catch {
      return publicState();
    }
  }

  function releaseInput(session) {
    if (session.inputReleased) return;
    session.inputReleased = true;
    clearInterval(session.watchdog);
    clearInterval(session.progress);
    if (session.relayId) relays.release(session.relayId, 'recording');
    session.nativeInput?.close();
  }

  function lastDataAt(session) {
    if (session.relayId) return relays.get(session.relayId)?.lastDataAt || 0;
    return session.nativeLastDataAt || 0;
  }

  function startWatchdog(session) {
    session.watchdog = setInterval(() => {
      if (active !== session || state.status !== 'recording') return;
      const silentFor = now() - Math.max(lastDataAt(session), session.startedAt);
      if (silentFor >= config.failAfterMs) {
        session.failure = 'The stream stopped sending data. The partial file was preserved.';
        void stop();
        return;
      }
      const reconnecting = silentFor >= config.reconnectingAfterMs;
      if (reconnecting !== state.reconnecting) setState({ reconnecting });
    }, config.watchdogMs);
    session.watchdog.unref?.();
  }

  /** The renderer does not poll: push the growing file size about once a second. */
  function startProgress(session) {
    let reading = false;
    session.progress = setInterval(async () => {
      if (reading || active !== session || state.status !== 'recording' || !state.path) return;
      reading = true;
      try {
        const { size } = await stat(state.path);
        if (active === session && state.status === 'recording' && size !== state.bytes) setState({ bytes: size });
      } catch {
        // FFmpeg has not created the file yet.
      } finally {
        reading = false;
      }
    }, config.progressMs);
    session.progress.unref?.();
  }

  async function selectInput(request, session) {
    if (isPlaylistUrl(request.sourceUrl)) return useNativeInput(request.sourceUrl, session);
    let relay = request.relayId ? relays.get(request.relayId) : null;
    if (request.relayId && (!relay || relay.sourceUrl !== request.sourceUrl)) {
      throw new Error('The playback relay is no longer available.');
    }
    relay = relay ? relays.acquire(relay.id, 'recording') : await relays.start(request.sourceUrl, { holder: 'recording', autoReconnect: true });
    session.relayId = relay.id;
    try {
      const input = await relays.inspectInput(relay, config.relayInspectTimeoutMs);
      if (input.isPlaylist) {
        relays.release(relay.id, 'recording');
        session.relayId = null;
        return useNativeInput(request.sourceUrl, session);
      }
    } catch {
      // A silent source is handled by the watchdog rather than refused here.
    }
    return relays.recorderUrl(relay);
  }

  async function useNativeInput(sourceUrl, session) {
    session.nativeInput = await startNativeInput(sourceUrl, {
      onBytes: () => { session.nativeLastDataAt = now(); }
    });
    return session.nativeInput.url;
  }

  async function start(request) {
    if (active || stopPromise) return { ok: false, error: 'A recording is already active.' };
    const parsed = new URL(request.sourceUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new TypeError('Recording source URL must use HTTP or HTTPS.');
    await assertSourceAllowed(parsed);

    const session = { relayId: null, nativeInput: null, nativeLastDataAt: 0, startedAt: now(), inputReleased: false, failure: null, process: null };
    active = session;
    try {
      const directory = prepareDirectory(getDirectory());
      if (await freeBytes(directory, statfs) < config.minFreeBytes) {
        throw Object.assign(new Error('Not enough free disk space to record. Free at least 1 GB.'), { publicMessage: true });
      }
      const outputPath = createOutputPath(directory, request.channelName, '.mkv');
      const inputUrl = await selectInput(request, session);
      if (active !== session) throw new Error('Recording was cancelled.');
      const child = spawn(resolveFfmpegPath(), recordingArgs({ inputUrl, outputPath }), { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
      session.process = child;
      // FFmpeg diagnostics can echo the private relay token.
      child.stderr?.resume();
      child.once('error', () => {
        if (active !== session) return;
        active = null;
        releaseInput(session);
        setState({ status: 'failed', error: 'Recording could not start.', path: outputPath, reconnecting: false });
      });
      child.once('exit', code => {
        if (active !== session || state.status === 'finalizing') return;
        active = null;
        releaseInput(session);
        onTelemetry(code === 0 ? 'recording-completed' : 'recording-failed');
        setState(code === 0
          ? { status: 'completed', error: null, reconnecting: false }
          : { status: 'failed', error: 'The recording stopped unexpectedly.', reconnecting: false });
      });
      session.startedAt = now();
      startWatchdog(session);
      startProgress(session);
      const published = setState({ status: 'recording', mode: 'source-mkv', path: outputPath, startedAtUtc: new Date(session.startedAt).toISOString(), bytes: 0, error: null, reconnecting: false });
      return { ok: true, state: published };
    } catch (error) {
      if (active === session) active = null;
      releaseInput(session);
      return { ok: false, error: error?.publicMessage ? error.message : 'Recording could not start.' };
    }
  }

  function stop() {
    if (stopPromise) return stopPromise;
    const session = active;
    if (!session?.process) {
      if (session) {
        active = null;
        releaseInput(session);
      }
      return Promise.resolve(publicState());
    }
    const child = session.process;
    setState({ status: 'finalizing', reconnecting: false });
    stopPromise = new Promise(resolve => {
      let settled = false;
      let forced = false;
      const finish = (code = 0) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        active = null;
        stopPromise = null;
        releaseInput(session);
        const failed = forced || (code !== 0 && code !== null) || Boolean(session.failure);
        onTelemetry(failed ? 'recording-failed' : 'recording-completed');
        resolve(setState(failed
          ? { status: 'failed', error: session.failure || 'FFmpeg could not finalise the recording. The partial file was preserved.' }
          : { status: 'completed', error: null }));
      };
      child.once('exit', finish);
      try { child.stdin.write('q\n'); } catch { /* FFmpeg already exited */ }
      const timer = setTimeout(() => {
        if (!settled && !child.killed) {
          forced = true;
          child.kill();
        }
        finish(null);
      }, config.stopTimeoutMs);
    });
    return stopPromise;
  }

  /** Synchronous teardown for will-quit: FFmpeg children survive the parent
   *  on Windows, so they are stopped immediately. */
  function killNow() {
    const session = active;
    if (!session) return;
    active = null;
    releaseInput(session);
    if (session.process && !session.process.killed) {
      try { session.process.stdin.write('q\n'); } catch { /* already exited */ }
      try { session.process.kill(); } catch { /* already exited */ }
    }
  }

  return { getState, isActive: () => Boolean(active || stopPromise), killNow, publicState: () => publicState(), start, stop };
}

/** Starts a native proxy input on its own abortable loopback server. */
function createNativeInputStarter({ startNativeProxyInput, resolveTarget, register, unregister }) {
  return async function startNativeInput(sourceUrl, { onBytes }) {
    const controller = new AbortController();
    const servers = new Set();
    let url = null;
    const close = () => {
      controller.abort();
      if (url) unregister(url);
      for (const server of servers) {
        server.close();
        server.closeAllConnections?.();
      }
    };
    try {
      url = await startNativeProxyInput(sourceUrl, {
        listen: async server => {
          const ready = once(server, 'listening', { signal: controller.signal });
          servers.add(server);
          server.listen({ port: 0, host: '127.0.0.1', signal: controller.signal });
          await ready;
          return server.address().port;
        },
        resolveTarget,
        signal: controller.signal,
        onBytes
      });
      register?.(url);
      return { url, close };
    } catch (error) {
      close();
      throw error;
    }
  };
}

module.exports = { MIN_FREE_BYTES, NETWORK_PROTOCOL_WHITELIST, createNativeInputStarter, createRecordingService, isPlaylistUrl, recordingArgs };
