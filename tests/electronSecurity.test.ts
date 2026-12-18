import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, it } from 'node:test';

const readProjectFile = (fileName: string) => readFileSync(join(process.cwd(), fileName), 'utf8');
const requireFromProject = createRequire(join(process.cwd(), 'package.json'));
// main.cjs composes factories from electron/*.cjs; source-level guarantees
// that moved there are checked across the whole host.
const readHostSource = () => [readProjectFile('main.cjs'), ...readdirSync(join(process.cwd(), 'electron'))
  .filter(file => file.endsWith('.cjs'))
  .map(file => readProjectFile(join('electron', file)))].join('\n');

function loadDispatchReminder(env: Record<string, string> = {}) {
  const source = readProjectFile('main.cjs');
  const functionSource = source.match(/function dispatchReminder\(reminder\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(functionSource, 'dispatchReminder implementation not found');

  let nativeNotificationShown = 0;
  let flashed = 0;
  let bounced = 0;

  class FakeNotification extends EventEmitter {
    static isSupported() {
      return true;
    }

    show() {
      nativeNotificationShown += 1;
      this.emit('failed', new Error('simulated Windows notification failure'));
    }
  }

  const sent: Array<{ channel: string; payload: Record<string, unknown> }> = [];
  const loadFunction = new Function(
    'Notification',
    'mainWindow',
    'app',
    'process',
    'hostI18n',
    `${functionSource}; return dispatchReminder;`
  ) as (
    Notification: typeof FakeNotification,
    mainWindow: { isDestroyed: () => boolean; webContents: { send: (channel: string, payload: Record<string, unknown>) => void }; flashFrame: (flash: boolean) => void },
    app: { dock?: { bounce: (type: string) => void } },
    process: { platform: string; env?: Record<string, string> },
    hostI18n: { t: (text: string, params?: Record<string, string>) => string; formatTime: (date: Date) => string }
  ) => (reminder: Record<string, unknown>) => void;

  return {
    dispatchReminder: loadFunction(
      FakeNotification,
      {
        isDestroyed: () => false,
        webContents: { send: (channel, payload) => sent.push({ channel, payload }) },
        flashFrame: () => { flashed += 1; }
      },
      { dock: { bounce: () => { bounced += 1; } } },
      { platform: 'win32', env },
      requireFromProject('./electron/hostI18n.cjs').createHostI18n()
    ),
    sent,
    counts: () => ({ nativeNotificationShown, flashed, bounced })
  };
}

describe('Electron security contract', () => {
  it('falls back when a supported native notification emits a failure', () => {
    const { dispatchReminder, sent } = loadDispatchReminder();
    dispatchReminder({
      id: 'channel-1\\u00002026-07-21T15:00:00.000Z',
      channelId: 'channel-1',
      programmeStartUtc: '2026-07-21T15:00:00.000Z',
      programmeTitle: 'Programa das 16h',
      leadMinutes: 0
    });

    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.channel, 'reminder-notification');
    assert.equal(sent[0]?.payload.body, 'Programa das 16h');
  });

  it('keeps E2E windows hidden and suppresses foreground desktop alerts unless visible mode is requested', () => {
    const mainSource = readProjectFile('main.cjs');
    assert.match(mainSource, /const IS_HIDDEN_E2E = process\.env\.FREAKYIPTV_E2E === '1' && process\.env\.FREAKYIPTV_E2E_VISIBLE !== '1'/);
    assert.match(mainSource, /app\.dock\?\.hide\(\)/);
    assert.match(mainSource, /show:\s*!IS_HIDDEN_E2E/);
    assert.match(mainSource, /skipTaskbar:\s*IS_HIDDEN_E2E/);

    const { dispatchReminder, sent, counts } = loadDispatchReminder({ FREAKYIPTV_E2E: '1' });
    dispatchReminder({
      id: 'channel-1\\u00002026-07-21T15:00:00.000Z',
      channelId: 'channel-1',
      programmeStartUtc: '2026-07-21T15:00:00.000Z',
      programmeTitle: 'Programa silencioso',
      leadMinutes: 0
    });

    assert.equal(sent.length, 1);
    assert.deepEqual(counts(), { nativeNotificationShown: 0, flashed: 0, bounced: 0 });
  });

  it('uses the native notification path when the platform supports it', () => {
    const source = readProjectFile('main.cjs');
    assert.match(source, /if \(Notification\.isSupported\(\)\)/);
    assert.match(source, /new Notification\(\{ title, body \}\)/);
    assert.match(source, /notification\.show\(\)/);
  });

  it('enables renderer isolation and blocks untrusted navigation', () => {
    const source = readProjectFile('main.cjs');

    assert.match(source, /sandbox:\s*true/);
    assert.match(source, /webSecurity:\s*true/);
    assert.match(source, /setWindowOpenHandler\(/);
    assert.match(source, /will-navigate/);
    assert.match(source, /will-redirect/);
    assert.match(source, /setPermissionRequestHandler\(/);
    assert.match(source, /setPermissionCheckHandler\(/);
  });

  it('routes privileged IPC through a trusted-sender guard', () => {
    const source = readProjectFile('main.cjs');
    const directHandles = [...source.matchAll(/ipcMain\.handle\(['"]([^'"]+)['"]/g)].map(match => match[1]);
    const directListeners = [...source.matchAll(/ipcMain\.on\(['"]([^'"]+)['"]/g)].map(match => match[1]);

    assert.match(source, /function assertTrustedIpcSender\(/);
    assert.match(source, /event\.senderFrame/);
    assert.deepEqual(directHandles, []);
    assert.deepEqual(directListeners, []);
    assert.match(source, /assertPayloadSize\(settings,\s*MAX_SETTINGS_PAYLOAD_BYTES/);
    assert.match(source, /bytes\.byteLength > MAX_CACHE_PAYLOAD_BYTES/);
    assert.match(source, /assertPayloadSize\(sessions,\s*MAX_HISTORY_PAYLOAD_BYTES/);
  });

  it('blocks private network targets before any request and rechecks resolved addresses', async () => {
    const source = readProjectFile('main.cjs');
    const { assertAllowedNetworkTarget, createNetworkGuard } = requireFromProject('./electron/networkGuard.cjs');
    for (const host of ['127.0.0.1', 'localhost', '10.0.0.4', '192.168.1.1', '169.254.169.254', '[::1]', '::ffff:127.0.0.1', 'fd00::1']) {
      assert.throws(() => assertAllowedNetworkTarget(host, false), /private|local/i, host);
    }
    assert.doesNotThrow(() => assertAllowedNetworkTarget('203.0.113.10', false));
    const guard = createNetworkGuard({ lookup: async () => [{ address: '10.1.2.3', family: 4 }] });
    await assert.rejects(guard.resolveNetworkTarget('rebind.invalid', false));
    const publicGuard = createNetworkGuard({ lookup: async () => [{ address: '203.0.113.10', family: 4 }] });
    assert.equal((await publicGuard.resolveNetworkTarget('example.invalid', false)).address, '203.0.113.10');

    assert.match(source, /webRequest\.onBeforeRequest\(\{\s*urls:\s*\['http:\/\/\*\/\*', 'https:\/\/\*\/\*'\]\s*\}/);
    assert.match(source, /await resolveNetworkTarget\(parsed\.hostname, false\)/);
    assert.match(source, /!IS_PACKAGED_BUILD && process\.env\.FREAKYIPTV_E2E === '1' && isLoopbackHostname\(parsed\.hostname\)/);
    assert.match(source, /localMedia\.isTrusted\(details\.url\)/);
    assert.doesNotMatch(source, /options\.allowPrivateNetwork/);
    assert.match(source, /registerTrustedHandle\('start-playback-relay'/);
  });

  it('caps decompressed playlist and EPG bodies', async () => {
    const { decodeTextBody } = requireFromProject('./electron/textDownload.cjs');
    const bomb = gzipSync(Buffer.alloc(4 * 1024 * 1024, 0x41));
    await assert.rejects(decodeTextBody(bomb, 'gzip', 1024 * 1024), (error: { code?: string }) => error.code === 'too-large');
    assert.equal((await decodeTextBody(gzipSync(Buffer.from('#EXTM3U')), '')).toString('utf8'), '#EXTM3U');
  });

  it('redacts stream URLs before logging and enables the complete Discord presence by default', () => {
    const mainSource = readHostSource();
    const settingsStoreSource = readProjectFile('src/hooks/useSettingsStore.ts');
    const playerSource = readProjectFile('src/components/VideoPlayer.tsx');

    assert.doesNotMatch(mainSource, /console\.\w+\([^\n]*details\.url/);
    assert.doesNotMatch(mainSource, /console\.\w+\([^\n]*(?:sourceUrl|relayUrl|inputUrl|playlistUrl)/);
    assert.doesNotMatch(mainSource, /Starting low CPU relay for:\s*\$\{url\}/);
    assert.match(mainSource, /enabled:\s*appSettings\?\.discordRpcEnabled \?\? true,\s*showChannel/);
    assert.doesNotMatch(playerSource, /proxy for URL/);
    assert.match(mainSource, /discordRpcEnabled: true/);
    assert.match(mainSource, /discordShowProgram: true/);
    assert.match(settingsStoreSource, /discordShowProgram, setDiscordShowProgram\] = useState\(true\)/);
    assert.match(mainSource, /DiscordArtworkPreferenceVersion/);
    assert.match(mainSource, /discordShowArtwork:\s*true/);
    assert.match(settingsStoreSource, /discordShowArtwork, setDiscordShowArtwork\] = useState\(true\)/);
  });

  it('uses OS-backed settings encryption and only blocks suspension during playback', () => {
    const mainSource = readProjectFile('main.cjs');
    const playerSource = readProjectFile('src/components/VideoPlayer.tsx');
    const secretSource = readProjectFile('electron/secretStorage.cjs');

    assert.match(secretSource, /safeStorage\.encryptStringAsync/);
    assert.match(secretSource, /safeStorage\.decryptStringAsync/);
    assert.doesNotMatch(secretSource, /safeStorage\.(?:encryptString|decryptString)\(/);
    assert.match(mainSource, /createSecretStorage\(\{/);
    assert.match(mainSource, /createSettingsStore\(\{[\s\S]*?secretStorage,/);
    assert.match(readProjectFile('electron/settingsStore.cjs'), /encodePlaylistSettings\(settings, encrypt\)/);
    assert.doesNotMatch(readProjectFile('electron/dataWorker.cjs'), /safeStorage|createSecretStorage/);
    assert.match(mainSource, /registerTrustedHandle\('set-playback-active'/);
    assert.match(playerSource, /setPlaybackActive\(true\)/);
    assert.match(playerSource, /setPlaybackActive\(false\)/);
  });

  it('uses trusted native window controls for fullscreen and Picture-in-Picture return', () => {
    const mainSource = readProjectFile('main.cjs');
    const preloadSource = readProjectFile('preload.cjs');
    const playerSource = readProjectFile('src/components/VideoPlayer.tsx');

    assert.match(mainSource, /registerTrustedHandle\('set-window-fullscreen'/);
    assert.match(mainSource, /registerTrustedHandle\('focus-app-window'/);
    assert.match(preloadSource, /setWindowFullscreen/);
    assert.match(preloadSource, /focusAppWindow/);
    assert.match(playerSource, /enterpictureinpicture/);
    assert.match(playerSource, /leavepictureinpicture/);
    assert.match(playerSource, /Return broadcast to app/);
  });

  it('keeps bug reporting on GitHub without an in-app report surface', () => {
    const mainSource = readProjectFile('main.cjs');
    const preloadSource = readProjectFile('preload.cjs');
    const aboutSource = readProjectFile('src/components/AboutTab.tsx');
    const typesSource = readProjectFile('src/types.ts');
    const packageJson = JSON.parse(readProjectFile('package.json')) as {
      dependencies?: Record<string, string>;
      repository?: { url?: string };
      bugs?: { url?: string };
      homepage?: string;
    };

    const { PROJECT_URL } = requireFromProject('./electron/updateService.cjs');
    assert.equal(PROJECT_URL, 'https://github.com/guirosmaninho/freaky-iptv');
    assert.match(mainSource, /const NEW_ISSUE_URL = `\$\{PROJECT_URL\}\/issues\/new`/);
    assert.match(mainSource, /ALLOWED_EXTERNAL_URLS = new Set\(\[PROJECT_URL, NEW_ISSUE_URL, GITHUB_RELEASES_URL, PRIVACY_POLICY_URL\]\)/);
    assert.doesNotMatch(mainSource, /startsWith\(['"]https:\/\/github\.com\//);
    assert.doesNotMatch(mainSource, /BUG_REPORT_WEBHOOK_URL|submit-bug-report|postDiscordWebhook/);
    assert.doesNotMatch(preloadSource, /submitBugReport/);
    assert.doesNotMatch(typesSource, /BugReportRequest|BugReportResult|submitBugReport/);
    assert.doesNotMatch(aboutSource, /freaky-iptv-dev|support Discord|<form/);
    assert.doesNotMatch(aboutSource, /Report a bug|Create GitHub issue|NEW_ISSUE_URL/);
    assert.equal(packageJson.dependencies?.dotenv, undefined);
    assert.equal(packageJson.repository?.url, 'https://github.com/guirosmaninho/freaky-iptv.git');
    assert.equal(packageJson.bugs?.url, 'https://github.com/guirosmaninho/freaky-iptv/issues');
    assert.equal(packageJson.homepage, 'https://github.com/guirosmaninho/freaky-iptv#readme');
  });

  it('ships a restrictive CSP and keeps native helpers unpacked from ASAR', () => {
    const html = readProjectFile('index.html');
    const mainSource = readProjectFile('main.cjs');
    const packageJson = JSON.parse(readProjectFile('package.json')) as {
      build?: { asar?: boolean; asarUnpack?: string[] };
    };

    assert.match(html, /Content-Security-Policy/);
    assert.match(html, /object-src 'none'/);
    assert.match(mainSource, /Content-Security-Policy'[\s\S]*frame-ancestors 'none'/);
    assert.match(html, /worker-src 'self' blob:/);
    assert.doesNotMatch(html, /ws:\/\/localhost/);
    assert.ok(packageJson.build?.asarUnpack?.includes('electron/dataWorker.cjs'));
    assert.equal(packageJson.build?.asar, true);
    assert.ok(packageJson.build?.asarUnpack?.includes('native-runtime-package/**'));
  });

  it('uses the FreakyIPTV data directory and exposes bounded media and backup IPC', () => {
    const mainSource = readProjectFile('main.cjs');
    const preloadSource = readProjectFile('preload.cjs');

    assert.match(mainSource, /resolvePlatformDirectories\(/);
    assert.match(mainSource, /getNativeRuntimePath\(/);
    assert.match(mainSource, /migrateLegacyData\(/);
    assert.match(mainSource, /registerTrustedHandle\('export-backup'/);
    assert.match(mainSource, /registerTrustedHandle\('import-backup'/);
    assert.match(mainSource, /registerTrustedHandle\('capture-playback-frame'/);
    assert.match(mainSource, /registerTrustedHandle\('start-source-recording'/);
    assert.match(mainSource, /registerTrustedHandle\('get-recording-thumbnail'/);
    assert.match(mainSource, /registerTrustedHandle\('fetch-media-artwork'/);
    assert.match(mainSource, /MAX_MEDIA_ARTWORK_BYTES/);
    assert.match(mainSource, /detectArtworkMimeType\(/);
    assert.match(mainSource, /notification\.once\('failed', showFallback\)/);
    assert.match(mainSource, /registerTrustedHandle\('start-playback-relay'/);
    assert.match(mainSource, /registerTrustedHandle\('stop-playback-relay'/);
    assert.match(mainSource, /registerTrustedHandle\('get-playback-relay-traffic'/);
    assert.match(mainSource, /registerTrustedHandle\('copy-statistics-card'/);
    assert.match(mainSource, /registerTrustedHandle\('save-statistics-card'/);
    assert.doesNotMatch(mainSource, /registerTrustedHandle\('begin-playback-recording'/);
    assert.match(mainSource, /registerTrustedHandle\('copy-text'/);
    assert.match(readProjectFile('electron/proxyService.cjs'), /return \{ ok: true, url: trustedUrl, proxyId: proxy\.id \}/);
    assert.match(preloadSource, /exportBackup/);
    assert.match(preloadSource, /capturePlaybackFrame/);
    assert.match(preloadSource, /getRecordingThumbnail/);
    assert.match(preloadSource, /fetchMediaArtwork/);
    assert.match(preloadSource, /startPlaybackRelay/);
    assert.match(preloadSource, /stopPlaybackRelay/);
    assert.match(preloadSource, /copyStatisticsCard/);
    assert.match(preloadSource, /saveStatisticsCard/);
    assert.match(preloadSource, /onRecordingStateChange/);
    assert.doesNotMatch(preloadSource, /discord\.com\/api\/webhooks/);
    assert.doesNotMatch(readProjectFile('src/components/AboutTab.tsx'), /discord\.com\/api\/webhooks/);
  });
});
