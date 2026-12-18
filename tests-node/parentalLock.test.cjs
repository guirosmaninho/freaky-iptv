const assert = require('node:assert/strict');
const { it } = require('node:test');
const { createParentalLock } = require('../electron/parentalLock.cjs');

function setup() {
  let stored = null;
  let clock = 1_000_000;
  const lock = createParentalLock({
    readStoredPin: () => stored,
    writeStoredPin: value => { stored = value; },
    now: () => clock
  });
  return { lock, stored: () => stored, advance: ms => { clock += ms; } };
}

it('sets, verifies, changes and clears a 4–8 digit PIN without keeping it in plain text', async () => {
  const { lock, stored } = setup();
  assert.equal(lock.isEnabled(), false);
  assert.deepEqual(await lock.verifyPin('0000'), { ok: true });
  for (const invalid of ['123', '123456789', '12a4', '', 1234]) {
    assert.deepEqual(await lock.setPin({ newPin: invalid }), { ok: false, error: 'invalid-format' });
  }
  assert.deepEqual(await lock.setPin({ newPin: '2468' }), { ok: true });
  assert.equal(lock.isEnabled(), true);
  assert.doesNotMatch(JSON.stringify(stored()), /2468/);
  assert.ok(stored().salt && stored().hash && stored().N >= 1 << 15);
  assert.deepEqual(await lock.verifyPin('2468'), { ok: true });
  assert.deepEqual(await lock.verifyPin('1357'), { ok: false });
  assert.deepEqual(await lock.setPin({ newPin: '13572468' }), { ok: false, error: 'invalid-current' });
  assert.deepEqual(await lock.setPin({ currentPin: '2468', newPin: '13572468' }), { ok: true });
  assert.deepEqual(await lock.verifyPin('13572468'), { ok: true });
  assert.deepEqual(await lock.setPin({ newPin: null }), { ok: false, error: 'invalid-current' });
  assert.deepEqual(await lock.setPin({ currentPin: '13572468', newPin: null }), { ok: true });
  assert.equal(lock.isEnabled(), false);
});

it('locks for 30 seconds after five failures and doubles each further lock', async () => {
  const { lock, advance } = setup();
  await lock.setPin({ newPin: '1234' });
  for (let attempt = 1; attempt < 5; attempt += 1) assert.deepEqual(await lock.verifyPin('0000'), { ok: false });
  assert.deepEqual(await lock.verifyPin('0000'), { ok: false, lockedForMs: 30_000 });
  assert.deepEqual(await lock.verifyPin('1234'), { ok: false, lockedForMs: 30_000 }, 'the right PIN waits for the lock');
  assert.deepEqual(await lock.setPin({ currentPin: '1234', newPin: '5678' }), { ok: false, error: 'locked' });
  advance(30_000);
  for (let attempt = 1; attempt < 5; attempt += 1) await lock.verifyPin('0000');
  assert.deepEqual(await lock.verifyPin('0000'), { ok: false, lockedForMs: 60_000 });
  advance(60_000);
  assert.deepEqual(await lock.verifyPin('1234'), { ok: true });
  for (let attempt = 1; attempt < 5; attempt += 1) await lock.verifyPin('0000');
  assert.deepEqual(await lock.verifyPin('0000'), { ok: false, lockedForMs: 30_000 }, 'a success resets the doubling');
});

it('keeps the lock on when the stored PIN record is damaged and allows only a replacement PIN', async () => {
  for (const damaged of [{}, { hash: 'aGFzaA==', salt: 'c2FsdA==', N: 32768, r: 8, p: 1 }, { hash: 7 }, 'text', []]) {
    let stored = damaged;
    const lock = createParentalLock({ readStoredPin: () => stored, writeStoredPin: value => { stored = value; } });
    assert.equal(lock.isEnabled(), true, JSON.stringify(damaged));
    assert.equal(lock.state(), 'damaged');
    assert.deepEqual(await lock.verifyPin('1234'), { ok: false, damaged: true });
    assert.deepEqual(await lock.setPin({ newPin: null }), { ok: false, error: 'invalid-current', damaged: true });
    assert.equal(stored, damaged, 'the lock cannot be removed without a readable PIN');
    assert.deepEqual(await lock.setPin({ newPin: '4321' }), { ok: true });
    assert.equal(lock.state(), 'valid');
    assert.deepEqual(await lock.verifyPin('4321'), { ok: true });
    assert.deepEqual(await lock.setPin({ newPin: '5555' }), { ok: false, error: 'invalid-current' }, 'recovery ends once the PIN is readable');
  }
  const throwing = createParentalLock({ readStoredPin: () => { throw new Error('unreadable'); }, writeStoredPin: () => {} });
  assert.deepEqual(await throwing.verifyPin('1234'), { ok: false, damaged: true });
});

it('persists the failure count and lock deadline across restarts', async () => {
  let stored = null;
  let lockout = null;
  let clock = 5_000_000;
  const create = () => createParentalLock({
    readStoredPin: () => stored,
    writeStoredPin: value => { stored = value; },
    readLockout: () => lockout,
    writeLockout: value => { lockout = value; },
    now: () => clock
  });
  await create().setPin({ newPin: '1234' });
  let lock = create();
  for (let attempt = 1; attempt < 4; attempt += 1) await lock.verifyPin('0000');
  lock = create();
  assert.deepEqual(await lock.verifyPin('0000'), { ok: false }, 'four failures were kept');
  assert.deepEqual(await lock.verifyPin('0000'), { ok: false, lockedForMs: 30_000 });
  lock = create();
  clock += 10_000;
  assert.deepEqual(await lock.verifyPin('1234'), { ok: false, lockedForMs: 20_000 }, 'a restart keeps the lock');
  clock += 20_000;
  for (let attempt = 1; attempt < 5; attempt += 1) await create().verifyPin('0000');
  assert.deepEqual(await create().verifyPin('0000'), { ok: false, lockedForMs: 60_000 }, 'the doubling is kept too');
  clock += 60_000;
  assert.deepEqual(await create().verifyPin('1234'), { ok: true });
  assert.equal(lockout, null, 'a success clears the saved lockout');
  lockout = { failures: 0, lockCount: 1, lockedUntil: clock + 365 * 24 * 3600_000 };
  assert.deepEqual(await create().verifyPin('1234'), { ok: false, lockedForMs: 60 * 60 * 1000 }, 'a moved clock cannot exceed the longest lock');
});
