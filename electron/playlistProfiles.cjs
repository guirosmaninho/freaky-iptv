const { isDeepStrictEqual } = require('node:util');

const LEGACY_PLAYLIST_ID = 'legacy';
const MAX_PLAYLISTS = 24;
const MAX_NAME_LENGTH = 80;
const MAX_URL_LENGTH = 8192;

const isPlaylistId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(id);

function isSourceUrl(value) {
  if (typeof value !== 'string' || value.length > MAX_URL_LENGTH) return false;
  if (value === '') return true;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

function validatePlaylistSettings({ playlists, activePlaylistId }) {
  if (playlists === undefined && activePlaylistId === undefined) return;
  if (!Array.isArray(playlists) || playlists.length < 1 || playlists.length > MAX_PLAYLISTS) {
    throw new TypeError('Saved playlists are invalid.');
  }
  const ids = new Set();
  for (const playlist of playlists) {
    if (!playlist || !isPlaylistId(playlist.id) || ids.has(playlist.id) ||
        typeof playlist.name !== 'string' || !playlist.name.trim() || playlist.name.length > MAX_NAME_LENGTH ||
        !isSourceUrl(playlist.playlistUrl) || !isSourceUrl(playlist.epgUrl) ||
        (!playlist.playlistUrl && playlists.length > 1)) {
      throw new TypeError('Saved playlist is invalid.');
    }
    ids.add(playlist.id);
  }
  if (!ids.has(activePlaylistId)) throw new TypeError('Select a saved playlist.');
}

function resolvePlaylistSettings(settings) {
  const { playlistUrl = '', epgUrl = '' } = settings;
  const playlists = settings.playlists ?? [{ id: LEGACY_PLAYLIST_ID, name: 'Playlist 1', playlistUrl, epgUrl }];
  const active = playlists.find(playlist => playlist.id === settings.activePlaylistId) || playlists[0];
  return { playlists, activePlaylistId: active.id, playlistUrl: active.playlistUrl, epgUrl: active.epgUrl };
}

function applyLegacyPlaylistEdit(settings, previous) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return settings;
  const omitsProfiles = settings.playlists === undefined && settings.activePlaylistId === undefined;
  const echoesProfiles = settings.activePlaylistId === previous.activePlaylistId &&
    isDeepStrictEqual(settings.playlists, previous.playlists);
  if (!omitsProfiles && !echoesProfiles) return settings;

  const { activePlaylistId } = previous;
  const playlistUrl = settings.playlistUrl === undefined ? previous.playlistUrl : settings.playlistUrl;
  const epgUrl = settings.epgUrl === undefined ? previous.epgUrl : settings.epgUrl;
  const playlists = previous.playlists.map(playlist => playlist.id === activePlaylistId
    ? { ...playlist, playlistUrl, epgUrl }
    : playlist);
  return { ...settings, activePlaylistId, playlists, playlistUrl, epgUrl };
}

function encodePlaylistSettings(settings, encrypt) {
  const { playlists, activePlaylistId } = resolvePlaylistSettings(settings);
  const encoded = playlists.map(playlist => ({
    Id: playlist.id,
    Name: playlist.name,
    PlaylistUrl: encrypt(playlist.playlistUrl),
    EpgUrl: encrypt(playlist.epgUrl)
  }));
  const active = encoded.find(playlist => playlist.Id === activePlaylistId);
  return {
    ActivePlaylistId: activePlaylistId,
    Playlists: encoded,
    PlaylistUrl: active.PlaylistUrl,
    EpgUrl: active.EpgUrl
  };
}

function decodePlaylistSettings(data, decrypt) {
  const decode = value => typeof value === 'string' ? decrypt(value) : '';
  if (Array.isArray(data.Playlists)) {
    const ids = new Set();
    const playlists = [];
    for (const entry of data.Playlists.slice(0, MAX_PLAYLISTS)) {
      if (!entry || !isPlaylistId(entry.Id) || ids.has(entry.Id)) continue;
      const name = typeof entry.Name === 'string' ? entry.Name.trim().slice(0, MAX_NAME_LENGTH) : '';
      playlists.push({
        id: entry.Id,
        name: name || `Playlist ${playlists.length + 1}`,
        playlistUrl: decode(entry.PlaylistUrl),
        epgUrl: decode(entry.EpgUrl)
      });
      ids.add(entry.Id);
    }
    if (playlists.length) return resolvePlaylistSettings({ playlists, activePlaylistId: data.ActivePlaylistId });
  }
  return resolvePlaylistSettings({
    playlistUrl: decode(data.PlaylistUrl || data.playlistUrl),
    epgUrl: decode(data.EpgUrl || data.epgUrl)
  });
}

module.exports = { LEGACY_PLAYLIST_ID, MAX_PLAYLISTS, applyLegacyPlaylistEdit, isPlaylistId, validatePlaylistSettings, encodePlaylistSettings, decodePlaylistSettings };
