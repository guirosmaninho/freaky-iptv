const { test, expect, _electron: electron } = require('playwright/test');
const { closeTestApp } = require('./closeTestApp.cjs');
const { revealHud, clickHud } = require('./revealHud.cjs');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');

let app, page, dataDir;
const sizes = [[1024, 600], [1440, 900], [1728, 1000]];
const settings = {playlistUrl:'',epgUrl:'',favoriteChannelIds:[],recentlyViewedChannelIds:[],autoplayLastChannel:false,autoRefreshHours:0,historyRetentionDays:3650,discordRpcEnabled:false,appearance:'light',language:'en',openedReviewIds:[],dismissedReviewIds:[]};

async function resizeNative(width, height) {
  const actual = await app.evaluate(({BrowserWindow},size)=>{const win=BrowserWindow.getAllWindows()[0];win.setContentSize(...size);return win.getContentSize();},[width,height]);
  // No page.setViewportSize: Chromium must follow the real desktop window.
  await expect.poll(()=>page.evaluate(()=>[innerWidth,innerHeight])).toEqual(actual);
  const shell=await page.locator('.app-shell').boundingBox();
  expect(Math.round(shell.width)).toBe(actual[0]);
  expect(Math.round(shell.height)).toBe(actual[1]);
}
async function contained(selectors) {
  const issues=await page.evaluate(selectors=>{
    const main=document.querySelector('.app-main-surface').getBoundingClientRect();
    return selectors.flatMap(selector=>Array.from(document.querySelectorAll(selector)).flatMap(el=>{
      const r=el.getBoundingClientRect();if(!r.width||!r.height)return [];
      return r.left<main.left-1||r.right>main.right+1?[`${selector}: ${Math.round(r.left)}..${Math.round(r.right)} outside ${Math.round(main.left)}..${Math.round(main.right)}`]:[];
    }));
  },selectors);
  expect(issues).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
}

test.beforeEach(async()=>{
  dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'freaky-layout-'));
  app=await electron.launch({args:['.','--disable-gpu'],cwd:path.resolve(__dirname,'..'),env:{...process.env,FREAKYIPTV_E2E:'1',FREAKYIPTV_DATA_DIR:dataDir}});
  page=await app.firstWindow();await page.waitForLoadState('domcontentloaded');
  await page.clock.install({time:new Date('2026-10-28T12:00:00Z')});
  await page.evaluate(s=>window.electron.saveSettings(s),settings);
  await page.reload();
});
test.afterEach(async()=>{await closeTestApp(app);if(dataDir)fs.rmSync(dataDir,{recursive:true,force:true});});

test('keeps first-run setup and an existing viewing review within the native window',async()=>{
  await page.evaluate(()=>window.electron.saveHistory([{
    sessionId:'layout-weekly',channelId:'layout-0',canonicalChannelId:'layout-0',channelName:'Sport TV 1 Full HD',baseChannelName:'Sport TV 1',channelGroup:'Sports',
    startTimeUtc:'2026-10-20T19:00:00Z',endTimeUtc:'2026-10-20T21:00:00Z',playingDurationMs:7200000,bytesConsumed:1048576,bytesSource:'network',qualityLabel:'FHD',streamMode:'copy'
  }]));
  await page.reload();
  await expect(page.locator('.review-banner')).toBeVisible();
  for(const [width,height] of sizes){
    await resizeNative(width,height);
    await contained(['.home-page','.home-greeting-hero','.review-banner','.review-banner-open']);
    const overflow=await page.locator('.home-page').evaluate(el=>el.scrollWidth>el.clientWidth+1);
    expect(overflow).toBe(false);
    await page.locator('.review-banner-dismiss').scrollIntoViewIfNeeded();
    await expect(page.getByRole('button',{name:'Add playlist',exact:true})).toBeInViewport();
  }
});

async function seedChannels(now = Date.now()) {
  const playlistUrl='https://layout.example.test/channels.m3u';
  const channels=Array.from({length:400},(_,i)=>({id:`layout-${i}`,tvgId:`layout-${i}`,name:`Channel ${String(i).padStart(3,'0')}`,groupTitle:i%2?'Sports':'General',logoUrl:'',streamUrl:`https://layout.example.test/stream/${i}`,duration:-1,attributes:{}}));
  const programs=channels.flatMap(c=>[0,1].map(slot=>({channelId:c.id,title:`${slot?'Next':'Current'} ${c.name}`,subTitle:'',description:'',category:'',iconUrl:'',startUtc:new Date(now+(slot?30:-30)*60000).toISOString(),stopUtc:new Date(now+(slot?90:30)*60000).toISOString(),rawStart:'',rawStop:''})));
  const cache={schemaVersion:1,playlistUrlHash:createHash('sha256').update(playlistUrl).digest('hex').slice(0,16),epgUrlHash:'',parserVersion:'react-ts-v1',savedAtUtc:new Date().toISOString(),channels,programs,epgChannelDisplayNames:{},epgNormalizedNameMap:{}};
  await page.evaluate(async({s,cache})=>{await window.electron.saveSettings(s);await window.electron.saveCache(cache);},{s:{...settings,playlistUrl,favoriteChannelIds:channels.slice(0,6).map(c=>c.id)},cache});await page.reload();
}

