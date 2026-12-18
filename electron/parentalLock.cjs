const crypto = require('node:crypto');
const { promisify } = require('node:util');

const scryptAsync = promisify(crypto.scrypt);
const PIN_PATTERN = /^\d{4,8}$/;
const KDF = Object.freeze({ N: 1 << 15, r: 8, p: 1, keyLength: 32 });
const MAX_FAILURES = 5;
const BASE_LOCK_MS = 30_000;
const MAX_LOCK_MS = 60 * 60 * 1000;

function isValidPin(pin) {
  return typeof pin === 'string' && PIN_PATTERN.test(pin);
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function isStoredPin(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) &&
    typeof value.hash === 'string' && BASE64.test(value.hash) && Buffer.from(value.hash, 'base64').length === KDF.keyLength &&
    typeof value.salt === 'string' && BASE64.test(value.salt) && Buffer.from(value.salt, 'base64').length >= 8 &&
    // scrypt only accepts a power-of-two cost.
    Number.isSafeInteger(value.N) && value.N >= 1024 && value.N <= 1 << 20 && (value.N & (value.N - 1)) === 0 &&
    Number.isSafeInteger(value.r) && value.r >= 1 && value.r <= 16 &&
    Number.isSafeInteger(value.p) && value.p >= 1 && value.p <= 4);
}

async function derive(pin, salt, { N, r, p }) {
  return scryptAsync(pin, salt, KDF.keyLength, { N, r, p, maxmem: 128 * N * r * 2 });
}

/** 'absent' (no PIN), 'valid' or 'damaged' (a record exists but cannot be used). */
function pinState(value) {
  if (value === null || value === undefined) return 'absent';
  return isStoredPin(value) ? 'valid' : 'damaged';
}

function normalizeLockout(value, now) {
  const failures = Number.isSafeInteger(value?.failures) && value.failures >= 0 && value.failures < MAX_FAILURES ? value.failures : 0;
  const lockCount = Number.isSafeInteger(value?.lockCount) && value.lockCount >= 0 && value.lockCount <= 64 ? value.lockCount : 0;
  // A clock moved backwards cannot extend a lock beyond its longest duration.
  const lockedUntil = Number.isFinite(value?.lockedUntil) && value.lockedUntil > 0 ? Math.min(value.lockedUntil, now + MAX_LOCK_MS) : 0;
  return { failures, lockCount, lockedUntil };
}

/**
 * The PIN hash never leaves the main process. Five wrong PINs lock
 * verification for 30 seconds, doubling on each further lock. The failure
 * count and lock deadline are persisted, so restarting does not reset them.
 *
 * A stored record that cannot be read keeps the lock on: verification fails
 * with `damaged`, and a new PIN can be set without the current one.
 */
function createParentalLock({ readStoredPin, writeStoredPin, readLockout = () => null, writeLockout = async () => {}, now = Date.now }) {
  let lockout = null;
  let queue = Promise.resolve();

  const serialize = action => {
    const result = queue.then(action);
    queue = result.catch(() => {});
    return result;
  };

  const state = () => {
    try { return pinState(readStoredPin()); } catch { return 'damaged'; }
  };
  const isEnabled = () => state() !== 'absent';
  const isDamaged = () => state() === 'damaged';
  const current = () => {
    if (!lockout) {
      let stored = null;
      try { stored = readLockout(); } catch { /* Start without a saved lock. */ }
      lockout = normalizeLockout(stored, now());
    }
    return lockout;
  };
  const lockedForMs = () => Math.max(0, current().lockedUntil - now());

  async function saveLockout(next) {
    const previous = current();
    if (previous.failures === next.failures && previous.lockCount === next.lockCount && previous.lockedUntil === next.lockedUntil) return;
    lockout = next;
    await writeLockout(next.failures || next.lockCount || next.lockedUntil ? { ...next } : null);
  }

  async function recordFailure() {
    const { failures, lockCount, lockedUntil } = current();
    if (failures + 1 < MAX_FAILURES) {
      await saveLockout({ failures: failures + 1, lockCount, lockedUntil });
      return;
    }
    await saveLockout({ failures: 0, lockCount: lockCount + 1, lockedUntil: now() + Math.min(BASE_LOCK_MS * 2 ** lockCount, MAX_LOCK_MS) });
  }

  async function matches(pin) {
    const stored = readStoredPin();
    if (!isStoredPin(stored) || typeof pin !== 'string' || pin.length > 64) return false;
    const expected = Buffer.from(stored.hash, 'base64');
    const actual = await derive(pin, Buffer.from(stored.salt, 'base64'), stored);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  }

  async function checkPin(pin) {
    if (lockedForMs() > 0) return { ok: false, lockedForMs: lockedForMs() };
    if (await matches(pin)) {
      await saveLockout({ failures: 0, lockCount: 0, lockedUntil: 0 });
      return { ok: true };
    }
    await recordFailure();
    return lockedForMs() > 0 ? { ok: false, lockedForMs: lockedForMs() } : { ok: false };
  }

  function verifyPin(pin) {
    return serialize(async () => {
      const pinStatus = state();
      if (pinStatus === 'absent') return { ok: true };
      if (pinStatus === 'damaged') return { ok: false, damaged: true };
      return checkPin(pin);
    });
  }

  function setPin(request) {
    return serialize(async () => {
      const { currentPin, newPin } = request && typeof request === 'object' ? request : {};
      if (newPin !== null && !isValidPin(newPin)) return { ok: false, error: 'invalid-format' };
      const pinStatus = state();
      if (pinStatus === 'damaged') {
        // Recovery: the old PIN cannot be checked, so only a replacement is
        // accepted. Removing the lock still needs a readable PIN.
        if (newPin === null) return { ok: false, error: 'invalid-current', damaged: true };
      } else if (pinStatus === 'valid') {
        if (lockedForMs() > 0) return { ok: false, error: 'locked' };
        const verified = await checkPin(currentPin);
        if (!verified.ok) return { ok: false, error: verified.lockedForMs ? 'locked' : 'invalid-current' };
      } else if (newPin === null) {
        return { ok: true };
      }
      if (newPin === null) {
        await writeStoredPin(null);
        await saveLockout({ failures: 0, lockCount: 0, lockedUntil: 0 });
        return { ok: true };
      }
      const salt = crypto.randomBytes(16);
      const hash = await derive(newPin, salt, KDF);
      await writeStoredPin({ hash: hash.toString('base64'), salt: salt.toString('base64'), N: KDF.N, r: KDF.r, p: KDF.p });
      await saveLockout({ failures: 0, lockCount: 0, lockedUntil: 0 });
      return { ok: true };
    });
  }

  return { isDamaged, isEnabled, setPin, state, verifyPin };
}

module.exports = { createParentalLock, isStoredPin, isValidPin, normalizeLockout, pinState };
