const RELEASE_REPO = 'guirosmaninho/freaky-iptv';
const RELEASES_PAGE_URL = `https://github.com/${RELEASE_REPO}/releases/latest`;
const LATEST_RELEASE_API_URL = `https://api.github.com/repos/${RELEASE_REPO}/releases/latest`;
const RELEASE_CACHE_KEY = 'freaky-iptv:latest-release:v1';
const RELEASE_CACHE_TTL_MS = 15 * 60 * 1000;
const RELEASE_FETCH_TIMEOUT_MS = 5000;
const CLICK_WAIT_TIMEOUT_MS = 2500;
const PUBLIC_STATS_POLL_MS = 60 * 1000;
const PREVIEW_SCREENS = ['home', 'live', 'guide', 'stats'];

function previewSrcset(screen, format) {
  const base = `assets/app-previews/${screen}`;
  return `${base}-1440.${format} 1440w, ${base}-2880.${format} 2880w`;
}

// Runs `task` immediately and then every `intervalMs`, but only while the document is
// visible. Hidden tabs stop polling; returning to the tab refreshes stale data at once.
function createVisibilityPoller({ doc, task, intervalMs, now = () => Date.now(), setIntervalFn = setInterval, clearIntervalFn = clearInterval }) {
  let timer = null;
  let lastRunAt = null;
  const run = () => {
    lastRunAt = now();
    task();
  };
  const start = () => {
    if (timer !== null) return;
    if (lastRunAt === null || now() - lastRunAt >= intervalMs) run();
    timer = setIntervalFn(run, intervalMs);
  };
  const stop = () => {
    if (timer !== null) clearIntervalFn(timer);
    timer = null;
  };
  const sync = () => {
    if (doc.visibilityState === 'hidden') stop();
    else start();
  };
  doc.addEventListener('visibilitychange', sync);
  sync();
  return { stop, isRunning: () => timer !== null };
}

function isTrustedDownloadUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname === 'github.com' &&
      parsed.pathname.startsWith(`/${RELEASE_REPO}/releases/download/`)
    );
  } catch {
    return false;
  }
}

function selectReleaseDownloads(releaseData) {
  if (
    !releaseData ||
    typeof releaseData !== 'object' ||
    releaseData.draft === true ||
    releaseData.prerelease === true ||
    !Array.isArray(releaseData.assets)
  ) {
    return null;
  }
  const assets = releaseData.assets.filter(
    (asset) => asset && typeof asset.name === 'string' && isTrustedDownloadUrl(asset.browser_download_url)
  );
  const findAsset = (patterns) => {
    for (const pattern of patterns) {
      const match = assets.find((asset) => pattern.test(asset.name));
      if (match) return match.browser_download_url;
    }
    return '';
  };

  const downloads = {
    'win-x64': findAsset([/^Freaky[- ]IPTV-Setup-.*-x64\.exe$/i, /^Freaky[- ]IPTV-Setup-.*\.exe$/i]),
    'mac-arm64': findAsset([/^Freaky[- ]IPTV-.*-mac-arm64\.dmg$/i]),
    'mac-x64': findAsset([/^Freaky[- ]IPTV-.*-mac-x64\.dmg$/i])
  };

  if (!downloads['win-x64'] && !downloads['mac-arm64'] && !downloads['mac-x64']) {
    return null;
  }

  const tagName = typeof releaseData.tag_name === 'string' ? releaseData.tag_name.trim() : '';
  return { tagName, downloads };
}

function readCachedRelease(storage, now = Date.now()) {
  if (!storage) return null;
  try {
    const raw = storage.getItem(RELEASE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.fetchedAt !== 'number' || now - parsed.fetchedAt > RELEASE_CACHE_TTL_MS) {
      return null;
    }
    const downloads = parsed.downloads;
    if (!downloads || typeof downloads !== 'object') return null;
    const validated = {
      'win-x64': isTrustedDownloadUrl(downloads['win-x64']) ? downloads['win-x64'] : '',
      'mac-arm64': isTrustedDownloadUrl(downloads['mac-arm64']) ? downloads['mac-arm64'] : '',
      'mac-x64': isTrustedDownloadUrl(downloads['mac-x64']) ? downloads['mac-x64'] : ''
    };
    if (!validated['win-x64'] && !validated['mac-arm64'] && !validated['mac-x64']) {
      return null;
    }
    return {
      tagName: typeof parsed.tagName === 'string' ? parsed.tagName : '',
      downloads: validated
    };
  } catch {
    return null;
  }
}

