import type { EPGProgram } from '../types';
import { getChannelBaseNamePreserveCase } from './utils';

export type MediaSessionOwner = 'live' | 'recording';
export type MediaArtworkFit = 'contain' | 'cover';
export type ArtworkBackdropKind = 'full-bleed' | 'light' | 'dark';
export type MediaSessionActionName = 'play' | 'pause' | 'stop' | 'previoustrack' | 'nexttrack';

export type MediaSessionActionHandlers = Partial<Record<MediaSessionActionName, () => void>>;

export interface MediaSessionMetadataPayload {
  title: string;
  artist: string;
  album: string;
  artwork: MediaImage[];
}

export interface MediaSessionPositionPayload {
  duration: number;
  playbackRate: number;
  position: number;
}

export interface MediaSessionLike {
  metadata: MediaMetadata | null;
  playbackState: MediaSessionPlaybackState;
  setActionHandler: (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => void;
  setPositionState?: (state?: MediaPositionState) => void;
}

export interface PublishMediaSessionOptions {
  metadata: MediaSessionMetadataPayload;
  playbackState?: MediaSessionPlaybackState;
  positionState?: MediaSessionPositionPayload | null;
  handlers?: MediaSessionActionHandlers;
}

const MANAGED_MEDIA_ACTIONS: readonly MediaSessionActionName[] = [
  'play',
  'pause',
  'stop',
  'previoustrack',
  'nexttrack'
];

const sanitizeArtworkList = (artwork?: MediaImage[]): MediaImage[] =>
  (artwork || []).filter(entry => typeof entry?.src === 'string' && entry.src.trim().length > 0);

export function buildLiveMediaMetadata({
  channelName,
  qualityMappings,
  programTitle,
  fallbackSubtitle,
  artwork
}: {
  channelName: string;
  qualityMappings?: Record<string, string>;
  programTitle?: string | null;
  fallbackSubtitle: string;
  artwork?: MediaImage[];
}): MediaSessionMetadataPayload {
  const baseName = getChannelBaseNamePreserveCase(channelName, qualityMappings) || channelName;
  const title = baseName.trim() || 'Freaky IPTV';
  const artist = (programTitle || '').trim() || fallbackSubtitle.trim() || 'Live TV';
  return {
    title,
    artist,
    album: '',
    artwork: sanitizeArtworkList(artwork)
  };
}

export function buildRecordingMediaMetadata({
  recordingName,
  subtitle,
  artwork
}: {
  recordingName: string;
  subtitle: string;
  artwork?: MediaImage[];
}): MediaSessionMetadataPayload {
  const title = recordingName.replace(/\.mkv$/i, '').trim() || 'Freaky IPTV';
  const artist = subtitle.trim() || 'Recordings';
  return {
    title,
    artist,
    album: '',
    artwork: sanitizeArtworkList(artwork)
  };
}

export function buildProgrammePositionState(
  program: Pick<EPGProgram, 'startUtc' | 'stopUtc'> | null | undefined,
  nowMs = Date.now()
): MediaSessionPositionPayload | null {
  if (!program) return null;
  const startMs = Date.parse(program.startUtc);
  const stopMs = Date.parse(program.stopUtc);
  if (!Number.isFinite(startMs) || !Number.isFinite(stopMs) || stopMs <= startMs) {
    return null;
  }
  const duration = (stopMs - startMs) / 1000;
  if (!Number.isFinite(duration) || duration <= 0) return null;
  const elapsedSeconds = Number.isFinite(nowMs) ? (nowMs - startMs) / 1000 : 0;
  const position = Math.min(duration, Math.max(0, elapsedSeconds));
  return {
    duration,
    playbackRate: 1,
    position
  };
}

export function selectArtworkBackdrop({
  width,
  height,
  isOpaque,
  averageLuminance,
  fit
}: {
  width: number;
  height: number;
  isOpaque: boolean;
  averageLuminance: number;
  fit: MediaArtworkFit;
}): ArtworkBackdropKind {
  if (fit === 'cover') return 'full-bleed';
  if (isOpaque && width > 0 && height > 0) {
    const ratio = width / height;
    if (ratio >= 0.82 && ratio <= 1.22) return 'full-bleed';
  }
  return averageLuminance < 0.42 ? 'light' : 'dark';
}

function applyPositionState(
  session: MediaSessionLike,
  positionState: MediaSessionPositionPayload | null
) {
  if (typeof session.setPositionState !== 'function') return;
  try {
    if (positionState === null) {
      session.setPositionState();
    } else {
      session.setPositionState(positionState);
    }
  } catch {
    // Ignore platform/browser rejections for unsupported position state updates.
  }
}

function applyActionHandlers(
  session: MediaSessionLike,
  handlers?: MediaSessionActionHandlers
) {
  for (const action of MANAGED_MEDIA_ACTIONS) {
    const callback = handlers?.[action] ?? null;
    try {
      session.setActionHandler(action, callback ? () => callback() : null);
    } catch {
      // Some Chromium builds/platforms reject optional actions such as "stop".
    }
  }
}

export function createMediaSessionCoordinator(
  getMediaSession: () => MediaSessionLike | null,
  createMetadata: (init: MediaMetadataInit) => MediaMetadata | null
) {
  let activeOwner: MediaSessionOwner | null = null;

  return {
    publish(owner: MediaSessionOwner, options: PublishMediaSessionOptions) {
      activeOwner = owner;
      const session = getMediaSession();
      if (!session) return;

      try {
        session.metadata = createMetadata(options.metadata);
      } catch {
        // Ignore environments where MediaMetadata construction is unavailable.
      }

      if (options.playbackState) {
        session.playbackState = options.playbackState;
      }

      if (options.positionState !== undefined) {
        applyPositionState(session, options.positionState);
      }

      applyActionHandlers(session, options.handlers);
    },

    updatePlaybackState(
      owner: MediaSessionOwner,
      playbackState: MediaSessionPlaybackState,
      positionState?: MediaSessionPositionPayload | null
    ) {
      if (activeOwner !== owner) return;
      const session = getMediaSession();
      if (!session) return;

      session.playbackState = playbackState;
      if (positionState !== undefined) {
        applyPositionState(session, positionState);
      }
    },

    clear(owner: MediaSessionOwner) {
      if (activeOwner !== owner) return;
      activeOwner = null;
      const session = getMediaSession();
      if (!session) return;

      applyActionHandlers(session, undefined);
      applyPositionState(session, null);
      session.metadata = null;
      session.playbackState = 'none';
    },

    getActiveOwner(): MediaSessionOwner | null {
      return activeOwner;
    }
  };
}

export const mediaSessionCoordinator = createMediaSessionCoordinator(
  () => (typeof navigator !== 'undefined' && 'mediaSession' in navigator ? navigator.mediaSession : null),
  init => (typeof MediaMetadata === 'function' ? new MediaMetadata(init) : null)
);
