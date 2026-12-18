const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { LIMITS } = require('./hostConstants.cjs');

const SOURCE_EXTENSIONS = Object.freeze({
  playlist: ['.m3u', '.m3u8', '.txt'],
  guide: ['.xml', '.xmltv', '.gz']
});
const MAX_APPROVED_SOURCES = 64;
const READ_CHUNK_BYTES = 1024 * 1024;
// O_NOFOLLOW and O_NONBLOCK are 0 where the platform lacks them (Windows).
const OPEN_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);

class LocalSourceError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function isSourceKind(kind) {
  return kind === 'playlist' || kind === 'guide';
}

function hasAllowedExtension(filePath, kind) {
  return SOURCE_EXTENSIONS[kind].includes(path.extname(filePath).toLowerCase());
}

function filePathFromUrl(urlText) {
  try {
    const parsed = new URL(urlText);
    if (parsed.protocol !== 'file:' || parsed.search || parsed.hash) return null;
    return path.resolve(fileURLToPath(parsed));
  } catch {
    return null;
  }
}

/**
 * Local playlists and guides are only readable after the user picked or
 * dropped them. Approvals store the canonical path; reads re-check that the
 * path still names the same kind of regular file within the size cap.
 */
function createLocalSourceRegistry({
  getApprovedPaths,
  setApprovedPaths,
  maxBytes = LIMITS.textDownloadBytes,
  fileSystem = fs
}) {
  const approvedSet = () => new Set((getApprovedPaths() || []).filter(item => typeof item === 'string'));

  async function inspect(filePath, kind) {
    if (!isSourceKind(kind)) throw new LocalSourceError('invalid', 'Unsupported source kind.');
    if (typeof filePath !== 'string' || !filePath || filePath.length > 4096 || filePath.includes('\0') || !path.isAbsolute(filePath)) {
      throw new LocalSourceError('invalid', 'Choose a local file.');
    }
    let realPath;
    try {
      realPath = await fileSystem.promises.realpath(filePath);
    } catch {
      throw new LocalSourceError('not-found', 'The file could not be opened.');
    }
    if (!hasAllowedExtension(realPath, kind)) throw new LocalSourceError('invalid', 'This file type is not supported.');
    const stats = await fileSystem.promises.stat(realPath, { bigint: true });
    if (!stats.isFile()) throw new LocalSourceError('invalid', 'Choose a regular file.');
    if (stats.size > BigInt(maxBytes)) throw new LocalSourceError('too-large', 'The file is too large.');
    return { realPath, stats };
  }

  // Reads at most limit + 1 bytes, so a file that grows after its size was
  // checked cannot make the read exceed the memory cap.
  async function readCapped(handle, limit) {
    const chunks = [];
    let total = 0;
    for (;;) {
      const buffer = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, limit + 1 - total));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > limit) throw new LocalSourceError('too-large', 'The file is too large.');
      chunks.push(bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead));
    }
    return Buffer.concat(chunks, total);
  }

  async function approve(filePath, kind) {
    try {
      const { realPath } = await inspect(filePath, kind);
      const approved = [...approvedSet()].filter(item => item !== realPath);
      approved.push(realPath);
      await setApprovedPaths(approved.slice(-MAX_APPROVED_SOURCES));
      return { ok: true, url: pathToFileURL(realPath).href, name: path.basename(realPath) };
    } catch (error) {
      return { ok: false, error: error instanceof LocalSourceError ? error.message : 'The file could not be opened.' };
    }
  }

  function isApprovedUrl(urlText) {
    const filePath = filePathFromUrl(urlText);
    return Boolean(filePath && approvedSet().has(filePath));
  }

  async function readApproved(urlText, limit = maxBytes) {
    const filePath = filePathFromUrl(urlText);
    if (!filePath || !approvedSet().has(filePath)) throw new LocalSourceError('invalid', 'This local source was not approved.');
    const kind = hasAllowedExtension(filePath, 'playlist') ? 'playlist' : 'guide';
    const { realPath, stats: inspected } = await inspect(filePath, kind);
    // A path replaced by a link after approval resolves elsewhere: refuse it.
    if (realPath !== filePath) throw new LocalSourceError('invalid', 'This local source changed after approval.');
    // No-follow refuses a final link swapped in after the check; non-blocking
    // keeps a FIFO swapped in from stalling the open.
    let handle;
    try {
      handle = await fileSystem.promises.open(realPath, OPEN_FLAGS);
    } catch {
      throw new LocalSourceError('invalid', 'This local source changed after approval.');
    }
    try {
      const stats = await handle.stat({ bigint: true });
      // The opened file must be the one inspected above.
      if (!stats.isFile() || stats.dev !== inspected.dev || stats.ino !== inspected.ino) {
        throw new LocalSourceError('invalid', 'This local source changed after approval.');
      }
      if (stats.size > BigInt(limit)) throw new LocalSourceError('too-large', 'The file is too large.');
      return await readCapped(handle, limit);
    } finally {
      await handle.close();
    }
  }

  return { approve, isApprovedUrl, readApproved };
}

module.exports = { LocalSourceError, SOURCE_EXTENSIONS, createLocalSourceRegistry, filePathFromUrl, isSourceKind };
