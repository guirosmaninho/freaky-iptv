const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const scriptPath = path.join(root, 'website', 'script.js');
const htmlPath = path.join(root, 'website', 'index.html');
const nginxPath = path.join(root, 'website', 'nginx.conf');

function loadWebsiteScript() {
  const source = fs.readFileSync(scriptPath, 'utf8');
  const context = {
    URL,
    Date,
    setTimeout,
    clearTimeout,
    AbortController
  };
  vm.createContext(context);
  vm.runInContext(source, context, { filename: scriptPath });
  return context;
}

function toPlain(value) {
  return value === null || value === undefined ? value : JSON.parse(JSON.stringify(value));
}

function createMemoryStorage() {
  const store = new Map();
  return {
    store,
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)); },
    clear: () => { store.clear(); }
  };
}

const sampleRelease = {
  tag_name: 'v1.2.3',
  draft: false,
  prerelease: false,
  assets: [
    {
      name: 'Freaky-IPTV-1.2.3-mac-arm64.dmg',
      browser_download_url: 'https://github.com/guirosmaninho/freaky-iptv/releases/download/v1.2.3/Freaky-IPTV-1.2.3-mac-arm64.dmg'
    },
    {
      name: 'Freaky-IPTV-1.2.3-mac-arm64.zip',
      browser_download_url: 'https://github.com/guirosmaninho/freaky-iptv/releases/download/v1.2.3/Freaky-IPTV-1.2.3-mac-arm64.zip'
    },
    {
      name: 'Freaky-IPTV-1.2.3-mac-x64.dmg',
      browser_download_url: 'https://github.com/guirosmaninho/freaky-iptv/releases/download/v1.2.3/Freaky-IPTV-1.2.3-mac-x64.dmg'
    },
    {
      name: 'Freaky-IPTV-1.2.3-mac-x64.zip',
      browser_download_url: 'https://github.com/guirosmaninho/freaky-iptv/releases/download/v1.2.3/Freaky-IPTV-1.2.3-mac-x64.zip'
    },
    {
      name: 'Freaky-IPTV-1.2.3-Portable-x64.exe',
      browser_download_url: 'https://github.com/guirosmaninho/freaky-iptv/releases/download/v1.2.3/Freaky-IPTV-1.2.3-Portable-x64.exe'
    },
    {
      name: 'Freaky-IPTV-Setup-1.2.3-x64.exe',
      browser_download_url: 'https://github.com/guirosmaninho/freaky-iptv/releases/download/v1.2.3/Freaky-IPTV-Setup-1.2.3-x64.exe'
    },
    {
      name: 'Freaky-IPTV-Setup-1.2.3-x64.exe.blockmap',
      browser_download_url: 'https://github.com/guirosmaninho/freaky-iptv/releases/download/v1.2.3/Freaky-IPTV-Setup-1.2.3-x64.exe.blockmap'
    },
    {
      name: 'latest.yml',
      browser_download_url: 'https://github.com/guirosmaninho/freaky-iptv/releases/download/v1.2.3/latest.yml'
    }
  ]
};

test('validates trusted GitHub release download URLs strictly', () => {
  const { isTrustedDownloadUrl } = loadWebsiteScript();

  assert.equal(
    isTrustedDownloadUrl('https://github.com/guirosmaninho/freaky-iptv/releases/download/v1.2.3/Freaky-IPTV-Setup-1.2.3-x64.exe'),
    true
  );
  assert.equal(isTrustedDownloadUrl('http://github.com/guirosmaninho/freaky-iptv/releases/download/v1.2.3/app.exe'), false);
  assert.equal(isTrustedDownloadUrl('https://github.com/other/repo/releases/download/v1.2.3/app.exe'), false);
  assert.equal(isTrustedDownloadUrl('https://evil.example/guirosmaninho/freaky-iptv/releases/download/v1.2.3/app.exe'), false);
  assert.equal(isTrustedDownloadUrl('javascript:alert(1)'), false);
  assert.equal(isTrustedDownloadUrl(''), false);
});

