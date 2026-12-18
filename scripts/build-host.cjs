// Builds what `npm run dev` and `npm run test:e2e` need for this machine.
// The .NET helpers and the LibVLC runtime are rebuilt only when their inputs
// change; set FREAKYIPTV_FORCE_NATIVE_BUILD=1 to rebuild them anyway.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const projectRoot = path.resolve(__dirname, '..');
const runtime = process.platform === 'win32' && process.arch === 'x64'
  ? 'win-x64'
  : process.platform === 'darwin' && ['x64', 'arm64'].includes(process.arch) ? `darwin-${process.arch}` : '';
const script = runtime === 'win-x64' ? 'win' : runtime ? `mac:${process.arch}` : '';
const stampPath = path.join(projectRoot, 'native-runtime', `.build-${runtime}.json`);

// Inputs that change the native output. bin/ and obj/ are build output.
const sourceRoots = runtime === 'win-x64' ? ['libvlc-proxy-helper', 'dpapi-helper'] : ['libvlc-proxy-helper'];
const sourceScripts = [
  'scripts/build-host.cjs', 'scripts/collect-licenses.cjs', 'scripts/libvlc-plugins.cjs', 'scripts/prepare-macos-libvlc.cjs',
  'scripts/prune-libvlc-runtime.cjs', 'scripts/stage-native-runtime.cjs', 'scripts/clean-native-runtimes.cjs'
];

function listSources(directory) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (['bin', 'obj'].includes(entry.name) || entry.name === '.DS_Store') continue;
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...listSources(fullPath));
    else if (entry.isFile()) files.push(fullPath);
  }
  return files;
}

function nativeFingerprint() {
  const hash = crypto.createHash('sha256');
  const scripts = require(path.join(projectRoot, 'package.json')).scripts;
  hash.update(JSON.stringify(Object.entries(scripts).filter(([name]) => /^(?:build:native|build:libvlc-proxy|build:dpapi-helper|clean:native)/.test(name))));
  const files = [...sourceRoots.flatMap(root => listSources(path.join(projectRoot, root))), ...sourceScripts.map(file => path.join(projectRoot, file))];
  for (const file of files.sort()) {
    hash.update(path.relative(projectRoot, file).split(path.sep).join('/'));
    hash.update('\0');
    hash.update(fs.readFileSync(file));
    hash.update('\0');
  }
  return hash.digest('hex');
}

function nativeBuildIsCurrent(fingerprint) {
  try {
    const stamp = JSON.parse(fs.readFileSync(stampPath, 'utf8'));
    const staged = JSON.parse(fs.readFileSync(path.join(projectRoot, 'native-runtime-package', 'runtime.json'), 'utf8'));
    const helper = path.join(projectRoot, 'native-runtime', runtime, 'libvlc-proxy', runtime === 'win-x64' ? 'LibVlcProxyHelper.exe' : 'LibVlcProxyHelper');
    return stamp.runtime === runtime && stamp.fingerprint === fingerprint && staged.runtime === runtime && fs.existsSync(helper);
  } catch {
    return false;
  }
}

function npmRun(name) {
  const result = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', name], { stdio: 'inherit', shell: process.platform === 'win32' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}

function nodeScript(file, ...args) {
  const result = spawnSync(process.execPath, [path.join(projectRoot, 'scripts', file), ...args], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}

if (!runtime) throw new Error(`Unsupported development platform: ${process.platform}-${process.arch}`);

const fingerprint = nativeFingerprint();
if (process.env.FREAKYIPTV_FORCE_NATIVE_BUILD !== '1' && nativeBuildIsCurrent(fingerprint)) {
  console.log(`Native helpers for ${runtime} are current; skipping the .NET and LibVLC build (FREAKYIPTV_FORCE_NATIVE_BUILD=1 rebuilds).`);
  // FFmpeg verification is quick and also catches a binary left by another target.
  nodeScript('prepare-ffmpeg.cjs', runtime);
  npmRun('build:renderer');
} else {
  fs.rmSync(stampPath, { force: true });
  npmRun(`build:${script}`);
  fs.mkdirSync(path.dirname(stampPath), { recursive: true });
  fs.writeFileSync(stampPath, `${JSON.stringify({ runtime, fingerprint }, null, 2)}\n`, 'utf8');
}
