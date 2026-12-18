// Collects the licence texts of everything a package ships.
//
//   node scripts/collect-licenses.cjs --native <runtime>
//     After dotnet publish: copies the .NET runtime (and on Windows the DPAPI
//     package) licence files from the NuGet cache into native-runtime/<runtime>/licenses,
//     so a cached native build still carries them.
//   node scripts/collect-licenses.cjs <runtime>
//     After staging: writes licenses/ (shipped as resources/licenses by
//     electron-builder extraResources). Fails when any expected text is missing.
//   node scripts/collect-licenses.cjs --check-notices
//     Verifies THIRD_PARTY_NOTICES.md names every shipped npm package at its locked version.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const projectRoot = path.resolve(__dirname, '..');
const RUNTIMES = ['win-x64', 'darwin-x64', 'darwin-arm64'];
const OUTPUT = path.join(projectRoot, 'licenses');
const STATIC_LICENSES = path.join(projectRoot, 'build-resources', 'licenses');
const LICENSE_FILE = /^(?:licen[cs]e|copying|notice|third[-_]?party[-_]?(?:notices?|licen[cs]es?))(?:[.-].*)?$/i;

// Bundled into dist/ by Vite (devDependencies at build time, shipped in app.asar).
const RENDERER_PACKAGES = ['react', 'react-dom', 'scheduler', 'hls.js', 'mpegts.js', 'es6-promise', 'events', 'saxes', 'xmlchars'];
// Build tools whose runtime helpers are injected into the renderer bundle.
const BUNDLER_PACKAGES = ['vite', 'rolldown'];

