// Stand-in for LibVlcProxyHelper. FAKE_HELPER_LEGACY=1 behaves like helpers
// built before --stdout existed: it refuses --stdout and serves HTTP instead.
const http = require('node:http');

const packet = Buffer.alloc(188, 0xff);
packet[0] = 0x47;
const legacy = process.env.FAKE_HELPER_LEGACY === '1';
process.stdin.resume();
process.stdin.on('end', () => process.exit(0));

if (process.argv.includes('--stdout')) {
  if (legacy) process.exit(2);
  const timer = setInterval(() => process.stdout.write(Buffer.concat(Array(10).fill(packet))), 10);
  process.stdin.on('end', () => clearInterval(timer));
} else {
  const port = Number(process.env.IPTV_PROXY_PORT);
  const key = process.env.IPTV_PROXY_OUTPUT_KEY;
  http.createServer((request, response) => {
    if (request.url !== `/${key}/stream`) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': 'video/MP2T' });
    response.end(Buffer.concat(Array(10).fill(packet)));
  }).listen(port, '127.0.0.1');
}
