const fs = require('node:fs');
const path = require('node:path');

/*
 * Read-only access to Chromium's "Local Storage/leveldb" directory, used to
 * recover renderer preferences of an origin the app no longer loads.
 *
 * Supports what Chromium writes there: write-ahead logs (*.log) and sorted
 * tables (*.ldb, *.sst) with uncompressed or Snappy-compressed blocks. Entries
 * are resolved by sequence number, so the newest value or deletion wins.
 * Records that fail their checksum are skipped.
 *
 * Local Storage rows are keyed `_<origin>\0<string>` and values are
 * `<string>`, where <string> is 0x01 + Latin-1 bytes or 0x00 + UTF-16LE.
 */

const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_BYTES = 256 * 1024 * 1024;
const LOG_BLOCK_SIZE = 32768;
const TABLE_MAGIC = Buffer.from([0x57, 0xfb, 0x80, 0x8b, 0x24, 0x75, 0x47, 0xdb]);
const TYPE_DELETION = 0;
const TYPE_VALUE = 1;

class FormatError extends Error {}

// --- CRC32C (Castagnoli), masked as LevelDB stores it ----------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? (value >>> 1) ^ 0x82f63b78 : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32c(buffers) {
  let crc = 0xffffffff;
  for (const buffer of buffers) {
    for (let index = 0; index < buffer.length; index += 1) crc = CRC_TABLE[(crc ^ buffer[index]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function unmaskCrc(masked) {
  const rotated = (masked - 0xa282ead8) >>> 0;
  return ((rotated >>> 17) | (rotated << 15)) >>> 0;
}

// --- Primitive readers -----------------------------------------------------

function readVarint(buffer, offset) {
  let result = 0;
  let shift = 0;
  for (let index = offset; index < buffer.length && shift <= 63; index += 1) {
    const byte = buffer[index];
    result += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) {
      if (!Number.isSafeInteger(result)) throw new FormatError('Varint out of range.');
      return [result, index + 1];
    }
    shift += 7;
  }
  throw new FormatError('Truncated varint.');
}

function slice(buffer, offset, length) {
  if (offset < 0 || length < 0 || offset + length > buffer.length) throw new FormatError('Truncated record.');
  return buffer.subarray(offset, offset + length);
}

// --- Snappy ----------------------------------------------------------------

function snappyDecompress(input) {
  let [length, position] = readVarint(input, 0);
  if (length > MAX_FILE_BYTES) throw new FormatError('Block too large.');
  const output = Buffer.allocUnsafe(length);
  let written = 0;
  while (position < input.length) {
    const tag = input[position++];
    const kind = tag & 3;
    if (kind === 0) {
      let literal = tag >>> 2;
      if (literal >= 60) {
        const bytes = literal - 59;
        if (position + bytes > input.length) throw new FormatError('Truncated literal.');
        literal = input.readUIntLE(position, bytes);
        position += bytes;
      }
      literal += 1;
      if (position + literal > input.length || written + literal > length) throw new FormatError('Literal out of range.');
      input.copy(output, written, position, position + literal);
      position += literal;
      written += literal;
      continue;
    }
    let copyLength;
    let offset;
    if (kind === 1) {
      copyLength = ((tag >>> 2) & 7) + 4;
      if (position >= input.length) throw new FormatError('Truncated copy.');
      offset = ((tag >>> 5) << 8) | input[position++];
    } else if (kind === 2) {
      copyLength = (tag >>> 2) + 1;
      if (position + 2 > input.length) throw new FormatError('Truncated copy.');
      offset = input.readUInt16LE(position);
      position += 2;
    } else {
      copyLength = (tag >>> 2) + 1;
      if (position + 4 > input.length) throw new FormatError('Truncated copy.');
      offset = input.readUInt32LE(position);
      position += 4;
    }
    if (offset === 0 || offset > written || written + copyLength > length) throw new FormatError('Copy out of range.');
    // Copies may overlap their own output.
    for (let index = 0; index < copyLength; index += 1) output[written + index] = output[written - offset + index];
    written += copyLength;
  }
  if (written !== length) throw new FormatError('Snappy length mismatch.');
  return output;
}

// --- Entry collection --------------------------------------------------------

function createCollector() {
  const entries = new Map();
  return {
    add(userKey, sequence, type, value) {
      const id = userKey.toString('latin1');
      const current = entries.get(id);
      if (current && current.sequence >= sequence) return;
      entries.set(id, { sequence, type, value });
    },
    live() {
      const result = new Map();
      for (const [key, entry] of entries) if (entry.type === TYPE_VALUE) result.set(key, entry.value);
      return result;
    }
  };
}

// --- Write-ahead log ---------------------------------------------------------

function* logRecords(buffer) {
  let fragments = null;
  for (let blockStart = 0; blockStart < buffer.length; blockStart += LOG_BLOCK_SIZE) {
    const blockEnd = Math.min(blockStart + LOG_BLOCK_SIZE, buffer.length);
    let position = blockStart;
    while (position + 7 <= blockEnd) {
      const checksum = buffer.readUInt32LE(position);
      const length = buffer.readUInt16LE(position + 4);
      const type = buffer[position + 6];
      if (type === 0 && length === 0) break; // Zero padding at the end of a block.
      if (position + 7 + length > blockEnd) break;
      const data = buffer.subarray(position + 7, position + 7 + length);
      position += 7 + length;
      if (crc32c([Buffer.of(type), data]) !== unmaskCrc(checksum)) {
        fragments = null;
        continue;
      }
      if (type === 1) {
        fragments = null;
        yield data;
      } else if (type === 2) {
        fragments = [data];
      } else if (type === 3) {
        if (fragments) fragments.push(data);
      } else if (type === 4) {
        if (fragments) {
          fragments.push(data);
          yield Buffer.concat(fragments);
        }
        fragments = null;
      }
    }
  }
}

function readWriteBatch(batch, collector) {
  if (batch.length < 12) throw new FormatError('Short write batch.');
  let sequence = batch.readBigUInt64LE(0);
  const count = batch.readUInt32LE(8);
  let position = 12;
  for (let index = 0; index < count; index += 1) {
    const type = batch[position++];
    let keyLength;
    [keyLength, position] = readVarint(batch, position);
    const key = slice(batch, position, keyLength);
    position += keyLength;
    if (type === TYPE_VALUE) {
      let valueLength;
      [valueLength, position] = readVarint(batch, position);
      const value = slice(batch, position, valueLength);
      position += valueLength;
      collector.add(key, sequence, TYPE_VALUE, value);
    } else if (type === TYPE_DELETION) {
      collector.add(key, sequence, TYPE_DELETION, null);
    } else {
      throw new FormatError('Unknown batch record.');
    }
    sequence += 1n;
  }
}

function readLogFile(buffer, collector) {
  for (const record of logRecords(buffer)) {
    try {
      readWriteBatch(record, collector);
    } catch {
      // A damaged batch only loses its own entries.
    }
  }
}

// --- Sorted tables -----------------------------------------------------------

function readBlockHandle(buffer, offset) {
  const [blockOffset, afterOffset] = readVarint(buffer, offset);
  const [size, next] = readVarint(buffer, afterOffset);
  return [{ offset: blockOffset, size }, next];
}

function readBlock(file, handle) {
  const raw = slice(file, handle.offset, handle.size + 5);
  const contents = raw.subarray(0, handle.size);
  const compression = raw[handle.size];
  const checksum = raw.readUInt32LE(handle.size + 1);
  if (crc32c([contents, Buffer.of(compression)]) !== unmaskCrc(checksum)) throw new FormatError('Block checksum mismatch.');
  if (compression === 0) return contents;
  if (compression === 1) return snappyDecompress(contents);
  throw new FormatError('Unsupported block compression.');
}

function* blockEntries(block) {
  if (block.length < 4) throw new FormatError('Short block.');
  const restarts = block.readUInt32LE(block.length - 4);
  const limit = block.length - 4 - restarts * 4;
  if (limit < 0) throw new FormatError('Bad restart array.');
  let position = 0;
  let previousKey = Buffer.alloc(0);
  while (position < limit) {
    let shared;
    let unshared;
    let valueLength;
    [shared, position] = readVarint(block, position);
    [unshared, position] = readVarint(block, position);
    [valueLength, position] = readVarint(block, position);
    if (shared > previousKey.length) throw new FormatError('Bad shared key length.');
    const key = Buffer.concat([previousKey.subarray(0, shared), slice(block, position, unshared)]);
    position += unshared;
    const value = slice(block, position, valueLength);
    position += valueLength;
    previousKey = key;
    yield [key, value];
  }
}

function readTableFile(file, collector) {
  if (file.length < 48 || !file.subarray(file.length - 8).equals(TABLE_MAGIC)) throw new FormatError('Not a table.');
  const footer = file.subarray(file.length - 48);
  const [, afterMeta] = readBlockHandle(footer, 0);
  const [indexHandle] = readBlockHandle(footer, afterMeta);
  for (const [, handleBytes] of blockEntries(readBlock(file, indexHandle))) {
    const [dataHandle] = readBlockHandle(handleBytes, 0);
    let block;
    try {
      block = readBlock(file, dataHandle);
    } catch {
      continue; // A damaged block only loses its own entries.
    }
    for (const [internalKey, value] of blockEntries(block)) {
      if (internalKey.length < 8) continue;
      const trailer = internalKey.readBigUInt64LE(internalKey.length - 8);
      const type = Number(trailer & 0xffn);
      if (type !== TYPE_VALUE && type !== TYPE_DELETION) continue;
      collector.add(internalKey.subarray(0, internalKey.length - 8), trailer >> 8n, type, type === TYPE_VALUE ? value : null);
    }
  }
}

// --- Local Storage decoding ----------------------------------------------------

function decodeStorageString(bytes) {
  if (!bytes || bytes.length === 0) return null;
  if (bytes[0] === 1) return bytes.subarray(1).toString('latin1');
  if (bytes[0] === 0 && (bytes.length - 1) % 2 === 0) return bytes.subarray(1).toString('utf16le');
  return null;
}

/**
 * Returns [key, value] pairs stored by `origin` (for example 'file://'), or an
 * empty list when the directory does not exist.
 */
function readLocalStorageOrigin(leveldbDirectory, origin, { fileSystem = fs } = {}) {
  let names;
  try {
    names = fileSystem.readdirSync(leveldbDirectory);
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  const files = names
    .map(name => ({ name, number: Number.parseInt(name, 10), extension: path.extname(name).toLowerCase() }))
    .filter(file => /^\d+\.(log|ldb|sst)$/i.test(file.name))
    .sort((left, right) => left.number - right.number);
  const collector = createCollector();
  let total = 0;
  for (const file of files) {
    const filePath = path.join(leveldbDirectory, file.name);
    let stats;
    try { stats = fileSystem.statSync(filePath); } catch { continue; }
    if (!stats.isFile() || stats.size > MAX_FILE_BYTES || total + stats.size > MAX_TOTAL_BYTES) continue;
    total += stats.size;
    let buffer;
    try { buffer = fileSystem.readFileSync(filePath); } catch { continue; }
    try {
      if (file.extension === '.log') readLogFile(buffer, collector);
      else readTableFile(buffer, collector);
    } catch {
      // Unreadable file: use what the others hold.
    }
  }
  const prefix = `_${origin}\0`;
  const result = [];
  for (const [rowKey, rowValue] of collector.live()) {
    if (!rowKey.startsWith(prefix)) continue;
    const key = decodeStorageString(Buffer.from(rowKey.slice(prefix.length), 'latin1'));
    const value = decodeStorageString(rowValue);
    if (key !== null && value !== null) result.push([key, value]);
  }
  return result;
}

module.exports = { crc32c, decodeStorageString, readLocalStorageOrigin, snappyDecompress, unmaskCrc };