// Electron 45 downloads its binary on first use rather than on `npm ci`, so the
// licence files in node_modules/electron/dist may not exist yet.
function ensureElectronDist(version) {
  const electronRoot = path.join(projectRoot, 'node_modules', 'electron');
  const versionFile = path.join(electronRoot, 'dist', 'version');
  const installed = fs.existsSync(versionFile) && fs.readFileSync(versionFile, 'utf8').trim().replace(/^v/, '') === version;
  if (installed && fs.existsSync(path.join(electronRoot, 'dist', 'LICENSE'))) return;
  const result = spawnSync(process.execPath, [path.join(electronRoot, 'install.js')], { cwd: electronRoot, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`Could not install the Electron ${version} binary to read its licences.`);
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function lockPackages() {
  return readJson(path.join(projectRoot, 'package-lock.json')).packages;
}

function packageName(lockPath) {
  return lockPath.slice(lockPath.lastIndexOf('node_modules/') + 'node_modules/'.length);
}

/** Every npm package that ships: production dependencies plus renderer and bundler code. */
function shippedNpmPackages() {
  const packages = lockPackages();
  const shipped = new Map();
  for (const [lockPath, entry] of Object.entries(packages)) {
    if (!lockPath || entry.dev || entry.devOptional || entry.link) continue;
    shipped.set(lockPath, { name: packageName(lockPath), version: entry.version, license: entry.license, lockPath, kind: 'main process' });
  }
  for (const [kind, names] of [['renderer', RENDERER_PACKAGES], ['renderer build helper', BUNDLER_PACKAGES]]) {
    for (const name of names) {
      const lockPath = `node_modules/${name}`;
      const entry = packages[lockPath];
      if (!entry) throw new Error(`${name} is not in package-lock.json.`);
      shipped.set(lockPath, { name, version: entry.version, license: entry.license, lockPath, kind });
    }
  }
  return [...shipped.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

function checkNotices(notices = fs.readFileSync(path.join(projectRoot, 'THIRD_PARTY_NOTICES.md'), 'utf8')) {
  const missing = [];
  for (const { name, version } of shippedNpmPackages()) {
    if (!notices.includes(`${name}@${version}`)) missing.push(`${name}@${version}`);
  }
  const electron = lockPackages()['node_modules/electron'].version;
  if (!notices.includes(`Electron ${electron}`)) missing.push(`Electron ${electron}`);
  const csproj = fs.readFileSync(path.join(projectRoot, 'libvlc-proxy-helper', 'LibVlcProxyHelper.csproj'), 'utf8');
  for (const [, name, version] of csproj.matchAll(/PackageReference Include="([^"]+)" Version="([^"]+)"/g)) {
    if (!notices.includes(`${name} ${version}`)) missing.push(`${name} ${version}`);
  }
  const { FFMPEG_RELEASE } = require('./ffmpeg-runtime.cjs');
  if (!notices.includes(`ffmpeg-static ${FFMPEG_RELEASE}`)) missing.push(`ffmpeg-static ${FFMPEG_RELEASE}`);
  return missing;
}

function copyInto(source, destinationDirectory, name = path.basename(source)) {
  fs.mkdirSync(destinationDirectory, { recursive: true });
  fs.copyFileSync(source, path.join(destinationDirectory, name));
}

function nugetRoot() {
  return process.env.NUGET_PACKAGES || path.join(os.homedir(), '.nuget', 'packages');
}

function copyNugetLicenses(id, version, destination) {
  const directory = path.join(nugetRoot(), id.toLowerCase(), version);
  const files = fs.existsSync(directory) ? fs.readdirSync(directory).filter(name => LICENSE_FILE.test(name)) : [];
  if (files.length === 0) throw new Error(`No licence files for ${id} ${version} in ${directory}. Run dotnet restore first.`);
  for (const file of files) copyInto(path.join(directory, file), destination);
  fs.writeFileSync(path.join(destination, 'VERSION'), `${id} ${version}\n`, 'utf8');
}

function collectNative(runtime) {
  const runtimeDirectory = path.join(projectRoot, 'native-runtime', runtime);
  const depsPath = path.join(runtimeDirectory, 'libvlc-proxy', 'LibVlcProxyHelper.deps.json');
  const deps = readJson(depsPath);
  const runtimePack = Object.keys(deps.libraries || {}).find(key => key.startsWith('runtimepack.Microsoft.NETCore.App.Runtime.'));
  if (!runtimePack) throw new Error(`No self-contained .NET runtime recorded in ${depsPath}.`);
  const [id, version] = runtimePack.replace(/^runtimepack\./, '').split('/');
  const destination = path.join(runtimeDirectory, 'licenses');
  fs.rmSync(destination, { recursive: true, force: true });
  copyNugetLicenses(id, version, path.join(destination, 'dotnet-runtime'));
  if (runtime === 'win-x64') {
    const csproj = fs.readFileSync(path.join(projectRoot, 'dpapi-helper', 'dpapi-helper.csproj'), 'utf8');
    for (const [, name, packageVersion] of csproj.matchAll(/PackageReference Include="([^"]+)" Version="([^"]+)"/g)) {
      copyNugetLicenses(name, packageVersion, path.join(destination, name));
    }
  }
  console.log(`Collected .NET licence files for ${runtime} (${id} ${version}).`);
}

function packageLicenseFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isFile() && LICENSE_FILE.test(entry.name) && !/ \d+(?:\.|$)/.test(entry.name))
    .map(entry => path.join(directory, entry.name));
}

function collect(runtime) {
  const stagedRuntime = readJson(path.join(projectRoot, 'native-runtime-package', 'runtime.json')).runtime;
  if (stagedRuntime !== runtime) throw new Error(`Staged native runtime is ${stagedRuntime}, expected ${runtime}.`);
  fs.rmSync(OUTPUT, { recursive: true, force: true });
  fs.mkdirSync(OUTPUT, { recursive: true });
  const manifest = { runtime, components: [] };
  const add = (component, files) => manifest.components.push({ ...component, files: files.map(file => path.relative(OUTPUT, file).split(path.sep).join('/')) });

  copyInto(path.join(projectRoot, 'LICENSE'), OUTPUT, 'LICENSE.txt');
  copyInto(path.join(projectRoot, 'THIRD_PARTY_NOTICES.md'), OUTPUT);

  const electronPackage = readJson(path.join(projectRoot, 'node_modules', 'electron', 'package.json'));
  ensureElectronDist(electronPackage.version);
  const electronDirectory = path.join(OUTPUT, 'electron');
  for (const name of ['LICENSE', 'LICENSES.chromium.html']) copyInto(path.join(projectRoot, 'node_modules', 'electron', 'dist', name), electronDirectory);
  add({ name: 'Electron and Chromium', version: electronPackage.version }, [path.join(electronDirectory, 'LICENSE'), path.join(electronDirectory, 'LICENSES.chromium.html')]);

  for (const pkg of shippedNpmPackages()) {
    const source = path.join(projectRoot, pkg.lockPath);
    const destination = path.join(OUTPUT, 'npm', `${pkg.name.replace('/', '+')}@${pkg.version}`);
    let files = packageLicenseFiles(source);
    if (files.length === 0) {
      const fallback = path.join(STATIC_LICENSES, `${pkg.name.replace('/', '+')}-LICENSE.txt`);
      if (!fs.existsSync(fallback)) throw new Error(`No licence text for ${pkg.name}@${pkg.version}; add ${path.relative(projectRoot, fallback)}.`);
      files = [fallback];
    }
    for (const file of files) copyInto(file, destination);
    add({ name: pkg.name, version: pkg.version, license: pkg.license || 'see files', kind: pkg.kind },
      files.map(file => path.join(destination, path.basename(file))));
  }

  const liquidGlass = path.join(OUTPUT, 'liquid-glass');
  copyInto(path.join(STATIC_LICENSES, 'liquid-glass-LICENSE.txt'), liquidGlass, 'LICENSE.txt');
  add({ name: 'Liquid Glass UI (vendored)', license: 'MIT' }, [path.join(liquidGlass, 'LICENSE.txt')]);

  const { FFMPEG_RELEASE, FFMPEG_TARGETS, assertPinnedFfmpeg } = require('./ffmpeg-runtime.cjs');
  const target = FFMPEG_TARGETS[runtime];
  const ffmpegBinary = path.join(projectRoot, 'node_modules', 'ffmpeg-static', target.binary);
  assertPinnedFfmpeg(runtime, ffmpegBinary);
  const ffmpegDirectory = path.join(OUTPUT, 'ffmpeg');
  copyInto(`${ffmpegBinary}.LICENSE`, ffmpegDirectory, 'LICENSE.txt');
  copyInto(`${ffmpegBinary}.README`, ffmpegDirectory, 'BUILD-INFORMATION.txt');
  copyInto(path.join(STATIC_LICENSES, 'GPL-3.0.txt'), ffmpegDirectory);
  add({ name: 'FFmpeg (ffmpeg-static)', version: FFMPEG_RELEASE, license: 'GPL-3.0-or-later' },
    ['LICENSE.txt', 'BUILD-INFORMATION.txt', 'GPL-3.0.txt'].map(name => path.join(ffmpegDirectory, name)));

  const nativeRuntime = path.join(projectRoot, 'native-runtime-package');
  const vlcDirectory = path.join(OUTPUT, 'vlc');
  copyInto(path.join(STATIC_LICENSES, 'GPL-2.0.txt'), vlcDirectory);
  copyInto(path.join(STATIC_LICENSES, 'LGPL-2.1.txt'), vlcDirectory);
  const pluginRecord = runtime === 'win-x64'
    ? path.join(nativeRuntime, 'libvlc-proxy', 'libvlc', 'win-x64', 'plugins.json')
    : path.join(nativeRuntime, 'libvlc-proxy', 'vlc', 'runtime.json');
  const plugins = readJson(pluginRecord).plugins;
  if (!Array.isArray(plugins) || plugins.length === 0) throw new Error(`The LibVLC runtime was not pruned: ${pluginRecord}`);
  fs.writeFileSync(path.join(vlcDirectory, 'PLUGINS.txt'), `${plugins.map(name => `lib${name}_plugin`).join('\n')}\n`, 'utf8');
  add({ name: 'VLC media player / LibVLC', version: '3.0.23', license: 'LGPL-2.1-or-later (libvlc, libvlccore); GPL-2.0-or-later (plugin set as built by VideoLAN)' },
    ['GPL-2.0.txt', 'LGPL-2.1.txt', 'PLUGINS.txt'].map(name => path.join(vlcDirectory, name)));

  const csproj = fs.readFileSync(path.join(projectRoot, 'libvlc-proxy-helper', 'LibVlcProxyHelper.csproj'), 'utf8');
  const libVlcSharpVersion = /Include="LibVLCSharp" Version="([^"]+)"/.exec(csproj)[1];
  const libVlcSharp = path.join(OUTPUT, 'libvlcsharp');
  copyInto(path.join(STATIC_LICENSES, 'LGPL-2.1.txt'), libVlcSharp);
  add({ name: 'LibVLCSharp', version: libVlcSharpVersion, license: 'LGPL-2.1-or-later' }, [path.join(libVlcSharp, 'LGPL-2.1.txt')]);

  const nativeLicenses = path.join(nativeRuntime, 'licenses');
  if (!fs.existsSync(path.join(nativeLicenses, 'dotnet-runtime', 'VERSION'))) {
    throw new Error(`Missing .NET licence files in ${nativeLicenses}. Rebuild the native helpers.`);
  }
  for (const entry of fs.readdirSync(nativeLicenses, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const destination = path.join(OUTPUT, 'dotnet', entry.name);
    // Skip sync-client duplicates such as "VERSION 2", which packaging excludes.
    const files = fs.readdirSync(path.join(nativeLicenses, entry.name)).filter(name => !/ \d+(?:\.|$)/.test(name)).map(name => {
      copyInto(path.join(nativeLicenses, entry.name, name), destination);
      return path.join(destination, name);
    });
    add({ name: fs.readFileSync(path.join(nativeLicenses, entry.name, 'VERSION'), 'utf8').trim(), license: 'MIT' }, files);
  }

  fs.writeFileSync(path.join(OUTPUT, 'README.txt'), [
    'Freaky IPTV is distributed under the MIT licence (LICENSE.txt).',
    '',
    'This package also contains third-party software under its own licences,',
    'including components under the GNU GPL (FFmpeg, the VLC plugin set) and the',
    'GNU LGPL (LibVLC, LibVLCSharp). THIRD_PARTY_NOTICES.md lists every component',
    'with its version, licence and source location, and explains how to obtain the',
    'corresponding source code. manifest.json maps each component to its texts here.',
    ''
  ].join('\n'), 'utf8');
  fs.writeFileSync(path.join(OUTPUT, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log(`Collected licences for ${manifest.components.length} components into ${path.relative(projectRoot, OUTPUT)}/.`);
}

module.exports = { RUNTIMES, checkNotices, shippedNpmPackages };

if (require.main === module) {
  const args = process.argv.slice(2);
  try {
    if (args[0] === '--check-notices') {
      const missing = checkNotices();
      if (missing.length > 0) throw new Error(`THIRD_PARTY_NOTICES.md is missing: ${missing.join(', ')}`);
      console.log('THIRD_PARTY_NOTICES.md lists every shipped package version.');
    } else if (args[0] === '--native' && RUNTIMES.includes(args[1])) {
      collectNative(args[1]);
    } else if (RUNTIMES.includes(args[0])) {
      collect(args[0]);
    } else {
      throw new Error(`Usage: node scripts/collect-licenses.cjs <${RUNTIMES.join('|')}> | --native <runtime> | --check-notices`);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
