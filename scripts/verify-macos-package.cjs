const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { _electron: electron } = require('playwright');

const arch = process.argv[2];
if (!['x64', 'arm64'].includes(arch)) throw new Error('Usage: node scripts/verify-macos-package.cjs <x64|arm64>');
if (process.platform !== 'darwin') throw new Error('macOS package verification must run on macOS.');

const projectRoot = path.resolve(__dirname, '..');
const releaseDirectory = path.join(projectRoot, 'release');
const packageJson = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
const dmgPath = path.join(releaseDirectory, `Freaky-IPTV-${packageJson.version}-mac-${arch}.dmg`);
const zipPath = path.join(releaseDirectory, `Freaky-IPTV-${packageJson.version}-mac-${arch}.zip`);
const expectedFileArchitecture = arch === 'x64' ? /x86_64/ : /arm64/;

function requireFile(filePath, minimumBytes = 1) {
  const stats = fs.statSync(filePath);
  assert.ok(stats.isFile(), `Expected a file at ${filePath}`);
  assert.ok(stats.size >= minimumBytes, `File is unexpectedly small: ${filePath}`);
}

function findPackagedApps(directory) {
  const result = [];
  const pending = [directory];
  while (pending.length) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory() && entry.name.endsWith('.app')) result.push(fullPath);
      if (entry.isDirectory()) pending.push(fullPath);
    }
  }
  return result;
}

function assertArchitecture(filePath) {
  const result = spawnSync('file', ['-bL', filePath], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || `Could not inspect ${filePath}`);
  assert.match(result.stdout, expectedFileArchitecture, `${filePath} does not match ${arch}`);
}

function verifySignature(appBundle) {
  const result = spawnSync('codesign', ['--verify', '--deep', '--strict', appBundle], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.error?.message || `Invalid code signature: ${appBundle}`);
}

async function detachDmg(mountRoot) {
  let lastResult = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    lastResult = spawnSync('hdiutil', ['detach', mountRoot], { encoding: 'utf8', timeout: 30_000 });
    if (lastResult.status === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
  }
  // macOS background indexers can briefly hold a freshly verified DMG volume busy.
  lastResult = spawnSync('hdiutil', ['detach', '-force', mountRoot], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(lastResult.status, 0, lastResult.stderr || lastResult.error?.message || 'Could not detach the DMG.');
}

async function verifyDmg() {
  const mountRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-dmg-'));
  const attach = spawnSync('hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mountRoot, dmgPath], {
    encoding: 'utf8',
    timeout: 60_000,
    killSignal: 'SIGTERM'
  });
  if (attach.status !== 0) {
    fs.rmdirSync(mountRoot);
    assert.fail(attach.stderr || attach.error?.message || 'Could not mount the DMG to verify the app signature.');
  }
  try {
    const dmgApp = path.join(mountRoot, 'Freaky IPTV.app');
    verifySignature(dmgApp);
    assertArchitecture(path.join(dmgApp, 'Contents', 'MacOS', 'Freaky IPTV'));
  } finally {
    await detachDmg(mountRoot);
    if (fs.existsSync(mountRoot)) fs.rmdirSync(mountRoot);
  }
}

function verifyZip() {
  const extracted = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-zip-'));
  try {
    const unzip = spawnSync('ditto', ['-x', '-k', zipPath, extracted], { encoding: 'utf8' });
    assert.equal(unzip.status, 0, unzip.stderr || unzip.error?.message || 'Could not extract the macOS ZIP.');
    const zipApp = path.join(extracted, 'Freaky IPTV.app');
    verifySignature(zipApp);
    assertArchitecture(path.join(zipApp, 'Contents', 'MacOS', 'Freaky IPTV'));
  } finally {
    fs.rmSync(extracted, { recursive: true, force: true });
  }
}

