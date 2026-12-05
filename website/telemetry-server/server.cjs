const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createCloudflareAccessVerifier } = require('./cloudflareAccess.cjs');
const { createTelemetryStore } = require('./store.cjs');

const MAX_BODY_BYTES = 32 * 1024;
const PUBLIC_CACHE_TTL_MS = 30 * 1000;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_PER_WINDOW = 90;
const SALT_ROTATION_MS = 10 * 60 * 1000;

const ADMIN_MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};

function createEphemeralRateLimiter(nowMsFn) {
  let salt = crypto.randomBytes(16).toString('hex');
  let saltCreatedMs = nowMsFn();
  const buckets = new Map();

  return function allow(rawKey) {
    const nowMs = nowMsFn();
    if (nowMs - saltCreatedMs >= SALT_ROTATION_MS) {
      salt = crypto.randomBytes(16).toString('hex');
      saltCreatedMs = nowMs;
      buckets.clear();
    }
    const hashedKey = crypto.createHmac('sha256', salt).update(String(rawKey || 'unknown')).digest('hex').slice(0, 24);
    const existing = buckets.get(hashedKey);
    if (!existing || nowMs >= existing.resetAtMs) {
      buckets.set(hashedKey, { count: 1, resetAtMs: nowMs + RATE_WINDOW_MS });
      return true;
    }
    if (existing.count >= RATE_LIMIT_PER_WINDOW) return false;
    existing.count += 1;
    return true;
  };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Payload too large.'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.once('error', reject);
    req.once('end', () => {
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

function createTelemetryServer(options = {}) {
  const now = typeof options.now === 'function' ? options.now : () => new Date();
  const dbPath = options.dbPath || path.join(__dirname, 'data', 'telemetry.sqlite');
  const adminDir = options.adminDir || path.resolve(__dirname, '../admin');
  const store = options.store || createTelemetryStore({ dbPath, now });
  const accessVerifier = options.accessVerifier || createCloudflareAccessVerifier({
    teamDomain: options.cfTeamDomain,
    audience: options.cfAudience,
    allowedEmails: options.cfAllowedEmails,
    devBypass: options.devBypassAccess === true
  });
  const checkRateLimit = createEphemeralRateLimiter(() => now().getTime());

  let publicStatsCache = null;
  let publicStatsExpiresAtMs = 0;

  function invalidatePublicCache() {
    publicStatsCache = null;
    publicStatsExpiresAtMs = 0;
  }

  function getCachedPublicStats() {
    const nowMs = now().getTime();
    if (publicStatsCache && nowMs < publicStatsExpiresAtMs) {
      return publicStatsCache;
    }
    publicStatsCache = store.getPublicStats();
    publicStatsExpiresAtMs = nowMs + PUBLIC_CACHE_TTL_MS;
    return publicStatsCache;
  }

  function serveAdminAsset(res, pathname) {
    const relative = pathname === '/admin' || pathname === '/admin/'
      ? 'index.html'
      : pathname.replace(/^\/admin\//, '');
    if (!relative || relative.includes('..') || relative.includes('\\')) {
      sendJson(res, 404, { error: 'Not found.' }, { 'Cache-Control': 'no-store' });
      return;
    }
    const target = path.resolve(adminDir, relative);
    if (!target.startsWith(path.resolve(adminDir) + path.sep) && target !== path.resolve(adminDir, 'index.html')) {
      sendJson(res, 404, { error: 'Not found.' }, { 'Cache-Control': 'no-store' });
      return;
    }
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
      sendJson(res, 404, { error: 'Not found.' }, { 'Cache-Control': 'no-store' });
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

  const server = http.createServer(async (req, res) => {
    let url;
    try {
      url = new URL(req.url || '/', 'http://telemetry.local');
    } catch {
      sendJson(res, 400, { error: 'Bad request.' });
      return;
    }

    const method = (req.method || 'GET').toUpperCase();
    const pathname = url.pathname;

    if (method === 'GET' && pathname === '/api/v1/health') {
      sendJson(res, 200, { ok: true, accessConfigured: accessVerifier.isConfigured }, { 'Cache-Control': 'no-store' });
      return;
    }

    if (method === 'GET' && pathname === '/api/v1/public/stats') {
      sendJson(res, 200, getCachedPublicStats(), {
        'Cache-Control': 'public, max-age=30, stale-while-revalidate=60'
      });
      return;
    }

    // Anonymous ingestion endpoints (IP is used ONLY inside ephemeral in-memory rate-limit hash, never logged or saved)
    if (method === 'POST' && pathname.startsWith('/api/v1/telemetry/')) {
      const rateKey = req.headers['cf-connecting-ip'] || req.socket.remoteAddress || 'anon';
      if (!checkRateLimit(rateKey)) {
        sendJson(res, 429, { error: 'Rate limit exceeded.' }, { 'Cache-Control': 'no-store' });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch (error) {
        sendJson(res, error.statusCode || 400, { error: error.message || 'Invalid body.' }, { 'Cache-Control': 'no-store' });
        return;
      }
      try {
        if (pathname === '/api/v1/telemetry/heartbeat') {
          const country = typeof req.headers['cf-ipcountry'] === 'string' ? req.headers['cf-ipcountry'] : '';
          const result = store.recordHeartbeat(body, { country });
          invalidatePublicCache();
          sendJson(res, 202, result, { 'Cache-Control': 'no-store' });
          return;
        }
        if (pathname === '/api/v1/telemetry/session') {
          const result = store.recordSession(body);
          invalidatePublicCache();
          sendJson(res, 202, result, { 'Cache-Control': 'no-store' });
          return;
        }
        if (pathname === '/api/v1/telemetry/feature') {
          const result = store.recordFeature(body);
          sendJson(res, 202, result, { 'Cache-Control': 'no-store' });
          return;
        }
        if (pathname === '/api/v1/telemetry/crash') {
          const result = store.recordCrash(body);
          sendJson(res, 202, result, { 'Cache-Control': 'no-store' });
          return;
        }
        sendJson(res, 404, { error: 'Unknown telemetry route.' }, { 'Cache-Control': 'no-store' });
        return;
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : 'Invalid telemetry payload.' }, { 'Cache-Control': 'no-store' });
        return;
      }
    }

    // Cloudflare Access protected Admin UI & Admin API
    if (pathname === '/admin' || pathname.startsWith('/admin/') || pathname.startsWith('/api/v1/admin/')) {
      const auth = await accessVerifier.verifyRequest(req);
      if (!auth.ok) {
        sendJson(res, auth.status || 403, { error: auth.error || 'Access denied.' }, { 'Cache-Control': 'no-store' });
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
        }, { 'Cache-Control': 'no-store' });
        return;
      }

      const deleteCrashMatch = method === 'DELETE' && pathname.match(/^\/api\/v1\/admin\/crashes\/([a-f0-9]{12,64})$/i);
      if (deleteCrashMatch) {
        if (req.headers['x-freaky-admin'] !== '1') {
          sendJson(res, 403, { error: 'Missing required admin request header.' }, { 'Cache-Control': 'no-store' });
          return;
        }
        const deleted = store.deleteCrash(deleteCrashMatch[1]);
        sendJson(res, deleted ? 200 : 404, { ok: deleted }, { 'Cache-Control': 'no-store' });
        return;
      }

      sendJson(res, 404, { error: 'Not found.' }, { 'Cache-Control': 'no-store' });
      return;
    }

    sendJson(res, 404, { error: 'Not found.' }, { 'Cache-Control': 'no-store' });
  });

  return {
    server,
    store,
    close() {
      return new Promise((resolve) => {
        server.close(() => {
          store.close();
          resolve();
        });
      });
    }
  };
}

module.exports = {
  createTelemetryServer
};
