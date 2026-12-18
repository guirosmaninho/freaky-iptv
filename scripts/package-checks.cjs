// Checks shared by scripts/verify-macos-package.cjs and scripts/verify-windows-package.cjs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { allowedPluginNames, pluginNameFromFile } = require('./libvlc-plugins.cjs');

// Never hand signing, publishing or CI credentials to the app under test.
const SECRET_KEY = /^(?:CSC_|WIN_CSC_|APPLE_|GH_|GITHUB_|NPM_|NODE_AUTH_|ACTIONS_|SIGNPATH_)|TOKEN|SECRET|PASSWORD|PASSPHRASE|PRIVATE_KEY|CREDENTIAL/i;
// Variables that would change how the packaged app starts. The fuses ignore most
// of them; removing them keeps the smoke test independent of the build shell.
const STARTUP_KEY = /^(?:ELECTRON_RUN_AS_NODE|ELECTRON_ENABLE_LOGGING|NODE_OPTIONS|NODE_EXTRA_CA_CERTS|FREAKYIPTV_.*)$/i;

function filteredEnvironment(extra = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !SECRET_KEY.test(key) && !STARTUP_KEY.test(key)));
  return { ...env, ...extra };
}

/**
 * Starts the packaged app with --self-test. The app creates its own temporary
 * profile, waits for the renderer and prints {"selfTest":"ok","version":"x.y.z"}.
 */
function runSelfTest(executable, { expectedVersion, timeoutMs = 90_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['--self-test'], { env: filteredEnvironment(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child.exitCode === null && child.signalCode === null) child.kill();
      if (error) {
        error.message = `${error.message}\nstdout: ${stdout.slice(-2000).trim()}\nstderr: ${stderr.slice(-2000).trim()}`;
        reject(error);
      } else {
        resolve(result);
      }
    };
    const timer = setTimeout(() => finish(new Error(`Self-test did not finish within ${timeoutMs / 1000} s.`)), timeoutMs);
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr = `${stderr}${chunk}`.slice(-8000); });
    child.once('error', error => finish(error));
    child.once('close', code => {
      const report = stdout.split(/\r?\n/).map(line => {
        try {
          return JSON.parse(line.trim());
        } catch {
          return null;
        }
      }).find(value => value && typeof value === 'object' && 'selfTest' in value);
      if (!report) return finish(new Error(`Self-test printed no result (exit ${code}).`));
      if (report.selfTest !== 'ok') return finish(new Error(`Self-test failed: ${JSON.stringify(report)}`));
      if (expectedVersion && report.version !== expectedVersion) {
        return finish(new Error(`Self-test reported version ${report.version}, expected ${expectedVersion}.`));
      }
      if (code !== 0) return finish(new Error(`Self-test reported success but exited with ${code}.`));
      finish(null, report);
    });
  });
}

// Electron fuse wire (see @electron/fuses). Values are ASCII '0' or '1'.
const FUSE_SENTINEL = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX');
const EXPECTED_FUSES = Object.freeze({
  runAsNode: [0, false],
  enableCookieEncryption: [1, true],
  enableNodeOptionsEnvironmentVariable: [2, false],
  enableNodeCliInspectArguments: [3, false],
  enableEmbeddedAsarIntegrityValidation: [4, true],
  onlyLoadAppFromAsar: [5, true],
  grantFileProtocolExtraPrivileges: [7, false]
});

function assertFuses(binaryWithFuses) {
  const binary = fs.readFileSync(binaryWithFuses);
  const sentinel = binary.indexOf(FUSE_SENTINEL);
  assert.ok(sentinel >= 0, `No Electron fuse wire in ${binaryWithFuses}.`);
  const wire = sentinel + FUSE_SENTINEL.length;
  assert.equal(binary[wire], 1, 'Unexpected Electron fuse wire version.');
  const length = binary[wire + 1];
  for (const [name, [index, enabled]] of Object.entries(EXPECTED_FUSES)) {
    assert.ok(index < length, `Fuse ${name} is not present in this Electron version.`);
    const state = binary[wire + 2 + index];
    assert.equal(state, enabled ? 0x31 : 0x30, `Fuse ${name} must be ${enabled ? 'enabled' : 'disabled'}.`);
  }
}

function assertLicenses(resourcesDirectory, runtime) {
  const root = path.join(resourcesDirectory, 'licenses');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  assert.equal(manifest.runtime, runtime, 'Licence bundle was collected for another runtime.');
  for (const required of [
    'LICENSE.txt', 'THIRD_PARTY_NOTICES.md', 'README.txt', 'electron/LICENSE', 'electron/LICENSES.chromium.html',
    'ffmpeg/LICENSE.txt', 'ffmpeg/BUILD-INFORMATION.txt', 'ffmpeg/GPL-3.0.txt', 'vlc/GPL-2.0.txt', 'vlc/LGPL-2.1.txt',
    'vlc/PLUGINS.txt', 'libvlcsharp/LGPL-2.1.txt', 'dotnet/dotnet-runtime/LICENSE.TXT', 'dotnet/dotnet-runtime/THIRD-PARTY-NOTICES.TXT'
  ]) {
    assert.ok(fs.statSync(path.join(root, required), { throwIfNoEntry: false })?.size > 0, `Missing licence file: licenses/${required}`);
  }
  for (const component of manifest.components) {
    for (const file of component.files) {
      assert.ok(fs.existsSync(path.join(root, file)), `Licence manifest names a missing file: licenses/${file}`);
    }
  }
}

function assertPrunedPlugins(pluginsDirectory) {
  const allowed = allowedPluginNames();
  const pending = [pluginsDirectory];
  let count = 0;
  while (pending.length > 0) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(fullPath);
        continue;
      }
      const name = pluginNameFromFile(entry.name);
      assert.ok(name && allowed.has(name), `Unexpected LibVLC plugin or file: ${path.relative(pluginsDirectory, fullPath)}`);
      count += 1;
    }
  }
  assert.ok(count > 0, `No LibVLC plugins in ${pluginsDirectory}.`);
  return count;
}

module.exports = { assertFuses, assertLicenses, assertPrunedPlugins, filteredEnvironment, runSelfTest };
