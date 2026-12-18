const SHA256_K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);
const sha256Words = new Int32Array(64);
const sha256State = new Int32Array(8);
let sha256Buffer = new Uint8Array(256);

/**
 * First 16 hex characters of SHA-256. Channel ids, canonical history ids and
 * cache hashes are persisted, so the output must never change: each UTF-16
 * code unit is encoded independently (lone and paired surrogates take three
 * bytes each), exactly as the original implementation did.
 */
export function sha256Short(value: string): string {
  const text = value || '';
  let byteLength = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    byteLength += code < 128 ? 1 : code < 2048 ? 2 : 3;
  }
  const paddedLength = Math.ceil((byteLength + 9) / 64) * 64;
  if (sha256Buffer.length < paddedLength) sha256Buffer = new Uint8Array(paddedLength * 2);
  const bytes = sha256Buffer;
  let offset = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 128) {
      bytes[offset++] = code;
    } else if (code < 2048) {
      bytes[offset++] = (code >> 6) | 192;
      bytes[offset++] = (code & 63) | 128;
    } else {
      bytes[offset++] = (code >> 12) | 224;
      bytes[offset++] = ((code >> 6) & 63) | 128;
      bytes[offset++] = (code & 63) | 128;
    }
  }
  bytes[offset++] = 0x80;
  bytes.fill(0, offset, paddedLength - 8);
  const totalBits = byteLength * 8;
  const high = Math.floor(totalBits / 0x100000000);
  const low = totalBits >>> 0;
  bytes[paddedLength - 8] = high >>> 24;
  bytes[paddedLength - 7] = (high >>> 16) & 255;
  bytes[paddedLength - 6] = (high >>> 8) & 255;
  bytes[paddedLength - 5] = high & 255;
  bytes[paddedLength - 4] = low >>> 24;
  bytes[paddedLength - 3] = (low >>> 16) & 255;
  bytes[paddedLength - 2] = (low >>> 8) & 255;
  bytes[paddedLength - 1] = low & 255;

  const state = sha256State;
  state[0] = 0x6a09e667; state[1] = 0xbb67ae85; state[2] = 0x3c6ef372; state[3] = 0xa54ff53a;
  state[4] = 0x510e527f; state[5] = 0x9b05688c; state[6] = 0x1f83d9ab; state[7] = 0x5be0cd19;
  const w = sha256Words;
  for (let block = 0; block < paddedLength; block += 64) {
    for (let j = 0; j < 16; j++) {
      const at = block + j * 4;
      w[j] = (bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3];
    }
    for (let j = 16; j < 64; j++) {
      const w15 = w[j - 15];
      const w2 = w[j - 2];
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      w[j] = (w[j - 16] + s0 + w[j - 7] + s1) | 0;
    }
    let a = state[0], b = state[1], c = state[2], d = state[3];
    let e = state[4], f = state[5], g = state[6], h = state[7];
    for (let j = 0; j < 64; j++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[j] + w[j]) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) | 0;
      h = g; g = f; f = e; e = (d + temp1) | 0;
      d = c; c = b; b = a; a = (temp1 + temp2) | 0;
    }
    state[0] = (state[0] + a) | 0; state[1] = (state[1] + b) | 0;
    state[2] = (state[2] + c) | 0; state[3] = (state[3] + d) | 0;
    state[4] = (state[4] + e) | 0; state[5] = (state[5] + f) | 0;
    state[6] = (state[6] + g) | 0; state[7] = (state[7] + h) | 0;
  }
  return (state[0] >>> 0).toString(16).padStart(8, '0') + (state[1] >>> 0).toString(16).padStart(8, '0');
}

/**
 * Cheap, non-cryptographic 64-bit content fingerprint (two FNV-style lanes)
 * as 16 hex characters. Only for in-memory change detection; never persist it
 * or use it where collisions matter for security.
 */
export function createContentHasher() {
  let first = 0x811c9dc5;
  let second = 0x01000193;
  const hasher = {
    add(value: string | number | undefined | null) {
      const text = value === undefined || value === null ? '' : String(value);
      for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        first = Math.imul(first ^ code, 0x01000193);
        second = Math.imul(second ^ code, 0x5bd1e995);
        second ^= second >>> 15;
      }
      // Field separator, so ['ab', 'c'] and ['a', 'bc'] differ.
      first = Math.imul(first ^ 0x1f, 0x01000193);
      second = Math.imul(second ^ (text.length + 0x9e37), 0x5bd1e995);
      return hasher;
    },
    digest: () => (first >>> 0).toString(16).padStart(8, '0') + (second >>> 0).toString(16).padStart(8, '0')
  };
  return hasher;
}

export const contentHash = (value: string) => createContentHasher().add(value).digest();

export function normalizeKey(value: string): string {
  if (!value) return '';
  return value
    .normalize('NFD') // Normalizes decomposed diacritics
    .replace(/[\u0300-\u036f]/g, '') // Removes NonSpacingMark diacritics
    .replace(/[^a-zA-Z0-9]/g, '') // Keeps only alphanumeric characters
    .toLowerCase();
}

