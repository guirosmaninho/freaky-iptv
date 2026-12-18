import type { Channel } from '../types';
/** Exact stream duplicates are safe to collapse; quality variants and review
 * candidates are kept intact so imports never discard user-visible data. */
export function collapseExactUrlDuplicates(channels: Channel[]): Channel[] {
  const seen = new Set<string>();
  return channels.filter(channel => {
    const url = channel.streamUrl.trim();
    if (!url || seen.has(url)) return false;
    seen.add(url);
    return true;
  });
}
