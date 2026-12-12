const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function extractArchive(zipPath, destination) {
  // ditto preserves framework symlinks, executable permissions and quarantine.
  execFileSync('/usr/bin/ditto', ['-x', '-k', path.resolve(zipPath), destination], { timeout: 120_000 });
  return path.join(destination, 'Freaky IPTV.app');
}

function verifyBundle(appBundle, version, arch, inspect = execFileSync) {
  const contents = path.join(appBundle, 'Contents');
  const executable = path.join(contents, 'MacOS', 'Freaky IPTV');
  const info = path.join(contents, 'Info.plist');
  assert.ok(fs.lstatSync(appBundle, { throwIfNoEntry: false })?.isDirectory(), 'Expected a local app bundle.');
  const stat = fs.lstatSync(executable, { throwIfNoEntry: false });
  assert.ok(stat?.isFile() && stat.size >= 10 * 1024, 'Incomplete app. Extract a fresh ZIP in a local folder.');
  fs.accessSync(executable, fs.constants.X_OK);
  const options = { encoding: 'utf8', timeout: 60_000 };
  const field = key => inspect('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', info], options).trim();
  assert.equal(field('CFBundleIdentifier'), 'com.guiro.freakyiptv', 'Unexpected application identifier.');
  assert.equal(field('CFBundleShortVersionString'), version, 'Unexpected application version.');
  assert.match(inspect('/usr/bin/file', ['-bL', executable], options), arch === 'x64' ? /x86_64/ : /arm64/,
    'Unexpected application architecture.');
  inspect('/usr/bin/codesign', ['--verify', '--deep', '--strict', appBundle], options);
}

function extractPortable(zipPath) {
  assert.equal(process.platform, 'darwin', 'Portable extraction requires macOS.');
  const match = /^Freaky-IPTV-(\d+\.\d+\.\d+(?:-[\w.-]+)?)-mac-(arm64|x64)\.zip$/.exec(path.basename(zipPath || ''));
  assert.ok(match, 'Expected a Freaky-IPTV-<version>-mac-<arm64|x64>.zip file.');
  const [, version, arch] = match;
  assert.equal(arch, process.arch, 'Choose the ZIP matching your Mac and Node architecture.');
  const destination = fs.mkdtempSync(path.join(os.homedir(), 'Downloads', `Freaky IPTV ${version} `));
  try {
    const appBundle = extractArchive(zipPath, destination);
    verifyBundle(appBundle, version, arch);
    return appBundle;
  } catch (error) {
    fs.rmSync(destination, { recursive: true, force: true });
    throw error;
  }
}

if (require.main === module) {
  try {
    console.log(extractPortable(process.argv[2]));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { extractArchive, verifyBundle };
