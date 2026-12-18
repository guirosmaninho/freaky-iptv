import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { it } from 'node:test';

const readProjectFile = (fileName: string) => readFileSync(join(process.cwd(), fileName), 'utf8');
const requireFromProject = createRequire(join(process.cwd(), 'package.json'));

it('keeps application downloads and installs manual and uses trusted GitHub releases', () => {
  const mainSource = readProjectFile('main.cjs');
  const updateSource = readProjectFile('electron/updateService.cjs');
  const preloadSource = readProjectFile('preload.cjs');
  const typeSource = readProjectFile('src/types.ts');
  const aboutSource = readProjectFile('src/components/AboutTab.tsx');
  const packageJson = JSON.parse(readProjectFile('package.json')) as {
    version: string;
    dependencies?: Record<string, string>;
    build?: { publish?: Array<{ provider?: string; owner?: string; repo?: string }> };
  };

  assert.equal(packageJson.version, '1.3.3');
  assert.ok(packageJson.dependencies?.['electron-updater']);
  assert.deepEqual(packageJson.build?.publish, [{ provider: 'github', owner: 'guirosmaninho', repo: 'freaky-iptv' }]);
  const { createUpdateService } = requireFromProject('./electron/updateService.cjs');
  const autoUpdater = Object.assign(new EventEmitter(), { autoDownload: true, autoInstallOnAppQuit: true });
  createUpdateService({ app: { getVersion: () => '1.0.0' }, autoUpdater, shell: {}, telemetry: {}, sendToRenderer() {}, isUpdateCapable: () => false });
  assert.equal(autoUpdater.autoDownload, false);
  assert.equal(autoUpdater.autoInstallOnAppQuit, false);
  assert.match(mainSource, /registerTrustedHandle\('get-app-update-state'/);
  assert.match(mainSource, /registerTrustedHandle\('check-for-updates'/);
  assert.match(mainSource, /registerTrustedHandle\('download-update'/);
  assert.match(mainSource, /registerTrustedHandle\('install-update'/);
  assert.match(preloadSource, /checkForUpdates/);
  assert.match(preloadSource, /getAppUpdateState/);
  assert.match(preloadSource, /downloadUpdate/);
  assert.match(preloadSource, /installUpdate/);
  // The release page opens from the update flow itself, not from a bridge call.
  assert.doesNotMatch(preloadSource, /openReleasePage|open-release-page/);
  assert.doesNotMatch(mainSource, /open-release-page/);
  assert.match(typeSource, /UpdateCheckResult/);
  assert.match(typeSource, /getAppUpdateState: \(\) => Promise<UpdateCheckResult>/);
  assert.match(aboutSource, /Check for updates/);
  assert.match(updateSource, /platform === 'darwin'/);
  assert.match(updateSource, /target === 'release-page'/);
  assert.match(updateSource, /openReleasePage\(\)/);
  assert.match(aboutSource, /Open GitHub Releases/);
  assert.match(updateSource, /Updates are only available in a packaged application\./);
  assert.doesNotMatch(updateSource, /As atualizacoes estao disponiveis apenas numa aplicacao empacotada\./);
  assert.doesNotMatch(updateSource, /Nao foi possivel procurar ou transferir a atualizacao/);
});

it('requires updater metadata in Windows release verification', () => {
  const verifierSource = readProjectFile('scripts/verify-windows-package.cjs');

  assert.match(verifierSource, /latest\.yml/);
  assert.match(verifierSource, /sha512/);
});