test('selects direct installer assets and ignores portable, zip, blockmap, and untrusted assets', () => {
  const { selectReleaseDownloads } = loadWebsiteScript();
  const parsed = selectReleaseDownloads(sampleRelease);

  assert.deepEqual(toPlain(parsed), {
    tagName: 'v1.2.3',
    downloads: {
      'win-x64': 'https://github.com/guirosmaninho/freaky-iptv/releases/download/v1.2.3/Freaky-IPTV-Setup-1.2.3-x64.exe',
      'mac-arm64': 'https://github.com/guirosmaninho/freaky-iptv/releases/download/v1.2.3/Freaky-IPTV-1.2.3-mac-arm64.dmg',
      'mac-x64': 'https://github.com/guirosmaninho/freaky-iptv/releases/download/v1.2.3/Freaky-IPTV-1.2.3-mac-x64.dmg'
    }
  });

  assert.equal(selectReleaseDownloads({ ...sampleRelease, draft: true }), null);
  assert.equal(selectReleaseDownloads({ ...sampleRelease, prerelease: true }), null);
  assert.equal(
    selectReleaseDownloads({
      tag_name: 'v1.2.3',
      assets: [{ name: 'Freaky-IPTV-Setup-1.2.3-x64.exe', browser_download_url: 'https://evil.example/file.exe' }]
    }),
    null
  );
});

test('detects Windows, macOS architectures, uncertain macOS browsers, iPadOS, mobile, and Linux', async () => {
  const { detectDeviceTarget } = loadWebsiteScript();

  assert.deepEqual(
    toPlain(await detectDeviceTarget({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
      platform: 'Win32',
      maxTouchPoints: 10
    })),
    { kind: 'direct', id: 'win-x64', os: 'windows', arch: 'x64' }
  );

  assert.deepEqual(
    toPlain(await detectDeviceTarget({
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
      platform: 'MacIntel',
      maxTouchPoints: 0,
      userAgentData: {
        platform: 'macOS',
        mobile: false,
        getHighEntropyValues: async () => ({ platform: 'macOS', architecture: 'arm' })
      }
    })),
    { kind: 'direct', id: 'mac-arm64', os: 'macos', arch: 'arm64' }
  );

  assert.deepEqual(
    toPlain(await detectDeviceTarget({
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
      platform: 'MacIntel',
      maxTouchPoints: 0,
      userAgentData: {
        platform: 'macOS',
        mobile: false,
        getHighEntropyValues: async () => ({ platform: 'macOS', architecture: 'x86' })
      }
    })),
    { kind: 'direct', id: 'mac-x64', os: 'macos', arch: 'x64' }
  );

  assert.deepEqual(
    toPlain(await detectDeviceTarget({
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15',
      platform: 'MacIntel',
      maxTouchPoints: 0
    })),
    { kind: 'mac-choose', os: 'macos', arch: 'unknown' }
  );

  assert.deepEqual(
    toPlain(await detectDeviceTarget({
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15',
      platform: 'MacIntel',
      maxTouchPoints: 5
    })),
    { kind: 'unsupported', os: 'mobile' }
  );

  assert.deepEqual(
    toPlain(await detectDeviceTarget({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
      maxTouchPoints: 5
    })),
    { kind: 'unsupported', os: 'mobile' }
  );

  assert.deepEqual(
    toPlain(await detectDeviceTarget({
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
      platform: 'Linux x86_64',
      maxTouchPoints: 0
    })),
    { kind: 'unsupported', os: 'other' }
  );
});

