const assert = require('node:assert/strict');
const { Duplex } = require('node:stream');
const { setTimeout: delay } = require('node:timers/promises');
const { it } = require('node:test');
const { createDiscordPresence } = require('../electron/discordPresence.cjs');
const { DISCORD_CLIENT_ID } = require('../electron/hostConstants.cjs');

function frame(op, payload) {
  const json = Buffer.from(JSON.stringify(payload));
  const header = Buffer.alloc(8);
  header.writeUInt32LE(op, 0);
  header.writeUInt32LE(json.length, 4);
  return Buffer.concat([header, json]);
}

function fakeDiscord() {
  const packets = [];
  let socket;
  const connect = () => {
    socket = new Duplex({
      read() {},
      write(chunk, _encoding, callback) {
        packets.push({ op: chunk.readUInt32LE(0), body: JSON.parse(chunk.subarray(8).toString('utf8')) });
        callback();
      }
    });
    setImmediate(() => socket.emit('connect'));
    return socket;
  };
  return { connect, packets, reply: (op, payload) => socket.push(frame(op, payload)), socket: () => socket };
}

it('shows channel, programme and artwork by default and clears presence when the window closes', async () => {
  const discord = fakeDiscord();
  const presence = createDiscordPresence({ platform: 'linux', env: { XDG_RUNTIME_DIR: '/run/user/1' }, connect: discord.connect, logger: { log() {}, error() {} } });
  await presence.applySettings({});
  await delay(5);
  assert.deepEqual(discord.packets[0], { op: 0, body: { v: 1, client_id: DISCORD_CLIENT_ID } });
  discord.reply(1, { evt: 'READY' });
  await delay(5);
  presence.setActivity('News 24', '2026-01-01T10:00:00.000Z', 'https://cdn.invalid/logo.png', 'Morning show');
  // Activity updates are debounced by the sender.
  await delay(300);
  const activity = discord.packets.at(-1).body.args.activity;
  assert.equal(activity.details, 'News 24');
  assert.equal(activity.state, 'Morning show');
  assert.match(activity.assets.large_image, /^https:\/\/images\.weserv\.nl\/\?url=https%3A%2F%2Fcdn\.invalid%2Flogo\.png/);

  presence.clearForClosedWindow();
  await delay(5);
  assert.equal(discord.packets.at(-1).body.args.activity, null);
  // Half-closed so Discord can finish replying, then destroyed.
  assert.equal(discord.socket().writableEnded, true);
  await delay(1100);
  assert.equal(discord.socket().destroyed, true);
});

it('sends only plain https artwork and URL-free text to Discord, keeping the defaults on', async () => {
  const { safeArtworkUrl, safeActivityText } = require('../electron/discordPresence.cjs');
  for (const plain of ['https://cdn.invalid/logo.png', 'https://images.invalid/channels/sky-sports-main-event-uk.png',
    'https://cdn.invalid/logos/3f2a9c1e-7b4d-4e8a-9f00-12ab34cd56ef.png', 'https://res.invalid/image/w_200,h_200/news.png']) {
    assert.equal(safeArtworkUrl(plain), plain);
  }
  for (const unsafe of [
    'https://cdn.invalid/logo.png?token=synthetic-secret',
    'https://cdn.invalid/logo.png?',
    'https://cdn.invalid/logo.png#sig',
    'https://viewer:synthetic-secret@cdn.invalid/logo.png',
    'http://cdn.invalid/logo.png',
    'ftp://cdn.invalid/logo.png',
    'https://cdn.invalid/token/abc/logo.png',
    'https://cdn.invalid/auth=synthetic/logo.png',
    'https://cdn.invalid/a;jsessionid=1/logo.png',
    'https://cdn.invalid/9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08/logo.png',
    'https://cdn.invalid/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln/logo.png',
    'https://cdn.invalid/QmFzZTY0VG9rZW5WYWx1ZUhlcmU/logo.png',
    'https://cdn.invalid/%3Ftoken%3Dabc/logo.png',
    'https://localhost/logo.png', 'https://192.168.1.4/logo.png', 'https://[::1]/logo.png'
  ]) {
    assert.equal(safeArtworkUrl(unsafe), null, unsafe);
  }
  assert.equal(safeActivityText('News 24'), 'News 24');
  for (const text of ['http://provider.invalid/live/user/pass/1.ts', 'Watch at www.provider.invalid', 'viewer:secret@provider.invalid']) {
    assert.equal(safeActivityText(text), '', text);
  }

  const discord = fakeDiscord();
  const presence = createDiscordPresence({ platform: 'linux', env: { XDG_RUNTIME_DIR: '/run/user/1' }, connect: discord.connect, logger: { log() {}, error() {} } });
  await presence.applySettings({});
  await delay(5);
  discord.reply(1, { evt: 'READY' });
  await delay(5);
  presence.setActivity('http://provider.invalid/get.php?username=viewer&password=synthetic-secret', '', 'https://cdn.invalid/logo.png?token=synthetic-secret', 'rtmp://provider.invalid/synthetic-secret');
  await delay(300);
  const packet = JSON.stringify(discord.packets.at(-1).body);
  assert.doesNotMatch(packet, /synthetic-secret|provider\.invalid|cdn\.invalid/);
  const activity = discord.packets.at(-1).body.args.activity;
  assert.equal(activity.details, 'Watching Live TV');
  assert.equal(activity.state, 'Watching Freaky IPTV');
  assert.doesNotMatch(activity.assets.large_image, /weserv/, 'the app icon is used instead');
  presence.shutdown();
});
