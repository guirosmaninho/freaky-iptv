const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { once } = require('node:events');
const { it } = require('node:test');
const { createCompatibleConnection, normalizeResponseHeaders } = require('../electron/httpCompatibility.cjs');

it('collapses identical Content-Length values and rejects ambiguous framing', () => {
  const headers = value => Buffer.from(`HTTP/1.1 200 OK\r\n${value}`, 'latin1');
  assert.equal(normalizeResponseHeaders(headers('Content-Length: 4\r\nContent-Length: 4')).toString(),
    'HTTP/1.1 200 OK\r\nContent-Length: 4');
  assert.equal(normalizeResponseHeaders(headers('Content-Length: 4, 4')).toString(), 'HTTP/1.1 200 OK\r\nContent-Length: 4');
  const single = headers('Content-Length: 4');
  assert.equal(normalizeResponseHeaders(single), single);
  assert.throws(() => normalizeResponseHeaders(headers('Content-Length: 4\r\nContent-Length: 5')), /Conflicting/);
  assert.throws(() => normalizeResponseHeaders(headers('Content-Length: four')), /Invalid/);
  assert.throws(() => normalizeResponseHeaders(headers('Content-Length: 4\r\nTransfer-Encoding: chunked')), /Ambiguous/);
});

it('normalizes each response on a reused keep-alive connection', async () => {
  // Every response repeats Content-Length, which Node's strict parser rejects.
  const server = net.createServer(socket => {
    let buffered = '';
    socket.on('data', chunk => {
      buffered += chunk.toString('latin1');
      let end;
      while ((end = buffered.indexOf('\r\n\r\n')) >= 0) {
        buffered = buffered.slice(end + 4);
        socket.write('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nContent-Length: 2\r\nConnection: keep-alive\r\n\r\nok');
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  const parsedUrl = new URL(`http://127.0.0.1:${port}/`);
  let connections = 0;
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  agent.createConnection = (options, callback) => {
    connections += 1;
    createCompatibleConnection(parsedUrl, { address: '127.0.0.1', family: 4 }, 2000)(options, callback);
  };
  const get = () => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/', agent }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve(body));
    }).once('error', reject);
  });
  try {
    assert.equal(await get(), 'ok');
    assert.equal(await get(), 'ok');
    assert.equal(await get(), 'ok');
    assert.equal(connections, 1, 'the socket was reused');
  } finally {
    agent.destroy();
    server.close();
  }
});
