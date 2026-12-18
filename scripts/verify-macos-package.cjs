const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { checkLibVlcRuntime } = require('./check-libvlc-runtime.cjs');
const { extractArchive, verifyBundle } = require('./extract-macos-portable.cjs');
const { assertPinnedFfmpeg, sha256File } = require('./ffmpeg-runtime.cjs');
const { assertFuses, assertLicenses, assertPrunedPlugins, filteredEnvironment, runSelfTest } = require('./package-checks.cjs');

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

const MH_MAGIC_64 = 0xfeedfacf;
const LC_SEGMENT_64 = 0x19;

/** Zero __LINKEDIT's vmsize: codesign rounds it to fit the signature it writes. */
function normaliseLinkeditVmsize(buffer) {
  assert.equal(buffer.readUInt32LE(0), MH_MAGIC_64, 'Expected a thin 64-bit Mach-O FFmpeg.');
  const commandCount = buffer.readUInt32LE(16);
  let offset = 32;
  for (let index = 0; index < commandCount; index += 1) {
    const command = buffer.readUInt32LE(offset);
    const size = buffer.readUInt32LE(offset + 4);
    if (command === LC_SEGMENT_64 && buffer.toString('latin1', offset + 8, offset + 24).replace(/\0+$/, '') === '__LINKEDIT') {
      buffer.writeBigUInt64LE(0n, offset + 32);
      return buffer;
    }
    offset += size;
  }
  throw new Error('FFmpeg has no __LINKEDIT segment.');
}

function unsignedDigest(filePath, scratch, name) {
  const copy = path.join(scratch, name);
  fs.copyFileSync(filePath, copy);
  const result = spawnSync('codesign', ['--remove-signature', copy], { encoding: 'utf8' });
  // An unsigned input is already in its comparable form.
  if (result.status !== 0 && !/not signed/i.test(result.stderr || '')) {
    throw new Error(result.stderr || `Could not remove the signature from ${filePath}`);
  }
  fs.writeFileSync(copy, normaliseLinkeditVmsize(fs.readFileSync(copy)));
  return sha256File(copy);
}

/**
 * electron-builder signs every executable in the bundle, which rewrites the
 * packaged FFmpeg's bytes. Prove it is the pinned binary: the source must match
 * the pin exactly, and both must be identical once their signatures are removed
 * (apart from __LINKEDIT's vmsize, which only describes the signature space).
 */
