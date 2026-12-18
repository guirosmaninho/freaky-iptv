import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const readProjectFile = (fileName: string) => readFileSync(join(process.cwd(), fileName), 'utf8');
const requireFromProject = createRequire(join(process.cwd(), 'package.json'));
const { verifyBundle } = requireFromProject('./scripts/extract-macos-portable.cjs') as {
  verifyBundle: (bundle: string, version: string, arch: string, inspect: (tool: string, args: string[]) => string) => void;
};

describe('macOS distribution contract', () => {
  const packageJson = JSON.parse(readProjectFile('package.json')) as {
    scripts: Record<string, string>;
    build: {
      mac?: {
        icon?: string;
        identity?: string;
        forceCodeSigning?: boolean;
        artifactName?: string;
        target?: string[];
      };
      dmg?: {
        background?: string;
        contents?: Array<{ type?: string; path?: string; x?: number; y?: number }>;
      };
    };
  };

  it('signs the macOS app before creating architecture-specific artifacts', () => {
    assert.deepEqual(packageJson.build.mac?.target, ['dmg', 'zip']);
    assert.equal(packageJson.build.mac?.icon, 'build-resources/cat_icon.icns');
    assert.equal(packageJson.build.mac?.artifactName, 'Freaky-IPTV-${version}-mac-${arch}.${ext}');
    assert.equal(packageJson.build.dmg?.background, 'build-resources/dmg-background.png');
    assert.deepEqual(packageJson.build.dmg?.contents?.map(({ type, path, x, y }) => ({ type, path, x, y })), [
      { type: 'file', path: undefined, x: 130, y: 220 },
      { type: 'link', path: '/Applications', x: 410, y: 220 }
    ]);
    assert.match(packageJson.scripts['stage:mac:x64'], /darwin-x64/);
    assert.match(packageJson.scripts['stage:mac:arm64'], /darwin-arm64/);
    assert.match(packageJson.scripts['pack:mac:x64'], /electron-builder --mac --x64/);
    assert.match(packageJson.scripts['pack:mac:arm64'], /electron-builder --mac --arm64/);
    assert.match(packageJson.scripts['release:mac'], /npm run pack:mac:arm64/);
  });

  it('checks both artifacts and smoke tests the freshly extracted ZIP with a disposable profile', () => {
    const verifier = readProjectFile('scripts/verify-macos-package.cjs');
    assert.match(verifier, /verifyBundle\(appBundle, packageJson.version, arch\)/);
    assert.match(verifier, /verifySignature\(appBundle\)/);
    assert.match(verifier, /verifySignature\(dmgApp\)/);
    assert.match(verifier, /verifySignature\(zipApp\)/);
    assert.match(verifier, /verifyRuntime\(zipApp\)/);
    assert.match(verifier, /if \(process.arch === arch\) await verifyStartup\(zipApp\)/);
    // The packaged app creates its own temporary profile for --self-test and ignores E2E overrides.
    assert.match(verifier, /runSelfTest\(path.join\(appBundle, 'Contents', 'MacOS', 'Freaky IPTV'\), \{ expectedVersion: packageJson.version \}\)/);
    assert.doesNotMatch(verifier, /require\('playwright'\)|FREAKYIPTV_E2E|FREAKYIPTV_DATA_DIR/);
    assert.match(verifier, /await verifyLibVlcPipeline\(appBundle\)/);
    assert.match(verifier, /assertFuses\(path.join\(appBundle, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Electron Framework'\)\)/);
    assert.match(verifier, /assertLicenses\(resources, `darwin-\$\{arch\}`\)/);
    assert.match(verifier, /assertPrunedPlugins\(/);
    // The packaged FFmpeg is re-signed by electron-builder: the verifier pins the
    // source binary and compares both with their signatures removed.
    assert.match(verifier, /assertPackagedFfmpegIsPinned\(`darwin-\$\{arch\}`, ffmpeg\)/);
    assert.match(verifier, /assertPinnedFfmpeg\(runtime, source\)/);
    assert.match(verifier, /codesign', \['--remove-signature'/);
  });

  it('rejects empty or stale portable apps before doing a strict signature check', () => {
    const root = mkdtempSync(join(tmpdir(), 'portable fixture '));
    try {
      const bundle = join(root, 'Freaky IPTV.app');
      const bin = join(bundle, 'Contents', 'MacOS');
      mkdirSync(bin, { recursive: true });
      const executable = join(bin, 'Freaky IPTV');
      const signatures: string[][] = [];
      const inspect = (tool: string, args: string[]) => {
        if (tool === '/usr/bin/file') return 'Mach-O 64-bit executable arm64';
        if (tool === '/usr/bin/codesign') signatures.push(args);
        if (args[1] === 'CFBundleIdentifier') return 'com.guiro.freakyiptv';
        if (args[1] === 'CFBundleShortVersionString') return '1.2.3';
        return '';
      };
      assert.throws(() => verifyBundle(bundle, '1.2.3', 'arm64', inspect), /Incomplete app/);
      writeFileSync(executable, '', { mode: 0o755 });
      assert.throws(() => verifyBundle(bundle, '1.2.3', 'arm64', inspect), /Incomplete app/);
      writeFileSync(executable, Buffer.alloc(10240));
      assert.throws(() => verifyBundle(bundle, '1.2.4', 'arm64', inspect), /version/);
      assert.throws(() => verifyBundle(bundle, '1.2.3', 'x64', inspect), /architecture/);
      assert.equal(signatures.length, 0);
      verifyBundle(bundle, '1.2.3', 'arm64', inspect);
      assert.deepEqual(signatures, [['--verify', '--deep', '--strict', bundle]]);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  it('selects architecture-matched LibVLC and preserves its library symlinks', () => {
    assert.match(packageJson.scripts['build:libvlc-proxy:mac:x64'], /prepare-macos-libvlc\.cjs x64/);
    assert.match(packageJson.scripts['build:libvlc-proxy:mac:arm64'], /prepare-macos-libvlc\.cjs arm64/);
    assert.doesNotMatch(readProjectFile('libvlc-proxy-helper/LibVlcProxyHelper.csproj'), /VideoLAN\.LibVLC\.Mac/);
    assert.match(readProjectFile('scripts/stage-native-runtime.cjs'), /verbatimSymlinks: true/);
    // The official VLC.app plugin set is reduced to the helper's allow-list.
    assert.match(readProjectFile('scripts/prepare-macos-libvlc.cjs'), /pruneLibVlcPlugins\(plugins\)/);
    assert.match(packageJson.scripts['build:native:mac:arm64'], /collect-licenses\.cjs --native darwin-arm64$/);
  });

  it('provides an authenticated command to trigger the multi-platform release workflow', () => {
    assert.match(packageJson.scripts['release:all'], /trigger-github-release\.cjs/);
    const triggerSource = readProjectFile('scripts/trigger-github-release.cjs');
    const workflowSource = readProjectFile('.github/workflows/release.yml');
    assert.match(triggerSource, /gh.*auth.*status/s);
    assert.match(triggerSource, /workflow.*run.*release\.yml/s);
    assert.match(workflowSource, /workflow_dispatch/);
    assert.match(workflowSource, /macos-15-intel/);
    assert.match(workflowSource, /macos-15/);
    assert.match(workflowSource, /windows-latest/);
  });
});
