const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { it } = require('node:test');

const root = path.resolve(__dirname, '..');

it('ships a CSP without the dev-server socket and adds it only when serving', async () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const csp = /Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1] || '';
  assert.match(csp, /connect-src 'self' blob: http: https:;/);
  assert.doesNotMatch(csp, /ws:/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /worker-src 'self' blob:/);

  const { devServerCsp } = await import(pathToFileURL(path.join(root, 'vite.config.ts')).href);
  const plugin = devServerCsp();
  assert.equal(plugin.apply, 'serve', 'production builds never run the plugin');
  const served = plugin.transformIndexHtml(html);
  assert.match(served, /connect-src 'self' blob: http: https: ws:\/\/localhost:5173;/);
});