const MODIFIER_CHARACTER_MAP: Record<string, string> = {
  'ᵃ': 'a', 'ᵇ': 'b', 'ᶜ': 'c', 'ᵈ': 'd', 'ᵉ': 'e', 'ᶠ': 'f', 'ᵍ': 'g',
  'ʰ': 'h', 'ⁱ': 'i', 'ʲ': 'j', 'ᵏ': 'k', 'ˡ': 'l', 'ᵐ': 'm', 'ⁿ': 'n',
  'ᵒ': 'o', 'ᵖ': 'p', 'ʳ': 'r', 'ˢ': 's', 'ᵗ': 't', 'ᵘ': 'u', 'ᵛ': 'v',
  'ʷ': 'w', 'ˣ': 'x', 'ʸ': 'y', 'ᶻ': 'z',
  'ᴬ': 'a', 'ᴮ': 'b', 'ᴰ': 'd', 'ᴱ': 'e', 'ᴳ': 'g', 'ᴴ': 'h', 'ᴵ': 'i',
  'ᴶ': 'j', 'ᴷ': 'k', 'ᴸ': 'l', 'ᴹ': 'm', 'ᴺ': 'n', 'ᴼ': 'o', 'ᴾ': 'p',
  'ᴿ': 'r', 'ᵀ': 't', 'ᵁ': 'u', 'ⱽ': 'v', 'ᵂ': 'w'
};

const DEFAULT_QUALITY_MAPPINGS: Record<string, string> = {
  '4K': '4k, 2160p, uhd',
  'FHD': 'fhd, full hd, fullhd, 1080p, 1080',
  'HEVC': 'hevc, h265, h.265',
  'HD': 'hd, 720p, 720',
  'SD': 'sd, 576p, 480p, 576, 480',
  'Low': 'low, mobile',
  'Backup': 'backup'
};
const QUALITY_ORDER = ['4K', 'FHD', 'HEVC', 'HD', 'SD', 'Low', 'Backup'];
const DEFAULT_BASE_KEYWORDS = [
  'fhd', 'hd', 'sd', '4k', 'uhd', 'raw', 'hevc', 'h265', 'h264', 'h.264', 'h.265',
  '1080p', '720p', '480p', '576p', '2160p', '360p',
  '1080', '720', '576', '480', '360', '2160',
  'backup', 'temp', 'test', 'mobile', 'high', 'low', 'full', 'fullhd', 'compat'
];
const CODEC_KEYWORDS = ['hevc', 'h265', 'h264', 'h.264', 'h.265', 'raw'];
const COMPILED_MATCHER_CACHE_LIMIT = 32;
// Per-name results are memoised for each mapping set. Playlists repeat the
// same names across grouping, guide matching, statistics and reviews.
const NAME_MEMO_LIMIT = 250_000;

type StripMatcher = { keyword: string; asciiOnly: boolean; matcher: RegExp };

type CompiledQualityMatchers = {
  stripMatchers: StripMatcher[];
  labelMatchers: Array<{ label: string; matchers: RegExp[] }>;
  baseNames: Map<string, string>;
  preserveCaseBaseNames: Map<string, string>;
  qualityLabels: Map<string, string>;
};

const compiledMatcherCache = new Map<string, CompiledQualityMatchers>();
// Mapping objects are replaced, not mutated, when settings change, so the
// identity is a safe first-level key and avoids sorting/joining per call.
const compiledByIdentity = new WeakMap<Record<string, string>, CompiledQualityMatchers>();
let defaultMatchers: CompiledQualityMatchers | null = null;

const escapeRegExp = (value: string) => value.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');

const matcherCacheKey = (mappings: Record<string, string>) => Object.keys(mappings)
  .sort()
  .map(key => `${key}\u0000${mappings[key]}`)
  .join('\u0001');

const compileBoundaryMatcher = (keyword: string, flags = '') =>
  new RegExp(`(?<![a-zA-Z0-9])${escapeRegExp(keyword)}(?=$|[^a-zA-Z0-9])`, flags);

const isAscii = (value: string) => {
  for (let i = 0; i < value.length; i++) if (value.charCodeAt(i) > 127) return false;
  return true;
};

const compileQualityMatchers = (mappings?: Record<string, string>): CompiledQualityMatchers => {
  const stripKeywords = new Set<string>();
  if (mappings) {
    for (const value of Object.values(mappings)) {
      for (const keyword of value.split(',').map(part => part.trim().toLowerCase()).filter(Boolean)) {
        stripKeywords.add(keyword);
      }
    }
  } else {
    for (const keyword of DEFAULT_BASE_KEYWORDS) stripKeywords.add(keyword);
  }
  for (const keyword of CODEC_KEYWORDS) stripKeywords.add(keyword);

  const activeMappings = { ...DEFAULT_QUALITY_MAPPINGS, ...(mappings || {}) };
  return {
    stripMatchers: Array.from(stripKeywords, keyword => ({
      keyword, asciiOnly: isAscii(keyword), matcher: compileBoundaryMatcher(keyword, 'gi')
    })),
    labelMatchers: QUALITY_ORDER.map(label => ({
      label,
      matchers: (activeMappings[label] || '')
        .split(',')
        .map(part => part.trim().toLowerCase())
        .filter(Boolean)
        .map(keyword => compileBoundaryMatcher(keyword))
    })),
    baseNames: new Map(),
    preserveCaseBaseNames: new Map(),
    qualityLabels: new Map()
  };
};

