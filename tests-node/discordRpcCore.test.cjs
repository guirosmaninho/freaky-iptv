const assert = require('node:assert/strict');
const test = require('node:test');

const { getDiscordIpcPaths, createActivitySender } = require('../electron/discordRpcCore.cjs');

test('only the latest activity can be retried, including after a privacy change', context => {
  const timers = context.mock.timers;
  timers.enable({ apis: ['setTimeout'] });
  const sent = [];
  const sender = createActivitySender(packet => sent.push(packet));
  sender.update({ details: 'Sport TV 1' });
  timers.tick(250);
  sender.update({ details: 'Sport TV 2' });
  sender.update({ details: 'Sporting TV' });
  timers.tick(250);
  sender.respond(sent[0].nonce, true);
  sender.respond(sent[1].nonce, true);
  sender.update({ details: 'Watching Live TV' });
  timers.tick(250);
  sender.respond(sent[2].nonce, false);
  sender.update({ details: 'Watching Live TV' });
  timers.tick(60000);
  assert.deepEqual(sent.map(packet => packet.args.activity.details), ['Sport TV 1', 'Sporting TV', 'Watching Live TV']);
  sender.reset();
  sender.update({ details: 'Watching Live TV' });
  timers.tick(250);
  sender.reset();
  timers.tick(60000);
  assert.equal(sent.length, 4);
});

test('missing Discord replies trigger bounded retries with fresh nonces', context => {
  const timers = context.mock.timers;
  timers.enable({ apis: ['setTimeout'] });
  const sent = [];
  const sender = createActivitySender(packet => sent.push(packet));
  sender.update({ details: 'Sporting TV', assets: { large_image: 'logo' } });
  for (let second = 0; second < 180; second++) timers.tick(1000);
  assert.equal(sent.length, 4);
  assert.equal(new Set(sent.map(packet => packet.nonce)).size, 4);
  assert.deepEqual(sent.at(-1).args.activity, { details: 'Sporting TV' });
});

test('tries every documented Discord IPC directory on macOS', () => {
  const paths = getDiscordIpcPaths({
    platform: 'darwin',
    env: {
      XDG_RUNTIME_DIR: '/custom/runtime',
      TMPDIR: '/var/folders/user/T/',
      TMP: '/private/tmp',
      TEMP: '/private/var/tmp'
    }
  });

  assert.deepEqual(paths.slice(0, 5), [
    '/custom/runtime/discord-ipc-0',
    '/var/folders/user/T/discord-ipc-0',
    '/private/tmp/discord-ipc-0',
    '/private/var/tmp/discord-ipc-0',
    '/tmp/discord-ipc-0'
  ]);
  assert.equal(paths.length, 50);
  assert.equal(paths.at(-1), '/tmp/discord-ipc-9');
});

test('deduplicates Unix directories and keeps all Windows pipe indices', () => {
  assert.deepEqual(
    getDiscordIpcPaths({
      platform: 'darwin',
      env: { TMPDIR: '/tmp/', TMP: '/tmp', TEMP: '/tmp//' }
    }).slice(0, 2),
    ['/tmp/discord-ipc-0', '/tmp/discord-ipc-1']
  );

  const windowsPaths = getDiscordIpcPaths({ platform: 'win32', env: {} });
  assert.equal(windowsPaths.length, 10);
  assert.equal(windowsPaths[0], '\\\\.\\pipe\\discord-ipc-0');
  assert.equal(windowsPaths[9], '\\\\.\\pipe\\discord-ipc-9');
});
