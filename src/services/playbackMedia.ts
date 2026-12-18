type HlsConstructor = typeof import('hls.js').default;
export type HlsPlayer = InstanceType<HlsConstructor>;
type MpegTsModule = typeof import('mpegts.js').default;
export type MpegTsPlayer = ReturnType<MpegTsModule['createPlayer']>;

let hlsModulePromise: Promise<HlsConstructor> | null = null;
let mpegTsModulePromise: Promise<MpegTsModule> | null = null;

export const loadHlsModule = () => {
  hlsModulePromise ??= import('hls.js').then(module => module.default);
  return hlsModulePromise;
};

export const loadMpegTsModule = () => {
  mpegTsModulePromise ??= import('mpegts.js').then(module => {
    module.default.LoggingControl.enableAll = false;
    return module.default;
  });
  return mpegTsModulePromise;
};

export const bufferedSecondsAhead = ({ buffered, currentTime }: HTMLVideoElement) => {
  for (let index = 0; index < buffered.length; index++) {
    const end = buffered.end(index);
    if (buffered.start(index) <= currentTime && currentTime <= end) return end - currentTime;
  }
  return 0;
};

export const unsupportedAudio = (codec: string | undefined) => {
  const match = /^(ac-?3|e-?ac-?3|ec-?3)$/i.exec(codec || '');
  if (!match) return false;
  const id = match[1].toLowerCase().startsWith('e') ? 'ec-3' : 'ac-3';
  return !window.MediaSource?.isTypeSupported(`audio/mp4; codecs="${id}"`);
};

// Skip a small discontinuity at or just beyond the current buffered range.
// Large discontinuities are left to the transport and recovery policies.
export function jumpBufferGaps(video: HTMLVideoElement) {
  const { currentTime, buffered } = video;
  if (!buffered.length) return;
  if (currentTime < buffered.start(0) - 0.1) {
    video.currentTime = buffered.start(0) + 0.2;
    return;
  }
  for (let index = 1; index < buffered.length; index++) {
    const end = buffered.end(index - 1);
    const start = buffered.start(index);
    if (currentTime >= buffered.start(index - 1) && end - currentTime < 0.3 &&
        currentTime < start && start > end && start - end <= 1.5) {
      video.currentTime = start + 0.2;
      return;
    }
  }
}

export type PlayMediaResult = 'playing' | 'blocked' | 'aborted' | 'failed';

// Shared by the primary and secondary players: autoplay may be refused until
// the user interacts, and a superseded load aborts the pending play request.
export async function playMedia(video: HTMLVideoElement): Promise<PlayMediaResult> {
  try {
    await video.play();
    return 'playing';
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotAllowedError') return 'blocked';
    if (error instanceof DOMException && error.name === 'AbortError') return 'aborted';
    return 'failed';
  }
}

export function releaseMedia(video: HTMLVideoElement, hls: HlsPlayer | null, mpegts: MpegTsPlayer | null) {
  // A failure in a detached decoder must not prevent the remaining handles
  // (especially the HTTP connection) from being closed before a retry.
  try { hls?.destroy(); } catch { /* Already detached. */ }
  if (mpegts) {
    try { mpegts.pause(); } catch { /* Already paused. */ }
    try { mpegts.unload(); } catch { /* Already unloaded. */ }
    try { mpegts.detachMediaElement(); } catch { /* Already detached. */ }
    try { mpegts.destroy(); } catch { /* Already destroyed. */ }
  }
  video.pause();
  video.removeAttribute('src');
  video.load();
}