function assertPackagedFfmpegIsPinned(runtime, packaged) {
  const source = path.join(projectRoot, 'node_modules', 'ffmpeg-static', 'ffmpeg');
  assertPinnedFfmpeg(runtime, source);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-ffmpeg-verify-'));
  try {
    assert.equal(
      unsignedDigest(packaged, scratch, 'packaged'),
      unsignedDigest(source, scratch, 'source'),
      `Packaged FFmpeg differs from the pinned ${runtime} binary beyond its code signature.`
    );
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function assertArchitecture(filePath) {
  const result = spawnSync('file', ['-bL', filePath], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || `Could not inspect ${filePath}`);
  assert.match(result.stdout, expectedFileArchitecture, `${filePath} does not match ${arch}`);
}

function verifySignature(appBundle) {
  verifyBundle(appBundle, packageJson.version, arch);
  if (process.env.REQUIRE_CODE_SIGNING === 'true' || process.env.CSC_LINK) {
    const gatekeeper = spawnSync('spctl', ['--assess', '--type', 'execute', '--verbose=4', appBundle], { encoding: 'utf8', env: filteredEnvironment() });
    assert.equal(gatekeeper.status, 0, gatekeeper.stderr || 'Gatekeeper rejected the signed app.');
    const ticket = spawnSync('xcrun', ['stapler', 'validate', appBundle], { encoding: 'utf8' });
    assert.equal(ticket.status, 0, ticket.stderr || 'Missing or invalid notarization ticket.');
  }
}

async function detachDmg(mountRoot) {
  let lastResult;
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
  } finally {
    await detachDmg(mountRoot);
    if (fs.existsSync(mountRoot)) fs.rmdirSync(mountRoot);
  }
}

async function verifyZip() {
  const extracted = fs.mkdtempSync(path.join(os.tmpdir(), 'Freaky IPTV portable '));
  try {
    const zipApp = extractArchive(zipPath, extracted);
    verifySignature(zipApp);
    verifyRuntime(zipApp);
    if (process.arch === arch) await verifyStartup(zipApp);
  } finally {
    fs.rmSync(extracted, { recursive: true, force: true });
  }
}

// The packaged app ignores the E2E and data-directory overrides, and its
// fuses reject the inspector flags Playwright needs. --self-test starts it with a
// fresh temporary profile, waits for the renderer and exits with a JSON result.
async function verifyStartup(appBundle) {
  const report = await runSelfTest(path.join(appBundle, 'Contents', 'MacOS', 'Freaky IPTV'), { expectedVersion: packageJson.version });
  console.log(`Self-test passed for ${path.basename(path.dirname(appBundle))}: ${JSON.stringify(report)}`);
}

function verifyRuntime(appBundle) {
  const resources = path.join(appBundle, 'Contents', 'Resources');
  const unpacked = path.join(resources, 'app.asar.unpacked');
  const nativeRuntime = path.join(unpacked, 'native-runtime-package');
  const helper = path.join(nativeRuntime, 'libvlc-proxy', 'LibVlcProxyHelper');
  const ffmpeg = path.join(unpacked, 'node_modules', 'ffmpeg-static', 'ffmpeg');

  requireFile(path.join(resources, 'app.asar'), 1 * 1024 * 1024);
  requireFile(path.join(unpacked, 'electron', 'dataWorker.cjs'));
  requireFile(path.join(nativeRuntime, 'runtime.json'));
  // The self-contained .NET publish is architecture-dependent; the x64
  // helper is just under 100 KiB while arm64 is slightly larger. The
  // architecture and `file` checks below are the meaningful guarantees.
  requireFile(helper, 64 * 1024);
  requireFile(ffmpeg, 10 * 1024 * 1024);
  assert.equal(JSON.parse(fs.readFileSync(path.join(nativeRuntime, 'runtime.json'), 'utf8')).runtime, `darwin-${arch}`);
  fs.accessSync(helper, fs.constants.X_OK);
  fs.accessSync(ffmpeg, fs.constants.X_OK);
  assertArchitecture(helper);
  for (const name of ['libvlc.dylib', 'libvlccore.dylib']) {
    const library = path.join(nativeRuntime, 'libvlc-proxy', 'vlc', 'lib', name);
    requireFile(library);
    assertArchitecture(library);
  }
  assertArchitecture(ffmpeg);
  assertPackagedFfmpegIsPinned(`darwin-${arch}`, ffmpeg);
  assertPrunedPlugins(path.join(nativeRuntime, 'libvlc-proxy', 'vlc', 'lib', 'vlc', 'plugins'));
  assert.equal(fs.existsSync(path.join(nativeRuntime, 'licenses')), false, 'Native licence staging must not ship inside app.asar.unpacked.');
  assertFuses(path.join(appBundle, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Electron Framework'));
  assertLicenses(resources, `darwin-${arch}`);
}

// Runs the helper's real pipeline (loopback HTTP in, AAC transcode, MPEG-TS out)
// with the pruned plugin set and the packaged FFmpeg creating the fixtures.
async function verifyLibVlcPipeline(appBundle) {
  const unpacked = path.join(appBundle, 'Contents', 'Resources', 'app.asar.unpacked');
  const result = await checkLibVlcRuntime({
    helper: path.join(unpacked, 'native-runtime-package', 'libvlc-proxy', 'LibVlcProxyHelper'),
    ffmpeg: path.join(unpacked, 'node_modules', 'ffmpeg-static', 'ffmpeg')
  });
  console.log(`LibVLC pipeline verified: ${result.version}`);
}

async function main() {
  requireFile(dmgPath, 10 * 1024 * 1024);
  requireFile(zipPath, 10 * 1024 * 1024);
  // Only inspect this build's output. release/ may also contain older versions.
  const appBundle = path.join(releaseDirectory, arch === 'arm64' ? 'mac-arm64' : 'mac', 'Freaky IPTV.app');
  verifySignature(appBundle);
  verifyRuntime(appBundle);
  if (process.arch === arch) {
    await verifyLibVlcPipeline(appBundle);
    await verifyStartup(appBundle);
  }
  await verifyDmg();
  await verifyZip();
  const startup = process.arch === arch ? 'LibVLC pipeline, unpacked and portable ZIP self-tests verified' : `LibVLC pipeline and self-tests deferred to a macOS ${arch} host`;
  console.log(`macOS ${arch} package verified: signed app in DMG and ZIP, fuses, licences, pinned FFmpeg and pruned LibVLC runtime. ${startup}.`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
