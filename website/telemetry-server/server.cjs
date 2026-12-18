const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { createCloudflareAccessVerifier } = require('./cloudflareAccess.cjs');
const { createTelemetryStore } = require('./store.cjs');

const MAX_BODY_BYTES = 32 * 1024;
// Oversized bodies are drained (so the 413 reaches the client) up to this limit, then the
// connection is dropped.
const MAX_DRAIN_BYTES = 1024 * 1024;
const PUBLIC_CACHE_TTL_MS = 30 * 1000;
const RATE_WINDOW_MS = 60 * 1000;
const SALT_ROTATION_MS = 10 * 60 * 1000;
const DEFAULT_LIMITS = Object.freeze({
  // All telemetry requests from one address (IPv4) or one /64 (IPv6) per minute.
  perClientPerMinute: 90,
  // Heartbeats from one address per minute (clients send one every 5 minutes plus one per
  // play/pause change, so this leaves room for shared addresses).
  heartbeatsPerClientPerMinute: 30,
  // Previously unseen ephemeral sessions per address per 10 minutes.
  newSessionsPerClientPer10Minutes: 20,
  // Accepted telemetry requests per minute across all clients.
  globalPerMinute: 6000
});

const NO_STORE = { 'Cache-Control': 'no-store' };
const TELEMETRY_ROUTES = new Set([
  '/api/v1/telemetry/heartbeat',
  '/api/v1/telemetry/session',
  '/api/v1/telemetry/feature',
  '/api/v1/telemetry/crash'
]);

const ADMIN_MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};

function expandIpv6(address) {
  let value = address;
  const embeddedV4 = value.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (embeddedV4) {
    const octets = embeddedV4[1].split('.').map(Number);
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    value = `${value.slice(0, -embeddedV4[1].length)}${high}:${low}`;
  }
  const [head, tail] = value.split('::');
  const headParts = head ? head.split(':') : [];
  const tailParts = tail !== undefined && tail ? tail.split(':') : [];
  const missing = value.includes('::') ? 8 - headParts.length - tailParts.length : 0;
  const parts = [...headParts, ...Array(Math.max(0, missing)).fill('0'), ...tailParts];
  return parts.map(part => part.toLowerCase().replace(/^0+(?=.)/, ''));
}

/**
 * Reduces a client address to the unit used for rate limiting: the full IPv4 address, or the
 * /64 prefix for IPv6 (a single subscriber usually controls a whole /64).
 * The result only ever lives in memory as a salted hash.
 */
function rateLimitKeyForAddress(raw) {
  let value = String(raw || '').split(',')[0].trim();
  if (value.startsWith('[')) value = value.slice(1, value.indexOf(']') > 0 ? value.indexOf(']') : undefined);
  const zoneIndex = value.indexOf('%');
  if (zoneIndex >= 0) value = value.slice(0, zoneIndex);
  const mapped = value.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i);
  if (mapped) value = mapped[1];
  if (net.isIPv4(value)) return `v4:${value}`;
  if (net.isIPv6(value)) return `v6:${expandIpv6(value).slice(0, 4).join(':')}::/64`;
  return 'unknown';
}

function createSaltedWindowLimiter({ limit, windowMs, nowMsFn }) {
  let salt = crypto.randomBytes(16).toString('hex');
  let saltCreatedMs = nowMsFn();
  const buckets = new Map();

  return function allow(key) {
    const nowMs = nowMsFn();
    if (nowMs - saltCreatedMs >= SALT_ROTATION_MS) {
      salt = crypto.randomBytes(16).toString('hex');
      saltCreatedMs = nowMs;
      buckets.clear();
    }
    const hashedKey = crypto.createHmac('sha256', salt).update(String(key || 'unknown')).digest('hex').slice(0, 24);
    const existing = buckets.get(hashedKey);
    if (!existing || nowMs >= existing.resetAtMs) {
      buckets.set(hashedKey, { count: 1, resetAtMs: nowMs + windowMs });
      return true;
    }
    if (existing.count >= limit) return false;
    existing.count += 1;
    return true;
  };
}

