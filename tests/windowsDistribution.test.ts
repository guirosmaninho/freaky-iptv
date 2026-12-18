import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const readProjectFile = (fileName: string) => readFileSync(join(process.cwd(), fileName), 'utf8');
const requireFromProject = createRequire(join(process.cwd(), 'package.json'));

describe('Windows distribution contract', () => {
  const packageJson = JSON.parse(readProjectFile('package.json')) as {
    name: string;
    version: string;
    author?: string | { name?: string };
    scripts: Record<string, string>;
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
    build: {
      appId: string;
      productName: string;
      executableName?: string;
      electronDist?: string;
      asarUnpack: string[];
      files: string[];
      win: {
        icon?: string;
        forceCodeSigning?: boolean;
        target: Array<{ target: string; arch: string[] }>;
      };
      nsis?: {
        artifactName?: string;
        oneClick?: boolean;
        allowToChangeInstallationDirectory?: boolean;
        createDesktopShortcut?: boolean | 'always';
        createStartMenuShortcut?: boolean;
        deleteAppDataOnUninstall?: boolean;
      };
      portable?: { artifactName?: string };
    };
  };

  it('publishes both native helpers as self-contained Windows x64 runtimes', () => {
    assert.match(packageJson.scripts['build:dpapi-helper'], /-r win-x64/);
    assert.match(packageJson.scripts['build:dpapi-helper'], /--self-contained true/);
    assert.match(packageJson.scripts['build:dpapi-helper'], /-o native-runtime\/win-x64\/dpapi/);
    assert.match(packageJson.scripts['build:libvlc-proxy'], /-r win-x64/);
    assert.match(packageJson.scripts['build:libvlc-proxy'], /--self-contained true/);
    assert.ok(packageJson.build.files.includes('native-runtime-package/**'));
    assert.ok(packageJson.build.asarUnpack.includes('native-runtime-package/**'));
    assert.ok(packageJson.build.asarUnpack.includes('electron/dataWorker.cjs'));

    const mainSource = readProjectFile('main.cjs');
    assert.match(mainSource, /getNativeRuntimePath\('dpapi', 'dpapi-helper\.exe'\)/);
    assert.match(mainSource, /getNativeRuntimePath\('libvlc-proxy', executableName\)/);
  });

  it('keeps bundled renderer libraries out of the packaged production dependency tree', () => {
    for (const dependency of ['react', 'react-dom', 'hls.js', 'mpegts.js']) {
      assert.equal(packageJson.dependencies[dependency], undefined, `${dependency} must not be packaged twice`);
      assert.equal(typeof packageJson.devDependencies[dependency], 'string', `${dependency} is required while building the renderer`);
    }

    for (const dependency of ['electron-updater', 'ffmpeg-static']) {
      assert.equal(typeof packageJson.dependencies[dependency], 'string', `${dependency} is required by the packaged main process`);
      assert.equal(packageJson.devDependencies[dependency], undefined);
    }
  });

  it('builds branded x64 portable and assisted-installer artifacts', () => {
    assert.equal(packageJson.name, 'freaky-iptv');
    assert.equal(packageJson.version, '1.3.3');
    assert.equal(typeof packageJson.author === 'string' ? packageJson.author : packageJson.author?.name, 'Freaky IPTV');
    assert.equal(packageJson.build.appId, 'com.guiro.freakyiptv');
    assert.equal(packageJson.build.productName, 'Freaky IPTV');
    assert.equal(packageJson.build.executableName, 'Freaky IPTV');
    assert.equal(packageJson.build.win.icon, 'build-resources/cat_icon.ico');
    assert.equal(packageJson.scripts.build, 'npm run build:win');
    assert.match(packageJson.scripts['stage:win'], /npm run prepare:windows-icon/);
    assert.match(packageJson.scripts['prepare:windows-icon'], /create-windows-icon\.cjs/);
    assert.deepEqual(packageJson.build.win.target, [
      { target: 'nsis', arch: ['x64'] },
      { target: 'portable', arch: ['x64'] }
    ]);
    assert.equal(packageJson.build.nsis?.oneClick, false);
    assert.equal(packageJson.build.nsis?.artifactName, 'Freaky-IPTV-Setup-${version}-${arch}.${ext}');
    assert.equal(packageJson.build.portable?.artifactName, 'Freaky-IPTV-${version}-Portable-${arch}.${ext}');
    assert.equal(packageJson.build.nsis?.allowToChangeInstallationDirectory, true);
    assert.equal(packageJson.build.nsis?.createDesktopShortcut, true);
    assert.equal(packageJson.build.nsis?.createStartMenuShortcut, true);
    assert.equal(packageJson.build.nsis?.deleteAppDataOnUninstall, false);
  });

  it('provides a package verification command and signing instructions', () => {
    assert.match(packageJson.scripts['verify:package:win'], /verify-windows-package\.cjs/);
    assert.match(packageJson.scripts['release:win'], /npm test/);
    assert.match(packageJson.scripts['release:win'], /npm run lint/);
    assert.match(packageJson.scripts['release:win'], /npm run build/);
    assert.match(packageJson.scripts['release:win'], /playwright test/);
    assert.match(packageJson.scripts['pack:win'], /electron-builder --win/);
    assert.match(packageJson.scripts['pack:win'], /npm run verify:package:win/);
    const documentation = readProjectFile('DISTRIBUTION.md');
    assert.match(documentation, /CSC_LINK/);
    assert.match(documentation, /CSC_KEY_PASSWORD/);
    assert.match(documentation, /clean 64-bit Windows/i);
  });

  it('provides a single Windows release entry point', () => {
    const releaseCommand = readProjectFile('build-windows-release.cmd');
    assert.match(releaseCommand, /npm\.cmd ci/);
    assert.match(releaseCommand, /npm\.cmd run release:win/);
    assert.match(releaseCommand, /where node/);
    assert.match(releaseCommand, /where dotnet/);
  });

  it('smoke tests the packaged app through --self-test with a filtered environment', () => {
    const verifierSource = readProjectFile('scripts/verify-windows-package.cjs');
    assert.match(verifierSource, /runSelfTest\(unpackedExecutable, \{ expectedVersion: version \}\)/);
    assert.doesNotMatch(verifierSource, /require\('playwright'\)|FREAKYIPTV_E2E|FREAKYIPTV_DATA_DIR/);
    assert.doesNotMatch(verifierSource, /\.\.\.process\.env/);
    assert.match(verifierSource, /checkLibVlcRuntime\(\{ helper: proxyExecutable, ffmpeg: ffmpegExecutable \}\)/);
    assert.match(verifierSource, /assertFuses\(unpackedExecutable\)/);
    assert.match(verifierSource, /assertLicenses\(unpackedResources, 'win-x64'\)/);
    assert.match(verifierSource, /assertPinnedFfmpeg\('win-x64', ffmpegExecutable\)/);
    assert.match(verifierSource, /process\.env\.CODEX_CI/);
    assert.match(verifierSource, /GPU process isn't usable/);
  });

  it('minifies production CSS without dropping either backdrop-filter declaration', () => {
    const outputDirectory = mkdtempSync(join(tmpdir(), 'freaky-css-build-'));

    try {
      execFileSync(process.execPath, [
        join(process.cwd(), 'node_modules', 'vite', 'bin', 'vite.js'),
        'build',
        '--outDir', outputDirectory,
        '--emptyOutDir'
      ], { cwd: process.cwd(), env: process.env, stdio: 'pipe' });

      const assetDirectory = join(outputDirectory, 'assets');
      const cssFiles = readdirSync(assetDirectory).filter(fileName => fileName.endsWith('.css'));
      assert.ok(cssFiles.length > 0, 'Expected at least one production stylesheet');

      const sourceCss = readdirSync(join(process.cwd(), 'src'), { recursive: true, encoding: 'utf8' })
        .filter(file => file.endsWith('.css'))
        .map(file => readProjectFile(join('src', file))).join('\n');
      const productionCss = cssFiles.map(file => readFileSync(join(assetDirectory, file), 'utf8')).join('');
      assert.ok(
        Buffer.byteLength(productionCss) < Buffer.byteLength(sourceCss) * 0.85,
        'Expected the production stylesheet to be minified'
      );
      assert.match(productionCss, /(?:^|[;}])backdrop-filter:/);
      assert.match(productionCss, /(?:^|[;}])-webkit-backdrop-filter:/);
      const reducedTransparency = productionCss.match(/@media\s*\(prefers-reduced-transparency\s*:\s*reduce\)\s*\{([^}]+})/);
      assert.ok(reducedTransparency, 'Expected the reduced-transparency override');
      assert.match(reducedTransparency[1], /(?:^|[;{}])backdrop-filter:none/);
      assert.match(reducedTransparency[1], /(?:^|[;{}])-webkit-backdrop-filter:none/);
    } finally {
      rmSync(outputDirectory, { recursive: true, force: true });
    }
  });
});

