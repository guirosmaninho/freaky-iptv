'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createRendererCorsPolicy } = require('../electron/rendererCors.cjs');

const origin = 'app://freaky';

function allowOrigin(headers) {
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === 'access-control-allow-origin');
  return entry && entry[1];
}

test('allows only the renderer origin and replaces provider CORS headers case-insensitively', () => {
  const cors = createRendererCorsPolicy({ rendererOrigin: origin });
  const headers = cors.applyHeaders({ 'access-control-allow-origin': ['*'], 'Content-Type': ['video/mp4'] }, { id: 1 });
  assert.deepEqual(allowOrigin(headers), [origin]);
  assert.equal(Object.keys(headers).filter(key => key.toLowerCase() === 'access-control-allow-origin').length, 1);
  assert.deepEqual(headers['Content-Type'], ['video/mp4']);
  assert.notDeepEqual(allowOrigin(headers), ['*']);
});

test('answers "null" after a cross-origin redirect, as fetch taints the origin', () => {
  const cors = createRendererCorsPolicy({ rendererOrigin: origin });
  cors.noteRedirect({ id: 7, url: 'http://provider.example/live/1.m3u8', redirectURL: 'http://cdn.example/1.m3u8' });
  assert.deepEqual(allowOrigin(cors.applyHeaders({}, { id: 7 })), ['null']);
  assert.deepEqual(allowOrigin(cors.applyHeaders({}, { id: 8 })), [origin]);
  cors.forget({ id: 7 });
  assert.deepEqual(allowOrigin(cors.applyHeaders({}, { id: 7 })), [origin]);
  assert.equal(cors.trackedCount(), 0);
});

test('keeps the renderer origin for same-origin redirects and bounds tracked requests', () => {
  const cors = createRendererCorsPolicy({ rendererOrigin: origin, maxTracked: 2 });
  cors.noteRedirect({ id: 1, url: 'http://provider.example/a', redirectURL: 'http://provider.example/b' });
  assert.equal(cors.allowedOriginFor({ id: 1 }), origin);
  for (const id of [2, 3, 4]) cors.noteRedirect({ id, url: 'http://a.example/', redirectURL: 'http://b.example/' });
  assert.equal(cors.trackedCount(), 2);
  assert.equal(cors.allowedOriginFor({ id: 2 }), origin);
  assert.equal(cors.allowedOriginFor({ id: 4 }), 'null');
});
