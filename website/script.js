if (typeof document !== 'undefined') {
  const screens = {
    home: { title: 'Make yourself at home.', description: 'Pick up where you left off and keep your favourites close.', alt: 'Freaky IPTV home screen with example content', count: '01 / 04' },
    live: { title: 'Find something to watch.', description: 'Browse your channels and settle in with the ones you love.', alt: 'Freaky IPTV live TV screen with example channels', count: '02 / 04' },
    guide: { title: 'See what’s on.', description: 'Explore your schedule and see what is coming up next.', alt: 'Freaky IPTV programme guide with example programming', count: '03 / 04' },
    stats: { title: 'Get the bigger picture.', description: 'Look back at your viewing history and local statistics.', alt: 'Freaky IPTV statistics screen with example viewing history', count: '04 / 04' }
  };
  const buttons = document.querySelectorAll('.screen-tab');
  const screenImage = document.querySelector('#showcase-image');
  buttons.forEach((button) => button.addEventListener('click', () => {
    const screen = screens[button.dataset.screen];
    if (!screen || !screenImage) return;
    buttons.forEach((item) => { const selected = item === button; item.classList.toggle('active', selected); item.setAttribute('aria-pressed', String(selected)); });
    screenImage.src = `assets/app-previews/${button.dataset.screen}.png`;
    screenImage.alt = screen.alt;
    document.querySelector('#screen-title').textContent = screen.title;
    document.querySelector('#screen-description').textContent = screen.description;
    document.querySelector('#screen-counter').textContent = screen.count;
  }));
  if ('IntersectionObserver' in window && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    document.documentElement.classList.add('js');
    const observer = new IntersectionObserver((entries, instance) => entries.forEach((entry) => {
      if (entry.isIntersecting) { entry.target.classList.add('visible'); instance.unobserve(entry.target); }
    }), { threshold: 0.08 });
    document.querySelectorAll('.reveal').forEach((item) => observer.observe(item));
  }
  const tickerPause = document.querySelector('.ticker-pause');
  tickerPause?.addEventListener('click', () => {
    const paused = tickerPause.getAttribute('aria-pressed') !== 'true';
    tickerPause.setAttribute('aria-pressed', String(paused));
    tickerPause.setAttribute('aria-label', paused ? 'Play moving text' : 'Pause moving text');
    tickerPause.textContent = paused ? '▶' : 'Ⅱ';
    tickerPause.closest('.ticker').classList.toggle('paused', paused);
  });

  const statsSection = document.querySelector('#stats');
  if (statsSection && typeof fetch === 'function') {
    const fmtInt = (n) => Math.round(Number(n) || 0).toLocaleString('en-US');
    const fmtHours = (seconds) => {
      const hrs = (Number(seconds) || 0) / 3600;
      if (hrs >= 100) return `${Math.round(hrs).toLocaleString('en-US')} hrs`;
      if (hrs >= 1) return `${hrs.toFixed(1)} hrs`;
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
    const setText = (selector, text) => {
      const el = document.querySelector(selector);
      if (el) el.textContent = text;
    };
    const loadPublicStats = async () => {
      try {
        const res = await fetch('/api/v1/public/stats', { headers: { Accept: 'application/json' } });
        if (!res.ok) return;
        const data = await res.json();
        if (!data || typeof data !== 'object') return;
        setText('#stat-watch-hours', fmtHours(data.totalWatchSeconds));
        setText('#stat-watch-minutes', `${fmtInt(data.totalWatchMinutes)} minutes watched`);
        setText('#stat-sessions', fmtInt(data.totalSessions));
        setText('#stat-users', fmtInt(data.totalUsers));
        setText('#stat-mau', data.activeMonthlyUsers > 0 ? `${fmtInt(data.activeMonthlyUsers)} active this month` : 'Zero device IDs stored');
        setText('#stat-bytes', fmtBytes(data.totalBytesConsumed));
        setText('#stat-online', fmtInt(data.onlineNow));
        setText('#stat-watching-now', `${fmtInt(data.watchingNow)} watching live now`);
        setText(
          '#stat-watching-pill',
          data.onlineNow > 0
            ? `${fmtInt(data.onlineNow)} online · ${fmtInt(data.watchingNow)} watching`
            : 'Live anonymous counters'
        );
      } catch {
        // Keep static placeholders when telemetry API is unreachable (e.g. static local preview).
      }
    };
    loadPublicStats();
    setInterval(loadPublicStats, 60 * 1000);
  }
}
