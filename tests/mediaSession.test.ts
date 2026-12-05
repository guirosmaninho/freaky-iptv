import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildLiveMediaMetadata,
  buildProgrammePositionState,
  buildRecordingMediaMetadata,
  createMediaSessionCoordinator,
  selectArtworkBackdrop,
  type MediaSessionLike
} from '../src/services/mediaSession';

describe('Media Session metadata formatting', () => {
  it('uses cleaned channel name and current programme title for live channels', () => {
    const metadata = buildLiveMediaMetadata({
      channelName: 'PT: RTP 1 Full HD',
      programTitle: 'Telejornal',
      fallbackSubtitle: 'Live TV',
      artwork: [{ src: 'data:image/png;base64,abc', sizes: '512x512', type: 'image/png' }]
    });

    assert.equal(metadata.title, 'RTP 1');
    assert.equal(metadata.artist, 'Telejornal');
    assert.equal(metadata.album, '');
    assert.deepEqual(metadata.artwork, [{ src: 'data:image/png;base64,abc', sizes: '512x512', type: 'image/png' }]);
  });

  it('falls back to the localized live subtitle when no EPG programme is available', () => {
    const metadata = buildLiveMediaMetadata({
      channelName: 'PT: SIC HD',
      programTitle: '   ',
      fallbackSubtitle: 'TV em direto',
      artwork: [{ src: '', sizes: '512x512', type: 'image/png' }]
    });

    assert.equal(metadata.title, 'SIC');
    assert.equal(metadata.artist, 'TV em direto');
    assert.equal(metadata.album, '');
    assert.deepEqual(metadata.artwork, []);
  });

  it('strips .mkv extensions for recording metadata', () => {
    const metadata = buildRecordingMediaMetadata({
      recordingName: 'FreakyIPTV_RTP1_2026-12-05.mkv',
      subtitle: 'Gravações',
      artwork: [{ src: 'data:image/png;base64,xyz', sizes: '512x512', type: 'image/png' }]
    });

    assert.equal(metadata.title, 'FreakyIPTV_RTP1_2026-12-05');
    assert.equal(metadata.artist, 'Gravações');
    assert.equal(metadata.album, '');
    assert.equal(metadata.artwork.length, 1);
  });
});

describe('Media Session programme position state', () => {
  it('computes finite duration and clamped position with non-zero playbackRate', () => {
    const program = {
      startUtc: '2026-12-05T20:00:00.000Z',
      stopUtc: '2026-12-05T21:00:00.000Z'
    };

    const mid = buildProgrammePositionState(program, Date.parse('2026-12-05T20:25:00.000Z'));
    assert.deepEqual(mid, { duration: 3600, playbackRate: 1, position: 1500 });

    const before = buildProgrammePositionState(program, Date.parse('2026-12-05T19:55:00.000Z'));
    assert.deepEqual(before, { duration: 3600, playbackRate: 1, position: 0 });

    const after = buildProgrammePositionState(program, Date.parse('2026-12-05T21:10:00.000Z'));
    assert.deepEqual(after, { duration: 3600, playbackRate: 1, position: 3600 });
  });

  it('returns null when no valid programme window exists', () => {
    assert.equal(buildProgrammePositionState(null), null);
    assert.equal(buildProgrammePositionState({ startUtc: 'invalid', stopUtc: '2026-12-05T21:00:00.000Z' }), null);
    assert.equal(buildProgrammePositionState({
      startUtc: '2026-12-05T21:00:00.000Z',
      stopUtc: '2026-12-05T20:00:00.000Z'
    }), null);
  });
});