function writeCachedRelease(storage, release, now = Date.now()) {
  if (!storage || !release) return;
  try {
    storage.setItem(
      RELEASE_CACHE_KEY,
      JSON.stringify({
        tagName: release.tagName,
        downloads: release.downloads,
        fetchedAt: now
      })
    );
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

async function detectDeviceTarget(nav = typeof navigator !== 'undefined' ? navigator : {}) {
  const userAgent = String(nav?.userAgent || '');
  const platform = String(nav?.platform || '');
  const maxTouchPoints = Number(nav?.maxTouchPoints || 0);
  const uaData = nav?.userAgentData;

  let hintsPlatform = typeof uaData?.platform === 'string' ? uaData.platform : '';
  let hintsArch = '';
  const hintsMobile = typeof uaData?.mobile === 'boolean' ? uaData.mobile : null;

  if (uaData && typeof uaData.getHighEntropyValues === 'function') {
    try {
      const highEntropy = await uaData.getHighEntropyValues(['architecture', 'platform']);
      if (typeof highEntropy?.platform === 'string' && highEntropy.platform) {
        hintsPlatform = highEntropy.platform;
      }
      if (typeof highEntropy?.architecture === 'string' && highEntropy.architecture) {
        hintsArch = highEntropy.architecture.toLowerCase();
      }
    } catch {
      // Fall back to low-entropy signals if high-entropy hints are unavailable.
    }
  }

  const isIPadDesktopMode = (/^Mac/i.test(platform) || /Macintosh/i.test(userAgent)) && maxTouchPoints > 1;
  const isMobileUa = /Android|iPhone|iPad|iPod|Mobile/i.test(userAgent);
  if (hintsMobile === true || isIPadDesktopMode || isMobileUa) {
    return { kind: 'unsupported', os: 'mobile' };
  }

  if (/^Windows$/i.test(hintsPlatform) || /Windows/i.test(userAgent) || /^Win/i.test(platform)) {
    return { kind: 'direct', id: 'win-x64', os: 'windows', arch: 'x64' };
  }

  if (/^macOS$/i.test(hintsPlatform) || /Macintosh|Mac OS X/i.test(userAgent) || /^Mac/i.test(platform)) {
    if (hintsArch === 'arm' || hintsArch === 'arm64') {
      return { kind: 'direct', id: 'mac-arm64', os: 'macos', arch: 'arm64' };
    }
    if (hintsArch === 'x86' || hintsArch === 'x86_64' || hintsArch === 'x64') {
      return { kind: 'direct', id: 'mac-x64', os: 'macos', arch: 'x64' };
    }
    return { kind: 'mac-choose', os: 'macos', arch: 'unknown' };
  }

  return { kind: 'unsupported', os: 'other' };
}

function resolveDownloadPlan(target, release) {
  if (!target || !release || !release.downloads) {
    return { mode: 'fallback' };
  }

  const version = release.tagName ? ` ${release.tagName}` : '';

  if (target.kind === 'direct') {
    const primaryUrl = release.downloads[target.id];
    if (!primaryUrl) return { mode: 'fallback' };

    if (target.id === 'win-x64') {
      return {
        mode: 'direct',
        primaryUrl,
        heroLabel: 'Download for Windows',
        finalLabel: 'Download for Windows',
        headerLabel: 'Download',
        headerAriaLabel: 'Download Freaky IPTV for Windows',
        metaSummary: `Windows x64${version}`,
        altLink: null,
        allDownloadsLabel: 'All downloads'
      };
    }

    if (target.id === 'mac-arm64') {
      return {
        mode: 'direct',
        primaryUrl,
        heroLabel: 'Download for macOS',
        finalLabel: 'Download for macOS',
        headerLabel: 'Download',
        headerAriaLabel: 'Download Freaky IPTV for macOS (Apple Silicon)',
        metaSummary: `Apple Silicon${version}`,
        altLink: release.downloads['mac-x64']
          ? { label: 'Intel Mac', href: release.downloads['mac-x64'] }
          : null,
        allDownloadsLabel: 'All downloads'
      };
    }

    if (target.id === 'mac-x64') {
      return {
        mode: 'direct',
        primaryUrl,
        heroLabel: 'Download for macOS',
        finalLabel: 'Download for macOS',
        headerLabel: 'Download',
        headerAriaLabel: 'Download Freaky IPTV for macOS (Intel)',
        metaSummary: `Intel${version}`,
        altLink: release.downloads['mac-arm64']
          ? { label: 'Apple Silicon', href: release.downloads['mac-arm64'] }
          : null,
        allDownloadsLabel: 'All downloads'
      };
    }
  }

  if (target.kind === 'mac-choose') {
    const arm64Url = release.downloads['mac-arm64'];
    const x64Url = release.downloads['mac-x64'];
    if (!arm64Url || !x64Url) return { mode: 'fallback' };

    return {
      mode: 'mac-choose',
      arm64Url,
      x64Url,
      heroLabel: 'Download for Apple Silicon',
      finalLabel: 'Download for Apple Silicon',
      altButtonLabel: 'Download for Intel Mac',
      headerLabel: 'Download',
      headerAriaLabel: 'Choose macOS download (Apple Silicon or Intel)',
      metaSummary: `macOS${version}`,
      allDownloadsLabel: 'All downloads'
    };
  }

  return { mode: 'fallback' };
}

async function fetchLatestRelease(options = {}) {
  const storage = options.storage !== undefined
    ? options.storage
    : (typeof sessionStorage !== 'undefined' ? sessionStorage : null);
  const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  const now = options.now || Date.now();

  const cached = readCachedRelease(storage, now);
  if (cached) return cached;
  if (!fetchImpl) return null;

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), RELEASE_FETCH_TIMEOUT_MS) : null;

  try {
    const response = await fetchImpl(LATEST_RELEASE_API_URL, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: controller?.signal
    });
    if (!response || !response.ok) return null;
    const data = await response.json();
    const release = selectReleaseDownloads(data);
    if (release) {
      writeCachedRelease(storage, release, now);
    }
    return release;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function setLinkLabel(anchor, text, arrow) {
  anchor.textContent = arrow ? `${text} ` : text;
  if (!arrow) return;
  const glyph = document.createElement('span');
  glyph.setAttribute('aria-hidden', 'true');
  glyph.textContent = arrow;
  anchor.append(glyph);
}

function renderDownloadMeta(container, plan) {
  if (!container) return;
  container.textContent = '';

  const summary = document.createElement('span');
  summary.textContent = plan.metaSummary;
  container.append(summary);

  const appendLink = (label, href) => {
    const link = document.createElement('a');
    link.href = href;
    link.textContent = label;
    container.append(link);
  };

  if (plan.altLink) appendLink(plan.altLink.label, plan.altLink.href);
  appendLink(plan.allDownloadsLabel, RELEASES_PAGE_URL);
  container.hidden = false;
}

function initDirectDownloads() {
  const headerCta = document.querySelector('[data-download-cta="header"]');
  const heroCta = document.querySelector('[data-download-cta="hero"]');
  const finalCta = document.querySelector('[data-download-cta="final"]');
  const altButtons = document.querySelectorAll('[data-download-mac-alt]');
  const metaContainer = document.querySelector('[data-download-meta]');
  const dialog = document.querySelector('#mac-download-dialog');
  const arm64Choice = dialog?.querySelector('[data-mac-choice="arm64"]');
  const x64Choice = dialog?.querySelector('[data-mac-choice="x64"]');
  const closeDialogButton = dialog?.querySelector('[data-dialog-close]');

  const state = { ready: false, plan: { mode: 'fallback' } };

  const openMacDialog = () => {
    if (dialog && typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
      return true;
    }
    return false;
  };

  if (dialog) {
    closeDialogButton?.addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
    dialog.querySelectorAll('a[data-mac-choice]').forEach((link) => {
      link.addEventListener('click', () => {
        setTimeout(() => dialog.close(), 0);
      });
    });
  }

  const applyPlan = (plan) => {
    state.plan = plan;
    state.ready = true;

    if (plan.mode === 'direct') {
      if (headerCta) {
        headerCta.href = plan.primaryUrl;
        setLinkLabel(headerCta, plan.headerLabel);
        headerCta.setAttribute('aria-label', plan.headerAriaLabel);
      }
      if (heroCta) {
        heroCta.href = plan.primaryUrl;
        setLinkLabel(heroCta, plan.heroLabel, '↓');
      }
      if (finalCta) {
        finalCta.href = plan.primaryUrl;
        setLinkLabel(finalCta, plan.finalLabel, '↓');
      }
      altButtons.forEach((button) => {
        button.hidden = true;
      });
      renderDownloadMeta(metaContainer, plan);
      return;
    }

    if (plan.mode === 'mac-choose') {
      if (headerCta) {
        headerCta.href = RELEASES_PAGE_URL;
        setLinkLabel(headerCta, plan.headerLabel);
        headerCta.setAttribute('aria-label', plan.headerAriaLabel);
        headerCta.setAttribute('aria-haspopup', 'dialog');
      }
      if (heroCta) {
        heroCta.href = plan.arm64Url;
        setLinkLabel(heroCta, plan.heroLabel, '↓');
      }
      if (finalCta) {
        finalCta.href = plan.arm64Url;
        setLinkLabel(finalCta, plan.finalLabel, '↓');
      }
      altButtons.forEach((button) => {
        button.href = plan.x64Url;
        setLinkLabel(button, plan.altButtonLabel, '↓');
        button.hidden = false;
      });
      if (arm64Choice) arm64Choice.href = plan.arm64Url;
      if (x64Choice) x64Choice.href = plan.x64Url;
      renderDownloadMeta(metaContainer, plan);
    }
  };

  const readyPromise = (async () => {
    const target = await detectDeviceTarget();
    if (target.kind === 'unsupported') {
      applyPlan({ mode: 'fallback' });
      return state.plan;
    }
    const release = await fetchLatestRelease();
    const plan = resolveDownloadPlan(target, release);
    applyPlan(plan);
    return plan;
  })();

  const isPlainPrimaryClick = (event) => (
    event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
  );

  const ctas = [headerCta, heroCta, finalCta].filter(Boolean);
  ctas.forEach((cta) => {
    cta.addEventListener('click', async (event) => {
      if (!isPlainPrimaryClick(event)) return;

      if (state.ready) {
        if (cta === headerCta && state.plan.mode === 'mac-choose') {
          if (openMacDialog()) {
            event.preventDefault();
          }
        }
        return;
      }

      event.preventDefault();
      const plan = await Promise.race([
        readyPromise,
        new Promise((resolve) => setTimeout(() => resolve({ mode: 'fallback' }), CLICK_WAIT_TIMEOUT_MS))
      ]);

      if (plan.mode === 'direct') {
        window.location.assign(plan.primaryUrl);
        return;
      }
      if (plan.mode === 'mac-choose') {
        if (openMacDialog()) return;
      }
      window.location.assign(RELEASES_PAGE_URL);
    });
  });
}

// Shows a value as digit columns that roll to their number. Screen readers get plain text.
function setRollingText(element, text) {
  if (!element || element.dataset.value === text) return;
  const animate = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  element.dataset.value = text;
  if (!animate) {
    element.textContent = text;
    return;
  }
  const plain = document.createElement('span');
  plain.className = 'visually-hidden';
  plain.textContent = text;
  const roll = document.createElement('span');
  roll.className = 'roll';
  roll.setAttribute('aria-hidden', 'true');
  const columns = [];
  for (const character of text) {
    const column = document.createElement('span');
    column.className = 'roll-column';
    const digit = '0123456789'.indexOf(character);
    const glyphs = digit < 0 ? [character === ' ' ? '\u00a0' : character] : [...'0123456789'];
    for (const glyph of glyphs) {
      const cell = document.createElement('i');
      cell.textContent = glyph;
      column.append(cell);
    }
    if (digit > 0) columns.push([column, digit]);
    roll.append(column);
  }
  element.replaceChildren(plain, roll);
  const observer = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    observer.disconnect();
    columns.forEach(([column, digit], index) => {
      column.style.transitionDelay = `${index * 60}ms`;
      column.style.transform = `translateY(-${digit * 10}%)`;
    });
  }, { threshold: 0.6 });
  observer.observe(roll);
}

