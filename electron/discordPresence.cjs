const crypto = require('node:crypto');
const https = require('node:https');
const net = require('node:net');
const { createActivitySender, getDiscordIpcPaths } = require('./discordRpcCore.cjs');
const { DISCORD_CLIENT_ID, DISCORD_DEFAULT_ICON_URL, USER_AGENTS } = require('./hostConstants.cjs');

const MAX_DISCORD_PACKET_BYTES = 1024 * 1024;
const MAX_DISCORD_ASSET_LENGTH = 256;

function normalizeDiscordText(value, fallback) {
  const text = typeof value === 'string' ? value.trim() : '';
  const usable = text.length >= 2 ? text : fallback;
  return Array.from(usable).slice(0, 128).join('');
}

// Path segments that name a credential, usually followed by its value.
const SENSITIVE_SEGMENT = /^(?:token|access[-_]?token|auth|authorization|sig|signature|signed|secret|key|api[-_]?key|apikey|password|passwd|pass|pwd|user(?:name)?|session|sid|credentials?|expires?|exp|hash|hmac|jwt|bearer)$/i;
const URL_IN_TEXT = /[a-z][a-z0-9+.-]*:\/\/|\bwww\.[^\s.]+\.[a-z]|\b[^\s@/:]+:[^\s@/]+@[^\s@]+\.[a-z]/i;

function looksLikeToken(piece) {
  if (piece.length < 20) return false;
  const digits = /\d/.test(piece);
  const letters = /[a-z]/i.test(piece);
  return (digits && letters) || (piece.length >= 24 && /[a-z]/.test(piece) && /[A-Z]/.test(piece));
}

/**
 * Discord and the image proxy see the artwork URL. Only a plain https URL
 * without user info, query, fragment or token-like path segments is sent;
 * anything else falls back to the app icon.
 */
function safeArtworkUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048 || /[?#\s\\]/.test(value)) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
  // Local network names and address literals stay on this device.
  if (!url.hostname.includes('.') || url.hostname.startsWith('[') || /^[\d.]+$/.test(url.hostname)) return null;
  for (const raw of url.pathname.split('/')) {
    let segment;
    try { segment = decodeURIComponent(raw); } catch { return null; }
    if (/[=;@]/.test(segment)) return null;
    const name = segment.replace(/\.(?:png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i, '');
    if (SENSITIVE_SEGMENT.test(name)) return null;
    if (/^eyJ/.test(name) || name.split(/[-_.~+]/).some(looksLikeToken)) return null;
  }
  return url.href;
}

/** Provider-supplied text that carries a URL (often with credentials) is not shown. */
function safeActivityText(value) {
  return typeof value === 'string' && value.trim() && !URL_IN_TEXT.test(value) ? value : '';
}

/** Discord Rich Presence over the local Discord IPC socket. Defaults show
 *  the channel, programme and artwork, as before. */
function createDiscordPresence({ platform = process.platform, env = process.env, verbose = false, connect = (...args) => net.createConnection(...args), logger = console }) {
  let socket = null;
  let clientId = DISCORD_CLIENT_ID;
  let connected = false;
  let connecting = false;
  let reconnectTimer = null;
  let readBuffer = Buffer.alloc(0);
  let settingsApplied = false;
  let settings = { enabled: true, showChannel: true, showProgram: true, showArtwork: true, clientId: DISCORD_CLIENT_ID };
  let lastActive = null;
  let appIconUrl = DISCORD_DEFAULT_ICON_URL;
  const activity = createActivitySender(packet => sendPacket(1, packet));

  function fetchAppIcon(id) {
    return new Promise(resolve => {
      let settled = false;
      const finish = value => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      const request = https.get(`https://discord.com/api/v9/oauth2/applications/${id}/rpc`, { headers: { 'User-Agent': USER_AGENTS.discordApi } }, response => {
        if (response.statusCode < 200 || response.statusCode >= 300) {
          response.resume();
          finish(null);
          return;
        }
        let data = '';
        response.on('data', chunk => {
          data += chunk;
          if (data.length > 64 * 1024) request.destroy(new Error('Discord application response is too large.'));
        });
        response.on('end', () => {
          try {
            const parsed = JSON.parse(data);
            finish(parsed?.icon || null);
          } catch {
            finish(null);
          }
        });
      });
      request.setTimeout(5000, () => request.destroy(new Error('Discord application request timed out.')));
      request.on('error', () => {
        logger.error('[Discord RPC] Could not fetch application details.');
        finish(null);
      });
    });
  }

  async function updateAppIconUrl(id) {
    if (!id || id === DISCORD_CLIENT_ID) {
      appIconUrl = DISCORD_DEFAULT_ICON_URL;
      return;
    }
    const iconHash = await fetchAppIcon(id);
    if (id !== settings.clientId) return;
    appIconUrl = iconHash && /^[a-f0-9_]{1,64}$/i.test(iconHash)
      ? `https://cdn.discordapp.com/app-icons/${id}/${iconHash}.png`
      : DISCORD_DEFAULT_ICON_URL;
  }

  function sendPacket(op, payload, onFlushed) {
    if (!socket || socket.destroyed) return false;
    const json = JSON.stringify(payload);
    const length = Buffer.byteLength(json);
    const packet = Buffer.alloc(8 + length);
    packet.writeUInt32LE(op, 0);
    packet.writeUInt32LE(length, 4);
    packet.write(json, 8);
    socket.write(packet, error => {
      if (error) {
        logger.error('[Discord RPC] Failed to write IPC packet.');
        return;
      }
      onFlushed?.();
    });
    return true;
  }

  function cleanupSocket() {
    activity.reset();
    connected = false;
    connecting = false;
    readBuffer = Buffer.alloc(0);
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    if (socket) {
      // Half-close first so Discord can finish its reply; an immediate destroy
      // resets the connection while Discord may still be writing.
      const closing = socket;
      socket = null;
      closing.on('error', () => { /* closing anyway */ });
      try { closing.end(); } catch { /* already closed */ }
      setTimeout(() => closing.destroy(), 1000).unref?.();
    }
  }

  function scheduleReconnect(delayMs = 15000) {
    if (!settings.enabled || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connectRpc();
    }, delayMs);
    reconnectTimer.unref?.();
  }

  function processBuffer() {
    while (readBuffer.length >= 8) {
      const length = readBuffer.readUInt32LE(4);
      if (length > MAX_DISCORD_PACKET_BYTES) {
        logger.error('[Discord RPC] Rejected oversized IPC packet.');
        cleanupSocket();
        scheduleReconnect();
        return;
      }
      if (readBuffer.length < 8 + length) break;
      const op = readBuffer.readUInt32LE(0);
      const body = readBuffer.subarray(8, 8 + length).toString('utf8');
      readBuffer = readBuffer.subarray(8 + length);
      try {
        const message = JSON.parse(body);
        if (op === 1 && message.evt === 'READY') {
          connected = true;
          logger.log('[Discord RPC] READY - connection confirmed');
          refresh();
        } else if (op === 1 && message.evt === 'ERROR') {
          activity.respond(message.nonce, true);
          const code = message.data?.code ?? 'unknown';
          logger.error(`[Discord RPC] Command failed (${Number(code) || 'unknown'})`);
        } else if (op === 1 && message.cmd === 'SET_ACTIVITY') {
          activity.respond(message.nonce, false);
        } else if (op === 2) {
          logger.error('[Discord RPC] Discord closed the IPC connection.');
          cleanupSocket();
          scheduleReconnect();
          return;
        }
      } catch {
        logger.error('[Discord RPC] Failed to parse packet.');
      }
    }
  }

  function connectRpc() {
    if (socket || connected || connecting || !settings.enabled) return;
    connecting = true;
    const paths = getDiscordIpcPaths({ platform, env });
    let index = 0;
    const tryNext = () => {
      if (!settings.enabled) {
        connecting = false;
        return;
      }
      if (index >= paths.length) {
        connecting = false;
        scheduleReconnect();
        return;
      }
      const candidate = connect(paths[index]);
      const onError = () => {
        candidate.destroy();
        index += 1;
        tryNext();
      };
      candidate.once('error', onError);
      candidate.once('connect', () => {
        candidate.removeListener('error', onError);
        socket = candidate;
        connecting = false;
        readBuffer = Buffer.alloc(0);
        candidate.on('data', chunk => {
          if (socket !== candidate) return;
          readBuffer = Buffer.concat([readBuffer, chunk]);
          processBuffer();
        });
        candidate.once('close', () => {
          if (socket !== candidate) return;
          cleanupSocket();
          scheduleReconnect();
        });
        candidate.once('error', () => logger.error('[Discord RPC] Socket error.'));
        sendPacket(0, { v: 1, client_id: clientId });
      });
    };
    tryNext();
  }

  function updatePresence(details, state, startTime, logoUrl) {
    if (verbose) logger.log('[Discord RPC Main] Updating activity');
    if (!connected) {
      connectRpc();
      return;
    }
    const validStartTime = startTime instanceof Date && Number.isFinite(startTime.getTime()) ? startTime : null;
    const validLogoUrl = typeof logoUrl === 'string' && logoUrl.length <= MAX_DISCORD_ASSET_LENGTH ? logoUrl : null;
    activity.update({
      details: normalizeDiscordText(details, 'Watching Live TV'),
      state: normalizeDiscordText(state, 'Watching Freaky IPTV'),
      assets: {
        large_image: validLogoUrl || appIconUrl || 'freaky_logo',
        large_text: 'Freaky IPTV',
        small_image: validLogoUrl && appIconUrl ? appIconUrl : undefined,
        small_text: validLogoUrl && appIconUrl ? 'Freaky IPTV' : undefined
      },
      timestamps: validStartTime ? { start: Math.round(validStartTime.getTime()) } : undefined
    });
  }

  function clearPresence(onFlushed) {
    if (!connected) return false;
    return sendPacket(1, { cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity: null }, nonce: crypto.randomUUID() }, onFlushed);
  }

  function showActive() {
    if (!settings.enabled || !lastActive) return;
    const { channelName, startTimeIso, logoUrl, programTitle } = lastActive;
    const startTime = startTimeIso ? new Date(startTimeIso) : null;
    const program = safeActivityText(programTitle);
    const channel = safeActivityText(channelName);
    const state = settings.showProgram && program ? program : 'Watching Freaky IPTV';
    const details = settings.showChannel && channel ? channel : 'Watching Live TV';
    const logo = settings.showArtwork ? safeArtworkUrl(logoUrl) : null;
    const artwork = logo
      ? `https://images.weserv.nl/?url=${encodeURIComponent(logo)}&w=512&h=512&fit=contain&output=png`
      : null;
    updatePresence(details, state, startTime, artwork);
  }

  function refresh() {
    if (!settings.enabled) return;
    if (lastActive) showActive();
    else updatePresence('Browsing Channels', 'Idle', null, null);
  }

  async function applySettings(appSettings) {
    const previous = settings;
    const next = {
      enabled: appSettings?.discordRpcEnabled ?? true,
      showChannel: appSettings?.discordShowChannel ?? true,
      showProgram: appSettings?.discordShowProgram ?? true,
      showArtwork: appSettings?.discordShowArtwork ?? true,
      clientId: appSettings?.discordClientId || DISCORD_CLIENT_ID
    };
    if (settingsApplied && Object.keys(next).every(key => next[key] === previous[key])) return;
    settingsApplied = true;
    settings = next;
    activity.reset();
    if (!next.enabled) {
      if (previous.enabled && connected) {
        if (!clearPresence(() => { if (!settings.enabled) cleanupSocket(); })) cleanupSocket();
      } else {
        cleanupSocket();
      }
      return;
    }
    if (next.clientId !== previous.clientId) cleanupSocket();
    if (clientId !== next.clientId) {
      clientId = next.clientId;
      await updateAppIconUrl(next.clientId);
      if (settings !== next) return;
    }
    refresh();
  }

  function setActivity(channelName, startTimeIso, logoUrl, programTitle) {
    lastActive = { channelName, startTimeIso, logoUrl, programTitle };
    showActive();
  }

  function clearActivity() {
    lastActive = null;
    if (settings.enabled) updatePresence('Browsing Channels', 'Idle', null, null);
  }

  /** Window closed (macOS keeps the app running): remove the presence and
   *  disconnect, so Discord does not keep showing a channel. */
  function clearForClosedWindow() {
    lastActive = null;
    if (!clearPresence(() => cleanupSocket())) cleanupSocket();
  }

  return { applySettings, clearActivity, clearForClosedWindow, setActivity, shutdown: cleanupSocket, MAX_DISCORD_ASSET_LENGTH };
}

module.exports = { MAX_DISCORD_ASSET_LENGTH, createDiscordPresence, normalizeDiscordText, safeActivityText, safeArtworkUrl };