test('shows live programme progress between the channel and player buttons', async () => {
  test.setTimeout(90_000);
  const transportPosition = () => page.locator('.hud-transport').evaluate(transport => {
    const player = transport.closest('.player-shell').getBoundingClientRect();
    const rect = transport.getBoundingClientRect();
    return { left: rect.left - player.left, bottom: player.bottom - rect.bottom, width: rect.width, height: rect.height };
  });
  const now = await page.evaluate(() => Date.now());
  await page.clock.setFixedTime(now);
  await seedChannels(now);
  for (const [language, appearance] of [['pt-PT', 'light'], ['en', 'dark']]) {
    const en = language === 'en';
    await page.evaluate(prefs => window.electron.patchSettings(prefs), { language, appearance });
    await page.reload();
    await page.getByRole('button', { name: en ? 'Live TV' : 'TV em direto', exact: true }).click();
    await page.locator('.channel-card > button').first().click();
    await page.getByRole('button', { name: en ? 'Expand player' : 'Expandir leitor', exact: true }).click();
    const hud = page.locator('.hud-controls-shell');
    const progress = hud.getByRole('progressbar', { name: /^Current Channel/ });
    await expect(progress).toHaveAttribute('aria-valuenow', '50');
    const times = [-30, 30].map(offset => new Date(now + offset * 60_000)
      .toLocaleTimeString(en ? 'en-US' : 'pt-PT', { hour: '2-digit', minute: '2-digit' }));
    await expect(hud.locator('.hud-programme time')).toHaveText(times);
    const remaining = en ? '30 min left' : 'Faltam 30 min';
    await expect(hud.locator('.hud-programme-minutes span')).toHaveText(['60 min', remaining]);
    await expect(progress).toHaveAttribute('aria-valuetext', `${times.join(' – ')} · 60 min · ${remaining}`);
    for (const width of [1024, 1201, 1280, 1321, 1440]) {
      await resizeNative(width, 688);
      await revealHud(page);
      if (!process.env.CI) await hud.screenshot({ path: `output/layout/${language}-${width}-hud.png`, animations: 'disabled' });
      const [channel, programme, transport] = await hud.evaluate(el =>
        ['.hud-channel', '.hud-programme', '.hud-transport'].map(selector => {
          const node = el.querySelector(selector);
          const { left, right, top, bottom } = node.getBoundingClientRect();
          return { left, right, top, bottom, overflow: node.scrollWidth - node.clientWidth };
        }));
      expect(programme.overflow).toBeLessThanOrEqual(1);
      const [duration, left] = await hud.locator('.hud-programme-minutes span').evaluateAll(nodes =>
        nodes.map(node => node.getBoundingClientRect()));
      expect(duration.left).toBeCloseTo(programme.left);
      expect(left.right).toBeCloseTo(programme.right);
      expect(duration.right).toBeLessThan(left.left);
      expect((await progress.boundingBox()).width).toBeGreaterThan(30);
      expect(programme.right).toBeLessThan(transport.left);
      expect(channel.right < programme.left || channel.bottom < programme.top).toBe(true);
      if (width >= 1440) expect(channel.right).toBeLessThan(programme.left);
    }
    const more = hud.getByRole('button', { name: en ? 'More options' : 'Mais opções' });
    const pip = hud.getByRole('button', { name: en ? 'Picture-in-picture' : 'Imagem na imagem' });
    const actions = hud.locator('.player-popover--right');
    const initial = await transportPosition();
    await expect(pip).toBeVisible();
    await expect(actions).toBeHidden();
    await clickHud(more);
    await expect(actions).toBeInViewport();
    // Screenshot, recording, statistics, two channels, mini player, picture size, sleep timer.
    await expect(actions.getByRole('button')).toHaveCount(7);
    await expect(actions.getByRole('button').first()).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(actions.getByRole('button').nth(1)).toBeFocused();
    if (!process.env.CI) await actions.screenshot({ path: `output/layout/${language}-more.png` });
    await page.keyboard.press('Escape');
    await expect(actions).toBeHidden();
    await expect(more).toBeFocused();
    await clickHud(more);
    await clickHud(more);
    await expect(actions).toBeHidden();
    await clickHud(more);
    await actions.getByRole('button', { name: en ? 'Playback statistics' : 'Estatísticas de reprodução' }).click();
    await expect(actions).toBeHidden();
    await expect(page.locator('.player-stats-panel')).toBeVisible();
    await page.locator('.player-stats-panel button').first().click();
    const engine = hud.getByRole('combobox');
    await expect(engine).toBeHidden();
    await clickHud(hud.locator('.player-quality-button'));
    await expect(engine).toBeHidden();
    await hud.getByRole('button', { name: en ? 'Advanced' : 'Avançadas', exact: true }).click();
    await expect(engine).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(engine).toBeHidden();
    const volume = hud.locator('.hud-volume-slider');
    await expect(volume).toHaveCSS('opacity', '0');
    await revealHud(page);
    await hud.locator('.player-volume button').hover();
    await expect(volume).toHaveCSS('opacity', '1');
    await volume.locator('input').hover();
    await expect(volume).toHaveCSS('opacity', '1');
    expect(await transportPosition()).toEqual(initial);
  }
  const initialPosition = await transportPosition();
  await page.clock.setSystemTime(now);
  await page.clock.fastForward(29 * 60_000);
  await expect(page.locator('.hud-programme-minutes span')).toHaveText(['60 min', '1 min left']);
  await page.clock.fastForward(60_000);
  await expect(page.locator('.hud-programme strong')).toHaveText(/^Next Channel/);
  await page.clock.fastForward(60 * 60_000);
  await expect(page.locator('.hud-programme')).toHaveCount(0);
  expect(await transportPosition()).toEqual(initialPosition);
});

