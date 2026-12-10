import type { PlaybackStreamKind } from './playbackStartupPolicy';

export function getPlaybackStreamKind(sourceUrl: string): PlaybackStreamKind | null {
  let url: URL;
  try {
    url = new URL(sourceUrl);
  } catch {
    return null;
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;

  const format = url.searchParams.get('format') ?? url.searchParams.get('output');
  if (/\.m3u8(?:\/|$)/i.test(url.pathname) || format?.toLowerCase() === 'm3u8') return 'hls';
  if (/\.(mp4|webm|m4v|mov)$/i.test(url.pathname)) return 'native';
  return 'mpegts';
}
