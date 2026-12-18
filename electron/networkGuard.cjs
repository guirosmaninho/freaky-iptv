const dns = require('node:dns');
const net = require('node:net');

const PRIVATE_DESTINATION = 'Private and local network destinations are blocked.';

function normalizeNetworkHostname(hostname) {
  const value = String(hostname || '');
  return value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value;
}

function isLoopbackHostname(hostname) {
  const normalized = normalizeNetworkHostname(hostname).toLowerCase();
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1';
}

function isPrivateIpv4Address(address) {
  const octets = address.split('.').map(Number);
  if (octets.length !== 4 || octets.some(value => !Number.isInteger(value) || value < 0 || value > 255)) return true;
  const [a, b] = octets;
  return a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224;
}

function mappedIpv4FromIpv6(address) {
  const lower = address.toLowerCase();
  if (!lower.startsWith('::ffff:')) return null;
  const suffix = lower.slice(7);
  if (suffix.includes('.')) return suffix;
  const parts = suffix.split(':');
  if (parts.length !== 2) return null;
  const high = Number.parseInt(parts[0], 16);
  const low = Number.parseInt(parts[1], 16);
  if (!Number.isFinite(high) || !Number.isFinite(low)) return null;
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

function isPrivateNetworkAddress(address) {
  const normalized = String(address).split('%')[0].toLowerCase();
  if (net.isIP(normalized) === 4) return isPrivateIpv4Address(normalized);
  if (net.isIP(normalized) !== 6) return true;

  const mappedIpv4 = mappedIpv4FromIpv6(normalized);
  if (mappedIpv4) return isPrivateIpv4Address(mappedIpv4);
  if (normalized === '::' || normalized === '::1') return true;

  const firstHextet = Number.parseInt(normalized.split(':')[0] || '0', 16);
  return (firstHextet & 0xfe00) === 0xfc00 ||
    (firstHextet & 0xffc0) === 0xfe80 ||
    (firstHextet & 0xff00) === 0xff00 ||
    normalized.startsWith('2001:db8:');
}

function assertAllowedNetworkTarget(hostname, allowPrivateNetwork = false) {
  const normalized = normalizeNetworkHostname(hostname);
  if (!allowPrivateNetwork && (isLoopbackHostname(normalized) || (net.isIP(normalized) && isPrivateNetworkAddress(normalized)))) {
    throw new Error(PRIVATE_DESTINATION);
  }
  return normalized;
}

/**
 * Resolves public destinations once per host, keeps a bounded cache and shares
 * one lookup between concurrent requests for the same host. Every address a
 * name resolves to must be public; the first one is pinned for the connection.
 */
function createNetworkGuard({
  lookup = (hostname, options) => dns.promises.lookup(hostname, options),
  now = Date.now,
  successTtlMs = 30_000,
  failureTtlMs = 5_000,
  maxEntries = 1000
} = {}) {
  const cache = new Map();
  const inFlight = new Map();

  function remember(key, entry) {
    if (cache.size >= maxEntries) {
      const current = now();
      for (const [cachedKey, value] of cache) {
        if (cache.size < maxEntries) break;
        if (value.expiresAt <= current) cache.delete(cachedKey);
      }
      if (cache.size >= maxEntries) cache.delete(cache.keys().next().value);
    }
    cache.set(key, entry);
  }

  async function lookupTarget(normalized, allowPrivateNetwork, key) {
    try {
      const addresses = await lookup(normalized, { all: true, verbatim: true });
      if (!Array.isArray(addresses) || addresses.length === 0) throw new Error('The destination host did not resolve.');
      if (!allowPrivateNetwork && addresses.some(entry => isPrivateNetworkAddress(entry.address))) {
        throw new Error(PRIVATE_DESTINATION);
      }
      const result = { hostname: normalized, address: addresses[0].address, family: addresses[0].family };
      remember(key, { result, expiresAt: now() + successTtlMs });
      return result;
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : 'The destination host did not resolve.';
      remember(key, { error: message, expiresAt: now() + failureTtlMs });
      throw new Error(message, { cause: error });
    }
  }

  function resolveNetworkTarget(hostname, allowPrivateNetwork = false) {
    let normalized;
    try {
      normalized = assertAllowedNetworkTarget(hostname, allowPrivateNetwork);
    } catch (error) {
      return Promise.reject(error);
    }
    if (net.isIP(normalized)) {
      return Promise.resolve({ hostname: normalized, address: normalized, family: net.isIP(normalized) });
    }
    const key = `${allowPrivateNetwork ? 'lan' : 'public'}:${normalized.toLowerCase()}`;
    const cached = cache.get(key);
    if (cached && cached.expiresAt > now()) {
      return cached.error ? Promise.reject(new Error(cached.error)) : Promise.resolve(cached.result);
    }
    const pending = inFlight.get(key);
    if (pending) return pending;
    const request = lookupTarget(normalized, allowPrivateNetwork, key)
      .finally(() => inFlight.delete(key));
    inFlight.set(key, request);
    return request;
  }

  return { resolveNetworkTarget, cacheSize: () => cache.size, inFlightSize: () => inFlight.size };
}

module.exports = {
  PRIVATE_DESTINATION,
  assertAllowedNetworkTarget,
  createNetworkGuard,
  isLoopbackHostname,
  isPrivateNetworkAddress,
  normalizeNetworkHostname
};
