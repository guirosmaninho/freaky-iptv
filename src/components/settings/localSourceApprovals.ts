import { isLocalSourceUrl } from '../../services/settingsValidation';
import type { PlaylistSource } from '../../types';

// file:// URLs the host approved in this session (selectLocalSource or
// approveDroppedSource). Saved settings only ever contain approved paths, so
// URLs already saved are accepted as well.
const approvedThisSession = new Set<string>();

export function rememberApprovedLocalSource(url: string) {
  approvedThisSession.add(url.trim());
}

export function savedLocalSourceUrls(playlists: readonly PlaylistSource[]): Set<string> {
  const urls = new Set<string>();
  for (const source of playlists) {
    for (const value of [source.playlistUrl, source.epgUrl, source.epgOverride]) {
      if (value && isLocalSourceUrl(value)) urls.add(value.trim());
    }
  }
  return urls;
}

export function createLocalSourceApproval(saved: ReadonlySet<string>) {
  return (url: string) => {
    const trimmed = url.trim();
    return approvedThisSession.has(trimmed) || saved.has(trimmed);
  };
}
