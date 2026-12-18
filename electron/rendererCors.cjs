'use strict';

// CORS policy for media and XHR responses delivered to the main window.
//
// Responses are readable only by the renderer origin. Fetch taints a CORS
// request's origin to "null" once it follows a redirect to another origin
// (for example a provider redirecting to a CDN host), so those responses must
// allow "null" instead of the renderer origin or playback fails.

const DEFAULT_MAX_TRACKED = 4096;

function replaceHeader(headers, name, value) {
  const next = {};
  for (const [key, entry] of Object.entries(headers || {})) {
    if (key.toLowerCase() !== name.toLowerCase()) next[key] = entry;
  }
  next[name] = [value];
  return next;
}

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function createRendererCorsPolicy({ rendererOrigin, maxTracked = DEFAULT_MAX_TRACKED } = {}) {
  if (typeof rendererOrigin !== 'string' || !rendererOrigin) throw new TypeError('rendererOrigin is required.');
  const taintedRequestIds = new Set();

  function noteRedirect(details) {
    const from = originOf(details.url);
    const to = originOf(details.redirectURL);
    if (!from || !to || from === to) return;
    if (taintedRequestIds.size >= maxTracked) {
      // Drop the oldest entry; Set iteration follows insertion order.
      taintedRequestIds.delete(taintedRequestIds.values().next().value);
    }
    taintedRequestIds.add(details.id);
  }

  function forget(details) {
    taintedRequestIds.delete(details.id);
  }

  function allowedOriginFor(details) {
    return taintedRequestIds.has(details.id) ? 'null' : rendererOrigin;
  }

  function applyHeaders(responseHeaders, details) {
    let headers = replaceHeader(responseHeaders, 'Access-Control-Allow-Origin', allowedOriginFor(details));
    headers = replaceHeader(headers, 'Access-Control-Allow-Methods', 'GET, OPTIONS');
    headers = replaceHeader(headers, 'Access-Control-Allow-Headers', 'Range, Content-Type');
    headers = replaceHeader(headers, 'Access-Control-Allow-Credentials', 'false');
    return headers;
  }

  return { allowedOriginFor, applyHeaders, forget, noteRedirect, trackedCount: () => taintedRequestIds.size };
}

module.exports = { createRendererCorsPolicy, replaceHeader };