test('animates both sidebar icons when the active section changes', async () => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const sidebar = page.locator('.liquid-sidebar');
  const home = sidebar.getByRole('button', { name: 'Home', exact: true });
  const settingsButton = sidebar.getByRole('button', { name: 'Settings', exact: true });
  const homeFill = home.locator('.sidebar-icon-fill');
  const settingsFill = settingsButton.locator('.sidebar-icon-fill');
  await expect(homeFill).toHaveCSS('fill-opacity', '1');
  await expect(settingsFill).toHaveCSS('fill-opacity', '0');

  // Sample both transitions at the midpoint, independently of the frame rate.
  await sidebar.evaluate(el => {
    el.addEventListener('transitionrun', event => {
      if (event.propertyName !== 'fill-opacity') return;
      const animation = event.target.getAnimations().find(a => a.transitionProperty === 'fill-opacity');
      animation.pause();
      animation.currentTime = animation.effect.getTiming().duration / 2;
    });
  });
  await settingsButton.click();
  await expect(settingsButton).toHaveAttribute('aria-current', 'page');
  for (const fill of [homeFill, settingsFill]) {
    await expect(fill).toHaveCSS('fill-opacity', '0.5');
    await fill.evaluate(el => el.getAnimations().forEach(animation => animation.finish()));
  }
  await expect(homeFill).toHaveCSS('fill-opacity', '0');
  await expect(settingsFill).toHaveCSS('fill-opacity', '1');
});

test('keeps sidebar icons fixed throughout collapse and expansion', async () => {
  await seedChannels();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  for (const [language, appearance, width, height] of [['en', 'dark', 1280, 688], ['pt-PT', 'light', 1024, 600]]) {
    await resizeNative(width, height);
    await page.evaluate(prefs => window.electron.patchSettings(prefs), { language, appearance });
    await page.reload();
    const sidebar = page.locator('.liquid-sidebar');
    const toggle = sidebar.locator('.sidebar-toggle-button');
    const expanded = width >= 1200;
    await expect(sidebar.getByRole('button', { name: language === 'en' ? 'Settings' : 'Definições' })).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', String(expanded));
    const positions = () => sidebar.evaluate(el =>
      Array.from(el.querySelectorAll('nav svg, .sidebar-footer-nav svg'), icon => {
        const { x, y } = icon.getBoundingClientRect();
        return [x, y];
      }));
    const initial = await positions();
    for (const open of [!expanded, expanded]) {
      await toggle.press('Enter');
      await expect(toggle).toHaveAttribute('aria-expanded', String(open));
      for (const progress of [0.1, 0.5, 0.9]) {
        await sidebar.evaluate((el, fraction) => {
          for (const animation of el.getAnimations({ subtree: true })) {
            animation.pause();
            animation.currentTime = animation.effect.getTiming().duration * fraction;
          }
        }, progress);
        expect(await positions()).toEqual(initial);
      }
      await sidebar.evaluate(el => el.getAnimations({ subtree: true }).forEach(animation => animation.finish()));
      expect(await positions()).toEqual(initial);
      await expect(sidebar.locator('.sidebar-brand-name')).toHaveCSS('opacity', open ? '1' : '0');
      await expect(toggle).toBeFocused();
    }
  }

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('.sidebar-toggle-button').click();
  const sidebar = page.locator('.liquid-sidebar');
  await expect(sidebar.locator('.sidebar-brand-name')).toHaveCSS('opacity', '1');
  await expect(sidebar.locator('.sidebar-brand-name')).toHaveCSS('transition-delay', '0s');
});