describe('Media Session artwork backdrop selection', () => {
  it('selects full-bleed for cover thumbnails and opaque nearly-square logos', () => {
    assert.equal(selectArtworkBackdrop({ width: 1280, height: 720, isOpaque: true, averageLuminance: 0.2, fit: 'cover' }), 'full-bleed');
    assert.equal(selectArtworkBackdrop({ width: 512, height: 500, isOpaque: true, averageLuminance: 0.2, fit: 'contain' }), 'full-bleed');
  });

  it('selects a light backdrop for dark transparent logos and dark backdrop for bright logos', () => {
    assert.equal(selectArtworkBackdrop({ width: 400, height: 100, isOpaque: false, averageLuminance: 0.15, fit: 'contain' }), 'light');
    assert.equal(selectArtworkBackdrop({ width: 400, height: 100, isOpaque: false, averageLuminance: 0.85, fit: 'contain' }), 'dark');
  });
});

describe('Media Session coordinator', () => {
  it('publishes metadata, isolates owners, and clears cleanly', () => {
    const actionHandlers = new Map<MediaSessionAction, MediaSessionActionHandler | null>();
    const positionHistory: Array<MediaPositionState | undefined> = [];
    const fakeSession: MediaSessionLike = {
      metadata: null,
      playbackState: 'none',
      setActionHandler(action, handler) {
        actionHandlers.set(action, handler);
      },
      setPositionState(state) {
        positionHistory.push(state);
      }
    };

    const coordinator = createMediaSessionCoordinator(
      () => fakeSession,
      init => init as unknown as MediaMetadata
    );

    let nextCount = 0;
    coordinator.publish('live', {
      metadata: buildLiveMediaMetadata({
        channelName: 'PT: RTP 1 HD',
        programTitle: 'Telejornal',
        fallbackSubtitle: 'Live TV'
      }),
      playbackState: 'playing',
      positionState: { duration: 3600, playbackRate: 1, position: 600 },
      handlers: { nexttrack: () => { nextCount += 1; } }
    });

    assert.equal(coordinator.getActiveOwner(), 'live');
    assert.equal((fakeSession.metadata as unknown as MediaMetadataInit)?.title, 'RTP 1');
    assert.equal((fakeSession.metadata as unknown as MediaMetadataInit)?.artist, 'Telejornal');
    assert.equal(fakeSession.playbackState, 'playing');
    assert.deepEqual(positionHistory.at(-1), { duration: 3600, playbackRate: 1, position: 600 });

    actionHandlers.get('nexttrack')?.({ action: 'nexttrack' });
    assert.equal(nextCount, 1);

    // Clearing or updating from a non-owning source must be a no-op.
    coordinator.updatePlaybackState('recording', 'paused');
    coordinator.clear('recording');
    assert.equal(coordinator.getActiveOwner(), 'live');
    assert.equal(fakeSession.playbackState, 'playing');

    // Updating and clearing from the owning source applies immediately.
    coordinator.updatePlaybackState('live', 'paused', null);
    assert.equal(fakeSession.playbackState, 'paused');
    assert.equal(positionHistory.at(-1), undefined);

    coordinator.clear('live');
    assert.equal(coordinator.getActiveOwner(), null);
    assert.equal(fakeSession.metadata, null);
    assert.equal(fakeSession.playbackState, 'none');
    assert.equal(actionHandlers.get('nexttrack'), null);
  });

  it('tolerates unsupported action handlers or position state rejections', () => {
    const fakeSession: MediaSessionLike = {
      metadata: null,
      playbackState: 'none',
      setActionHandler(action) {
        if (action === 'stop') throw new TypeError('Unsupported action');
      },
      setPositionState() {
        throw new TypeError('Unsupported position');
      }
    };

    const coordinator = createMediaSessionCoordinator(
      () => fakeSession,
      init => init as unknown as MediaMetadata
    );

    assert.doesNotThrow(() => {
      coordinator.publish('live', {
        metadata: buildLiveMediaMetadata({ channelName: 'SIC', fallbackSubtitle: 'Live TV' }),
        playbackState: 'playing',
        positionState: { duration: 100, playbackRate: 1, position: 10 },
        handlers: { stop: () => {} }
      });
      coordinator.clear('live');
    });
  });
});
