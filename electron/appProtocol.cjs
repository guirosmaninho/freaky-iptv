const fs = require('node:fs');
const path = require('node:path');

const APP_SCHEME = 'app';
const APP_HOST = 'freaky';
const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;
const APP_ENTRY_URL = `${APP_ORIGIN}/index.html`;

const SCHEME_PRIVILEGES = {
  scheme: APP_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true, stream: true }
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json'
};

function isAppUrl(urlText) {
  try {
    const parsed = new URL(urlText);
    return parsed.protocol === `${APP_SCHEME}:` && parsed.host === APP_HOST;
  } catch {
    return false;
  }
}

function isAppEntryUrl(urlText) {
  try {
    const parsed = new URL(urlText);
    return parsed.protocol === `${APP_SCHEME}:` && parsed.host === APP_HOST &&
      (parsed.pathname === '/' || parsed.pathname === '/index.html');
  } catch {
    return false;
  }
}

/** Maps an app:// URL to a file inside rootDirectory, or null for anything
 *  outside it (traversal, other hosts, encoded separators). */
function resolveAppFile(rootDirectory, urlText) {
  let parsed;
  try {
    parsed = new URL(urlText);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${APP_SCHEME}:` || parsed.host !== APP_HOST) return null;
  let pathname;
  try {
    pathname = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
  if (pathname.includes('\0') || pathname.includes('\\')) return null;
  if (pathname === '/' || pathname === '') pathname = '/index.html';
  const root = path.resolve(rootDirectory);
  const filePath = path.resolve(root, `.${path.posix.normalize(pathname)}`);
  if (filePath !== root && !filePath.startsWith(root + path.sep)) return null;
  return filePath;
}

function mimeTypeFor(filePath) {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

/**
 * Returns a protocol.handle handler that serves the built renderer. Only
 * regular files under rootDirectory are served; the entry document also gets
 * a frame-ancestors policy that a meta tag cannot express.
 */
function createAppProtocolHandler({ rootDirectory, fileSystem = fs.promises }) {
  return async function handleAppRequest(request) {
    if (request.method && request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405 });
    }
    const filePath = resolveAppFile(rootDirectory, request.url);
    if (!filePath) return new Response('Not found', { status: 404 });
    let body;
    try {
      const stats = await fileSystem.stat(filePath);
      if (!stats.isFile()) return new Response('Not found', { status: 404 });
      body = await fileSystem.readFile(filePath);
    } catch {
      return new Response('Not found', { status: 404 });
    }
    const headers = {
      'Content-Type': mimeTypeFor(filePath),
      'Content-Length': String(body.length),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-cache'
    };
    if (path.extname(filePath).toLowerCase() === '.html') {
      headers['Content-Security-Policy'] = "frame-ancestors 'none'";
    }
    return new Response(request.method === 'HEAD' ? null : body, { status: 200, headers });
  };
}

module.exports = {
  APP_ENTRY_URL,
  APP_HOST,
  APP_ORIGIN,
  APP_SCHEME,
  SCHEME_PRIVILEGES,
  createAppProtocolHandler,
  isAppEntryUrl,
  isAppUrl,
  mimeTypeFor,
  resolveAppFile
};
