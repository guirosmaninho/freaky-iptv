const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { assertWritableDirectory, sanitizeFilePart } = require('./mediaCore.cjs');
const { createTaskQueue } = require('./taskQueue.cjs');

const MAX_RECORDING_THUMBNAIL_BYTES = 4 * 1024 * 1024;

function recordingId(relativePath) {
  return crypto.createHash('sha256').update(relativePath).digest('hex').slice(0, 32);
}

function createRecordingLibrary({ getDirectory, thumbnailDirectory, resolveFfmpegPath, dataStore, trashItem }) {
  let recordingIndex = new Map();
  let currentDirectory;
  const recordingThumbnailTasks = new Map();
  const queueThumbnail = createTaskQueue(2);

  function onDirectoryChanged(directory) {
    if (directory === currentDirectory) return;
    currentDirectory = directory;
    recordingIndex.clear();
  }

  async function scanRecordings() {
    const root = assertWritableDirectory(getDirectory());
    onDirectoryChanged(root);
    const results = [];
    const nextIndex = new Map();
    const visit = async directory => {
      const entries = await fs.promises.readdir(directory, { withFileTypes: true });
      for (const entry of entries) {
        const absolutePath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          await visit(absolutePath);
        } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.mkv')) {
          const stats = await fs.promises.stat(absolutePath);
          const relativePath = path.relative(root, absolutePath);
          const id = recordingId(relativePath);
          nextIndex.set(id, {
            id,
            root,
            absolutePath,
            relativePath,
            bytes: stats.size,
            modifiedAtUtc: stats.mtime.toISOString()
          });
          results.push({ id, name: entry.name, bytes: stats.size, modifiedAtUtc: stats.mtime.toISOString(), status: 'ready' });
        }
      }
    };
    await visit(root);
    if (root !== currentDirectory) return [];
    recordingIndex = nextIndex;
    results.sort((a, b) => b.modifiedAtUtc.localeCompare(a.modifiedAtUtc));
    await dataStore.setRecordings(results);
    return results;
  }

  function resolveRecordingId(id) {
    const entry = recordingIndex.get(id);
    if (!entry || !fs.existsSync(entry.absolutePath)) throw new Error('Recording was not found. Scan the library again.');
    return entry;
  }

  function recordingThumbnailCachePath(entry) {
    const cacheKey = crypto.createHash('sha256')
      .update(`${entry.id}:${entry.bytes}:${entry.modifiedAtUtc}`)
      .digest('hex');
    return path.join(thumbnailDirectory, `${cacheKey}.jpg`);
  }

  function extractRecordingThumbnail(entry) {
    const run = (seekSeconds) => new Promise((resolve, reject) => {
      const process = spawn(resolveFfmpegPath(), [
        '-hide_banner', '-loglevel', 'error', '-filter_threads', '1', '-threads', '1', '-ss', seekSeconds, '-i', entry.absolutePath,
        '-map', '0:v:0?', '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '5',
        '-an', '-sn', '-dn', '-threads', '1', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'
      ], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000, killSignal: 'SIGKILL' });
      const chunks = [];
      let totalBytes = 0;
      let settled = false;
      const fail = error => {
        if (settled) return;
        settled = true;
        reject(error);
      };

      process.stdout.on('data', chunk => {
        totalBytes += chunk.length;
        if (totalBytes > MAX_RECORDING_THUMBNAIL_BYTES) {
          try { process.kill(); } catch { /* FFmpeg already exited */ }
          fail(new Error('Recording thumbnail exceeded its size limit.'));
          return;
        }
        chunks.push(chunk);
      });
      process.once('error', fail);
      process.once('close', code => {
        if (settled) return;
        if (code !== 0) {
          fail(new Error('FFmpeg could not extract a recording thumbnail.'));
          return;
        }
        const image = Buffer.concat(chunks);
        if (image.length === 0) {
          fail(new Error('Recording does not contain a decodable video frame.'));
          return;
        }
        settled = true;
        resolve(image);
      });
    });

    return (async () => {
      let lastError = null;
      for (const seekSeconds of ['2', '0']) {
        try {
          return await run(seekSeconds);
        } catch (error) {
          lastError = error;
        }
      }
      throw lastError || new Error('FFmpeg could not extract a recording thumbnail.');
    })();
  }

  async function loadRecordingThumbnail(entry) {
    const cachePath = recordingThumbnailCachePath(entry);
    try {
      const cached = await fs.promises.readFile(cachePath);
      if (cached.length > 0 && cached.length <= MAX_RECORDING_THUMBNAIL_BYTES) return cached;
    } catch { /* No cached thumbnail: generate one below. */ }

    let task = recordingThumbnailTasks.get(cachePath);
    if (!task) {
      task = queueThumbnail(async () => {
        const image = await extractRecordingThumbnail(entry);
        await fs.promises.writeFile(cachePath, image, { flag: 'w' });
        return image;
      });
      recordingThumbnailTasks.set(cachePath, task);
      const clearTask = () => {
        if (recordingThumbnailTasks.get(cachePath) === task) recordingThumbnailTasks.delete(cachePath);
      };
      task.then(clearTask, clearTask);
    }
    return task;
  }

  async function lookup(id) {
    if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) throw new Error('Invalid recording id.');
    if (!recordingIndex.has(id)) await scanRecordings();
    return resolveRecordingId(id);
  }

  async function rename(idBefore, name) {
    const entry = resolveRecordingId(idBefore);
    const requested = name.trim().replace(/\.mkv$/i, '');
    const destination = path.join(path.dirname(entry.absolutePath), `${sanitizeFilePart(requested)}.mkv`);
    if (destination === entry.absolutePath) return { ok: true, id: entry.id };
    if (fs.existsSync(destination)) return { ok: false, error: 'A recording with that name already exists.' };
    const relativeDestination = path.relative(entry.root, destination);
    if (relativeDestination.startsWith('..') || path.isAbsolute(relativeDestination)) throw new Error('Invalid recording destination.');
    await fs.promises.rename(entry.absolutePath, destination);
    const id = recordingId(relativeDestination);
    recordingIndex.delete(entry.id);
    if (entry.root === currentDirectory) recordingIndex.set(id, { ...entry, id, absolutePath: destination, relativePath: relativeDestination });
    return { ok: true, id };
  }

  async function remove(id) {
    const entry = resolveRecordingId(id);
    await trashItem(entry.absolutePath);
    recordingIndex.delete(id);
    return { ok: true };
  }

  return { scanRecordings, lookup, resolveRecordingId, rename, remove, loadRecordingThumbnail, onDirectoryChanged };
}

module.exports = { createRecordingLibrary };
