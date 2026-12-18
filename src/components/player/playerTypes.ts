export interface SessionTelemetry {
  sessionId: string;
  baselineDroppedFrames: number;
  baselineTotalFrames: number;
  droppedFrames: number;
  totalVideoFrames: number;
  videoHeight: number;
  fps: number;
  videoCodec: string;
  audioCodec: string;
  fallbackCount: number;
  timeshiftUsed: boolean;
  splitViewUsed: boolean;
  fullscreenUsed: boolean;
  pipUsed: boolean;
}

/**
 * Byte accounting of one engine attempt. A relay's counter is cumulative and
 * can outlive an attempt (a recording keeps it open), so each attempt records
 * the session total it continues from (offset) and the relay counter it
 * started at (baseline).
 */
export interface TrafficCounter {
  offset: number;
  baseline: number;
}

export interface PlaybackStats {
  sessionId: string;
  width: number;
  height: number;
  fps: number;
  droppedFrames: number;
  /** null while the first interval is being measured. */
  bitrateKbps: number | null;
  connectionSpeedKbps: number;
  networkActivityKbps: number;
  networkHistory: number[];
  readBytes: number;
  bufferHealth: number;
  bufferPercent: number;
  videoCodec: string;
  audioCodec: string;
}

export const emptyPlaybackStats = (sessionId: string): PlaybackStats => ({
  sessionId,
  width: 0,
  height: 0,
  fps: 0,
  droppedFrames: 0,
  bitrateKbps: null,
  connectionSpeedKbps: 0,
  networkActivityKbps: 0,
  networkHistory: [],
  readBytes: 0,
  bufferHealth: 0,
  bufferPercent: 0,
  videoCodec: '',
  audioCodec: ''
});

/** How the picture fills the player: letterboxed, cropped to fill, or stretched. */
export type PlayerVideoFit = 'contain' | 'cover' | 'fill';

export const PLAYER_VIDEO_FITS: readonly PlayerVideoFit[] = ['contain', 'cover', 'fill'];
