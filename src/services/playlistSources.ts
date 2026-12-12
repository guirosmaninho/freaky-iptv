import { sha256Short } from './utils';
import type { AppSettings, PlaylistSource } from '../types';

export const LEGACY_PLAYLIST_ID = 'legacy';
export const MAX_PLAYLISTS = 24;
export const MAX_PLAYLIST_NAME_LENGTH = 80;

export interface PlaylistSelection {
  playlists: PlaylistSource[];
  activePlaylistId: string;
}

export function resolvePlaylistSelection(settings?: Pick<AppSettings, 'activePlaylistId' | 'playlists' | 'playlistUrl' | 'epgUrl'>): PlaylistSelection {
  const playlists = settings?.playlists?.length ? settings.playlists : [{
    id: LEGACY_PLAYLIST_ID,
    name: 'Playlist 1',
    playlistUrl: settings?.playlistUrl || '',
    epgUrl: settings?.epgUrl || ''
  }];
  const active = playlists.find(playlist => playlist.id === settings?.activePlaylistId) || playlists[0];
  return { playlists, activePlaylistId: active.id };
}

export function getActivePlaylist(selection: PlaylistSelection): PlaylistSource {
  return selection.playlists.find(playlist => playlist.id === selection.activePlaylistId) || selection.playlists[0];
}

export function scopePlaylistChannelId(playlistId: string, channelId: string): string {
  return playlistId === LEGACY_PLAYLIST_ID ? channelId : `${playlistId}:${channelId}`;
}

function getChannelPlaylistId(channelId: string): string {
  const separator = channelId.indexOf(':');
  return separator === -1 ? LEGACY_PLAYLIST_ID : channelId.slice(0, separator);
}

export function channelBelongsToPlaylist(channelId: string, playlistId: string): boolean {
  return getChannelPlaylistId(channelId) === playlistId;
}

export function rememberPlaylistChannel(recents: string[], channelId: string): string[] {
  const playlistId = getChannelPlaylistId(channelId);
  let count = 1;
  return [channelId, ...recents.filter(id => id !== channelId && (
    !channelBelongsToPlaylist(id, playlistId) || count++ < 24
  ))];
}

// A source identifier for cache invalidation only. It never goes to the network.
export function normalizeXtreamSource(source: PlaylistSource): PlaylistSource {
  const serverUrl = (source.serverUrl || '').trim().replace(/\/+$/, '');
  const username = (source.username || '').trim();
  const password = source.password || '';
  const container = source.container || 'ts';
  const epgOverride = source.epgOverride?.trim() || '';
  const identity = sha256Short(JSON.stringify([source.id, serverUrl, username, password, container]));
  return {
    ...source, type: 'xtream', serverUrl, username, password, container, epgOverride,
    playlistUrl: 'https://xtream.invalid/' + identity,
    epgUrl: epgOverride || serverUrl + '/xmltv.php?' + new URLSearchParams({ username, password })
  };
}
