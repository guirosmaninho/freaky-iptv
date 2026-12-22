const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const scriptPath = path.join(root, 'website', 'script.js');
const htmlPath = path.join(root, 'website', 'index.html');
const websiteDir = path.join(root, 'website');
const nginxPath = path.join(websiteDir, 'nginx.conf');
const staticHeadersPath = path.join(websiteDir, 'nginx', 'freaky-static-headers.conf');
const publicPages = ['index.html', 'privacy.html', 'pt.html', 'open-source-iptv-player.html', 'm3u-player.html', 'xmltv-guide.html'];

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
  const headers = fs.readFileSync(staticHeadersPath, 'utf8');
  const html = fs.readFileSync(htmlPath, 'utf8');

  assert.match(headers, /connect-src\s+'self'\s+https:\/\/api\.github\.com;/);
  assert.match(html, /data-download-cta="header"[^>]*href="https:\/\/github\.com\/guirosmaninho\/freaky-iptv\/releases\/latest"/);
  assert.match(html, /data-download-cta="hero"[^>]*href="https:\/\/github\.com\/guirosmaninho\/freaky-iptv\/releases\/latest"/);
  assert.match(html, /data-download-cta="final"[^>]*href="https:\/\/github\.com\/guirosmaninho\/freaky-iptv\/releases\/latest"/);
  assert.match(html, /id="mac-download-dialog"/);
});

function readPage(name) {
  return fs.readFileSync(path.join(websiteDir, name), 'utf8');
}

function localAssetReferences(html) {
  const refs = new Set();
  for (const match of html.matchAll(/(?:src|href|srcset)="([^"]+)"/g)) {
    for (const candidate of match[1].split(',')) {
      const url = candidate.trim().split(/\s+/)[0];
      if (/^(?:\/)?assets\//.test(url)) refs.add(url.replace(/^\//, ''));
    }
  }
  return [...refs];
}

test('public pages reference existing modern image assets with explicit dimensions', () => {
  for (const page of publicPages) {
    const html = readPage(page);
    for (const ref of localAssetReferences(html)) {
      assert.ok(fs.existsSync(path.join(websiteDir, ref)), `${page} references missing ${ref}`);
      assert.doesNotMatch(ref, /app-previews\/[a-z]+\.png$|assets\/cat\.png$/, `${page} still references a full-size PNG: ${ref}`);
    }
    for (const img of html.match(/<img\b[^>]*>/g) || []) {
      assert.match(img, /\bwidth="\d+"/, `${page}: ${img} lacks width`);
      assert.match(img, /\bheight="\d+"/, `${page}: ${img} lacks height`);
    }
  }
  const index = readPage('index.html');
  assert.match(index, /<source type="image\/avif" srcset="assets\/app-previews\/home-1440\.avif 1440w, assets\/app-previews\/home-2880\.avif 2880w"/);
  for (const screen of ['home', 'live', 'guide', 'stats']) {
    for (const width of [1440, 2880]) {
      for (const format of ['avif', 'webp']) {
        const file = path.join(websiteDir, 'assets', 'app-previews', `${screen}-${width}.${format}`);
        assert.ok(fs.statSync(file).size < 150 * 1024, `${file} should stay small`);
      }
    }
  }
  assert.equal(fs.existsSync(path.join(websiteDir, 'admin', 'cat.png')), false, 'admin logo is copied from assets/ at build time');
  assert.match(fs.readFileSync(path.join(websiteDir, 'telemetry-server', 'Dockerfile'), 'utf8'), /COPY[^\n]*assets\/cat\.png \.\/admin\/cat\.png/);
});

test('the site image contains every stylesheet, script and font the pages load', () => {
  const copied = fs.readFileSync(path.join(websiteDir, 'Dockerfile'), 'utf8').match(/^COPY [^\n]*\*\.html ([^\n]*) \/usr\/share\/nginx\/html\/$/m);
  assert.ok(copied, 'Dockerfile copies the static files');
  const files = copied[1].split(/\s+/);
  for (const page of publicPages) {
    for (const [, ref] of readPage(page).matchAll(/(?:src|href)="\/([^"/]+\.(?:css|js))"/g)) {
      assert.ok(files.includes(ref), `${page} loads ${ref}, which the Dockerfile does not copy`);
    }
  }
  for (const [, font] of readPage('styles.css').matchAll(/url\(\/(assets\/fonts\/[^)]+)\)/g)) {
    assert.ok(fs.existsSync(path.join(websiteDir, font)), `styles.css references missing ${font}`);
  }
});

