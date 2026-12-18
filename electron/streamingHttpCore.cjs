const http = require('node:http');
const https = require('node:https');
const { createCompatibleConnection } = require('./httpCompatibility.cjs');
const { USER_AGENTS } = require('./hostConstants.cjs');

// Only request headers that cannot change the target or the framing.
const FORWARDED_HEADERS = new Set(['accept-encoding', 'if-none-match', 'if-modified-since']);

function timeoutError() {
  const error = new Error('Timed out opening stream.');
  error.code = 'ETIMEDOUT';
  return error;
}

function openStreamingHttpRequest(urlText, {
  allowPrivateNetwork = false,
  maxRedirects = 5,
  redirectCount = 0,
  resolveTarget,
  range,
  signal,
  timeoutMs = 30_000,
  userAgent = USER_AGENTS.vlc,
  accept = '*/*',
  headers: extraHeaders = {}
} = {}) {
  if (typeof resolveTarget !== 'function') {
    return Promise.reject(new TypeError('resolveTarget must be provided.'));
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(urlText);
  } catch {
    return Promise.reject(new Error('Invalid URL.'));
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return Promise.reject(new Error('Unsupported URL protocol.'));
  }

  return Promise.resolve(resolveTarget(parsedUrl.hostname, allowPrivateNetwork, parsedUrl)).then(target => new Promise((resolve, reject) => {
    const transport = parsedUrl.protocol === 'https:' ? https : http;
    const basicAuth = parsedUrl.username
      ? `Basic ${Buffer.from(`${decodeURIComponent(parsedUrl.username)}:${decodeURIComponent(parsedUrl.password)}`).toString('base64')}`
      : null;
    const request = transport.request({
      protocol: parsedUrl.protocol,
      hostname: parsedUrl.hostname,
      port: parsedUrl.port || undefined,
      path: `${parsedUrl.pathname || '/'}${parsedUrl.search || ''}`,
      method: 'GET',
      signal,
      createConnection: createCompatibleConnection(parsedUrl, target, timeoutMs),
      headers: {
        'User-Agent': userAgent,
        Accept: accept,
        Connection: 'keep-alive',
        ...Object.fromEntries(Object.entries(extraHeaders || {})
          .filter(([key, value]) => FORWARDED_HEADERS.has(key.toLowerCase()) && typeof value === 'string' && value && !/[\r\n]/.test(value))),
        ...(range ? { Range: range } : {}),
        ...(basicAuth ? { Authorization: basicAuth } : {})
      },
      lookup: (_hostname, options, callback) => {
        if (typeof options === 'object' && options?.all) {
          callback(null, [{ address: target.address, family: target.family }]);
          return;
        }
        callback(null, target.address, target.family);
      }
    }, response => {
      const statusCode = response.statusCode || 0;
      const location = typeof response.headers.location === 'string' ? response.headers.location : undefined;
      if (statusCode >= 300 && statusCode < 400 && location) {
        response.destroy();
        if (redirectCount >= maxRedirects) {
          reject(new Error('Too many redirects.'));
          return;
        }
        let nextUrl;
        try { nextUrl = new URL(location, parsedUrl); }
        catch { reject(new Error('Invalid redirect URL.')); return; }
        if (nextUrl.origin !== parsedUrl.origin) {
          nextUrl.username = '';
          nextUrl.password = '';
        }
        resolve(openStreamingHttpRequest(nextUrl.toString(), {
          allowPrivateNetwork,
          maxRedirects,
          redirectCount: redirectCount + 1,
          resolveTarget,
          range,
          signal,
          timeoutMs,
          userAgent,
          accept,
          headers: extraHeaders
        }));
        return;
      }

      response.finalUrl = parsedUrl.toString();
      resolve(response);
    });

    request.setTimeout(timeoutMs, () => request.destroy(timeoutError()));
    request.once('error', reject);
    request.end();
  }));
}

module.exports = { openStreamingHttpRequest, timeoutError };
