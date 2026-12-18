const zlib = require('node:zlib');
const { openStreamingHttpRequest } = require('./streamingHttpCore.cjs');
const { LIMITS, USER_AGENTS } = require('./hostConstants.cjs');

const ERROR_CODES = new Set(['too-large', 'timeout', 'unauthorized', 'forbidden', 'not-found', 'http', 'network', 'invalid']);

class SourceDownloadError extends Error {
  constructor(code) {
    super('Source download failed.');
    this.code = ERROR_CODES.has(code) ? code : 'network';
  }
}

function headerValue(headers, name) {
  const value = headers?.[name];
  return (Array.isArray(value) ? value[0] : String(value || '')).split('\n')[0].trim();
}

function inflate(buffer, method, maxBytes) {
  return new Promise((resolve, reject) => {
    try {
      method(buffer, { maxOutputLength: maxBytes }, (error, result) => error ? reject(error) : resolve(result));
    } catch (error) {
      reject(error);
    }
  });
}

/** Decodes a provider body. Gzip is also detected by its magic bytes because
 *  many providers serve .gz guides without a Content-Encoding header. */
async function decodeTextBody(body, contentEncoding = '', maxBytes = LIMITS.decompressedTextBytes) {
  const encoding = String(contentEncoding || '').toLowerCase();
  const looksGzipped = body.length >= 2 && body[0] === 0x1f && body[1] === 0x8b;
  try {
    if (encoding.includes('br')) return await inflate(body, zlib.brotliDecompress, maxBytes);
    if (encoding.includes('gzip') || looksGzipped) return await inflate(body, zlib.gunzip, maxBytes);
    if (encoding.includes('deflate')) return await inflate(body, zlib.inflate, maxBytes);
  } catch (error) {
    if (error?.code === 'ERR_BUFFER_TOO_LARGE' || /buffer|maxOutputLength|larger/i.test(String(error?.message))) {
      throw new SourceDownloadError('too-large');
    }
    throw new SourceDownloadError('invalid');
  }
  if (body.length > maxBytes) throw new SourceDownloadError('too-large');
  return body;
}

function statusCode(status) {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404 || status === 410) return 'not-found';
  return 'http';
}

function errorCode(error) {
  if (error instanceof SourceDownloadError) return error.code;
  if (error?.code === 'ETIMEDOUT' || /timed out/i.test(String(error?.message))) return 'timeout';
  if (/Invalid URL|Unsupported URL protocol|redirect/i.test(String(error?.message))) return 'invalid';
  return 'network';
}

/**
 * Downloads playlist, guide and Xtream API text. Results never contain the
 * requested URL or provider error text, which can echo credentials.
 */
function createSourceDownloader({
  resolveTarget,
  readApprovedLocalFile = null,
  openRequest = openStreamingHttpRequest,
  maxBytes = LIMITS.textDownloadBytes,
  maxDecodedBytes = LIMITS.decompressedTextBytes,
  timeoutMs = 60_000,
  userAgent = USER_AGENTS.source
}) {
  async function downloadHttp(url, validators) {
    const headers = { 'Accept-Encoding': 'gzip, deflate, br' };
    if (typeof validators?.etag === 'string' && validators.etag.length <= 1024) headers['If-None-Match'] = validators.etag;
    if (typeof validators?.lastModified === 'string' && validators.lastModified.length <= 128) headers['If-Modified-Since'] = validators.lastModified;
    const response = await openRequest(url, {
      allowPrivateNetwork: false,
      maxRedirects: LIMITS.redirects,
      resolveTarget,
      timeoutMs,
      userAgent,
      headers
    });
    const status = response.statusCode || 0;
    if (status === 304 && (headers['If-None-Match'] || headers['If-Modified-Since'])) {
      response.destroy();
      return { ok: true, notModified: true };
    }
    if (status < 200 || status >= 300) {
      response.destroy();
      throw new SourceDownloadError(statusCode(status));
    }
    const declared = Number(headerValue(response.headers, 'content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
      response.destroy();
      throw new SourceDownloadError('too-large');
    }
    const chunks = [];
    let byteLength = 0;
    const deadline = setTimeout(() => response.destroy(Object.assign(new Error('Timed out downloading source.'), { code: 'ETIMEDOUT' })), timeoutMs * 5);
    try {
      for await (const chunk of response) {
        byteLength += chunk.length;
        if (byteLength > maxBytes) {
          response.destroy();
          throw new SourceDownloadError('too-large');
        }
        chunks.push(chunk);
      }
    } finally {
      clearTimeout(deadline);
    }
    const decoded = await decodeTextBody(Buffer.concat(chunks, byteLength), headerValue(response.headers, 'content-encoding'), maxDecodedBytes);
    const etag = headerValue(response.headers, 'etag');
    const lastModified = headerValue(response.headers, 'last-modified');
    return {
      ok: true,
      notModified: false,
      text: decoded.toString('utf8'),
      ...(etag && etag.length <= 1024 ? { etag } : {}),
      ...(lastModified && lastModified.length <= 128 ? { lastModified } : {})
    };
  }

  async function downloadLocal(url) {
    if (!readApprovedLocalFile) throw new SourceDownloadError('invalid');
    let body;
    try {
      body = await readApprovedLocalFile(url, maxBytes);
    } catch (error) {
      throw new SourceDownloadError(error?.code === 'too-large' ? 'too-large' : error?.code === 'not-found' ? 'not-found' : 'invalid');
    }
    const decoded = await decodeTextBody(body, '', maxDecodedBytes);
    return { ok: true, notModified: false, text: decoded.toString('utf8') };
  }

  /** @returns {Promise<import('../src/types').SourceDownloadResult>} */
  async function downloadSourceText(url, validators) {
    try {
      if (typeof url !== 'string' || url.length > LIMITS.urlLength) throw new SourceDownloadError('invalid');
      let parsed;
      try { parsed = new URL(url); } catch { throw new SourceDownloadError('invalid'); }
      if (parsed.protocol === 'file:') return await downloadLocal(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new SourceDownloadError('invalid');
      return await downloadHttp(url, validators);
    } catch (error) {
      return { ok: false, code: errorCode(error) };
    }
  }

  /** Legacy text API: resolves with text or rejects without provider details. */
  async function downloadUrlText(url) {
    const result = await downloadSourceText(url);
    if (!result.ok || result.notModified) throw new SourceDownloadError(result.ok ? 'http' : result.code);
    return result.text;
  }

  return { downloadSourceText, downloadUrlText };
}

module.exports = { SourceDownloadError, createSourceDownloader, decodeTextBody };