const getCompiledQualityMatchers = (mappings?: Record<string, string>): CompiledQualityMatchers => {
  if (!mappings) return defaultMatchers ||= compileQualityMatchers();
  const byIdentity = compiledByIdentity.get(mappings);
  if (byIdentity) return byIdentity;

  const cacheKey = matcherCacheKey(mappings);
  let compiled = compiledMatcherCache.get(cacheKey);
  if (!compiled) {
    compiled = compileQualityMatchers(mappings);
    if (compiledMatcherCache.size >= COMPILED_MATCHER_CACHE_LIMIT) {
      const oldestKey = compiledMatcherCache.keys().next().value;
      if (oldestKey !== undefined) compiledMatcherCache.delete(oldestKey);
    }
    compiledMatcherCache.set(cacheKey, compiled);
  }
  compiledByIdentity.set(mappings, compiled);
  return compiled;
};

const remember = (memo: Map<string, string>, name: string, value: string) => {
  if (memo.size >= NAME_MEMO_LIMIT) memo.clear();
  memo.set(name, value);
  return value;
};

function mapModifierCharacters(value: string): string {
  let mapped = '';
  for (let i = 0; i < value.length; i++) {
    const char = value[i];
    mapped += MODIFIER_CHARACTER_MAP[char] || char;
  }
  return mapped;
}

function normalizeChannelQualityText(name: string): string {
  // ASCII text is unchanged by Unicode normalisation and the modifier map.
  const mapped = isAscii(name)
    ? name
    : mapModifierCharacters(name.normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
  return mapped.toLowerCase().replace(/^[a-z]{2}\s*:\s*/, '');
}

export function getChannelBaseName(name: string, mappings?: Record<string, string>): string {
  if (!name) return '';
  const compiled = getCompiledQualityMatchers(mappings);
  const cached = compiled.baseNames.get(name);
  if (cached !== undefined) return cached;
  return remember(compiled.baseNames, name, stripQualityLabels(normalizeChannelQualityText(name), compiled));
}

function stripQualityLabels(name: string, compiled: CompiledQualityMatchers): string {
  let clean = name;
  let lower = clean.toLowerCase();
  for (const { keyword, asciiOnly, matcher } of compiled.stripMatchers) {
    // A case-insensitive boundary match of an ASCII keyword implies a plain
    // substring of the lowercased text, so most keywords skip the regex.
    if (asciiOnly && !lower.includes(keyword)) continue;
    const replaced = clean.replace(matcher, ' ');
    if (replaced !== clean) {
      clean = replaced;
      lower = clean.toLowerCase();
    }
  }
  if (clean !== name) {
    clean = clean.replace(/\(\s*\)|\[\s*\]/g, ' ').replace(/[-|]\s*$/, ' ');
  }
  return clean.replace(/\s+/g, ' ').trim();
}

export function getChannelBaseNamePreserveCase(name: string, mappings?: Record<string, string>): string {
  if (!name) return '';
  const compiled = getCompiledQualityMatchers(mappings);
  const cached = compiled.preserveCaseBaseNames.get(name);
  if (cached !== undefined) return cached;

  // 1. Normalize modifier characters
  // ASCII text is unchanged by Unicode normalisation and the modifier map.
  const mapped = isAscii(name) ? name : mapModifierCharacters(name.normalize('NFC'));

  // 2. Remove country prefixes like "PT:", "ES -", "PT - ", "PT |" case-insensitively
  const clean = mapped.replace(/^[a-zA-Z]{2}\s*[:|-]\s*/, '').trim();

  return remember(compiled.preserveCaseBaseNames, name, stripQualityLabels(clean, compiled));
}

export function getChannelQualityLabel(name: string, mappings?: Record<string, string>): string {
  const compiled = getCompiledQualityMatchers(mappings);
  const cached = compiled.qualityLabels.get(name);
  if (cached !== undefined) return cached;
  const lower = normalizeChannelQualityText(name);

  for (const { label, matchers } of compiled.labelMatchers) {
    for (const matcher of matchers) {
      if (matcher.test(lower)) return remember(compiled.qualityLabels, name, label);
    }
  }

  return remember(compiled.qualityLabels, name, 'Source');
}

export function getQualityScore(label: string): number {
  switch (label) {
    case '4K': return 100;
    case 'FHD': return 80;
    case 'HEVC': return 70;
    case 'HD': return 60;
    case 'SD': return 40;
    case 'Low': return 30;
    case 'Backup': return 20;
    default: return 50;
  }
}
