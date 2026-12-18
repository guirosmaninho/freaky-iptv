const crypto = require('node:crypto');
const { isLoopbackHostname } = require('./networkGuard.cjs');

/**
 * Loopback media servers must not be reachable by arbitrary local web pages
 * (which can port-scan 127.0.0.1). Every URL handed to the renderer carries a
 * per-process random token, and only registered URLs bypass the renderer
 * network guard. CORS answers only the application origin.
 */
function createLocalMediaRegistry({ getAllowedOrigin, token = crypto.randomBytes(24).toString('hex') }) {
  const trustedUrls = new Set();

  function normalize(urlText) {
    try {
      const parsed = new URL(urlText);
      if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !isLoopbackHostname(parsed.hostname)) return null;
      parsed.hash = '';
      return parsed.toString();
    } catch {
      return null;
    }
  }

  function register(urlText) {
    const normalized = normalize(urlText);
    if (normalized) trustedUrls.add(normalized);
    return normalized;
  }

  function unregister(urlText) {
    const normalized = normalize(urlText);
    if (normalized) trustedUrls.delete(normalized);
  }

  function isTrusted(urlText) {
    const normalized = normalize(urlText);
    return Boolean(normalized && trustedUrls.has(normalized));
  }

  function tokenMatches(request) {
    try {
      const value = new URL(request.url || '/', 'http://127.0.0.1/').searchParams.get('token') || '';
      const expected = Buffer.from(token);
      const actual = Buffer.from(value);
      return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
    } catch {
      return false;
    }
  }

  function corsHeaders() {
    return {
      'Access-Control-Allow-Origin': getAllowedOrigin(),
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Range, Content-Type',
      'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Content-Type',
      Vary: 'Origin'
    };
  }

  function writeCorsHeaders(response, extraHeaders = {}) {
    response.writeHead(extraHeaders.statusCode || 200, { ...extraHeaders.headers, ...corsHeaders() });
  }

  /** Answers OPTIONS and rejects other methods or a missing token.
   *  Returns true when the request was handled. */
  function rejectUnlessAuthorized(request, response) {
    if (request.method === 'OPTIONS') {
      writeCorsHeaders(response, { statusCode: 204 });
      response.end();
      return true;
    }
    if (request.method !== 'GET') {
      writeCorsHeaders(response, { statusCode: 405 });
      response.end();
      return true;
    }
    if (!tokenMatches(request)) {
      response.writeHead(404);
      response.end();
      return true;
    }
    return false;
  }

  return { token, normalize, register, unregister, isTrusted, tokenMatches, corsHeaders, writeCorsHeaders, rejectUnlessAuthorized, size: () => trustedUrls.size };
}

module.exports = { createLocalMediaRegistry };
