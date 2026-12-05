const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, it } = require('node:test');

const { clampCaptureBounds, createUniqueMediaPath, decodePngDataUrl, detectArtworkMimeType, sanitizeFilePart, validatePngBuffer } = require('../electron/mediaCore.cjs');

describe('media filenames', () => {
  it('removes Windows reserved characters and device names', () => {
    assert.equal(sanitizeFilePart('Sport: TV / HD?'), 'Sport_ TV _ HD_');
    assert.equal(sanitizeFilePart('CON'), '_CON');
  });

  it('never overwrites an existing capture', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-media-'));
    try {
      const now = new Date('2026-06-20T10:11:12Z');
      const first = createUniqueMediaPath(directory, 'Sport TV', '.png', now);
      fs.writeFileSync(first, 'existing');
      const second = createUniqueMediaPath(directory, 'Sport TV', '.png', now);
      assert.notEqual(second, first);
      assert.match(path.basename(second), /_2\.png$/);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('capture bounds', () => {
  it('intersects a renderer rectangle with the native content area', () => {
    assert.deepEqual(
      clampCaptureBounds({ x: -0.4, y: 0, width: 1921.2, height: 1081 }, { width: 1920, height: 1080 }),
      { x: 0, y: 0, width: 1920, height: 1080 }
    );
  });

  it('rejects non-finite and empty capture rectangles', () => {
    assert.throws(() => clampCaptureBounds({ x: 0, y: 0, width: Number.NaN, height: 10 }, { width: 100, height: 100 }));
    assert.throws(() => clampCaptureBounds({ x: 150, y: 0, width: 10, height: 10 }, { width: 100, height: 100 }));
  });
});

describe('PNG payloads', () => {
  it('accepts a bounded PNG data URL and returns its bytes', () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const result = decodePngDataUrl(`data:image/png;base64,${bytes.toString('base64')}`);
    assert.deepEqual(result, bytes);
  });

  it('rejects non-PNG and oversized payloads', () => {
    const text = Buffer.from('not a png').toString('base64');
    assert.throws(() => decodePngDataUrl(`data:image/png;base64,${text}`), /invalid signature/);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
    assert.throws(() => decodePngDataUrl(`data:image/png;base64,${png.toString('base64')}`, 8), /too large/);
  });

  it('validates binary PNG payloads received through IPC', () => {
    const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 4]);
    assert.deepEqual(validatePngBuffer(bytes), Buffer.from(bytes));
  });
});

describe('artwork MIME detection', () => {
  it('identifies supported raster and SVG image payloads by signature', () => {
    assert.equal(detectArtworkMimeType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])), 'image/png');
    assert.equal(detectArtworkMimeType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])), 'image/jpeg');
    assert.equal(detectArtworkMimeType(Buffer.from('GIF89a\x01\x00\x01\x00', 'ascii')), 'image/gif');
    assert.equal(detectArtworkMimeType(Buffer.from('GIF87a\x01\x00\x01\x00', 'ascii')), 'image/gif');
    assert.equal(detectArtworkMimeType(Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 ', 'ascii')), 'image/webp');
    assert.equal(detectArtworkMimeType(Buffer.from([0x42, 0x4d, 0x10, 0x00])), 'image/bmp');
    assert.equal(detectArtworkMimeType(Buffer.from([0x00, 0x00, 0x01, 0x00, 0x01, 0x00])), 'image/x-icon');
    assert.equal(detectArtworkMimeType(Buffer.from([0x00, 0x00, 0x00, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66])), 'image/avif');
    assert.equal(detectArtworkMimeType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>')), 'image/svg+xml');
    assert.equal(detectArtworkMimeType(Buffer.from('\uFEFF<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>')), 'image/svg+xml');
  });

  it('rejects empty, HTML, and non-image payloads even if headers lie', () => {
    assert.equal(detectArtworkMimeType(Buffer.alloc(0)), null);
    assert.equal(detectArtworkMimeType(Buffer.from('<!DOCTYPE html><html><body>Not found</body></html>')), null);
    assert.equal(detectArtworkMimeType(Buffer.from('<html><svg></svg></html>')), null);
    assert.equal(detectArtworkMimeType(Buffer.from('{"ok":true}')), null);
  });
});