test('scrolls settings behind the compact player and brings the last controls above it', async () => {
  // Three native window sizes, each with a reload and all five settings panels.
  test.slow();
  await seedChannels();
  for (const [language, appearance, width, height] of [['en', 'dark', 1280, 688], ['pt-PT', 'light', 1024, 600], ['en', 'light', 1440, 900]]) {
    await page.evaluate(async prefs => window.electron.saveSettings({ ...await window.electron.loadSettings(), ...prefs }), { language, appearance });
    await page.reload();
    await resizeNative(width, height);
    const en = language === 'en';
    await page.getByRole('button', { name: en ? 'Live TV' : 'TV em direto', exact: true }).click();
    await page.locator('.channel-card > button').first().click();
    const player = page.locator('.player-shell--compact');
    await expect(player).toBeVisible();
    await page.getByRole('button', { name: en ? 'Settings' : 'Definições', exact: true }).click();
    const panel = page.locator('.settings-category-panel');
    await expect(panel).toBeVisible();
    await page.locator('.settings-page').evaluate(el => Promise.all(el.getAnimations().map(anim => anim.finished)));
    const bar = await player.boundingBox();
    const form = await panel.boundingBox();
    const group = await panel.locator('.settings-group').boundingBox();
    expect(form.y + form.height).toBeGreaterThanOrEqual(bar.y + bar.height - 8);
    expect(group.y + group.height).toBeGreaterThan(bar.y);
    await page.screenshot({ path: `output/layout/${language}-${width}-settings-player.png`, animations: 'disabled' });
    await page.getByLabel(en ? 'Playlist name' : 'Nome da lista', { exact: true }).fill('Edited');
    const guide = page.locator('#settings-epg-url');
    await guide.focus();
    const focused = await guide.boundingBox();
    expect(focused.y + focused.height).toBeLessThan(bar.y);
    const sync = page.getByRole('button', { name: en ? 'Synchronise now' : 'Sincronizar agora', exact: true });
    await panel.evaluate(el => { el.scrollTop = el.scrollHeight; });
    const actions = await page.locator('.settings-save-bar').boundingBox();
    const last = await sync.boundingBox();
    expect(actions.y + actions.height).toBeLessThanOrEqual(form.y);
    expect(last.y).toBeGreaterThanOrEqual(form.y);
    expect(last.y + last.height).toBeLessThan(bar.y);
    await sync.click({ trial: true });
    await page.getByRole('button', { name: en ? 'Discard' : 'Descartar', exact: true }).click();

    const categories = page.locator('.settings-category-nav button');
    await expect(categories).toHaveCount(5);
    for (const category of await categories.all()) {
      await category.click();
      // Changing categories replaces the panel. Wait for the new selection
      // before scrolling and measuring the final section in that panel.
      await expect(category).toHaveAttribute('aria-current', 'page');
      await expect.poll(async () => {
        await panel.evaluate(el => { el.scrollTop = el.scrollHeight; });
        const end = await panel.locator('.settings-group').last().boundingBox();
        return (await player.boundingBox()).y - (end.y + end.height);
      }, { message: await category.innerText() }).toBeGreaterThanOrEqual(12);
    }
  }
});

