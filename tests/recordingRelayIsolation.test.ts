import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';

const requireFromProject = createRequire(join(process.cwd(), 'package.json'));
const { createPlaybackRelayService } = requireFromProject('./electron/playbackRelay.cjs');
const { createLocalMediaRegistry } = requireFromProject('./electron/localMedia.cjs');

function relayService() {
  const media = createLocalMediaRegistry({ getAllowedOrigin: () => 'app://freaky' });
  const upstreams: PassThrough[] = [];
  const service = createPlaybackRelayService({
    media,
    logger: { warn() {} },
    openUpstream: async () => {
      const upstream = Object.assign(new PassThrough(), { statusCode: 200, headers: { 'content-type': 'video/MP2T' } });
      upstreams.push(upstream);
      return upstream;
    }
  });
  return { service, upstreams };
}

describe('recording relay isolation', () => {
  it('keeps the playback relay alive while using it as the recording input', async () => {
    const { service } = relayService();
    try {
      const relay = await service.start('https://provider.invalid/live/1.ts');
      service.acquire(relay.id, 'recording');
      assert.match(service.recorderUrl(relay), /&consumer=recording$/);
      service.release(relay.id, 'recording');
      assert.equal(service.get(relay.id), relay, 'finalizing a recording leaves the player relay open');
      service.acquire(relay.id, 'recording');
      service.release(relay.id, 'playback');
      assert.equal(service.get(relay.id), relay, 'stopping the player leaves the recording input open');
    } finally {
      service.closeAll();
    }
  });

  it('does not let a recorder be paused by the player connection', async () => {
    const { service, upstreams } = relayService();
    try {
      const relay = await service.start('https://provider.invalid/live/2.ts');
      service.acquire(relay.id, 'recording');
      const recorder = await fetch(service.recorderUrl(relay));
      const reader = recorder.body!.getReader();
      const chunk = Buffer.alloc(64 * 1024, 0x47);
      for (let index = 0; index < 20; index += 1) {
        upstreams[0].write(chunk);
        assert.equal(upstreams[0].isPaused(), false);
      }
      let received = 0;
      while (received < chunk.length * 20) {
        const { value, done } = await reader.read();
        if (done) break;
        received += value.length;
      }
      assert.equal(received, chunk.length * 20);
      await reader.cancel();
    } finally {
      service.closeAll();
    }
  });
});