describe('release hardening', () => {
  type PackageJson = {
    scripts: Record<string, string>;
    build: {
      files: string[];
      asarUnpack: string[];
      extraResources?: Array<{ from: string; to: string; filter?: string[] }>;
      electronFuses?: Record<string, boolean>;
    };
  };
  const packageJson = JSON.parse(readProjectFile('package.json')) as PackageJson;
  const libvlc = requireFromProject('./scripts/libvlc-plugins.cjs') as {
    LIBVLC_PLUGIN_ALLOW_LIST: Record<string, string[]>;
    DENIED_PLUGINS: string[];
    pruneLibVlcPlugins: (root: string, options?: { dryRun?: boolean }) => { kept: string[]; removed: string[] };
  };
  const ffmpeg = requireFromProject('./scripts/ffmpeg-runtime.cjs') as {
    FFMPEG_RELEASE: string;
    FFMPEG_TARGETS: Record<string, { binary: string; gzip: string; sha256: string; readme: string; license: string }>;
    assertPinnedFfmpeg: (runtime: string, file: string) => void;
  };
  const checks = requireFromProject('./scripts/package-checks.cjs') as {
    assertFuses: (file: string) => void;
    filteredEnvironment: (extra?: Record<string, string>) => Record<string, string | undefined>;
    runSelfTest: (executable: string, options?: { expectedVersion?: string; timeoutMs?: number }) => Promise<{ selfTest: string; version: string }>;
  };
  const withTemporaryDirectory = (run: (directory: string) => void | Promise<void>) => async () => {
    const directory = mkdtempSync(join(tmpdir(), 'freaky-release-test-'));
    try {
      await run(directory);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };

  it('flips the Electron fuses required by the security contract', () => {
    assert.deepEqual(packageJson.build.electronFuses, {
      runAsNode: false,
      enableCookieEncryption: true,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
      enableEmbeddedAsarIntegrityValidation: true,
      onlyLoadAppFromAsar: true,
      grantFileProtocolExtraPrivileges: false
    });
  });

  it('reads the fuse wire the verifiers rely on', withTemporaryDirectory(directory => {
    const sentinel = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX');
    const wire = (states: string) => Buffer.concat([Buffer.from('prefix'), sentinel, Buffer.from([1, states.length]), Buffer.from(states)]);
    const binary = join(directory, 'Electron');
    writeFileSync(binary, wire('010011000'));
    assert.doesNotThrow(() => checks.assertFuses(binary));
    writeFileSync(binary, wire('110011000'));
    assert.throws(() => checks.assertFuses(binary), /runAsNode must be disabled/);
    writeFileSync(binary, wire('010011010'));
    assert.throws(() => checks.assertFuses(binary), /grantFileProtocolExtraPrivileges must be disabled/);
  }));

  it('ships collected licences and drops Finder or iCloud duplicates', () => {
    for (const pattern of ['!**/* [0-9]', '!**/* [0-9].*', '!**/* [0-9][0-9]', '!**/* [0-9][0-9].*', '!native-runtime-package/licenses{,/**}']) {
      assert.ok(packageJson.build.files.includes(pattern), `files must contain ${pattern}`);
    }
    assert.deepEqual(packageJson.build.extraResources?.map(({ from, to }) => ({ from, to })), [{ from: 'licenses', to: 'licenses' }]);
    for (const runtime of ['win-x64', 'darwin-x64', 'darwin-arm64']) {
      const stage = packageJson.scripts[runtime === 'win-x64' ? 'stage:win' : `stage:mac:${runtime.split('-')[1]}`];
      assert.match(stage, new RegExp(`prepare-ffmpeg\\.cjs ${runtime} && node scripts/collect-licenses\\.cjs ${runtime}$`));
    }
    assert.match(packageJson.scripts['build:native:win'], /collect-licenses\.cjs --native win-x64$/);
    assert.match(readProjectFile('.gitignore'), /^\/licenses\/$/m);
  });

  it('lists every shipped package version in THIRD_PARTY_NOTICES.md', () => {
    const { checkNotices } = requireFromProject('./scripts/collect-licenses.cjs') as { checkNotices: () => string[] };
    assert.deepEqual(checkNotices(), []);
    const notices = readProjectFile('THIRD_PARTY_NOTICES.md');
    assert.match(notices, /GNU General Public License/);
    assert.match(notices, /https:\/\/download\.videolan\.org\/pub\/videolan\/vlc\/3\.0\.23\//);
    assert.match(notices, /https:\/\/ffmpeg\.org\/releases\//);
  });

  it('keeps only the headless LibVLC pipeline and rejects GPL-only modules', withTemporaryDirectory(directory => {
    const allowed = Object.values(libvlc.LIBVLC_PLUGIN_ALLOW_LIST).flat();
    for (const denied of ['x264', 'x265', 'faad', 'mad', 'a52', 'dvdnav', 'dvdread', 'postproc', 'zvbi', 'lua', 'gnutls']) {
      assert.ok(libvlc.DENIED_PLUGINS.includes(denied));
      assert.ok(!allowed.includes(denied), `${denied} must not ship`);
    }
    for (const required of ['http', 'https', 'adaptive', 'ts', 'avcodec', 'stream_out_transcode', 'stream_out_standard', 'mux_ts', 'access_output_http']) {
      assert.ok(allowed.includes(required), `${required} is part of the helper pipeline`);
    }
    // Windows layout: one folder per category.
    for (const [category, names] of Object.entries(libvlc.LIBVLC_PLUGIN_ALLOW_LIST)) {
      mkdirSync(join(directory, category), { recursive: true });
      for (const name of names) writeFileSync(join(directory, category, `lib${name}_plugin.dll`), '');
    }
    mkdirSync(join(directory, 'gui'));
    writeFileSync(join(directory, 'gui', 'libqt_plugin.dll'), '');
    writeFileSync(join(directory, 'codec', 'libx26410b_plugin.dll'), '');
    writeFileSync(join(directory, 'plugins.dat'), '');
    const { kept, removed } = libvlc.pruneLibVlcPlugins(directory);
    assert.equal(kept.length, allowed.length);
    assert.deepEqual(removed.map(file => file.split(/[\\/]/).join('/')).sort(), ['codec/libx26410b_plugin.dll', 'gui/libqt_plugin.dll', 'plugins.dat']);
    assert.deepEqual(readdirSync(directory).sort(), Object.keys(libvlc.LIBVLC_PLUGIN_ALLOW_LIST).sort());
    rmSync(join(directory, 'demux', 'libts_plugin.dll'));
    assert.throws(() => libvlc.pruneLibVlcPlugins(directory), /missing required plugins: ts/);
  }));

  it('pins every FFmpeg binary by SHA-256 and fails closed on a mismatch', withTemporaryDirectory(directory => {
    assert.equal(ffmpeg.FFMPEG_RELEASE, 'b6.1.1');
    assert.deepEqual(Object.keys(ffmpeg.FFMPEG_TARGETS).sort(), ['darwin-arm64', 'darwin-x64', 'win-x64']);
    for (const target of Object.values(ffmpeg.FFMPEG_TARGETS)) {
      for (const digest of [target.gzip, target.sha256, target.readme, target.license]) assert.match(digest, /^[0-9a-f]{64}$/);
    }
    const fake = join(directory, 'ffmpeg');
    writeFileSync(fake, 'not ffmpeg');
    assert.throws(() => ffmpeg.assertPinnedFfmpeg('darwin-arm64', fake), /checksum mismatch/);
    assert.doesNotMatch(readProjectFile('scripts/prepare-ffmpeg.cjs'), /install\.js/);
  }));

  it('keeps signing and CI secrets away from the app under test', () => {
    const saved = { ...process.env };
    try {
      Object.assign(process.env, {
        CSC_KEY_PASSWORD: 'x', WIN_CSC_LINK: 'x', APPLE_API_KEY: 'x', GH_TOKEN: 'x', GITHUB_TOKEN: 'x',
        NODE_OPTIONS: '--inspect', ELECTRON_RUN_AS_NODE: '1', FREAKYIPTV_DATA_DIR: '/tmp/x', SOME_SECRET: 'x', KEEP_ME: 'yes'
      });
      const env = checks.filteredEnvironment({ EXTRA: '1' });
      for (const key of ['CSC_KEY_PASSWORD', 'WIN_CSC_LINK', 'APPLE_API_KEY', 'GH_TOKEN', 'GITHUB_TOKEN', 'NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE', 'FREAKYIPTV_DATA_DIR', 'SOME_SECRET']) {
        assert.equal(env[key], undefined, key);
      }
      assert.equal(env.KEEP_ME, 'yes');
      assert.equal(env.EXTRA, '1');
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
    }
  });

  it('accepts only a successful self-test report for the packaged version', { skip: process.platform === 'win32' }, withTemporaryDirectory(async directory => {
    const fake = (name: string, body: string) => {
      const file = join(directory, name);
      writeFileSync(file, `#!/bin/sh\n${body}\n`);
      chmodSync(file, 0o755);
      return file;
    };
    const ok = fake('ok', 'echo "starting"; echo \'{"selfTest":"ok","version":"1.2.3"}\'');
    assert.deepEqual(await checks.runSelfTest(ok, { expectedVersion: '1.2.3' }), { selfTest: 'ok', version: '1.2.3' });
    await assert.rejects(checks.runSelfTest(ok, { expectedVersion: '9.9.9' }), /version 1\.2\.3, expected 9\.9\.9/);
    await assert.rejects(checks.runSelfTest(fake('error', 'echo \'{"selfTest":"error","error":"renderer"}\'; exit 1')), /Self-test failed/);
    await assert.rejects(checks.runSelfTest(fake('silent', 'exit 0')), /printed no result/);
    await assert.rejects(checks.runSelfTest(fake('hang', 'sleep 5'), { timeoutMs: 300 }), /did not finish/);
  }));

  it('pins workflow actions to commits and builds releases only from main', () => {
    for (const workflow of ['.github/workflows/ci.yml', '.github/workflows/release.yml']) {
      const source = readProjectFile(workflow);
      const uses = [...source.matchAll(/uses:\s*(\S+)/g)].map(match => match[1]);
      assert.ok(uses.length > 0);
      for (const action of uses) assert.match(action, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, `${workflow}: ${action}`);
      assert.match(source, /persist-credentials: false/);
    }
    const ci = readProjectFile('.github/workflows/ci.yml');
    assert.match(ci, /runs-on: macos-latest/);
    assert.match(ci, /npm audit --audit-level=low/);
    assert.match(ci, /playwright test e2e\/navigation\.spec\.cjs e2e\/startup\.spec\.cjs/);
    assert.doesNotMatch(ci, /FREAKYIPTV_E2E_VISIBLE: '1'/);

    const release = readProjectFile('.github/workflows/release.yml');
    assert.match(release, /if: github\.ref == 'refs\/heads\/main'/);
    assert.match(release, /environment: release/);
    assert.match(release, /allow_replace:/);
    assert.match(release, /actions\/attest-build-provenance@/);
    assert.match(release, /SHA256SUMS/);
    assert.match(release, /native-v2-\$\{\{ matrix\.runtime \}\}-dotnet-\$\{\{ steps\.dotnet\.outputs\.sdk \}\}/);
    // Write and OIDC permissions exist only on the publish job.
    assert.equal(release.match(/id-token: write/g)?.length, 1);
    assert.equal(release.match(/contents: write/g)?.length, 1);
    const clobber = release.indexOf('--clobber');
    assert.ok(clobber > release.indexOf('if [[ "$ALLOW_REPLACE" != "true" ]]; then', release.indexOf('Create GitHub Release')));

    const dependabot = readProjectFile('.github/dependabot.yml');
    for (const directory of ['/website', '/website/telemetry-server']) {
      assert.match(dependabot, new RegExp(`package-ecosystem: docker\\s+directory: ${directory.replace(/\//g, '\\/')}\\s`));
    }
    assert.match(dependabot, /package-ecosystem: github-actions/);
    assert.match(readProjectFile('scripts/trigger-github-release.cjs'), /'--ref', 'main'/);
  });
});
