export type PlaybackStreamKind = 'native' | 'hls' | 'mpegts';

const HLS_FORMAT_PARAMETERS = ['format', 'output', 'type', 'extension'] as const;

// The single stream classifier for every player. It reads only the URL path
// and explicit format parameters: a token or signature that happens to contain
// "m3u8" must not switch a transport stream to HLS.
export function getPlaybackStreamKind(sourceUrl: string): PlaybackStreamKind | null {
  let url: URL;
  try {
    url = new URL(sourceUrl);
  } catch {
    return null;
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;

  const path = url.pathname.toLowerCase();
  const format = HLS_FORMAT_PARAMETERS
    .map(name => url.searchParams.get(name)?.trim().toLowerCase())
    .find(Boolean);
  if (/\.m3u8(?:\/|$)/.test(path) || path.split('/').includes('m3u8') || format === 'm3u8' || format === 'hls') return 'hls';
  if (/\.(?:mp4|webm|m4v|mov)$/.test(path)) return 'native';
  return 'mpegts';
}

/** The primary player plays every URL it is given: anything not HLS or a media file is a transport stream. */
export function playbackStreamKindOrDefault(sourceUrl: string): PlaybackStreamKind {
  return getPlaybackStreamKind(sourceUrl) ?? 'mpegts';
}