test('resolves download plans for each target and falls back safely when assets are missing', () => {
  const { selectReleaseDownloads, resolveDownloadPlan } = loadWebsiteScript();
  const parsed = selectReleaseDownloads(sampleRelease);

  const winPlan = resolveDownloadPlan({ kind: 'direct', id: 'win-x64' }, parsed);
  assert.equal(winPlan.mode, 'direct');
  assert.equal(winPlan.primaryUrl, parsed.downloads['win-x64']);
  assert.equal(winPlan.heroLabel, 'Download for Windows');
  assert.equal(winPlan.altLink, null);

  const armPlan = resolveDownloadPlan({ kind: 'direct', id: 'mac-arm64' }, parsed);
  assert.equal(armPlan.mode, 'direct');
  assert.equal(armPlan.primaryUrl, parsed.downloads['mac-arm64']);
  assert.equal(armPlan.altLink.href, parsed.downloads['mac-x64']);

  const choosePlan = resolveDownloadPlan({ kind: 'mac-choose' }, parsed);
  assert.equal(choosePlan.mode, 'mac-choose');
  assert.equal(choosePlan.arm64Url, parsed.downloads['mac-arm64']);
  assert.equal(choosePlan.x64Url, parsed.downloads['mac-x64']);

  const partialMac = { tagName: 'v1.2.3', downloads: { 'win-x64': '', 'mac-arm64': parsed.downloads['mac-arm64'], 'mac-x64': '' } };
  assert.deepEqual(toPlain(resolveDownloadPlan({ kind: 'mac-choose' }, partialMac)), { mode: 'fallback' });
  assert.deepEqual(toPlain(resolveDownloadPlan({ kind: 'unsupported' }, parsed)), { mode: 'fallback' });
  assert.deepEqual(toPlain(resolveDownloadPlan({ kind: 'direct', id: 'win-x64' }, null)), { mode: 'fallback' });
});

test('caches release responses, rejects tampered cache entries, and handles API errors gracefully', async () => {
  const { fetchLatestRelease } = loadWebsiteScript();
  const storage = createMemoryStorage();
  let fetchCount = 0;
  const mockFetch = async () => {
    fetchCount += 1;
    return { ok: true, json: async () => sampleRelease };
  };

  const first = await fetchLatestRelease({ fetchImpl: mockFetch, storage, now: 1000 });
  assert.equal(fetchCount, 1);
  assert.equal(first.tagName, 'v1.2.3');

  const second = await fetchLatestRelease({ fetchImpl: mockFetch, storage, now: 2000 });
  assert.equal(fetchCount, 1);
  assert.equal(second.downloads['win-x64'], first.downloads['win-x64']);

  const [cacheKey] = [...storage.store.keys()];
  assert.ok(cacheKey, 'Expected release response to be stored in sessionStorage');
  storage.setItem(
    cacheKey,
    JSON.stringify({
      tagName: 'v9.9.9',
      fetchedAt: 2500,
      downloads: { 'win-x64': 'https://evil.example/malware.exe', 'mac-arm64': '', 'mac-x64': '' }
    })
  );
  const afterTamper = await fetchLatestRelease({ fetchImpl: mockFetch, storage, now: 3000 });
  assert.equal(fetchCount, 2);
  assert.equal(afterTamper.tagName, 'v1.2.3');

  const expired = await fetchLatestRelease({ fetchImpl: mockFetch, storage, now: 3000 + 20 * 60 * 1000 });
  assert.equal(fetchCount, 3);
  assert.equal(expired.tagName, 'v1.2.3');

  const failed = await fetchLatestRelease({
    fetchImpl: async () => ({ ok: false, status: 403 }),
    storage: createMemoryStorage(),
    now: 4000
  });
  assert.equal(failed, null);
});

test('website nginx CSP permits GitHub API requests and HTML keeps static release fallback links', () => {
  const nginx = fs.readFileSync(nginxPath, 'utf8');
  const html = fs.readFileSync(htmlPath, 'utf8');

  assert.match(nginx, /connect-src\s+'self'\s+https:\/\/api\.github\.com;/);
  assert.match(html, /data-download-cta="header"[^>]*href="https:\/\/github\.com\/guirosmaninho\/freaky-iptv\/releases\/latest"/);
  assert.match(html, /data-download-cta="hero"[^>]*href="https:\/\/github\.com\/guirosmaninho\/freaky-iptv\/releases\/latest"/);
  assert.match(html, /data-download-cta="final"[^>]*href="https:\/\/github\.com\/guirosmaninho\/freaky-iptv\/releases\/latest"/);
  assert.match(html, /id="mac-download-dialog"/);
});
