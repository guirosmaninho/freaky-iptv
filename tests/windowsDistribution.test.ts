import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const readProjectFile = (fileName: string) => readFileSync(join(process.cwd(), fileName), 'utf8');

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
    assert.equal(packageJson.version, '1.3.2');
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

  it('keeps packaged smoke tests isolated from GPU and real user data', () => {
    const mainSource = readProjectFile('main.cjs');
    assert.match(mainSource, /if \(process\.env\.FREAKYIPTV_E2E === '1'\) \{\s*app\.disableHardwareAcceleration\(\)/);
    assert.match(mainSource, /process\.env\.FREAKYIPTV_E2E === '1'\s*\? \{ migrated: false/);

    const verifierSource = readProjectFile('scripts/verify-windows-package.cjs');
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
