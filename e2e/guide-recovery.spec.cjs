const { test, expect, _electron: electron } = require('playwright/test');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { closeTestApp } = require('./closeTestApp.cjs');

const hash = text => createHash('sha256').update(text).digest('hex').slice(0, 16);
const xmlTime = ms => new Date(ms).toISOString().slice(0, 19).replace(/[-:T]/g, '') + ' +0000';

test('repairs an expired guide while watching and publishes programme changes to Discord', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'freaky-guide-recovery-'));
  const activities = [];
  let rejected = false;
  let visibleActivity;
  const rpc = net.createServer(socket => {
    let buffer = Buffer.alloc(0);
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 8 && buffer.length >= 8 + buffer.readUInt32LE(4)) {
        const end = 8 + buffer.readUInt32LE(4);
        const op = buffer.readUInt32LE(0);
        const message = JSON.parse(buffer.subarray(8, end));
        buffer = buffer.subarray(end);
        if (op === 0 || message.cmd === 'SET_ACTIVITY') {
          let reply = { evt: 'READY' };
          if (op !== 0) {
            const activity = message.args.activity;
            activities.push(activity);
            reply = { cmd: message.cmd, nonce: message.nonce };
            if (!rejected && activity?.details === 'Sporting TV') {
              rejected = true;
              reply.evt = 'ERROR';
              reply.data = { code: 4000 };
            } else {
              visibleActivity = activity;
            }
          }
          const body = Buffer.from(JSON.stringify(reply));
          const header = Buffer.alloc(8);
          header.writeUInt32LE(1);
          header.writeUInt32LE(body.length, 4);
          socket.write(Buffer.concat([header, body]));
        }
      }
    });
  });
  let app;
  try {
    await new Promise(resolve => rpc.listen(0, '127.0.0.1', resolve));
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ DiscordRpcEnabled: false, Language: 'en' }));
    app = await electron.launch({ args: ['.', '--disable-gpu'], cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, FREAKYIPTV_E2E: '1', FREAKYIPTV_DATA_DIR: root } });
    const page = app.windows()[0] || await app.firstWindow();
    await page.getByRole('button', { name: 'Add playlist' }).waitFor();
    const now = Date.UTC(2026, 11, 2, 12);
    const playlistUrl = 'https://guide.invalid/list';
    const epgUrl = 'https://guide.invalid/guide';
    const channel = { id: 'news-hd', tvgId: 'news', name: 'News HD', groupTitle: '', streamUrl: 'https://guide.invalid/news.mp4',
      logoUrl: 'https://guide.invalid/' + 'a'.repeat(300), duration: -1, attributes: {} };
    const title = 'Morning news ' + 'x'.repeat(300);
    const xml = '<tv>' + [[now - 3600000, now + 60000, title], [now + 60000, now + 3600000, 'Midday news']]
      .map(([start, stop, text]) => `<programme channel="news" start="${xmlTime(start)}" stop="${xmlTime(stop)}"><title>${text}</title></programme>`).join('') + '</tv>';
    await app.evaluate(({ ipcMain }, { port, epgUrl, xml }) => {
      const net = process.getBuiltinModule('node:net');
      const connect = net.createConnection.bind(net);
      net.createConnection = (address, ...args) => typeof address === 'string' && address.includes('discord-ipc-')
        ? connect(port, '127.0.0.1') : connect(address, ...args);
      process.getBuiltinModule('node:module').createRequire(`${process.cwd()}/package.json`)('./e2e/sourceStub.cjs').installSourceStub(ipcMain, url => {
        if (url === epgUrl) return xml;
        throw new Error('Playlist temporarily unavailable');
      });
    }, { port: rpc.address().port, epgUrl, xml });
    const cache = { schemaVersion: 1, parserVersion: 'react-ts-v1', playlistUrlHash: hash(playlistUrl), epgUrlHash: hash(epgUrl),
      savedAtUtc: new Date(now).toISOString(), channels: [channel], epgChannelDisplayNames: {}, epgNormalizedNameMap: {},
      programs: [{ channelId: 'news', title: 'Yesterday', startUtc: new Date(now-7200000).toISOString(), stopUtc: new Date(now-3600000).toISOString() }] };
    await page.evaluate(async ({ playlistUrl, epgUrl, cache }) => {
      const settings = await window.electron.loadSettings();
      await window.electron.saveSettings({ ...settings, playlistUrl, epgUrl, discordRpcEnabled: true, discordShowProgram: true, autoRefreshHours: 4 });
      await window.electron.saveCache(cache);
    }, { playlistUrl, epgUrl, cache });
    await page.clock.install({ time: now });
    await page.clock.pauseAt(now + 1000);
    await page.reload();
    await page.getByRole('button', { name: 'TV Guide', exact: true }).click();
    await page.getByRole('button', { name: 'Play News', exact: true }).click();
    const current = page.locator('.tv-guide-program-title--current');
    await page.clock.runFor(2000);
    await expect(current).toHaveText(title);
    await expect.poll(() => activities.at(-1)?.state).toBe(title.slice(0, 128));
    await page.clock.fastForward(65000);
    await expect(current).toHaveText('Midday news');
    await expect.poll(() => activities.at(-1)?.state).toBe('Midday news');
    const stored = await page.evaluate(() => window.electron.loadCache());
    expect(stored.programs.map(p => p.title)).toEqual([title, 'Midday news']);
    expect(stored.channels).toEqual(cache.channels);
    expect(Date.parse(stored.guideUpdatedAtUtc)).toBeGreaterThan(now);

    // Stay in the same session through an outage and a successful retry.
    const later = now + 5 * 3600000;
    const eveningXml = `<tv><programme channel="news" start="${xmlTime(later-60000)}" stop="${xmlTime(later+3600000)}"><title>Evening news</title></programme></tv>`;
    await app.evaluate(({ ipcMain }, { epgUrl, eveningXml }) => {
      let failGuide = true;
      process.getBuiltinModule('node:module').createRequire(`${process.cwd()}/package.json`)('./e2e/sourceStub.cjs').installSourceStub(ipcMain, url => {
        if (url !== epgUrl) throw new Error('Playlist offline');
        if (failGuide) { failGuide = false; throw new Error('ECONNRESET'); }
        return eveningXml;
      });
    }, { epgUrl, eveningXml });
    await page.clock.fastForward(5 * 3600000);
    await expect(page.getByRole('status').filter({ hasText: 'The guide source could not be reached.' })).toBeVisible();
    await expect.poll(() => page.evaluate(async () => (await window.electron.loadCache()).guideUpdatedAtUtc)).toBe(stored.guideUpdatedAtUtc);
    await page.clock.fastForward(5 * 60000);
    await expect(current).toHaveText('Evening news');
    await expect.poll(() => page.evaluate(async () => Date.parse((await window.electron.loadCache()).guideUpdatedAtUtc))).toBeGreaterThanOrEqual(later);
    await expect.poll(() => activities.at(-1)?.state).toBe('Evening news');

    await page.evaluate(() => window.electron.setDiscordActivity('Sport TV 1', new Date().toISOString(), '', 'Preview'));
    await expect.poll(() => visibleActivity?.details).toBe('Sport TV 1');
    const beforeSwitch = activities.length;
    await page.evaluate(async () => {
      await window.electron.saveSettings(await window.electron.loadSettings());
      await window.electron.setDiscordActivity('Sporting TV', new Date().toISOString(), '', 'Live');
    });
    await expect.poll(() => visibleActivity?.details).toBe('Sporting TV');
    expect(activities.slice(beforeSwitch).map(activity => activity.details)).toEqual(['Sporting TV', 'Sporting TV']);
    const changeDiscord = patch => page.evaluate(async changes => {
      await window.electron.saveSettings({ ...await window.electron.loadSettings(), ...changes });
    }, patch);
    await changeDiscord({ discordShowChannel: false, discordShowProgram: false, discordShowArtwork: false });
    const hidden = { details: 'Watching Live TV', state: 'Watching Freaky IPTV' };
    await expect.poll(() => visibleActivity).toMatchObject(hidden);
    await changeDiscord({ discordRpcEnabled: false });
    await expect.poll(() => visibleActivity).toBeNull();
    await changeDiscord({ discordRpcEnabled: true });
    await expect.poll(() => visibleActivity).toMatchObject(hidden);
    await page.evaluate(() => window.electron.clearDiscordActivity());
    await expect.poll(() => visibleActivity?.state).toBe('Idle');
  } finally {
    await closeTestApp(app);
    await new Promise(resolve => rpc.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});