async function verifyStartup(appBundle) {
  const temporaryData = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-macos-package-smoke-'));
  let application;
  try {
    application = await electron.launch({
      executablePath: path.join(appBundle, 'Contents', 'MacOS', 'Freaky IPTV'),
      args: ['--disable-gpu'],
      env: {
        ...process.env,
        FREAKYIPTV_E2E: '1',
        FREAKYIPTV_DATA_DIR: path.join(temporaryData, 'data'),
        FREAKYIPTV_RECORDINGS_DIR: path.join(temporaryData, 'recordings'),
        ELECTRON_DISABLE_SECURITY_WARNINGS: 'true'
      },
      timeout: 20_000
    });
    const page = await application.firstWindow({ timeout: 20_000 });
    await page.waitForSelector('.app-shell', { state: 'visible', timeout: 20_000 });
    assert.equal(await page.title(), 'Freaky IPTV');
  } finally {
    if (application) {
      // macOS intentionally keeps the Electron process alive after the last
      // window closes. Quit the main process explicitly so the verifier does
      // not hang after a successful startup check.
      try {
        await application.evaluate(({ app }) => app.exit(0));
      } catch {
        // The process may already have exited after a failed startup.
      }
      await application.close();
    }
    fs.rmSync(temporaryData, { recursive: true, force: true });
  }
}

async function main() {
  requireFile(dmgPath, 10 * 1024 * 1024);
  requireFile(zipPath, 10 * 1024 * 1024);
  await verifyDmg();
  verifyZip();
  const appBundle = findPackagedApps(releaseDirectory).find((candidate) => {
    const result = spawnSync('file', [path.join(candidate, 'Contents', 'MacOS', 'Freaky IPTV')], { encoding: 'utf8' });
    return result.status === 0 && expectedFileArchitecture.test(result.stdout);
  });
  assert.ok(appBundle, 'Could not find the unpacked macOS app bundle.');
  verifySignature(appBundle);

  const executable = path.join(appBundle, 'Contents', 'MacOS', 'Freaky IPTV');
  const resources = path.join(appBundle, 'Contents', 'Resources');
  const unpacked = path.join(resources, 'app.asar.unpacked');
  const nativeRuntime = path.join(unpacked, 'native-runtime-package');
  const helper = path.join(nativeRuntime, 'libvlc-proxy', 'LibVlcProxyHelper');
  const ffmpeg = path.join(unpacked, 'node_modules', 'ffmpeg-static', 'ffmpeg');

  // Electron's macOS launcher is a small Mach-O stub; the bulk of the binary
  // lives in Electron Framework.framework beside it.
  requireFile(executable, 10 * 1024);
  requireFile(path.join(resources, 'app.asar'), 1 * 1024 * 1024);
  requireFile(path.join(unpacked, 'electron', 'dataWorker.cjs'));
  requireFile(path.join(nativeRuntime, 'runtime.json'));
  // The self-contained .NET publish is architecture-dependent; the x64
  // helper is just under 100 KiB while arm64 is slightly larger. The
  // architecture and `file` checks below are the meaningful guarantees.
  requireFile(helper, 64 * 1024);
  requireFile(ffmpeg, 10 * 1024 * 1024);
  assert.equal(JSON.parse(fs.readFileSync(path.join(nativeRuntime, 'runtime.json'), 'utf8')).runtime, `darwin-${arch}`);
  assertArchitecture(executable);
  assertArchitecture(helper);
  for (const name of ['libvlc.dylib', 'libvlccore.dylib']) {
    const library = path.join(nativeRuntime, 'libvlc-proxy', 'vlc', 'lib', name);
    requireFile(library);
    assertArchitecture(library);
  }
  assertArchitecture(ffmpeg);
  if (process.arch === arch) {
    const probe = spawnSync(helper, ['--verify-runtime'], { encoding: 'utf8', timeout: 20_000 });
    assert.equal(probe.status, 0, probe.stderr || probe.error?.message || 'LibVLC runtime failed to load.');
    await verifyStartup(appBundle);
  }
  const startup = process.arch === arch ? 'startup verified' : `startup deferred to a macOS ${arch} host`;
  console.log(`macOS ${arch} package verified: signed app in DMG and ZIP, native runtime and FFmpeg. ${startup}.`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
