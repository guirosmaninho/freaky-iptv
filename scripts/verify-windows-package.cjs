const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { checkLibVlcRuntime } = require('./check-libvlc-runtime.cjs');
const { assertPinnedFfmpeg } = require('./ffmpeg-runtime.cjs');
const { assertFuses, assertLicenses, assertPrunedPlugins, filteredEnvironment, runSelfTest } = require('./package-checks.cjs');

const projectRoot = path.resolve(__dirname, '..');
const releaseDirectory = path.join(projectRoot, 'release');
const packageJson = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
const version = packageJson.version;
const portablePath = path.join(releaseDirectory, `Freaky-IPTV-${version}-Portable-x64.exe`);
const installerPath = path.join(releaseDirectory, `Freaky-IPTV-Setup-${version}-x64.exe`);
const updateMetadataPath = path.join(releaseDirectory, 'latest.yml');
const unpackedDirectory = path.join(releaseDirectory, 'win-unpacked');
const unpackedExecutable = path.join(unpackedDirectory, 'Freaky IPTV.exe');
const unpackedResources = path.join(unpackedDirectory, 'resources');
const unpackedFiles = path.join(unpackedResources, 'app.asar.unpacked');
const nativeRuntime = path.join(unpackedFiles, 'native-runtime-package');
const dpapiDirectory = path.join(nativeRuntime, 'dpapi');
const dpapiExecutable = path.join(dpapiDirectory, 'dpapi-helper.exe');
const proxyDirectory = path.join(nativeRuntime, 'libvlc-proxy');
const proxyExecutable = path.join(proxyDirectory, 'LibVlcProxyHelper.exe');
const ffmpegExecutable = path.join(unpackedFiles, 'node_modules', 'ffmpeg-static', 'ffmpeg.exe');

function requireFile(filePath, minimumBytes = 1) {
  const stats = fs.statSync(filePath);
  assert.ok(stats.isFile(), `Expected a file at ${filePath}`);
  assert.ok(stats.size >= minimumBytes, `File is unexpectedly small: ${filePath}`);
}

function requireDirectory(directoryPath) {
  assert.ok(fs.statSync(directoryPath).isDirectory(), `Expected a directory at ${directoryPath}`);
}

function findFile(directory, expectedName) {
  const pending = [directory];
  while (pending.length > 0) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(fullPath);
      if (entry.isFile() && entry.name.toLowerCase() === expectedName.toLowerCase()) return fullPath;
    }
  }
  return '';
}

function runWithoutInstalledDotnet(executable, args, input) {
  return spawnSync(executable, args, {
    input,
    encoding: 'utf8',
    env: filteredEnvironment({
      DOTNET_ROOT: path.join(os.tmpdir(), 'freaky-no-system-dotnet'),
      DOTNET_ROOT_X64: path.join(os.tmpdir(), 'freaky-no-system-dotnet'),
      DOTNET_MULTILEVEL_LOOKUP: '0'
    }),
    windowsHide: true,
    timeout: 15_000
  });
}

function readWindowsVersionInfo(executable) {
  const escapedPath = executable.replace(/'/g, "''");
  const command = `(Get-Item -LiteralPath '${escapedPath}').VersionInfo | Select-Object ProductName,FileDescription,InternalName,CompanyName,ProductVersion | ConvertTo-Json -Compress`;
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    env: filteredEnvironment(),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15_000
  });
  assert.equal(result.status, 0, result.stderr || 'Could not read Windows executable metadata.');
  return JSON.parse(result.stdout);
}

function verifyAuthenticode(files) {
  const command = [
    '$ErrorActionPreference = "Stop"',
    '$files = ConvertFrom-Json -InputObject $env:FREAKYIPTV_VERIFY_FILES',
    'foreach ($file in $files) { (Get-AuthenticodeSignature -LiteralPath $file).Status.ToString() }'
  ].join('; ');
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    env: filteredEnvironment({ FREAKYIPTV_VERIFY_FILES: JSON.stringify(files) }),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120_000
  });
  assert.equal(result.status, 0, 'Windows could not verify Authenticode signatures.');
  const statuses = result.stdout.trim().split(/\r?\n/);
  assert.equal(statuses.length, files.length, 'Windows returned incomplete signature results.');
  for (const [index, file] of files.entries()) {
    assert.equal(statuses[index], 'Valid', `Invalid Authenticode signature on ${path.basename(file)}.`);
  }
  console.log(`Verified Authenticode signatures on ${files.length} Windows executables.`);
}

// The packaged app ignores the E2E and data-directory overrides, and its
// fuses reject the inspector flags Playwright needs. --self-test starts it with a
// fresh temporary profile, waits for the renderer and exits with a JSON result.
async function verifyPackagedAppStarts() {
  const report = await runSelfTest(unpackedExecutable, { expectedVersion: version });
  console.log(`Self-test passed: ${JSON.stringify(report)}`);
}