test('hreflang alternates are reciprocal and Open Graph metadata is valid', () => {
  const alternates = (html) => Object.fromEntries(
    [...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/g)].map(m => [m[1], m[2]])
  );
  const enPage = alternates(readPage('open-source-iptv-player.html'));
  const ptPage = alternates(readPage('pt.html'));
  assert.deepEqual(enPage, ptPage);
  assert.equal(enPage['pt-PT'], 'https://freakyiptv.guirosmaninho.com/pt');
  assert.equal(enPage.en, 'https://freakyiptv.guirosmaninho.com/open-source-iptv-player');
  assert.ok(enPage['x-default']);
  assert.deepEqual(alternates(readPage('index.html')), {}, 'the homepage has no Portuguese translation');

  for (const page of publicPages.filter(name => name !== 'privacy.html')) {
    const html = readPage(page);
    for (const [, locale] of html.matchAll(/property="og:locale(?::alternate)?" content="([^"]+)"/g)) {
      assert.match(locale, /^[a-z]{2}_[A-Z]{2}$/, `${page}: invalid og:locale ${locale}`);
    }
    assert.match(html, /<meta name="twitter:image" content="https:\/\/[^"]+og-testcard\.png">/, `${page} lacks twitter:image`);
  }
  const pt = readPage('pt.html');
  assert.match(pt, /<html lang="pt-PT">/);
  assert.doesNotMatch(pt, /aria-label="Main navigation"/);
});

test('nginx trusts Cloudflare client headers only from configured peers and logs no addresses', () => {
  const nginx = fs.readFileSync(nginxPath, 'utf8');
  const logFormat = nginx.match(/log_format freaky_privacy ([^;]+);/);
  assert.ok(logFormat);
  assert.doesNotMatch(logFormat[1], /remote_addr|http_user_agent|http_referer|x_forwarded_for|\$request\b|\$args|\$request_uri/);
  assert.match(nginx, /access_log \/var\/log\/nginx\/access\.log freaky_privacy;/);
  assert.doesNotMatch(nginx, /proxy_set_header CF-Connecting-IP \$http_cf_connecting_ip;/);
  assert.match(nginx, /geo \$remote_addr \$freaky_trusted_proxy \{[^}]*default 0;/);
  assert.match(nginx, /proxy_set_header CF-Connecting-IP \$freaky_client_ip;/);
  assert.match(nginx, /location \/api\/v1\/telemetry\/ \{\s*access_log off;/);
  const headers = fs.readFileSync(staticHeadersPath, 'utf8');
  for (const header of ['Strict-Transport-Security', 'Permissions-Policy', 'Cache-Control', 'X-Content-Type-Options']) {
    assert.match(headers, new RegExp(`add_header ${header} `));
  }
});

test('container images are pinned to exact versions and digests', () => {
  for (const file of ['Dockerfile', path.join('telemetry-server', 'Dockerfile')]) {
    const from = fs.readFileSync(path.join(websiteDir, file), 'utf8').match(/^FROM (\S+)/m);
    assert.ok(from, `${file} has a FROM line`);
    assert.match(from[1], /:\d+\.\d+\.\d+-alpine\d+\.\d+@sha256:[a-f0-9]{64}$/, `${file} base image is not pinned`);
  }
});

test('public stats polling pauses while the page is hidden', () => {
  const { createVisibilityPoller } = loadWebsiteScript();
  const listeners = [];
  const doc = { visibilityState: 'hidden', addEventListener: (type, fn) => listeners.push([type, fn]) };
  let clock = 0;
  let runs = 0;
  const timers = new Map();
  let nextId = 1;
  const poller = createVisibilityPoller({
    doc,
    task: () => { runs += 1; },
    intervalMs: 60_000,
    now: () => clock,
    setIntervalFn: (fn) => { const id = nextId++; timers.set(id, fn); return id; },
    clearIntervalFn: (id) => { timers.delete(id); }
  });
  const fireVisibility = (state) => { doc.visibilityState = state; listeners.forEach(([type, fn]) => type === 'visibilitychange' && fn()); };

  assert.equal(runs, 0, 'hidden pages do not fetch');
  assert.equal(poller.isRunning(), false);
  fireVisibility('visible');
  assert.equal(runs, 1);
  assert.equal(timers.size, 1);
  clock = 10_000;
  fireVisibility('hidden');
  assert.equal(timers.size, 0);
  fireVisibility('visible');
  assert.equal(runs, 1, 'fresh data is not refetched on quick tab switches');
  clock = 75_000;
  fireVisibility('hidden');
  fireVisibility('visible');
  assert.equal(runs, 2, 'stale data refreshes when the tab becomes visible');
  poller.stop();
  assert.equal(timers.size, 0);
});