if (typeof document !== 'undefined') {
  const screenAlts = {
    home: 'Freaky IPTV home screen with example content',
    live: 'Freaky IPTV live TV screen with example channels',
    guide: 'Freaky IPTV programme guide with example programming',
    stats: 'Freaky IPTV statistics screen with example viewing history'
  };
  const buttons = [...document.querySelectorAll('.screen-tab')];
  const screenImage = document.querySelector('#showcase-image');
  const preload = (key) => {
    const image = new Image();
    image.sizes = screenImage.sizes;
    image.srcset = previewSrcset(key, 'webp');
    return image.decode().catch(() => {});
  };
  const showScreen = async (button) => {
    const key = button.dataset.screen;
    if (!PREVIEW_SCREENS.includes(key) || !screenImage || button.classList.contains('active')) return;
    buttons.forEach((item) => { const selected = item === button; item.classList.toggle('active', selected); item.setAttribute('aria-pressed', String(selected)); });
    const picture = screenImage.closest('picture');
    picture?.querySelector('source[type="image/avif"]')?.setAttribute('srcset', previewSrcset(key, 'avif'));
    picture?.querySelector('source[type="image/webp"]')?.setAttribute('srcset', previewSrcset(key, 'webp'));
    screenImage.srcset = previewSrcset(key, 'webp');
    screenImage.src = `assets/app-previews/${key}-1440.webp`;
    screenImage.alt = screenAlts[key];
    document.dispatchEvent(new CustomEvent('freaky:channel', {
      detail: { number: buttons.indexOf(button) + 1, ready: screenImage.decode().catch(() => {}) }
    }));
  };
  buttons.forEach((button, index) => {
    button.addEventListener('click', () => showScreen(button));
    button.addEventListener('pointerenter', () => { preload(button.dataset.screen); }, { once: true });
    // While the remote has focus, arrows step through channels and 1 to 4 tune directly.
    button.addEventListener('keydown', (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
      const next = step ? buttons[(index + step + buttons.length) % buttons.length] : buttons[Number(event.key) - 1];
      if (!next) return;
      event.preventDefault();
      next.focus();
      showScreen(next);
    });
  });

  const siteNav = document.querySelector('#site-nav');
  siteNav?.addEventListener('click', (event) => {
    if (event.target.closest('a') && siteNav.matches(':popover-open')) siteNav.hidePopover();
  });

  const statsSection = document.querySelector('#stats');
  if (statsSection && typeof fetch === 'function') {
    const fmtInt = (n) => Math.round(Number(n) || 0).toLocaleString('en-US');
    const fmtHours = (seconds) => {
      const hrs = (Number(seconds) || 0) / 3600;
      if (hrs >= 1) return `${Math.round(hrs).toLocaleString('en-US')} hours`;
      return `${Math.round((Number(seconds) || 0) / 60).toLocaleString('en-US')} min`;
    };
    const fmtBytes = (bytes) => {
      const value = Number(bytes) || 0;
      if (value >= 1024 ** 4) return `${(value / 1024 ** 4).toFixed(2)} TB`;
      if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GB`;
      if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`;
      if (value >= 1024) return `${Math.round(value / 1024)} KB`;
      return `${value} B`;
    };
    const list = document.querySelector('#stats-list');
    const offline = document.querySelector('#stats-offline');
    const setValue = (selector, text) => setRollingText(document.querySelector(selector), text);
    const loadPublicStats = async () => {
      try {
        const res = await fetch('/api/v1/public/stats', { headers: { Accept: 'application/json' } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (!data || typeof data !== 'object') throw new Error('Unexpected response');
        setValue('#stat-watch-hours', fmtHours(data.totalWatchSeconds));
        setValue('#stat-sessions', fmtInt(data.totalSessions));
        setValue('#stat-users', fmtInt(data.totalUsers));
        setValue('#stat-bytes', fmtBytes(data.totalBytesConsumed));
        document.querySelector('#stat-online-row').hidden = !(data.onlineNow > 0);
        setValue('#stat-online', fmtInt(data.onlineNow));
        list.classList.add('ready');
        list.hidden = false;
        offline.hidden = true;
      } catch {
        // Keep the last numbers if there are any; otherwise say the counters are unavailable.
        if (list.classList.contains('ready')) return;
        list.hidden = true;
        offline.hidden = false;
      }
    };
    createVisibilityPoller({ doc: document, task: loadPublicStats, intervalMs: PUBLIC_STATS_POLL_MS });
  }

  initDirectDownloads();
}
