const { randomUUID } = require('node:crypto');

function createActivitySender(send) {
  const retryDelays = [1000, 5000, 20000];
  let timer;
  let pendingNonce;
  let latest;
  let key;
  let retries = 0;

  function reset() {
    clearTimeout(timer);
    pendingNonce = latest = key = undefined;
    retries = 0;
  }

  function respond(nonce, failed) {
    if (!pendingNonce || nonce !== pendingNonce) return;
    clearTimeout(timer);
    pendingNonce = undefined;
    if (!failed) return;
    if (retries === retryDelays.length) return reset();
    timer = setTimeout(publish, retryDelays[retries++]);
  }

  function publish() {
    const nonce = randomUUID();
    pendingNonce = nonce;
    const activity = { ...latest };
    if (retries === retryDelays.length) delete activity.assets;
    timer = setTimeout(() => respond(nonce, true), 10000);
    send({ cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity }, nonce });
  }

  function update(activity) {
    const nextKey = JSON.stringify(activity);
    if (key === nextKey) return;
    reset();
    key = nextKey;
    latest = activity;
    timer = setTimeout(publish, 200);
  }

  return { update, respond, reset };
}

function getDiscordIpcPaths({ platform, env }) {
  if (platform === 'win32') {
    return Array.from({ length: 10 }, (_, pipeIndex) => `\\\\.\\pipe\\discord-ipc-${pipeIndex}`);
  }

  const basePaths = [...new Set([
    env.XDG_RUNTIME_DIR,
    env.TMPDIR,
    env.TMP,
    env.TEMP,
    '/tmp'
  ]
    .filter(value => typeof value === 'string' && value.trim())
    .map(value => value.replace(/\/+$/, '') || '/'))];

  const paths = [];
  for (let pipeIndex = 0; pipeIndex < 10; pipeIndex++) {
    for (const basePath of basePaths) {
      const separator = basePath === '/' ? '' : '/';
      paths.push(`${basePath}${separator}discord-ipc-${pipeIndex}`);
    }
  }
  return paths;
}

module.exports = { getDiscordIpcPaths, createActivitySender };