test('keeps every screen and all settings categories usable across native window sizes and locales',async()=>{
  await seedChannels();
  for(const language of ['en','pt-PT']){
    await page.evaluate(async lang=>{const s=await window.electron.loadSettings();await window.electron.saveSettings({...s,language:lang});},language);await page.reload();
    const labels=language==='en'?['Home','Live TV','Favourites','TV Guide','Statistics','Recordings','About','Settings']:['Início','TV em direto','Favoritos','Guia TV','Estatísticas','Gravações','Sobre','Definições'];
    const categories=language==='en'?['Sources','Playback','Appearance','Privacy','Advanced']:['Fontes','Reprodução','Aspeto','Privacidade','Avançadas'];
    for(const [width,height] of sizes){
      await resizeNative(width,height);
      for(const label of labels){
        await page.getByRole('button',{name:label,exact:true}).click();
        await page.screenshot({path:`output/layout/${language}-${width}-${label.replaceAll(' ','-')}.png`});
        await contained(['.page-header','.live-toolbar','.home-page','.review-banner','.settings-page','.settings-save-bar','.about-page','.stats-summary-grid','.recordings-header']);
        if(label===labels[7]){
          for(const category of categories){await page.getByRole('button',{name:category,exact:true}).click();await contained(['.settings-category-panel','.settings-group','.settings-save-bar']);await expect(page.locator('.settings-save-bar')).toBeInViewport();}
        }
      }
    }
  }
});

test('fits viewing statistics, charts and sharing at native window sizes', async () => {
  await page.evaluate(async () => {
    const history = Array.from({ length: 2400 }, (_, index) => {
      const start = Date.now() - (index + 1) * 3_600_000;
      return {
        sessionId: 'stats-' + index, channelId: 'channel-' + index % 400,
        channelName: 'National Sports Network International ' + index % 400,
        channelGroup: 'International sports and documentaries',
        startTimeUtc: new Date(start).toISOString(), endTimeUtc: new Date(start + 3_000_000).toISOString(),
        playingDurationMs: 3_000_000, bytesConsumed: 5_000_000_000, bytesSource: 'proxy',
        streamMode: 'hardware', startupLatencyMs: 900, qualityLabel: 'FHD'
      };
    });
    await window.electron.saveHistory(history);
  });

  for (const [language, appearance] of [['pt-PT', 'dark'], ['en', 'light']]) {
    const en = language === 'en';
    // The app chooses the initial sidebar state from the window width at startup.
    await resizeNative(1440, 900);
    await page.evaluate(async options => {
      await window.electron.saveSettings({ ...await window.electron.loadSettings(), ...options });
    }, { language, appearance });
    await page.reload();
    await page.getByRole('button', { name: en ? 'Statistics' : 'Estatísticas', exact: true }).click();
    await expect(page.locator('.stats-top-row')).toHaveCount(10);
    await expect(page.locator('.stats-filters select').last().locator('option')).toHaveCount(401);
    await expect(page.locator('html')).toHaveAttribute('data-theme', appearance);

    for (const [width, height] of [[1440, 900], [1280, 800], [1024, 600]]) {
      await resizeNative(width, height);
      await contained(['.stats-panel', '.stats-card-value', '.stats-filters button', '.stats-heatmap-week']);
      await expect(page.locator('.stats-distribution-grid')).toBeInViewport({ ratio: 1 });
      const layout = await page.evaluate(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        const stats = document.querySelector('.stats-page');
        const calendar = rect('.stats-heatmap-weeks');
        return {
          overflow: stats.scrollWidth - stats.clientWidth,
          filterRows: new Set([...document.querySelectorAll('.stats-filters :is(input, select, button)')]
            .map(el => Math.round(el.getBoundingClientRect().top))).size,
          calendarFill: calendar.width / rect('.stats-heatmap-panel').width,
          rightGap: Math.abs(calendar.right - rect('.stats-heatmap-week:last-child').right)
        };
      });
      expect(layout.overflow).toBe(0);
      expect(layout.filterRows).toBe(1);
      expect(layout.calendarFill).toBeGreaterThan(.85);
      expect(layout.rightGap).toBeLessThan(1);
    }

    const share = page.getByRole('button', { name: en ? 'Share statistics' : 'Partilhar estatísticas' });
    await share.click();
    await expect(page.getByRole('dialog')).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('button', { name: en ? 'Save PNG' : 'Guardar PNG' })).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(share).toBeFocused();
    const calendar = page.locator('.stats-heatmap-weeks');
    const before = await calendar.evaluate(el => el.clientWidth);
    await page.locator('.sidebar-toggle-button').click();
    await expect.poll(() => calendar.evaluate(el => el.clientWidth)).toBeGreaterThan(before + 100);
    await page.locator('.sidebar-toggle-button').click();
    await expect.poll(() => calendar.evaluate(el => el.clientWidth)).toEqual(before);
    await page.locator('.stats-hour-bar-shell').first().focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('.stats-hour-bar-shell').nth(1)).toBeFocused();
    await page.locator('.stats-heatmap-cell').last().focus();
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('.stats-heatmap-cell').nth(-8)).toBeFocused();
    await page.locator('#stats-tab-all').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#stats-tab-month')).toBeFocused();
  }
});
