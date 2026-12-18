const crypto = require('node:crypto');
const fs = require('node:fs');

// ffmpeg-static binaries, release b6.1.1, pinned by SHA-256. `gzip` is the
// published asset (matches the GitHub release asset digest), `binary` is the
// decompressed executable that ships, `readme` and `license` are the build
// information and licence files published next to each binary.
//   win32-x64:    gyan.dev FFmpeg 6.1.1 "essentials" build, GPL-3.0-or-later
//   darwin-x64:   evermeet.cx FFmpeg 6.1.1-tessus, GPL-3.0-or-later
//   darwin-arm64: osxexperts.net FFmpeg 6.0 (configured with --enable-nonfree,
//                 see DISTRIBUTION.md: Third-party components)
const FFMPEG_RELEASE = 'b6.1.1';
const FFMPEG_DOWNLOAD_BASE = `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFMPEG_RELEASE}`;

const FFMPEG_TARGETS = Object.freeze({
  'win-x64': Object.freeze({
    platform: 'win32',
    arch: 'x64',
    binary: 'ffmpeg.exe',
    gzip: '8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77',
    sha256: '04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00',
    readme: 'a636a7183c58006351acbaf35303c0ed85c6e1320fd4e80de453ba6157de6311',
    license: '8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903'
  }),
  'darwin-x64': Object.freeze({
    platform: 'darwin',
    arch: 'x64',
    binary: 'ffmpeg',
    gzip: '929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106',
    sha256: 'ebdddc936f61e14049a2d4b549a412b8a40deeff6540e58a9f2a2da9e6b18894',
    readme: 'e88a0325f8e5b75210355e37341824f074d3cd82def2125be54c914b62848a36',
    license: '2e1d16c72fd74e12063776371da757322f8b77589386532f4fd8634bde7de1af'
  }),
  'darwin-arm64': Object.freeze({
    platform: 'darwin',
    arch: 'arm64',
    binary: 'ffmpeg',
    gzip: '8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa',
    sha256: 'a90e3db6a3fd35f6074b013f948b1aa45b31c6375489d39e572bea3f18336584',
    readme: '05ba4b92c96605434b1aaae3eedf5a2c280c9607bf78ffca9a5b536d9af2dc6a',
    license: 'cb48bf09a11f5fb576cddb0431c8f5ed0a60157a9ec942adffc13907cbe083f2'
  })
});

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const descriptor = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let bytesRead;
    while ((bytesRead = fs.readSync(descriptor, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, bytesRead));
  } finally {
    fs.closeSync(descriptor);
  }
  return hash.digest('hex');
}

function sha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function assetUrls(runtime) {
  const target = FFMPEG_TARGETS[runtime];
  if (!target) throw new Error(`Unknown FFmpeg runtime: ${runtime}`);
  const name = `${target.platform}-${target.arch}`;
  return {
    gzip: `${FFMPEG_DOWNLOAD_BASE}/ffmpeg-${name}.gz`,
    readme: `${FFMPEG_DOWNLOAD_BASE}/${name}.README`,
    license: `${FFMPEG_DOWNLOAD_BASE}/${name}.LICENSE`
  };
}

/** Throws unless filePath is the pinned FFmpeg executable for runtime. */
function assertPinnedFfmpeg(runtime, filePath) {
  const target = FFMPEG_TARGETS[runtime];
  if (!target) throw new Error(`Unknown FFmpeg runtime: ${runtime}`);
  const actual = sha256File(filePath);
  if (actual !== target.sha256) {
    throw new Error(`FFmpeg checksum mismatch for ${runtime}: expected ${target.sha256}, received ${actual}.`);
  }
}

module.exports = { FFMPEG_RELEASE, FFMPEG_TARGETS, assetUrls, assertPinnedFfmpeg, sha256Buffer, sha256File };