function createGlobalLimiter({ limit, windowMs, nowMsFn }) {
  let windowStartMs = nowMsFn();
  let count = 0;
  return function allow() {
    const nowMs = nowMsFn();
    if (nowMs - windowStartMs >= windowMs) {
      windowStartMs = nowMs;
      count = 0;
    }
    if (count >= limit) return false;
    count += 1;
    return true;
  };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    req.on('data', chunk => {
      total += chunk.length;
      if (tooLarge) {
        if (total > MAX_DRAIN_BYTES) req.destroy();
        return;
      }
      if (total > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        reject(Object.assign(new Error('Payload too large.'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.once('error', reject);
    req.once('end', () => {
      if (tooLarge) return;
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(Object.assign(new Error('Invalid JSON body.'), { statusCode: 400 }));
      }
    });
  });
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    ...extraHeaders
  });
  res.end(body);
}

function describeError(error) {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return 'non-error value thrown';
}

function createTelemetryServer(options = {}) {
  const now = typeof options.now === 'function' ? options.now : () => new Date();
  const nowMsFn = () => now().getTime();
  const logger = options.logger || console;
  const dbPath = options.dbPath || path.join(__dirname, 'data', 'telemetry.sqlite');
  const adminDir = options.adminDir || path.resolve(__dirname, '../admin');
  const brandIconFallback = options.brandIconPath || path.resolve(__dirname, '../assets/cat.png');
  const limits = { ...DEFAULT_LIMITS, ...(options.limits || {}) };
  if (options.devBypassAccess === true && options.production === true) {
    throw new Error('TELEMETRY_DEV_BYPASS_ACCESS cannot be used in production.');
  }
  const store = options.store || createTelemetryStore({ dbPath, now });
  const accessVerifier = options.accessVerifier || createCloudflareAccessVerifier({
    teamDomain: options.cfTeamDomain,
    audience: options.cfAudience,
    allowedEmails: options.cfAllowedEmails,
    devBypass: options.devBypassAccess === true
  });
  const allowClient = createSaltedWindowLimiter({ limit: limits.perClientPerMinute, windowMs: RATE_WINDOW_MS, nowMsFn });
  const allowHeartbeat = createSaltedWindowLimiter({ limit: limits.heartbeatsPerClientPerMinute, windowMs: RATE_WINDOW_MS, nowMsFn });
  const allowNewSession = createSaltedWindowLimiter({ limit: limits.newSessionsPerClientPer10Minutes, windowMs: SALT_ROTATION_MS, nowMsFn });
  const allowGlobal = createGlobalLimiter({ limit: limits.globalPerMinute, windowMs: RATE_WINDOW_MS, nowMsFn });

  const publicStatsCacheMs = Number.isFinite(options.publicStatsCacheMs) ? Math.max(0, options.publicStatsCacheMs) : PUBLIC_CACHE_TTL_MS;
  let publicStatsCache = null;
  let publicStatsExpiresAtMs = 0;

  // Time-based cache: ingestion never invalidates it, so heavy traffic cannot turn every
  // public stats request into database work.
  function getCachedPublicStats() {
    const nowMs = nowMsFn();
    if (publicStatsCache && nowMs < publicStatsExpiresAtMs) {
      return publicStatsCache;
    }
    publicStatsCache = store.getPublicStats();
    publicStatsExpiresAtMs = nowMs + publicStatsCacheMs;
    return publicStatsCache;
  }

  function resolveAdminAsset(relative) {
    const root = path.resolve(adminDir);
    const target = path.resolve(root, relative);
    if (!target.startsWith(root + path.sep)) return null;
    if (fs.existsSync(target) && fs.statSync(target).isFile()) return target;
    // The admin dashboard shares the site's logo; containers copy it into the admin
    // directory, local development falls back to website/assets.
    if (relative === 'cat.png' && fs.existsSync(brandIconFallback)) return brandIconFallback;
    return null;
  }

  function serveAdminAsset(res, pathname) {
    const relative = pathname === '/admin' || pathname === '/admin/'
      ? 'index.html'
      : pathname.replace(/^\/admin\//, '');
    if (!relative || relative.includes('..') || relative.includes('\\') || relative.includes('\0')) {
      sendJson(res, 404, { error: 'Not found.' }, NO_STORE);
      return;
    }
    const target = resolveAdminAsset(relative);
    if (!target) {
      sendJson(res, 404, { error: 'Not found.' }, NO_STORE);
      return;
    }
    const ext = path.extname(target).toLowerCase();
    const content = fs.readFileSync(target);
    res.writeHead(200, {
      'Content-Type': ADMIN_MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': String(content.length),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
    });
    res.end(content);
  }

  function sendRateLimited(res) {
    sendJson(res, 429, { error: 'Rate limit exceeded.' }, { ...NO_STORE, 'Retry-After': '60' });
  }

  async function handleTelemetry(req, res, pathname) {
    if (!TELEMETRY_ROUTES.has(pathname)) {
      sendJson(res, 404, { error: 'Unknown telemetry route.' }, NO_STORE);
      return;
    }
    // Only a salted, in-memory hash of the address (or IPv6 /64) is kept, for at most
    // 10 minutes. Addresses are never logged or written to the database.
    const rateKey = rateLimitKeyForAddress(req.headers['cf-connecting-ip'] || req.socket.remoteAddress);
    const isHeartbeat = pathname === '/api/v1/telemetry/heartbeat';
    if (!allowClient(rateKey) || (isHeartbeat && !allowHeartbeat(rateKey)) || !allowGlobal()) {
      sendRateLimited(res);
      return;
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      const status = error?.statusCode === 413 ? 413 : 400;
      sendJson(res, status, { error: status === 413 ? 'Payload too large.' : 'Invalid JSON body.' }, {
        ...NO_STORE,
        ...(status === 413 ? { Connection: 'close' } : {})
      });
      return;
    }

    let result;
    try {
      if (isHeartbeat) {
        const country = typeof req.headers['cf-ipcountry'] === 'string' ? req.headers['cf-ipcountry'] : '';
        result = store.recordHeartbeat(body, { country, admitNewSession: () => allowNewSession(rateKey) });
      } else if (pathname === '/api/v1/telemetry/session') {
        result = store.recordSession(body);
      } else if (pathname === '/api/v1/telemetry/feature') {
        result = store.recordFeature(body);
      } else {
        result = store.recordCrash(body);
      }
    } catch (error) {
      if (error?.statusCode === 429) {
        sendRateLimited(res);
        return;
      }
      if (error?.expose === true && error?.statusCode === 400) {
        sendJson(res, 400, { error: error.message }, NO_STORE);
        return;
      }
      throw error;
    }
    sendJson(res, 202, result, NO_STORE);
  }

  async function handleAdmin(req, res, method, pathname, url) {
    const auth = await accessVerifier.verifyRequest(req);
    if (!auth.ok) {
      sendJson(res, auth.status || 403, { error: auth.error || 'Access denied.' }, NO_STORE);
      return;
    }

    if (method === 'GET' && (pathname === '/admin' || pathname.startsWith('/admin/'))) {
      serveAdminAsset(res, pathname);
      return;
    }

    if (method === 'GET' && pathname === '/api/v1/admin/overview') {
      const rawDays = url.searchParams.get('days');
      const parsedDays = rawDays === 'all' ? 0 : Number(rawDays || 30);
      const overview = store.getAdminOverview({ days: Number.isFinite(parsedDays) ? parsedDays : 30 });
      sendJson(res, 200, {
        admin: { email: auth.email, devBypass: auth.devBypass },
        ...overview
      }, NO_STORE);
      return;
    }

    const deleteCrashMatch = method === 'DELETE' && pathname.match(/^\/api\/v1\/admin\/crashes\/([a-f0-9]{12,64})$/i);
    if (deleteCrashMatch) {
      if (req.headers['x-freaky-admin'] !== '1') {
        sendJson(res, 403, { error: 'Missing required admin request header.' }, NO_STORE);
        return;
      }
      const deleted = store.deleteCrash(deleteCrashMatch[1]);
      sendJson(res, deleted ? 200 : 404, { ok: deleted }, NO_STORE);
      return;
    }

    sendJson(res, 404, { error: 'Not found.' }, NO_STORE);
  }

  async function handleRequest(req, res) {
    let url;
    try {
      url = new URL(req.url || '/', 'http://telemetry.local');
    } catch {
      sendJson(res, 400, { error: 'Bad request.' }, NO_STORE);
      return;
    }

    const method = (req.method || 'GET').toUpperCase();
    const pathname = url.pathname;

    if ((method === 'GET' || method === 'HEAD') && pathname === '/api/v1/health') {
      let healthy = false;
      try {
        healthy = store.ping() === true;
      } catch {
        healthy = false;
      }
      sendJson(res, healthy ? 200 : 503, { ok: healthy }, NO_STORE);
      return;
    }

    if (method === 'GET' && pathname === '/api/v1/public/stats') {
      sendJson(res, 200, getCachedPublicStats(), {
        'Cache-Control': 'public, max-age=30, stale-while-revalidate=60'
      });
      return;
    }

    if (method === 'POST' && pathname.startsWith('/api/v1/telemetry/')) {
      await handleTelemetry(req, res, pathname);
      return;
    }

    // Cloudflare Access protected Admin UI & Admin API
    if (pathname === '/admin' || pathname.startsWith('/admin/') || pathname.startsWith('/api/v1/admin/')) {
      await handleAdmin(req, res, method, pathname, url);
      return;
    }

    sendJson(res, 404, { error: 'Not found.' }, NO_STORE);
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((error) => {
      // Never echo internal errors (e.g. SQLite messages) to clients; log without request data.
      logger.error(`Telemetry request failed: ${describeError(error)}`);
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Internal server error.' }, NO_STORE);
      } else {
        res.destroy();
      }
    });
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;

  return {
    server,
    store,
    close() {
      return new Promise((resolve) => {
        server.close(() => {
          store.close();
          resolve();
        });
        if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
      });
    }
  };
}

module.exports = {
  createTelemetryServer,
  rateLimitKeyForAddress,
  DEFAULT_LIMITS
};
