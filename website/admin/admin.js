(() => {
  const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const THEME_STORAGE_KEY = 'freaky-admin-theme';

  const VIEW_TITLES = {
    overview: 'Overview',
    playback: 'Playback & quality',
    audience: 'Audience & setup',
    features: 'Features',
    crashes: 'Crashes'
  };

  const DAILY_PREFERENCE_KEYS = new Set([
    'has_epg',
    'discord_rpc',
    'live_timeshift_enabled',
    'live_timeshift_disabled',
    'autoplay_last_channel',
    'sidebar_collapsed'
  ]);

  const FEATURE_LABELS = {
    has_epg: 'XMLTV TV Guide configured',
    discord_rpc: 'Discord Rich Presence enabled',
    live_timeshift_enabled: 'Live rewind buffer enabled',
    live_timeshift_disabled: 'Live rewind buffer disabled',
    autoplay_last_channel: 'Autoplay last channel enabled',
    sidebar_collapsed: 'Compact sidebar collapsed',
    pip: 'Picture-in-Picture',
    'recording-completed': 'Recordings completed',
    'recording-failed': 'Recordings failed',
    screenshot: 'Frame captures',
    'backup-export': 'Encrypted backup exports',
    'backup-import': 'Encrypted backup imports',
    reminder: 'Programme reminders',
    'update-check': 'Manual update checks',
    'update-downloaded': 'Updates downloaded',
    'update-release-page': 'Release pages opened',
    'sqlite-recovered': 'SQLite auto-recoveries',
    'timeshift-rewind': 'Live rewind (-10s)',
    'timeshift-pause': 'Live pause (timeshift)',
    'timeshift-go-live': 'Live catch-up (Go live)',
    'timeshift-scrub': 'Timeshift timeline scrub',
    'split-view-opened': 'Split view opened',
    'split-view-audio-switch': 'Split view audio switches',
    'playlist-added': 'Playlists added',
    'playlist-switched': 'Playlist switches',
    'quality-switched': 'Quality variant switches',
    'fullscreen-entered': 'Fullscreen sessions entered',
    'stats-overlay-opened': 'Playback stats HUD opened',
    'channel-zap': 'Channel zapping (prev/next)',
    'favorite-added': 'Favorites added',
    'search-used': 'Channel and EPG searches',
    'tv-guide-opened': 'TV Guide views',
    'stats-tab-opened': 'Statistics tab views',
    'recordings-tab-opened': 'Recordings tab views',
    'annual-review-opened': 'Annual Review opened',
    'stats-card-exported': 'Statistics cards exported or copied',
    'release-notes-viewed': 'What\'s New modal viewed',
    'diagnostics-exported': 'Diagnostics exported or copied'
  };

  const SESSION_MODE_LABELS = {
    timeshift: 'Live timeshift used',
    'split-view': 'Split view active',
    fullscreen: 'Fullscreen active',
    pip: 'Picture-in-Picture active',
    fallback: 'Required engine fallback'
  };

  const ADAPTIVE_BUFFER_LABELS = {
    'level-0': 'Level 0 (Low latency)',
    'level-1': 'Level 1 (Balanced)',
    'level-2': 'Level 2 (High stability)'
  };

  const METRICS = {
    watchHours: {
      dailyTitle: 'Daily watch hours',
      rightTitle: 'Cumulative watch hours',
      mode: 'cumulative',
      tone: 'accent',
      extract: (row) => Math.round(((row.watchSeconds || 0) / 3600) * 100) / 100,
      format: (val) => `${val >= 100 ? Math.round(val).toLocaleString('en-US') : Number(val.toFixed(1)).toLocaleString('en-US')} hrs`,
      formatAxis: (val) => (val >= 100 ? `${Math.round(val)}h` : `${Number(val.toFixed(1))}h`)
    },
    activeUsers: {
      dailyTitle: 'Daily active users',
      rightTitle: '7-day rolling average',
      mode: 'rolling7',
      tone: 'accent',
      extract: (row) => row.activeUsers || 0,
      format: (val) => `${Number(val.toFixed(1)).toLocaleString('en-US')} DAU`,
      formatAxis: (val) => fmtCompact(val)
    },
    sessions: {
      dailyTitle: 'Daily sessions',
      rightTitle: 'Cumulative sessions',
      mode: 'cumulative',
      tone: 'accent',
      extract: (row) => row.sessions || 0,
      format: (val) => `${fmtInt(val)} sessions`,
      formatAxis: (val) => fmtCompact(val)
    },
    bytesGb: {
      dailyTitle: 'Daily data streamed',
      rightTitle: 'Cumulative data streamed',
      mode: 'cumulative',
      tone: 'accent',
      extract: (row) => Math.round(((row.bytesConsumed || 0) / (1024 ** 3)) * 100) / 100,
      format: (val) => `${val >= 100 ? Math.round(val).toLocaleString('en-US') : Number(val.toFixed(2)).toLocaleString('en-US')} GB`,
      formatAxis: (val) => `${val >= 10 ? Math.round(val) : Number(val.toFixed(1))}G`
    },
    newUsers: {
      dailyTitle: 'Daily new installations',
      rightTitle: 'Cumulative new installations',
      mode: 'cumulative',
      tone: 'accent',
      extract: (row) => row.newUsers || 0,
      format: (val) => `${fmtInt(val)} new`,
      formatAxis: (val) => fmtCompact(val)
    },
    playbackFailures: {
      dailyTitle: 'Daily playback failures',
      rightTitle: 'Cumulative playback failures',
      mode: 'cumulative',
      tone: 'danger',
      extract: (row) => row.playbackFailures || 0,
      format: (val) => `${fmtInt(val)} failures`,
      formatAxis: (val) => fmtCompact(val)
    },
    stalls: {
      dailyTitle: 'Daily playback stalls',
      rightTitle: 'Cumulative playback stalls',
      mode: 'cumulative',
      tone: 'accent',
      extract: (row) => row.stalls || 0,
      format: (val) => `${fmtInt(val)} stalls`,
      formatAxis: (val) => fmtCompact(val)
    },
    crashes: {
      dailyTitle: 'Daily crashes',
      rightTitle: 'Cumulative crashes',
      mode: 'cumulative',
      tone: 'danger',
      extract: (row) => row.crashes || 0,
      format: (val) => `${fmtInt(val)} crashes`,
      formatAxis: (val) => fmtCompact(val)
    }
  };

  let currentView = 'overview';
  let currentDays = '30';
  let currentMetric = 'watchHours';
  let featureCategory = 'all';
  let featureQuery = '';
  let featureSort = 'count';
  let crashQuery = '';
  let crashKind = 'all';
  let confirmingCrashSig = '';
  let isLoadingRequest = false;
  let latestData = null;

  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => Array.from(document.querySelectorAll(selector));

  function fmtInt(n) {
    return Math.round(Number(n) || 0).toLocaleString('en-US');
  }

  function fmtCompact(n) {
    const num = Number(n) || 0;
    if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
    if (num >= 1_000) return `${(num / 1_000).toFixed(1)}k`;
    return String(Math.round(num));
  }

  function fmtHours(seconds) {
    const hrs = (Number(seconds) || 0) / 3600;
    if (hrs >= 100) return `${Math.round(hrs).toLocaleString('en-US')} hrs`;
    if (hrs >= 1) return `${hrs.toFixed(1)} hrs`;
    return `${Math.round((Number(seconds) || 0) / 60).toLocaleString('en-US')} min`;
  }

  function fmtBytes(bytes) {
    const value = Number(bytes) || 0;
    if (value >= 1024 ** 4) return `${(value / 1024 ** 4).toFixed(2)} TB`;
    if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GB`;
    if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`;
    if (value >= 1024) return `${Math.round(value / 1024)} KB`;
    return `${value} B`;
  }

  function fmtDurationShort(seconds) {
    const mins = Math.round((Number(seconds) || 0) / 60);
    if (mins >= 60) return `${Math.floor(mins / 60)}h ${mins % 60}m`;
    return `${mins}m`;
  }

  function niceMax(rawMax) {
    const val = Math.max(0, Number(rawMax) || 0);
    if (val <= 0) return 1;
    const magnitude = Math.pow(10, Math.floor(Math.log10(val)));
    const normalized = val / magnitude;
    if (normalized <= 1) return magnitude;
    if (normalized <= 2) return 2 * magnitude;
    if (normalized <= 5) return 5 * magnitude;
    return 10 * magnitude;
  }

  function escapeHtml(text) {
    return String(text ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderSvgBar(pct, fillModifier = '') {
    const safePct = Math.max(0, Math.min(100, Math.round(pct)));
    const fillClass = fillModifier ? `bar-svg-fill ${fillModifier}` : 'bar-svg-fill';
    return `
      <svg class="bar-svg" width="100%" height="5" aria-hidden="true" focusable="false">
        <rect class="bar-svg-track" x="0" y="0" width="100%" height="5" rx="2.5" />
        ${safePct > 0 ? `<rect class="${fillClass}" x="0" y="0" width="${safePct}%" height="5" rx="2.5" />` : ''}
      </svg>
    `;
  }

  /* ==========================================================================
     Theme Management
     ========================================================================== */

  const lightMedia = window.matchMedia('(prefers-color-scheme: light)');

  function getResolvedTheme() {
    const explicit = document.documentElement.dataset.theme;
    if (explicit === 'light' || explicit === 'dark') return explicit;
    return lightMedia.matches ? 'light' : 'dark';
  }

  function syncThemeUi() {
    const resolved = getResolvedTheme();
    const nextTheme = resolved === 'dark' ? 'light' : 'dark';
    const toggleBtn = $('#theme-toggle-btn');
    const themeLabel = $('#theme-label');
    const themeIconUse = $('#theme-icon use');
    const themeMeta = $('#theme-color-meta');

    if (themeLabel) themeLabel.textContent = nextTheme === 'light' ? 'Light' : 'Dark';
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-label', `Switch to ${nextTheme} theme`);
      toggleBtn.setAttribute('title', `Switch to ${nextTheme} theme`);
    }
    if (themeIconUse) {
      themeIconUse.setAttribute('href', nextTheme === 'light' ? '#icon-sun' : '#icon-moon');
    }
    if (themeMeta) {
      themeMeta.setAttribute('content', resolved === 'light' ? '#fafafa' : '#090909');
    }
  }

  function initTheme() {
    try {
      const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === 'light' || saved === 'dark') {
        document.documentElement.dataset.theme = saved;
      }
    } catch {
      // Ignore storage access errors in restricted browsing modes.
    }
    syncThemeUi();
    lightMedia.addEventListener('change', syncThemeUi);

    $('#theme-toggle-btn')?.addEventListener('click', () => {
      const next = getResolvedTheme() === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // Ignore storage errors.
      }
      syncThemeUi();
    });
  }

  /* ==========================================================================
     View Navigation
     ========================================================================== */

  function setView(viewId, updateHash = true) {
    const target = VIEW_TITLES[viewId] ? viewId : 'overview';
    currentView = target;

    const titleEl = $('#view-title');
    if (titleEl) titleEl.textContent = VIEW_TITLES[target];

    $$('[data-view-panel]').forEach((panel) => {
      panel.hidden = panel.dataset.viewPanel !== target;
    });

    $$('.nav-item, .mobile-nav-item').forEach((btn) => {
      const active = btn.dataset.view === target;
      btn.classList.toggle('is-active', active);
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });

    if (updateHash && window.location.hash !== `#${target}`) {
      try {
        window.history.replaceState(null, '', `#${target}`);
      } catch {
        window.location.hash = target;
      }
    }
  }

  function readViewFromHash() {
    const raw = (window.location.hash || '').replace(/^#/, '').toLowerCase();
    return VIEW_TITLES[raw] ? raw : 'overview';
  }

  /* ==========================================================================
     Status & Skeletons
     ========================================================================== */

  function showStatus(message) {
    const banner = $('#status-banner');
    const text = $('#status-message');
    if (!banner || !text) return;
    if (!message) {
      banner.hidden = true;
      text.textContent = '';
      return;
    }
    banner.hidden = false;
    text.textContent = message;
  }

  function renderInitialSkeletons() {
    const skeletonMarkup = `
      <div class="skeleton-bars" aria-hidden="true">
        <span class="skeleton-bar skeleton-bar--a"></span>
        <span class="skeleton-bar skeleton-bar--b"></span>
        <span class="skeleton-bar skeleton-bar--c"></span>
        <span class="skeleton-bar skeleton-bar--d"></span>
        <span class="skeleton-bar skeleton-bar--e"></span>
        <span class="skeleton-bar skeleton-bar--f"></span>
        <span class="skeleton-bar skeleton-bar--g"></span>
        <span class="skeleton-bar skeleton-bar--h"></span>
      </div>
    `;
    const daily = $('#daily-chart');
    const cumulative = $('#cumulative-chart');
    const hourly = $('#hourly-chart');
    if (daily && !daily.children.length) daily.innerHTML = skeletonMarkup;
    if (cumulative && !cumulative.children.length) cumulative.innerHTML = skeletonMarkup;
    if (hourly && !hourly.children.length) hourly.innerHTML = skeletonMarkup;
  }

  /* ==========================================================================
     Charts: Paired Daily Bars + Cumulative / Rolling Line
     ========================================================================== */

  function computeRightSeries(values, mode) {
    if (mode === 'rolling7') {
      return values.map((_, idx) => {
        const start = Math.max(0, idx - 6);
        let sum = 0;
        for (let j = start; j <= idx; j += 1) sum += values[j];
        return Math.round((sum / (idx - start + 1)) * 100) / 100;
      });
    }
    let running = 0;
    return values.map((val) => {
      running = Math.round((running + val) * 100) / 100;
      return running;
    });
  }

  function renderTrendPair(series) {
    const dailyContainer = $('#daily-chart');
    const cumulativeContainer = $('#cumulative-chart');
    const metric = METRICS[currentMetric] || METRICS.watchHours;

    $('#daily-chart-title').textContent = metric.dailyTitle;
    $('#cumulative-chart-title').textContent = metric.rightTitle;

    if (!series || series.length === 0) {
      $('#daily-headline').textContent = '-';
      $('#cumulative-headline').textContent = '-';
      $('#daily-readout').textContent = 'No daily telemetry recorded yet';
      $('#cumulative-readout').textContent = 'Waiting for daily data points';
      dailyContainer.innerHTML = '<div class="chart-empty">No daily telemetry data recorded in this range.</div>';
      cumulativeContainer.innerHTML = '<div class="chart-empty">No cumulative trend available yet.</div>';
      return;
    }

    const dailyValues = series.map(metric.extract);
    const rightValues = computeRightSeries(dailyValues, metric.mode);
    const dailySum = dailyValues.reduce((acc, v) => acc + v, 0);
    const dailyAvg = dailySum / series.length;
    const latestRight = rightValues[rightValues.length - 1] || 0;

    const defaultDailyReadout = `Daily avg ${metric.format(dailyAvg)} across ${series.length} ${series.length === 1 ? 'day' : 'days'}`;
    const defaultRightReadout = metric.mode === 'rolling7'
      ? `Latest 7-day average (${series[series.length - 1].dayUtc})`
      : `Total across ${series.length} ${series.length === 1 ? 'day' : 'days'}`;

    $('#daily-headline').textContent = currentMetric === 'activeUsers'
      ? metric.format(dailyValues[dailyValues.length - 1] || 0)
      : metric.format(dailyAvg);
    $('#cumulative-headline').textContent = metric.format(latestRight);
    $('#daily-readout').textContent = defaultDailyReadout;
    $('#cumulative-readout').textContent = defaultRightReadout;

    const width = 580;
    const height = 204;
    const padLeft = 46;
    const padRight = 10;
    const padTop = 14;
    const padBottom = 26;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;
    const step = plotW / series.length;
    const barW = Math.max(3, Math.min(22, step * 0.68));
    const labelStep = Math.max(1, Math.ceil(series.length / 6));

    const maxDaily = niceMax(Math.max(...dailyValues, 0));
    const maxRight = niceMax(Math.max(...rightValues, 0));
    const isDanger = metric.tone === 'danger';
    const barToneClass = isDanger ? 'is-danger' : '';

    const yGridDaily = [0, 0.5, 1].map((ratio) => {
      const y = padTop + plotH * (1 - ratio);
      const tickVal = maxDaily * ratio;
      return `
        <line class="${ratio === 0 ? 'chart-axis-line' : 'chart-grid-line'}" x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" />
        <text class="chart-axis-text" x="${padLeft - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${escapeHtml(metric.formatAxis(tickVal))}</text>
      `;
    }).join('');

    const dailyCols = series.map((row, idx) => {
      const val = dailyValues[idx];
      const barH = val > 0 ? Math.max(2, (val / maxDaily) * plotH) : 1.5;
      const xCenter = padLeft + idx * step + step / 2;
      const xBar = xCenter - barW / 2;
      const yBar = padTop + plotH - barH;
      const showLabel = idx === 0 || idx === series.length - 1 || (idx % labelStep === 0 && (series.length - 1 - idx) >= Math.max(2, Math.ceil(labelStep / 2)));
      const dayLabel = row.dayUtc.slice(5);
      return `
        <g class="chart-col" data-chart-idx="${idx}">
          <rect class="chart-bar ${barToneClass} ${val === 0 ? 'is-zero' : ''}" x="${xBar.toFixed(1)}" y="${yBar.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="2" />
          <rect class="chart-bar-hit" x="${(padLeft + idx * step).toFixed(1)}" y="${padTop}" width="${step.toFixed(1)}" height="${plotH + padBottom}">
            <title>${escapeHtml(`${row.dayUtc}: ${metric.format(val)}`)}</title>
          </rect>
          ${showLabel ? `<text class="chart-axis-text" x="${xCenter.toFixed(1)}" y="${height - 6}" text-anchor="middle">${escapeHtml(dayLabel)}</text>` : ''}
        </g>
      `;
    }).join('');

    dailyContainer.innerHTML = `
      <svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(metric.dailyTitle)}">
        ${yGridDaily}
        ${dailyCols}
      </svg>
    `;

    const yGridRight = [0, 0.5, 1].map((ratio) => {
      const y = padTop + plotH * (1 - ratio);
      const tickVal = maxRight * ratio;
      return `
        <line class="${ratio === 0 ? 'chart-axis-line' : 'chart-grid-line'}" x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" />
        <text class="chart-axis-text" x="${padLeft - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${escapeHtml(metric.formatAxis(tickVal))}</text>
      `;
    }).join('');

    const coords = rightValues.map((val, idx) => {
      const x = padLeft + idx * step + step / 2;
      const y = padTop + plotH - (val / maxRight) * plotH;
      return { x, y, val };
    });

    const polylinePoints = coords.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ');
    const xTicksRight = series.map((row, idx) => {
      const xCenter = padLeft + idx * step + step / 2;
      const showLabel = idx === 0 || idx === series.length - 1 || (idx % labelStep === 0 && (series.length - 1 - idx) >= Math.max(2, Math.ceil(labelStep / 2)));
      const dayLabel = row.dayUtc.slice(5);
      return `
        <g class="chart-col" data-chart-idx="${idx}">
          <rect class="chart-bar-hit" x="${(padLeft + idx * step).toFixed(1)}" y="${padTop}" width="${step.toFixed(1)}" height="${plotH + padBottom}">
            <title>${escapeHtml(`${row.dayUtc}: ${metric.format(rightValues[idx])}`)}</title>
          </rect>
          ${showLabel ? `<text class="chart-axis-text" x="${xCenter.toFixed(1)}" y="${height - 6}" text-anchor="middle">${escapeHtml(dayLabel)}</text>` : ''}
        </g>
      `;
    }).join('');

    const singlePointMarkup = coords.length === 1
      ? `<circle class="chart-dot ${barToneClass} is-visible" cx="${coords[0].x.toFixed(1)}" cy="${coords[0].y.toFixed(1)}" r="3.5" />`
      : `<polyline class="chart-line ${barToneClass}" points="${polylinePoints}" />`;

    cumulativeContainer.innerHTML = `
      <svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(metric.rightTitle)}">
        ${yGridRight}
        ${singlePointMarkup}
        <line id="cum-hover-guide" class="chart-hover-guide" x1="0" y1="${padTop}" x2="0" y2="${padTop + plotH}" />
        <circle id="cum-hover-dot" class="chart-dot ${barToneClass}" cx="0" cy="0" r="4" />
        ${xTicksRight}
      </svg>
    `;

    // Synchronized pointer scrubbing across both charts
    const dailyColsEls = Array.from(dailyContainer.querySelectorAll('.chart-col'));
    const rightColsEls = Array.from(cumulativeContainer.querySelectorAll('.chart-col'));
    const hoverGuide = cumulativeContainer.querySelector('#cum-hover-guide');
    const hoverDot = cumulativeContainer.querySelector('#cum-hover-dot');
    const dailyReadoutEl = $('#daily-readout');
    const rightReadoutEl = $('#cumulative-readout');

    function highlightIndex(idx) {
      dailyColsEls.forEach((el, i) => el.classList.toggle('is-hovered', i === idx));
      if (idx < 0 || idx >= series.length) {
        if (hoverGuide) hoverGuide.classList.remove('is-visible');
        if (hoverDot) hoverDot.classList.remove('is-visible');
        dailyReadoutEl.textContent = defaultDailyReadout;
        rightReadoutEl.textContent = defaultRightReadout;
        return;
      }
      const row = series[idx];
      const pt = coords[idx];
      if (hoverGuide && pt) {
        hoverGuide.setAttribute('x1', pt.x.toFixed(1));
        hoverGuide.setAttribute('x2', pt.x.toFixed(1));
        hoverGuide.classList.add('is-visible');
      }
      if (hoverDot && pt) {
        hoverDot.setAttribute('cx', pt.x.toFixed(1));
        hoverDot.setAttribute('cy', pt.y.toFixed(1));
        hoverDot.classList.add('is-visible');
      }
      dailyReadoutEl.textContent = `${row.dayUtc}: ${metric.format(dailyValues[idx])} (${fmtInt(row.sessions)} sessions, ${fmtInt(row.activeUsers)} DAU)`;
      rightReadoutEl.textContent = metric.mode === 'rolling7'
        ? `${row.dayUtc}: ${metric.format(rightValues[idx])} (7-day avg)`
        : `${row.dayUtc}: ${metric.format(rightValues[idx])} cumulative`;
    }

    const bindCols = (els) => {
      els.forEach((el) => {
        const idx = Number(el.dataset.chartIdx);
        el.addEventListener('mouseenter', () => highlightIndex(idx));
      });
    };

    bindCols(dailyColsEls);
    bindCols(rightColsEls);
    dailyContainer.onmouseleave = () => highlightIndex(-1);
    cumulativeContainer.onmouseleave = () => highlightIndex(-1);
  }

  /* ==========================================================================
     Charts: Hourly Activity & Day of Week
     ========================================================================== */

  function renderHourlyChart(hourly, peakHour) {
    const container = $('#hourly-chart');
    const readout = $('#hourly-readout');
    const peakLabel = $('#hourly-peak-label');

    const defaultReadout = 'Viewing distribution across 00:00-23:00 local time';
    readout.textContent = defaultReadout;
    peakLabel.textContent = peakHour !== null ? `${String(peakHour).padStart(2, '0')}:00 peak` : '-';

    const scores = hourly.map((item) => item.watchSeconds || item.heartbeats);
    const hasActivity = scores.some((v) => v > 0);
    if (!hasActivity) {
      container.innerHTML = '<div class="chart-empty">No hourly activity recorded yet.</div>';
      return;
    }

    const useWatchHours = hourly.some((item) => (item.watchSeconds || 0) > 0);
    const values = hourly.map((item) => (useWatchHours ? (item.watchSeconds || 0) / 3600 : (item.heartbeats || 0)));
    const maxVal = niceMax(Math.max(...values, 0));
    const width = 540;
    const height = 176;
    const padLeft = 42;
    const padRight = 10;
    const padTop = 12;
    const padBottom = 24;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;
    const step = plotW / 24;
    const barW = step * 0.68;

    const formatTick = (v) => (useWatchHours
      ? (v >= 100 ? `${Math.round(v)}h` : `${Number(v.toFixed(1))}h`)
      : fmtCompact(v));

    const gridLines = [0, 0.5, 1].map((ratio) => {
      const y = padTop + plotH * (1 - ratio);
      const tickVal = maxVal * ratio;
      return `
        <line class="${ratio === 0 ? 'chart-axis-line' : 'chart-grid-line'}" x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" />
        <text class="chart-axis-text" x="${padLeft - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${escapeHtml(formatTick(tickVal))}</text>
      `;
    }).join('');

    const bars = hourly.map((item, i) => {
      const val = values[i];
      const barH = val > 0 ? Math.max(3, (val / maxVal) * plotH) : 1.5;
      const xCenter = padLeft + i * step + step / 2;
      const x = xCenter - barW / 2;
      const y = padTop + plotH - barH;
      const isPeak = peakHour !== null && item.hour === peakHour;
      const label = i % 3 === 0 ? `${String(i).padStart(2, '0')}h` : '';
      const cls = val === 0 ? 'is-zero' : (isPeak ? 'is-peak' : 'is-muted');
      return `
        <g class="chart-col" data-hour-idx="${i}">
          <rect class="chart-bar ${cls}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="2" />
          <rect class="chart-bar-hit" x="${(padLeft + i * step).toFixed(1)}" y="${padTop}" width="${step.toFixed(1)}" height="${plotH + padBottom}">
            <title>${escapeHtml(`${String(i).padStart(2, '0')}:00 - ${fmtHours(item.watchSeconds)} (${fmtInt(item.sessions)} sessions)`)}</title>
          </rect>
          ${label ? `<text class="chart-axis-text" x="${xCenter.toFixed(1)}" y="${height - 5}" text-anchor="middle">${label}</text>` : ''}
        </g>
      `;
    }).join('');

    container.innerHTML = `
      <svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Hourly activity chart">
        ${gridLines}
        ${bars}
      </svg>
    `;

    const cols = Array.from(container.querySelectorAll('.chart-col'));
    cols.forEach((col) => {
      const idx = Number(col.dataset.hourIdx);
      col.addEventListener('mouseenter', () => {
        cols.forEach((c, j) => c.classList.toggle('is-hovered', j === idx));
        const item = hourly[idx];
        readout.textContent = `${String(idx).padStart(2, '0')}:00 local: ${fmtHours(item.watchSeconds)}, ${fmtInt(item.sessions)} sessions`;
      });
    });
    container.onmouseleave = () => {
      cols.forEach((c) => c.classList.remove('is-hovered'));
      readout.textContent = defaultReadout;
    };
  }

  function renderWeekdays(weekdays, peakWeekday) {
    const el = $('#weekday-chart');
    const peakLabel = $('#weekday-peak-label');
    peakLabel.textContent = peakWeekday !== null ? `${WEEKDAYS[peakWeekday]} peak` : '-';

    const maxSeconds = Math.max(1, ...weekdays.map((w) => w.watchSeconds || 0));
    const hasData = weekdays.some((w) => (w.watchSeconds || 0) > 0);
    if (!hasData) {
      el.innerHTML = '<p class="empty-state-msg">No weekday watch time recorded yet.</p>';
      return;
    }

    el.innerHTML = weekdays.map((item) => {
      const isPeak = peakWeekday === item.weekday;
      const pct = item.watchSeconds > 0 ? Math.max(3, Math.round((item.watchSeconds / maxSeconds) * 100)) : 0;
      const modifier = isPeak ? 'bar-svg-fill--peak' : 'bar-svg-fill--muted';
      return `
        <div class="weekday-row ${isPeak ? 'is-peak' : ''}">
          <span class="weekday-name">${WEEKDAYS[item.weekday]}</span>
          ${renderSvgBar(pct, modifier)}
          <span class="weekday-val">${escapeHtml(fmtHours(item.watchSeconds))}</span>
        </div>
      `;
    }).join('');
  }

  /* ==========================================================================
     Bar Lists, Health & Snapshots
     ========================================================================== */

  function renderBarList(containerId, items, options = {}) {
    const el = document.getElementById(containerId);
    if (!el) return;
    if (!items || items.length === 0) {
      el.innerHTML = '<p class="empty-state-msg">No data recorded in this range.</p>';
      return;
    }
    const valueFn = options.valueFn || ((item) => item.count);
    const labelFn = options.labelFn || ((item) => item.name);
    const formatFn = options.formatFn || ((val) => fmtInt(val));
    const fillModifier = options.tone === 'danger' ? 'bar-svg-fill--danger' : '';
    const sliced = items.slice(0, options.limit || 8);
    const maxVal = Math.max(1, ...sliced.map(valueFn));
    const total = items.reduce((sum, item) => sum + valueFn(item), 0);

    el.innerHTML = sliced.map((item) => {
      const val = valueFn(item);
      const pct = val > 0 ? Math.max(2, Math.round((val / maxVal) * 100)) : 0;
      const share = total > 0 ? Math.round((val / total) * 100) : 0;
      const shareMarkup = options.showShare === false ? '' : `<span class="bar-row-share">${share}%</span>`;
      return `
        <div class="bar-row">
          <div class="bar-row-meta">
            <span class="bar-row-label" title="${escapeHtml(labelFn(item))}">${escapeHtml(labelFn(item))}</span>
            <span class="bar-row-value">${escapeHtml(formatFn(val))}${shareMarkup}</span>
          </div>
          ${renderSvgBar(pct, fillModifier)}
        </div>
      `;
    }).join('');
  }

  function renderOverviewSnapshots(data) {
    const summary = data.periodSummary;
    const healthEl = $('#overview-health-snapshot');
    const failureAlert = (summary.playbackFailureRatePercent ?? 0) >= 5;
    healthEl.innerHTML = `
      <div class="snapshot-stat">
        <span>Avg startup latency</span>
        <strong>${summary.avgStartupLatencyMs !== null ? `${fmtInt(summary.avgStartupLatencyMs)} ms` : '-'}</strong>
      </div>
      <div class="snapshot-stat ${failureAlert ? 'is-alert' : ''}">
        <span>Playback failure rate</span>
        <strong>${summary.playbackFailureRatePercent ?? 0}%</strong>
      </div>
      <div class="snapshot-stat">
        <span>Stalls per watch hr</span>
        <strong>${summary.stallsPerWatchHour}</strong>
      </div>
      <div class="snapshot-stat">
        <span>Buffering share</span>
        <strong>${summary.bufferingRatioPercent}%</strong>
      </div>
    `;

    const previewEl = $('#overview-crashes-preview');
    const crashes = data.recentCrashes || [];
    if (!crashes.length) {
      previewEl.innerHTML = '<p class="empty-state-msg">No crash signatures recorded. Everything looks healthy.</p>';
      return;
    }
    previewEl.innerHTML = crashes.slice(0, 3).map((crash) => `
      <div class="compact-crash-row">
        <div class="compact-crash-main">
          <span class="compact-crash-title">${escapeHtml(crash.name)}: ${escapeHtml(crash.message || 'No message')}</span>
          <span class="compact-crash-meta">${escapeHtml(crash.kind)}, v${escapeHtml(crash.appVersion)}, ${escapeHtml(crash.platform)}-${escapeHtml(crash.arch)}</span>
        </div>
        <span class="compact-crash-count">${fmtInt(crash.count)}x</span>
      </div>
    `).join('');
  }

  /* ==========================================================================
     Features Table (Filterable + Sortable)
     ========================================================================== */

  function renderFeaturesTable() {
    const tbody = $('#list-features');
    const countEl = $('#features-count');
    if (!tbody || !countEl) return;

    const allFeatures = latestData?.breakdowns?.features || [];
    const normalizedQuery = featureQuery.trim().toLowerCase();

    const enriched = allFeatures.map((item) => {
      const isDaily = DAILY_PREFERENCE_KEYS.has(item.name);
      return {
        key: item.name,
        label: FEATURE_LABELS[item.name] || item.name,
        category: isDaily ? 'daily' : 'actions',
        categoryLabel: isDaily ? 'Daily preference' : 'Action / playback',
        count: Number(item.count || 0)
      };
    });

    const filtered = enriched.filter((item) => {
      if (featureCategory !== 'all' && item.category !== featureCategory) return false;
      if (normalizedQuery) {
        const hay = `${item.label} ${item.key} ${item.categoryLabel}`.toLowerCase();
        if (!hay.includes(normalizedQuery)) return false;
      }
      return true;
    });

    filtered.sort((a, b) => {
      if (featureSort === 'name') return a.label.localeCompare(b.label);
      return (b.count - a.count) || a.label.localeCompare(b.label);
    });

    countEl.textContent = `${filtered.length} ${filtered.length === 1 ? 'item' : 'items'}`;

    if (!filtered.length) {
      const msg = allFeatures.length === 0
        ? 'No feature usage recorded in this time window.'
        : 'No features match the current filter.';
      tbody.innerHTML = `<tr><td colspan="4" class="table-empty-cell">${escapeHtml(msg)}</td></tr>`;
      return;
    }

    const maxCount = Math.max(1, ...filtered.map((item) => item.count));
    tbody.innerHTML = filtered.map((item) => {
      const pct = item.count > 0 ? Math.max(2, Math.round((item.count / maxCount) * 100)) : 0;
      return `
        <tr>
          <td>${escapeHtml(item.label)}</td>
          <td><span class="category-tag">${escapeHtml(item.categoryLabel)}</span></td>
          <td class="col-num">${escapeHtml(fmtInt(item.count))}</td>
          <td class="col-bar">${renderSvgBar(pct)}</td>
        </tr>
      `;
    }).join('');
  }

  /* ==========================================================================
     Crashes List (Filterable + Copy Stack + Two-Step Dismiss)
     ========================================================================== */

  function syncCrashKindOptions(crashes) {
    const select = $('#crash-kind-filter');
    if (!select) return;
    const kinds = Array.from(new Set(crashes.map((c) => c.kind).filter(Boolean))).sort();
    const prev = crashKind;
    select.innerHTML = `<option value="all">All kinds (${crashes.length})</option>` + kinds.map((kind) => {
      const count = crashes.filter((c) => c.kind === kind).length;
      return `<option value="${escapeHtml(kind)}">${escapeHtml(kind)} (${count})</option>`;
    }).join('');
    if (prev !== 'all' && kinds.includes(prev)) {
      select.value = prev;
    } else {
      crashKind = 'all';
      select.value = 'all';
    }
  }

  function renderCrashesList() {
    const container = $('#crashes-list');
    const badge = $('#crash-count-badge');
    if (!container || !badge) return;

    const allCrashes = latestData?.recentCrashes || [];
    const normalizedQuery = crashQuery.trim().toLowerCase();

    const filtered = allCrashes.filter((crash) => {
      if (crashKind !== 'all' && crash.kind !== crashKind) return false;
      if (normalizedQuery) {
        const hay = `${crash.kind} ${crash.name} ${crash.message} ${crash.appVersion} ${crash.platform} ${crash.arch} ${crash.signature}`.toLowerCase();
        if (!hay.includes(normalizedQuery)) return false;
      }
      return true;
    });

    const totalEvents = filtered.reduce((acc, c) => acc + Number(c.count || 0), 0);
    badge.textContent = `${filtered.length} ${filtered.length === 1 ? 'group' : 'groups'} (${fmtInt(totalEvents)} events)`;

    if (!allCrashes.length) {
      container.innerHTML = `
        <div class="empty-panel">
          <strong>No crash reports recorded</strong>
          <p>Sanitized crash signatures will appear here automatically if an opt-in client reports an error.</p>
        </div>
      `;
      return;
    }

    if (!filtered.length) {
      container.innerHTML = `
        <div class="empty-panel">
          <strong>No matching crash reports</strong>
          <p>Try clearing the search query or switching the crash kind filter.</p>
        </div>
      `;
      return;
    }

    container.innerHTML = filtered.map((crash) => {
      const isConfirming = confirmingCrashSig === crash.signature;
      const dismissControls = isConfirming
        ? `
          <button type="button" class="crash-action-btn crash-action-btn--danger" data-confirm-dismiss="${escapeHtml(crash.signature)}">Confirm dismiss</button>
          <button type="button" class="crash-action-btn" data-cancel-dismiss="1">Cancel</button>
        `
        : `<button type="button" class="crash-action-btn" data-start-dismiss="${escapeHtml(crash.signature)}">Dismiss</button>`;

      return `
        <details class="crash-item" ${isConfirming ? 'open' : ''}>
          <summary class="crash-summary">
            <div class="crash-summary-left">
              <svg class="crash-chevron" aria-hidden="true"><use href="#icon-chevron" /></svg>
              <div class="crash-title-wrap">
                <div class="crash-title">
                  <span class="crash-kind">${escapeHtml(crash.kind)}</span>
                  <span>${escapeHtml(crash.name)}: ${escapeHtml(crash.message || 'No message')}</span>
                </div>
                <div class="crash-meta">
                  <span>v${escapeHtml(crash.appVersion)}</span>
                  <span>${escapeHtml(crash.platform)}-${escapeHtml(crash.arch)}</span>
                  <span>Last seen ${escapeHtml(new Date(crash.lastSeenUtc).toLocaleString())}</span>
                  <span class="crash-sig">${escapeHtml(crash.signature)}</span>
                </div>
              </div>
            </div>
            <div class="crash-right">
              <span class="crash-count">${fmtInt(crash.count)}x</span>
              ${dismissControls}
            </div>
          </summary>
          <div class="crash-body">
            <div class="crash-body-bar">
              <span>First seen ${escapeHtml(new Date(crash.firstSeenUtc).toLocaleString())}</span>
              <button type="button" class="crash-action-btn" data-copy-crash="${escapeHtml(crash.signature)}">
                <svg class="inline-icon" aria-hidden="true"><use href="#icon-copy" /></svg>
                <span>Copy stack</span>
              </button>
            </div>
            <pre class="crash-stack">${escapeHtml(crash.stackSample || 'No stack trace attached.')}</pre>
          </div>
        </details>
      `;
    }).join('');

    container.querySelectorAll('[data-start-dismiss]').forEach((btn) => {
      btn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        confirmingCrashSig = btn.dataset.startDismiss || '';
        renderCrashesList();
      });
    });

    container.querySelectorAll('[data-cancel-dismiss]').forEach((btn) => {
      btn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        confirmingCrashSig = '';
        renderCrashesList();
      });
    });

    container.querySelectorAll('[data-confirm-dismiss]').forEach((btn) => {
      btn.addEventListener('click', async (event) => {
        event.preventDefault();
        event.stopPropagation();
        const signature = btn.dataset.confirmDismiss;
        if (!signature) return;
        btn.disabled = true;
        btn.textContent = 'Dismissing...';
        try {
          const res = await fetch(`/api/v1/admin/crashes/${encodeURIComponent(signature)}`, {
            method: 'DELETE',
            headers: { 'X-Freaky-Admin': '1' }
          });
          if (!res.ok) {
            const body = await res.json().catch(() => ({}));
            throw new Error(body.error || `HTTP ${res.status}`);
          }
          confirmingCrashSig = '';
          void loadOverview();
        } catch (error) {
          showStatus(`Could not dismiss crash report: ${error.message}`);
          btn.disabled = false;
          btn.textContent = 'Confirm dismiss';
        }
      });
    });

    container.querySelectorAll('[data-copy-crash]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const signature = btn.dataset.copyCrash;
        const crash = allCrashes.find((c) => c.signature === signature);
        if (!crash) return;
        const text = [
          `${crash.name}: ${crash.message || 'No message'}`,
          `Kind: ${crash.kind} | Version: v${crash.appVersion} | Platform: ${crash.platform}-${crash.arch}`,
          `Signature: ${crash.signature} | Count: ${crash.count}`,
          '',
          crash.stackSample || 'No stack trace attached.'
        ].join('\n');
        try {
          await navigator.clipboard.writeText(text);
          const span = btn.querySelector('span');
          const icon = btn.querySelector('use');
          if (span) span.textContent = 'Copied';
          if (icon) icon.setAttribute('href', '#icon-check');
          setTimeout(() => {
            if (span) span.textContent = 'Copy stack';
            if (icon) icon.setAttribute('href', '#icon-copy');
          }, 1800);
        } catch {
          showStatus('Clipboard access was denied by the browser.');
        }
      });
    });
  }

  /* ==========================================================================
     Main Render
     ========================================================================== */

  function renderPresence(realtime) {
    const isOnline = (realtime.onlineNow || 0) > 0;
    const onlineCount = fmtInt(realtime.onlineNow);
    const subText = `${fmtInt(realtime.watchingNow)} watching, ${fmtInt(realtime.idleNow)} idle`;

    $('#sidebar-online').textContent = onlineCount;
    $('#sidebar-online-sub').textContent = subText;
    $('#kpi-online').textContent = onlineCount;
    $('#kpi-online-sub').textContent = subText;

    $('#live-indicator')?.classList.toggle('is-online', isOnline);
    $('#live-indicator-strip')?.classList.toggle('is-online', isOnline);

    const chips = [
      ...(realtime.activeByPlatform || []).slice(0, 3).map((item) => `${item.name} ${fmtInt(item.count)}`),
      ...(realtime.activeByVersion || []).slice(0, 2).map((item) => `v${item.name} ${fmtInt(item.count)}`)
    ];
    const chipHtml = chips.map((text) => `<span class="presence-chip">${escapeHtml(text)}</span>`).join('');
    $('#sidebar-active-meta').innerHTML = chipHtml;
    $('#live-breakdown-chips').innerHTML = chipHtml;
  }

  function render(data) {
    latestData = data;
    document.body.classList.remove('is-loading');

    const identity = data.admin?.devBypass
      ? 'Local dev mode'
      : (data.admin?.email || 'Cloudflare Access');
    const identityEl = $('#admin-identity');
    identityEl.textContent = identity;
    identityEl.title = identity;

    renderPresence(data.realtime);

    $('#kpi-watch').textContent = fmtHours(data.totals.totalWatchSeconds);
    $('#kpi-watch-sub').textContent = `${fmtHours(data.periodSummary.watchSeconds)} in range (${fmtInt(data.totals.totalWatchMinutes)} min total)`;

    $('#kpi-users').textContent = fmtInt(data.totals.totalUsers);
    const newInRange = Number(data.periodSummary.newUsersInRange || 0);
    $('#kpi-users-sub').textContent = `DAU ${fmtInt(data.periodSummary.dauToday)}, WAU ${fmtInt(data.periodSummary.wauCurrent)}, MAU ${fmtInt(data.periodSummary.mauCurrent)}${newInRange > 0 ? ` (+${fmtInt(newInRange)} new)` : ''}`;

    $('#kpi-bytes').textContent = fmtBytes(data.totals.totalBytesConsumed);
    $('#kpi-bytes-sub').textContent = `${fmtBytes(data.periodSummary.bytesConsumed)} in range, ${fmtInt(data.totals.totalSessions)} sessions`;

    $('#kpi-crashes').textContent = `${data.totals.crashFreeSessionRate}%`;
    $('#kpi-crashes-sub').textContent = `${fmtInt(data.totals.totalCrashes)} total crashes, ${fmtInt(data.periodSummary.crashes)} in range`;

    const peakH = data.periodSummary.peakHour;
    const peakD = data.periodSummary.peakWeekday;
    $('#kpi-peak').textContent = peakH !== null ? `${String(peakH).padStart(2, '0')}:00` : '-';
    $('#kpi-peak-sub').textContent = peakD !== null
      ? `Busiest day ${WEEKDAYS[peakD]}, avg session ${fmtDurationShort(data.periodSummary.avgSessionSeconds)}`
      : 'Waiting for viewing data';

    const crashCount = (data.recentCrashes || []).length;
    const navCrashBadge = $('#nav-crash-badge');
    const mobileCrashBadge = $('#mobile-crash-badge');
    if (navCrashBadge) {
      navCrashBadge.textContent = String(crashCount);
      navCrashBadge.classList.toggle('has-alert', crashCount > 0);
    }
    if (mobileCrashBadge) {
      mobileCrashBadge.textContent = String(crashCount);
    }

    const avgBandwidthText = data.periodSummary.avgBytesPerWatchHour > 0
      ? `${fmtBytes(data.periodSummary.avgBytesPerWatchHour)}/hr`
      : '-';
    const failureHigh = (data.periodSummary.playbackFailureRatePercent ?? 0) >= 5;
    $('#player-health-metrics').innerHTML = `
      <div class="health-cell"><span>Avg startup</span><strong>${data.periodSummary.avgStartupLatencyMs !== null ? `${fmtInt(data.periodSummary.avgStartupLatencyMs)} ms` : '-'}</strong></div>
      <div class="health-cell ${failureHigh ? 'is-alert' : ''}"><span>Failure rate</span><strong>${data.periodSummary.playbackFailureRatePercent ?? 0}%</strong></div>
      <div class="health-cell"><span>Stalls / watch hr</span><strong>${data.periodSummary.stallsPerWatchHour}</strong></div>
      <div class="health-cell"><span>Buffering share</span><strong>${data.periodSummary.bufferingRatioPercent}%</strong></div>
      <div class="health-cell"><span>Dropped frames</span><strong>${data.periodSummary.droppedFrameRatioPercent ?? 0}%</strong></div>
      <div class="health-cell"><span>Engine fallbacks</span><strong>${data.periodSummary.fallbackRatePercent ?? 0}%</strong></div>
      <div class="health-cell"><span>Avg bandwidth</span><strong>${escapeHtml(avgBandwidthText)}</strong></div>
    `;

    renderTrendPair(data.dailySeries);
    renderHourlyChart(data.hourlyActivity, peakH);
    renderWeekdays(data.weekdayActivity, peakD);
    renderOverviewSnapshots(data);

    // Playback & Quality breakdowns
    renderBarList('list-engines', data.breakdowns.engines);
    renderBarList('list-failures', data.breakdowns.failureCodes, { tone: 'danger' });
    renderBarList('list-bytes-sources', data.breakdowns.bytesSources, {
      valueFn: (item) => item.bytesConsumed,
      formatFn: fmtBytes
    });
    renderBarList('list-adaptive-buffers', data.breakdowns.adaptiveBuffers || [], {
      labelFn: (item) => ADAPTIVE_BUFFER_LABELS[item.name] || item.name
    });
    renderBarList('list-resolutions', data.breakdowns.resolutionTiers || []);
    renderBarList('list-fps', data.breakdowns.fpsBuckets || [], {
      labelFn: (item) => `${item.name} fps`
    });
    renderBarList('list-video-codecs', data.breakdowns.videoCodecs || [], {
      labelFn: (item) => item.name.toUpperCase()
    });
    renderBarList('list-audio-codecs', data.breakdowns.audioCodecs || [], {
      labelFn: (item) => item.name.toUpperCase()
    });
    renderBarList('list-quality-tiers', data.breakdowns.qualityTiers || []);
    renderBarList('list-session-durations', data.breakdowns.sessionDurations || []);
    renderBarList('list-startup-latencies', data.breakdowns.startupLatencies || []);
    renderBarList('list-session-modes', data.breakdowns.sessionModes || [], {
      labelFn: (item) => SESSION_MODE_LABELS[item.name] || item.name,
      showShare: false
    });

    // Audience & Setup breakdowns
    renderBarList('list-versions', data.breakdowns.versions);
    renderBarList('list-platforms', data.breakdowns.platforms);
    renderBarList('list-distributions', data.breakdowns.distributions);
    renderBarList('list-display-resolutions', data.breakdowns.displayResolutions || []);
    renderBarList('list-countries', data.breakdowns.countries);
    renderBarList('list-playlists', data.breakdowns.playlistBuckets);
    renderBarList('list-playlist-counts', data.breakdowns.playlistCounts || [], {
      labelFn: (item) => `${item.name} ${item.name === '1' ? 'playlist' : 'playlists'}`
    });
    renderBarList('list-favorites', data.breakdowns.favoritesBuckets || [], {
      labelFn: (item) => `${item.name} favorites`
    });
    renderBarList('list-auto-refresh', data.breakdowns.autoRefreshBuckets || []);
    renderBarList('list-history-retention', data.breakdowns.historyRetentionBuckets || []);
    renderBarList('list-locales', data.breakdowns.locales);
    renderBarList('list-themes', data.breakdowns.themes);

    // Features table & Crashes
    renderFeaturesTable();
    syncCrashKindOptions(data.recentCrashes || []);
    renderCrashesList();

    $('#last-updated').textContent = `Updated ${new Date(data.generatedAtUtc).toLocaleTimeString()}`;
  }

  /* ==========================================================================
     Data Fetching
     ========================================================================== */

  async function loadOverview() {
    if (isLoadingRequest) return;
    isLoadingRequest = true;
    const refreshBtn = $('#refresh-btn');
    const refreshLabel = $('#refresh-label');
    if (refreshBtn) {
      refreshBtn.disabled = true;
      refreshBtn.classList.add('is-refreshing');
      refreshBtn.setAttribute('aria-busy', 'true');
    }
    if (refreshLabel) refreshLabel.textContent = 'Syncing';

    try {
      showStatus('');
      const response = await fetch(`/api/v1/admin/overview?days=${encodeURIComponent(currentDays)}`, {
        cache: 'no-store'
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${response.status}`);
      }
      const data = await response.json();
      render(data);
    } catch (error) {
      document.body.classList.remove('is-loading');
      showStatus(`Could not load telemetry overview: ${error.message}`);
    } finally {
      isLoadingRequest = false;
      if (refreshBtn) {
        refreshBtn.disabled = false;
        refreshBtn.classList.remove('is-refreshing');
        refreshBtn.setAttribute('aria-busy', 'false');
      }
      if (refreshLabel) refreshLabel.textContent = 'Refresh';
    }
  }

  /* ==========================================================================
     Event Bindings
     ========================================================================== */

  initTheme();
  renderInitialSkeletons();
  setView(readViewFromHash(), false);

  window.addEventListener('hashchange', () => {
    setView(readViewFromHash(), false);
  });

  $$('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => setView(btn.dataset.view));
  });

  $$('[data-view-link]').forEach((link) => {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      setView(link.dataset.viewLink);
    });
  });

  $$('[data-jump-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setView(btn.dataset.jumpView);
      window.scrollTo({ top: 0, behavior: 'auto' });
    });
  });

  $$('.range-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentDays = btn.dataset.days || '30';
      $$('.range-btn').forEach((el) => {
        const active = el === btn;
        el.classList.toggle('is-active', active);
        el.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      void loadOverview();
    });
  });

  $$('[data-metric]').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentMetric = btn.dataset.metric || 'watchHours';
      $$('[data-metric]').forEach((el) => {
        const active = el === btn;
        el.classList.toggle('is-active', active);
        el.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      if (latestData) renderTrendPair(latestData.dailySeries);
    });
  });

  $$('[data-feature-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      featureCategory = btn.dataset.featureCat || 'all';
      $$('[data-feature-cat]').forEach((el) => {
        const active = el === btn;
        el.classList.toggle('is-active', active);
        el.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      renderFeaturesTable();
    });
  });

  $('#feature-search')?.addEventListener('input', (event) => {
    featureQuery = event.target.value || '';
    renderFeaturesTable();
  });

  $('#feature-sort')?.addEventListener('change', (event) => {
    featureSort = event.target.value || 'count';
    renderFeaturesTable();
  });

  $('#crash-search')?.addEventListener('input', (event) => {
    crashQuery = event.target.value || '';
    renderCrashesList();
  });

  $('#crash-kind-filter')?.addEventListener('change', (event) => {
    crashKind = event.target.value || 'all';
    renderCrashesList();
  });

  $('#refresh-btn')?.addEventListener('click', () => void loadOverview());
  $('#status-retry-btn')?.addEventListener('click', () => void loadOverview());

  document.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const tag = event.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || event.target?.isContentEditable) {
      return;
    }
    const viewKeys = { '1': 'overview', '2': 'playback', '3': 'audience', '4': 'features', '5': 'crashes' };
    if (viewKeys[event.key]) {
      event.preventDefault();
      setView(viewKeys[event.key]);
      return;
    }
    if (event.key === 'r') {
      event.preventDefault();
      void loadOverview();
      return;
    }
    if (event.key === '/') {
      const searchEl = currentView === 'crashes' ? $('#crash-search') : currentView === 'features' ? $('#feature-search') : null;
      if (searchEl) {
        event.preventDefault();
        searchEl.focus();
      }
    }
  });

  void loadOverview();
  setInterval(() => {
    if (!document.hidden) void loadOverview();
  }, 30000);
})();
