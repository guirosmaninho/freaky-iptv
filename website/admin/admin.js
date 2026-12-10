(() => {
  const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const FEATURE_LABELS = {
    has_epg: 'XMLTV TV Guide configured (daily users)',
    discord_rpc: 'Discord Rich Presence enabled (daily users)',
    live_timeshift_enabled: 'Live rewind buffer enabled (daily users)',
    live_timeshift_disabled: 'Live rewind buffer disabled (daily users)',
    autoplay_last_channel: 'Autoplay last channel enabled (daily users)',
    sidebar_collapsed: 'Compact sidebar collapsed (daily users)',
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
    'search-used': 'Channel/EPG searches',
    'tv-guide-opened': 'TV Guide views',
    'stats-tab-opened': 'Statistics tab views',
    'recordings-tab-opened': 'Recordings tab views',
    'annual-review-opened': 'Annual Review opened',
    'stats-card-exported': 'Statistics cards exported/copied',
    'release-notes-viewed': 'What\'s New modal viewed',
    'diagnostics-exported': 'Diagnostics exported/copied'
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

  let currentDays = '30';
  let currentMetric = 'watchHours';
  let latestData = null;

  const $ = (selector) => document.querySelector(selector);

  function fmtInt(n) {
    return Math.round(Number(n) || 0).toLocaleString('en-US');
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

  function escapeHtml(text) {
    return String(text ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showStatus(message) {
    const el = $('#status-banner');
    if (!message) {
      el.hidden = true;
      el.textContent = '';
      return;
    }
    el.hidden = false;
    el.textContent = message;
  }

  function renderBarList(containerId, items, options = {}) {
    const el = document.getElementById(containerId);
    if (!el) return;
    if (!items || items.length === 0) {
      el.innerHTML = '<p class="bar-empty">No data recorded in this range.</p>';
      return;
    }
    const valueFn = options.valueFn || ((item) => item.count);
    const labelFn = options.labelFn || ((item) => item.name);
    const formatFn = options.formatFn || ((val) => fmtInt(val));
    const fillClass = options.fillClass || '';
    const maxVal = Math.max(1, ...items.map(valueFn));
    const total = items.reduce((sum, item) => sum + valueFn(item), 0);

    el.innerHTML = items.slice(0, options.limit || 8).map(item => {
      const val = valueFn(item);
      const pct = Math.max(2, Math.round((val / maxVal) * 100));
      const share = total > 0 ? Math.round((val / total) * 100) : 0;
      const rightText = options.showShare === false ? formatFn(val) : `${formatFn(val)} · ${share}%`;
      return `
        <div class="bar-row">
          <div class="bar-row-meta">
            <span>${escapeHtml(labelFn(item))}</span>
            <strong>${escapeHtml(rightText)}</strong>
          </div>
          <div class="bar-track"><div class="bar-fill ${fillClass}" style="width:${pct}%"></div></div>
        </div>
      `;
    }).join('');
  }

  function renderDailyChart(series) {
    const container = $('#daily-chart');
    if (!series || series.length === 0) {
      container.innerHTML = '<div class="chart-empty">No daily telemetry data yet.</div>';
      return;
    }

    const extract = (row) => {
      switch (currentMetric) {
        case 'activeUsers': return row.activeUsers || 0;
        case 'sessions': return row.sessions || 0;
        case 'bytesGb': return Math.round(((row.bytesConsumed || 0) / (1024 ** 3)) * 100) / 100;
        case 'playbackFailures': return row.playbackFailures || 0;
        case 'stalls': return row.stalls || 0;
        case 'crashes': return row.crashes || 0;
        case 'watchHours':
        default: return Math.round(((row.watchSeconds || 0) / 3600) * 100) / 100;
      }
    };

    const values = series.map(extract);
    const maxVal = Math.max(1, ...values);
    const width = 760;
    const height = 200;
    const padBottom = 26;
    const padTop = 14;
    const chartH = height - padBottom - padTop;
    const step = width / series.length;
    const barW = Math.max(4, Math.min(28, step * 0.68));
    const fillColor = (currentMetric === 'crashes' || currentMetric === 'playbackFailures')
      ? '#ff6b72'
      : (currentMetric === 'bytesGb' || currentMetric === 'stalls')
        ? '#ff843b'
        : '#287bff';

    const bars = series.map((row, i) => {
      const val = values[i];
      const barH = val > 0 ? Math.max(3, (val / maxVal) * chartH) : 1;
      const x = i * step + (step - barW) / 2;
      const y = padTop + chartH - barH;
      const labelStep = Math.max(1, Math.ceil(series.length / 8));
      const showLabel = i === 0 || i === series.length - 1 || (i % labelStep === 0 && (series.length - 1 - i) >= Math.max(2, Math.ceil(labelStep / 2)));
      const dayLabel = row.dayUtc.slice(5);
      return `
        <g>
          <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="3" fill="${fillColor}" opacity="${val > 0 ? '0.92' : '0.2'}">
            <title>${escapeHtml(`${row.dayUtc}: ${val}`)}</title>
          </rect>
          ${showLabel ? `<text x="${(x + barW / 2).toFixed(1)}" y="${height - 6}" text-anchor="middle" fill="#6f788c" font-size="10">${escapeHtml(dayLabel)}</text>` : ''}
        </g>
      `;
    }).join('');

    container.innerHTML = `
      <svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Daily metric chart">
        <line x1="0" y1="${padTop + chartH}" x2="${width}" y2="${padTop + chartH}" stroke="#252c3f" stroke-width="1" />
        ${bars}
      </svg>
    `;
  }

  function renderHourlyChart(hourly, peakHour) {
    const container = $('#hourly-chart');
    const maxScore = Math.max(1, ...hourly.map(item => item.watchSeconds || item.heartbeats));
    const width = 480;
    const height = 155;
    const padBottom = 24;
    const padTop = 10;
    const chartH = height - padBottom - padTop;
    const step = width / 24;
    const barW = step * 0.68;

    const bars = hourly.map((item, i) => {
      const score = item.watchSeconds || item.heartbeats;
      const barH = score > 0 ? Math.max(3, (score / maxScore) * chartH) : 2;
      const x = i * step + (step - barW) / 2;
      const y = padTop + chartH - barH;
      const isPeak = peakHour !== null && item.hour === peakHour;
      const label = i % 3 === 0 ? `${String(i).padStart(2, '0')}h` : '';
      return `
        <g>
          <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="3" fill="${isPeak ? '#ff843b' : '#287bff'}" opacity="${score > 0 ? '0.92' : '0.2'}">
            <title>${escapeHtml(`${String(i).padStart(2, '0')}:00 — ${fmtHours(item.watchSeconds)} (${fmtInt(item.sessions)} sessions)`)}</title>
          </rect>
          ${label ? `<text x="${(x + barW / 2).toFixed(1)}" y="${height - 5}" text-anchor="middle" fill="#6f788c" font-size="10">${label}</text>` : ''}
        </g>
      `;
    }).join('');

    container.innerHTML = `
      <svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Hourly activity chart">
        <line x1="0" y1="${padTop + chartH}" x2="${width}" y2="${padTop + chartH}" stroke="#252c3f" stroke-width="1" />
        ${bars}
      </svg>
    `;
  }

  function renderWeekdays(weekdays, peakWeekday) {
    const el = $('#weekday-chart');
    el.innerHTML = weekdays.map(item => `
      <div class="weekday-cell ${peakWeekday === item.weekday ? 'is-peak' : ''}">
        <span>${WEEKDAYS[item.weekday]}</span>
        <strong>${escapeHtml(fmtHours(item.watchSeconds))}</strong>
      </div>
    `).join('');
  }

  function renderCrashes(crashes) {
    const container = $('#crashes-list');
    $('#crash-count-badge').textContent = `${crashes.length} ${crashes.length === 1 ? 'group' : 'groups'}`;
    if (!crashes.length) {
      container.innerHTML = '<p class="bar-empty">No crash reports recorded.</p>';
      return;
    }
    container.innerHTML = crashes.map(crash => `
      <details class="crash-item">
        <summary class="crash-summary">
          <div class="crash-title-wrap">
            <div class="crash-title">
              <span class="crash-kind">${escapeHtml(crash.kind)}</span>
              <span>${escapeHtml(crash.name)}: ${escapeHtml(crash.message || 'No message')}</span>
            </div>
            <div class="crash-meta">
              <span>v${escapeHtml(crash.appVersion)}</span>
              <span>${escapeHtml(crash.platform)}-${escapeHtml(crash.arch)}</span>
              <span>Last seen: ${escapeHtml(new Date(crash.lastSeenUtc).toLocaleString())}</span>
              <span>Sig: ${escapeHtml(crash.signature)}</span>
            </div>
          </div>
          <div class="crash-right">
            <span class="crash-count">${fmtInt(crash.count)}×</span>
            <button type="button" class="crash-dismiss" data-signature="${escapeHtml(crash.signature)}">Dismiss</button>
          </div>
        </summary>
        <pre class="crash-stack">${escapeHtml(crash.stackSample || 'No stack trace attached.')}</pre>
      </details>
    `).join('');

    container.querySelectorAll('.crash-dismiss').forEach(btn => {
      btn.addEventListener('click', async (event) => {
        event.preventDefault();
        event.stopPropagation();
        const signature = btn.dataset.signature;
        if (!signature) return;
        const res = await fetch(`/api/v1/admin/crashes/${encodeURIComponent(signature)}`, {
          method: 'DELETE',
          headers: { 'X-Freaky-Admin': '1' }
        });
        if (res.ok) {
          void loadOverview();
        }
      });
    });
  }

  function render(data) {
    latestData = data;
    $('#admin-identity').textContent = data.admin?.devBypass
      ? 'Local Dev Mode'
      : `CF Access · ${data.admin?.email || 'Authenticated'}`;

    $('#kpi-online').textContent = fmtInt(data.realtime.onlineNow);
    $('#kpi-online-sub').textContent = `${fmtInt(data.realtime.watchingNow)} watching · ${fmtInt(data.realtime.idleNow)} idle`;

    $('#kpi-watch').textContent = fmtHours(data.totals.totalWatchSeconds);
    $('#kpi-watch-sub').textContent = `${fmtInt(data.totals.totalWatchMinutes)} min total · ${fmtHours(data.periodSummary.watchSeconds)} in range`;

    $('#kpi-users').textContent = fmtInt(data.totals.totalUsers);
    $('#kpi-users-sub').textContent = `DAU ${fmtInt(data.periodSummary.dauToday)} · WAU ${fmtInt(data.periodSummary.wauCurrent)} · MAU ${fmtInt(data.periodSummary.mauCurrent)}`;

    $('#kpi-bytes').textContent = fmtBytes(data.totals.totalBytesConsumed);
    $('#kpi-bytes-sub').textContent = `${fmtBytes(data.periodSummary.bytesConsumed)} in range · ${fmtInt(data.totals.totalSessions)} sessions`;

    $('#kpi-crashes').textContent = `${data.totals.crashFreeSessionRate}%`;
    $('#kpi-crashes-sub').textContent = `${fmtInt(data.totals.totalCrashes)} crashes total · ${fmtInt(data.periodSummary.crashes)} in range`;

    const peakH = data.periodSummary.peakHour;
    const peakD = data.periodSummary.peakWeekday;
    $('#kpi-peak').textContent = peakH !== null ? `${String(peakH).padStart(2, '0')}:00` : '—';
    $('#kpi-peak-sub').textContent = peakD !== null ? `Busiest day: ${WEEKDAYS[peakD]} · Avg session ${fmtDurationShort(data.periodSummary.avgSessionSeconds)}` : 'Waiting for viewing data';

    const avgBandwidthText = data.periodSummary.avgBytesPerWatchHour > 0
      ? `${fmtBytes(data.periodSummary.avgBytesPerWatchHour)}/hr`
      : '—';
    $('#player-health-metrics').innerHTML = `
      <div class="mini-stat"><span>Avg startup</span><strong>${data.periodSummary.avgStartupLatencyMs !== null ? `${fmtInt(data.periodSummary.avgStartupLatencyMs)} ms` : '—'}</strong></div>
      <div class="mini-stat"><span>Failure rate</span><strong>${data.periodSummary.playbackFailureRatePercent ?? 0}%</strong></div>
      <div class="mini-stat"><span>Stalls / watch hr</span><strong>${data.periodSummary.stallsPerWatchHour}</strong></div>
      <div class="mini-stat"><span>Buffering share</span><strong>${data.periodSummary.bufferingRatioPercent}%</strong></div>
      <div class="mini-stat"><span>Dropped frames</span><strong>${data.periodSummary.droppedFrameRatioPercent ?? 0}%</strong></div>
      <div class="mini-stat"><span>Engine fallbacks</span><strong>${data.periodSummary.fallbackRatePercent ?? 0}%</strong></div>
      <div class="mini-stat"><span>Avg bandwidth</span><strong>${escapeHtml(avgBandwidthText)}</strong></div>
    `;

    renderDailyChart(data.dailySeries);
    renderHourlyChart(data.hourlyActivity, peakH);
    renderWeekdays(data.weekdayActivity, peakD);

    renderBarList('list-engines', data.breakdowns.engines);
    renderBarList('list-failures', data.breakdowns.failureCodes, { fillClass: 'bar-fill--danger' });
    renderBarList('list-bytes-sources', data.breakdowns.bytesSources, {
      valueFn: (item) => item.bytesConsumed,
      formatFn: fmtBytes,
      fillClass: 'bar-fill--orange'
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
    renderBarList('list-adaptive-buffers', data.breakdowns.adaptiveBuffers || [], {
      labelFn: (item) => ADAPTIVE_BUFFER_LABELS[item.name] || item.name,
      fillClass: 'bar-fill--orange'
    });
    renderBarList('list-session-durations', data.breakdowns.sessionDurations || []);
    renderBarList('list-startup-latencies', data.breakdowns.startupLatencies || [], {
      fillClass: 'bar-fill--orange'
    });
    renderBarList('list-session-modes', data.breakdowns.sessionModes || [], {
      labelFn: (item) => SESSION_MODE_LABELS[item.name] || item.name,
      showShare: false
    });
    renderBarList('list-versions', data.breakdowns.versions);
    renderBarList('list-platforms', data.breakdowns.platforms);
    renderBarList('list-distributions', data.breakdowns.distributions);
    renderBarList('list-display-resolutions', data.breakdowns.displayResolutions || []);
    renderBarList('list-countries', data.breakdowns.countries);
    renderBarList('list-features', data.breakdowns.features, {
      labelFn: (item) => FEATURE_LABELS[item.name] || item.name,
      showShare: false,
      limit: 50
    });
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
    renderCrashes(data.recentCrashes || []);

    $('#last-updated').textContent = `Updated ${new Date(data.generatedAtUtc).toLocaleTimeString()}`;
  }

  async function loadOverview() {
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
      showStatus(`Could not load telemetry overview: ${error.message}`);
    }
  }

  document.querySelectorAll('.range-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      currentDays = btn.dataset.days || '30';
      document.querySelectorAll('.range-btn').forEach(el => el.classList.toggle('is-active', el === btn));
      void loadOverview();
    });
  });

  document.querySelectorAll('.metric-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      currentMetric = btn.dataset.metric || 'watchHours';
      document.querySelectorAll('.metric-tab').forEach(el => el.classList.toggle('is-active', el === btn));
      if (latestData) renderDailyChart(latestData.dailySeries);
    });
  });

  $('#refresh-btn').addEventListener('click', () => void loadOverview());

  void loadOverview();
  setInterval(() => {
    if (!document.hidden) void loadOverview();
  }, 30000);
})();
