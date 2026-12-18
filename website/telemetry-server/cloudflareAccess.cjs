const crypto = require('node:crypto');

const JWKS_CACHE_TTL_MS = 60 * 60 * 1000;
const JWKS_REFRESH_MIN_INTERVAL_MS = 30 * 1000;
const CLOCK_SKEW_SECONDS = 30;

function base64UrlDecode(segment) {
  if (typeof segment !== 'string' || !/^[A-Za-z0-9_-]+$/.test(segment)) {
    throw new Error('Invalid base64url segment.');
  }
  const padded = segment + '='.repeat((4 - (segment.length % 4)) % 4);
  return Buffer.from(padded.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

function normalizeTeamDomain(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  if (!trimmed || !/^[a-z0-9.-]+$/i.test(trimmed)) return '';
  return trimmed.toLowerCase();
}

function parseAllowedEmails(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const set = new Set(
    raw
      .split(',')
      .map(value => value.trim().toLowerCase())
      .filter(Boolean)
  );
  return set.size > 0 ? set : null;
}

function extractJwtFromRequest(req) {
  const headerToken = req.headers['cf-access-jwt-assertion'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  const cookieHeader = req.headers.cookie;
  if (typeof cookieHeader === 'string' && cookieHeader) {
    for (const part of cookieHeader.split(';')) {
      const idx = part.indexOf('=');
      if (idx < 0) continue;
      const name = part.slice(0, idx).trim();
      if (name === 'CF_Authorization') {
        const value = part.slice(idx + 1).trim();
        if (!value) continue;
        try {
          return decodeURIComponent(value);
        } catch {
          // Malformed percent-encoding: treat as no token so the request fails closed with 401.
          return '';
        }
      }
    }
  }
  return '';
}

function createCloudflareAccessVerifier(options = {}) {
  const teamDomain = normalizeTeamDomain(options.teamDomain);
  const audience = typeof options.audience === 'string' ? options.audience.trim() : '';
  const allowedEmails = parseAllowedEmails(options.allowedEmails);
  const devBypass = options.devBypass === true;
  const nowSeconds = typeof options.nowSeconds === 'function'
    ? options.nowSeconds
    : () => Math.floor(Date.now() / 1000);
  const fetchJwks = typeof options.fetchJwks === 'function'
    ? options.fetchJwks
    : async (url) => {
      const response = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(5000)
      });
      if (!response.ok) throw new Error(`JWKS fetch failed (${response.status})`);
      return response.json();
    };

  let cachedKeys = new Map();
  let cacheExpiresAtMs = 0;
  let lastFetchAttemptMs = 0;

  async function loadKeys(forceRefresh = false) {
    const nowMs = nowSeconds() * 1000;
    if (!forceRefresh && cachedKeys.size > 0 && nowMs < cacheExpiresAtMs) {
      return cachedKeys;
    }
    if (forceRefresh && nowMs - lastFetchAttemptMs < JWKS_REFRESH_MIN_INTERVAL_MS && cachedKeys.size > 0) {
      return cachedKeys;
    }
    lastFetchAttemptMs = nowMs;
    const certsUrl = `https://${teamDomain}/cdn-cgi/access/certs`;
    const body = await fetchJwks(certsUrl);
    const jwks = Array.isArray(body?.keys) ? body.keys : [];
    const nextMap = new Map();
    for (const jwk of jwks) {
      if (!jwk || typeof jwk !== 'object' || typeof jwk.kid !== 'string' || jwk.kty !== 'RSA') continue;
      try {
        nextMap.set(jwk.kid, crypto.createPublicKey({ key: jwk, format: 'jwk' }));
      } catch {
        // Skip malformed keys
      }
    }
    if (nextMap.size === 0) throw new Error('No usable signing keys returned by Cloudflare Access.');
    cachedKeys = nextMap;
    cacheExpiresAtMs = nowMs + JWKS_CACHE_TTL_MS;
    return cachedKeys;
  }

  async function verifyToken(token) {
    if (!token || typeof token !== 'string' || token.length > 8192) {
      return { ok: false, status: 401, error: 'Missing Cloudflare Access token.' };
    }
    const parts = token.split('.');
    if (parts.length !== 3) {
      return { ok: false, status: 401, error: 'Malformed Cloudflare Access token.' };
    }

    let header;
    let payload;
    let signature;
    try {
      header = JSON.parse(base64UrlDecode(parts[0]).toString('utf8'));
      payload = JSON.parse(base64UrlDecode(parts[1]).toString('utf8'));
      signature = base64UrlDecode(parts[2]);
    } catch {
      return { ok: false, status: 401, error: 'Invalid Cloudflare Access token encoding.' };
    }

    if (!header || header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
      return { ok: false, status: 401, error: 'Unsupported token signature algorithm.' };
    }

    const expectedIssuer = `https://${teamDomain}`;
    if (!payload || payload.iss !== expectedIssuer) {
      return { ok: false, status: 403, error: 'Token issuer mismatch.' };
    }

    const audList = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!audList.includes(audience)) {
      return { ok: false, status: 403, error: 'Token audience mismatch.' };
    }

    const current = nowSeconds();
    if (typeof payload.exp !== 'number' || payload.exp + CLOCK_SKEW_SECONDS < current) {
      return { ok: false, status: 401, error: 'Cloudflare Access token expired.' };
    }
    if (typeof payload.nbf === 'number' && payload.nbf - CLOCK_SKEW_SECONDS > current) {
      return { ok: false, status: 401, error: 'Cloudflare Access token not yet valid.' };
    }

    let keys;
    try {
      keys = await loadKeys(false);
      if (!keys.has(header.kid)) {
        keys = await loadKeys(true);
      }
    } catch {
      return { ok: false, status: 503, error: 'Unable to load Cloudflare Access signing keys.' };
    }

    const publicKey = keys.get(header.kid);
    if (!publicKey) {
      return { ok: false, status: 401, error: 'Unknown signing key identifier.' };
    }

    const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8');
    const valid = crypto.verify('RSA-SHA256', signingInput, publicKey, signature);
    if (!valid) {
      return { ok: false, status: 401, error: 'Invalid Cloudflare Access token signature.' };
    }

    const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
    if (allowedEmails && (!email || !allowedEmails.has(email))) {
      return { ok: false, status: 403, error: 'Account is not authorized for telemetry admin.' };
    }

    return { ok: true, email: email || 'cloudflare-access-user', sub: String(payload.sub || ''), devBypass: false };
  }

  async function verifyRequest(req) {
    if (devBypass) {
      return { ok: true, email: 'local-dev@freakyiptv.local', sub: 'dev', devBypass: true };
    }
    if (!teamDomain || !audience) {
      return {
        ok: false,
        status: 503,
        error: 'Admin access is not configured.'
      };
    }
    const token = extractJwtFromRequest(req);
    return verifyToken(token);
  }

  return {
    isConfigured: Boolean(teamDomain && audience) || devBypass,
    verifyToken,
    verifyRequest
  };
}

module.exports = {
  createCloudflareAccessVerifier,
  extractJwtFromRequest,
  normalizeTeamDomain
};