async function main() {
  requireFile(portablePath, 50 * 1024 * 1024);
  requireFile(installerPath, 50 * 1024 * 1024);
  requireFile(updateMetadataPath, 100);
  const updateMetadata = fs.readFileSync(updateMetadataPath, 'utf8');
  assert.match(updateMetadata, new RegExp(String.raw`version:\s*${version.replace(/\./g, '\\.')}`));
  assert.match(updateMetadata, new RegExp(String.raw`(?:^|\n)\s*(?:path|url):\s*Freaky-IPTV-Setup-${version.replace(/\./g, '\\.')}-x64\.exe(?:\n|$)`));
  assert.match(updateMetadata, /sha512:/);
  requireFile(unpackedExecutable, 1 * 1024 * 1024);
  requireFile(path.join(unpackedResources, 'app.asar'), 1 * 1024 * 1024);
  requireFile(path.join(unpackedFiles, 'electron', 'dataWorker.cjs'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(nativeRuntime, 'runtime.json'), 'utf8')).runtime, 'win-x64');
  requireFile(dpapiExecutable, 10 * 1024 * 1024);
  requireFile(proxyExecutable, 100 * 1024);
  requireFile(ffmpegExecutable, 10 * 1024 * 1024);
  requireFile(findFile(proxyDirectory, 'coreclr.dll'), 1 * 1024 * 1024);
  requireFile(findFile(proxyDirectory, 'libvlc.dll'), 100 * 1024);
  requireDirectory(path.join(proxyDirectory, 'libvlc', 'win-x64', 'plugins'));
  assert.equal(fs.existsSync(path.join(proxyDirectory, 'libvlc', 'win-x86')), false);
  for (const unused of ['lua', 'hrtfs']) assert.equal(fs.existsSync(path.join(proxyDirectory, 'libvlc', 'win-x64', unused)), false);
  assertPrunedPlugins(path.join(proxyDirectory, 'libvlc', 'win-x64', 'plugins'));
  assert.equal(fs.existsSync(path.join(nativeRuntime, 'licenses')), false, 'Native licence staging must not ship inside app.asar.unpacked.');
  assertPinnedFfmpeg('win-x64', ffmpegExecutable);
  assertFuses(unpackedExecutable);
  assertLicenses(unpackedResources, 'win-x64');
  assert.equal(fs.existsSync(path.join(unpackedDirectory, 'electron.exe')), false);

  if (process.env.REQUIRE_CODE_SIGNING === 'true' || process.env.WIN_CSC_LINK || process.env.CSC_LINK) {
    verifyAuthenticode([unpackedExecutable, dpapiExecutable, proxyExecutable, ffmpegExecutable, installerPath, portablePath]);
  }

  const versionInfo = readWindowsVersionInfo(unpackedExecutable);
  assert.equal(versionInfo.ProductName, 'Freaky IPTV');
  assert.equal(versionInfo.FileDescription, 'Freaky IPTV');
  assert.equal(versionInfo.InternalName, 'Freaky IPTV');
  assert.equal(versionInfo.CompanyName, 'Freaky IPTV');
  assert.equal(path.basename(unpackedExecutable), 'Freaky IPTV.exe');
  assert.match(versionInfo.ProductVersion, new RegExp(`^${version.replace(/\./g, '\\.')}`));

  // Generate a genuine legacy blob independently of the read-only migration helper.
  const protectedResult = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Security',
    '$plain = [Text.Encoding]::UTF8.GetBytes("freaky-package-check")',
    '[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($plain, $null, "CurrentUser"))'
  ].join('; ')], { env: filteredEnvironment(), encoding: 'utf8', windowsHide: true, timeout: 15_000 });
  assert.equal(protectedResult.status, 0, 'Windows could not create the DPAPI fixture.');
  const unprotectedResult = runWithoutInstalledDotnet(dpapiExecutable, ['unprotect'], protectedResult.stdout.trim());
  assert.equal(unprotectedResult.status, 0, 'DPAPI helper failed to read a legacy credential.');
  assert.equal(unprotectedResult.stdout, 'freaky-package-check');

  const proxyResult = runWithoutInstalledDotnet(proxyExecutable, []);
  assert.equal(proxyResult.status, 2, proxyResult.stderr || 'LibVLC proxy helper returned an unexpected status.');
  assert.match(proxyResult.stderr, /Missing IPTV_PROXY_SOURCE_URL/);
  const pipeline = await checkLibVlcRuntime({ helper: proxyExecutable, ffmpeg: ffmpegExecutable });
  console.log(`LibVLC pipeline verified: ${pipeline.version}`);

  let startupVerified = true;
  try {
    await verifyPackagedAppStarts();
  } catch (error) {
    const details = `${error?.message || ''}\n${error?.log?.join?.('\n') || ''}`;
    const isCodexGpuSandboxFailure = process.env.CODEX_CI && details.includes("GPU process isn't usable");
    if (!isCodexGpuSandboxFailure) throw error;
    startupVerified = false;
    console.warn('Packaged app startup skipped: the Codex CI sandbox cannot launch Electron GPU child processes.');
  }

  const startupResult = startupVerified ? 'packaged app self-test' : 'self-test deferred outside the Codex sandbox';
  console.log(`Windows package verified: portable, installer, fuses, licences, DPAPI, pruned LibVLC pipeline, pinned FFmpeg and ${startupResult}.`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
