const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { describe, it } = require('node:test');
const {
  assertAllowedNetworkTarget,
  createNetworkGuard,
  isPrivateNetworkAddress
} = require('../electron/networkGuard.cjs');
const { openStreamingHttpRequest } = require('../electron/streamingHttpCore.cjs');

describe('network guard', () => {
  it('classifies private, loopback, link-local, mapped and documentation ranges', () => {
    for (const address of ['10.0.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.1', '192.168.1.1', '100.64.0.1',
      '0.0.0.0', '224.0.0.1', '::1', '::', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '2001:db8::1', 'not-an-ip']) {
      assert.equal(isPrivateNetworkAddress(address), true, address);
    }
    for (const address of ['203.0.113.10', '8.8.8.8', '2606:4700::1111', '::ffff:8.8.8.8']) {
      assert.equal(isPrivateNetworkAddress(address), false, address);
    }
    assert.throws(() => assertAllowedNetworkTarget('[::1]'), /blocked/);
    assert.throws(() => assertAllowedNetworkTarget('localhost'), /blocked/);
    assert.equal(assertAllowedNetworkTarget('127.0.0.1', true), '127.0.0.1');
    assert.equal(assertAllowedNetworkTarget('example.com'), 'example.com');
  });

  it('rejects hosts when any resolved address is private and caches the result', async () => {
    let lookups = 0;
    const guard = createNetworkGuard({
      lookup: async hostname => {
        lookups += 1;
        return hostname === 'rebind.test'
          ? [{ address: '203.0.113.5', family: 4 }, { address: '10.0.0.5', family: 4 }]
          : [{ address: '203.0.113.10', family: 4 }];
      }
    });
    await assert.rejects(guard.resolveNetworkTarget('rebind.test'), /blocked/);
    await assert.rejects(guard.resolveNetworkTarget('rebind.test'), /blocked/);
    assert.deepEqual(await guard.resolveNetworkTarget('public.test'), { hostname: 'public.test', address: '203.0.113.10', family: 4 });
    assert.deepEqual(await guard.resolveNetworkTarget('public.test'), { hostname: 'public.test', address: '203.0.113.10', family: 4 });
    assert.equal(lookups, 2);
  });

  it('shares one in-flight DNS lookup between concurrent requests', async () => {
    let lookups = 0;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const guard = createNetworkGuard({
      lookup: async () => {
        lookups += 1;
        await gate;
        return [{ address: '203.0.113.20', family: 4 }];
      }
    });
    const requests = Array.from({ length: 25 }, () => guard.resolveNetworkTarget('shared.test'));
    assert.equal(guard.inFlightSize(), 1);
    release();
    const results = await Promise.all(requests);
    assert.equal(lookups, 1);
    assert.ok(results.every(result => result.address === '203.0.113.20'));
    assert.equal(guard.inFlightSize(), 0);
  });

  it('bounds its cache', async () => {
    const guard = createNetworkGuard({ maxEntries: 3, lookup: async () => [{ address: '203.0.113.1', family: 4 }] });
    for (const host of ['a.test', 'b.test', 'c.test', 'd.test', 'e.test']) await guard.resolveNetworkTarget(host);
    assert.equal(guard.cacheSize(), 3);
  });

  it('re-checks every redirect and strips credentials across origins', async () => {
    const seen = [];
    const target = http.createServer((request, response) => {
      seen.push({ url: request.url, authorization: request.headers.authorization || null });
      response.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok');
    });
    const origin = http.createServer((request, response) => {
      seen.push({ url: request.url, authorization: request.headers.authorization || null });
      const location = request.url === '/private'
        ? 'http://10.20.30.40/'
        : `http://127.0.0.1:${target.address().port}/final`;
      response.writeHead(302, { Location: location }).end();
    });
    target.listen(0, '127.0.0.1');
    origin.listen(0, '127.0.0.1');
    await Promise.all([once(target, 'listening'), once(origin, 'listening')]);
    const resolved = [];
    // Model a guard that allows only the loopback fixture servers (different ports are different origins).
    const resolveTarget = async (hostname, allowPrivateNetwork) => {
      resolved.push(hostname);
      if (hostname === '10.20.30.40') throw new Error('Private and local network destinations are blocked.');
      assert.equal(allowPrivateNetwork, false);
      return { address: hostname, family: 4 };
    };
    try {
      const response = await openStreamingHttpRequest(`http://user:pa%3Ass@127.0.0.1:${origin.address().port}/start`, { resolveTarget });
      response.resume();
      await once(response, 'end');
      assert.deepEqual(seen, [
        { url: '/start', authorization: `Basic ${Buffer.from('user:pa:ss').toString('base64')}` },
        { url: '/final', authorization: null }
      ]);
      await assert.rejects(openStreamingHttpRequest(`http://127.0.0.1:${origin.address().port}/private`, { resolveTarget }), /blocked/);
      assert.deepEqual(resolved, ['127.0.0.1', '127.0.0.1', '127.0.0.1', '10.20.30.40']);
    } finally {
      target.close();
      origin.close();
    }
  });
});
