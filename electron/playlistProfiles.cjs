const { isDeepStrictEqual } = require('node:util');
const { validateXtreamSource } = require('./xtreamClient.cjs');

const LEGACY_PLAYLIST_ID = 'legacy';
const MAX_PLAYLISTS = 24;
const MAX_NAME_LENGTH = 80;
const MAX_URL_LENGTH = 8192;

const isPlaylistId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(id);

// Local file:// sources are accepted only after the main process approved the
// exact file the user picked or dropped (see localSources.cjs).
function isSourceUrl(value, isApprovedLocalUrl = () => false) {
  if (typeof value !== 'string' || value.length > MAX_URL_LENGTH) return false;
  if (value === '') return true;
  try {
    const url = new URL(value);
    if (url.protocol === 'file:') return isApprovedLocalUrl(value) === true;
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

// Providers may return credentials alongside user_info. Persist only the
// normalized fields used by the account display and timeshift conversion.
function accountMetadata(account) {
  if (account === undefined) return undefined;
  const { status, expDate, maxConnections, activeCons, timezone } = account ?? {};
  const count = value => Number.isSafeInteger(value) && value >= 0;
  if (!['Active', 'Disabled', 'Expired', 'Banned', 'Unknown'].includes(status) ||
      !(expDate === null || (count(expDate) && expDate <= 8_640_000_000_000)) ||
      !count(maxConnections) || !count(activeCons) ||
      typeof timezone !== 'string' || timezone.length > 100) {
    throw new TypeError('Invalid Xtream account.');
  }
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone });
  } catch {
    throw new TypeError('Invalid Xtream time zone.');
  }
  return { status, expDate, maxConnections, activeCons, timezone };
}

function validatePlaylistSettings({ playlists, activePlaylistId }, { isApprovedLocalUrl } = {}) {
  if (playlists === undefined && activePlaylistId === undefined) return;
  if (!Array.isArray(playlists) || playlists.length < 1 || playlists.length > MAX_PLAYLISTS) {
    throw new TypeError('Saved playlists are invalid.');
  }
  const ids = new Set();
  for (const playlist of playlists) {
    if (!playlist || !isPlaylistId(playlist.id) || ids.has(playlist.id) ||
        typeof playlist.name !== 'string' || !playlist.name.trim() || playlist.name.length > MAX_NAME_LENGTH ||
        ![undefined, 'm3u', 'xtream'].includes(playlist.type) ||
        !isSourceUrl(playlist.playlistUrl, isApprovedLocalUrl) || !isSourceUrl(playlist.epgUrl, isApprovedLocalUrl) ||
        (!playlist.playlistUrl && playlists.length > 1)) {
      throw new TypeError('Saved playlist is invalid.');
    }
    if (playlist.type === 'xtream') {
      validateXtreamSource(playlist);
      if (!playlist.playlistUrl || (playlist.epgOverride !== undefined && !isSourceUrl(playlist.epgOverride, isApprovedLocalUrl))) {
        throw new TypeError('Invalid Xtream source.');
      }
      accountMetadata(playlist.account);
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

// encrypt/decrypt may be synchronous or return promises (OS credential storage).
async function encodePlaylistSettings(settings, encrypt) {
  const { playlists, activePlaylistId } = resolvePlaylistSettings(settings);
  const encoded = [];
  for (const playlist of playlists) {
    encoded.push({
      Id: playlist.id,
      Name: playlist.name,
      PlaylistUrl: await encrypt(playlist.playlistUrl),
      EpgUrl: await encrypt(playlist.epgUrl),
      ...(playlist.type === 'm3u' && { Type: 'm3u' }),
      ...(playlist.type === 'xtream' && {
        Type: 'xtream',
        ServerUrl: await encrypt(playlist.serverUrl),
        Username: await encrypt(playlist.username),
        Password: await encrypt(playlist.password),
        EpgOverride: await encrypt(playlist.epgOverride ?? ''),
        Container: playlist.container,
        Account: accountMetadata(playlist.account)
      })
    });
  }
  const active = encoded.find(playlist => playlist.Id === activePlaylistId);
  return {
    ActivePlaylistId: activePlaylistId,
    Playlists: encoded,
    PlaylistUrl: active.PlaylistUrl,
    EpgUrl: active.EpgUrl
  };
}

async function decodePlaylistSettings(data, decrypt) {
  const decode = async value => typeof value === 'string' ? decrypt(value) : '';
  if (Array.isArray(data.Playlists)) {
    const ids = new Set();
    const playlists = [];
    for (const entry of data.Playlists.slice(0, MAX_PLAYLISTS)) {
      if (!entry || !isPlaylistId(entry.Id) || ids.has(entry.Id)) continue;
      const name = typeof entry.Name === 'string' ? entry.Name.trim().slice(0, MAX_NAME_LENGTH) : '';
      const playlist = {
        id: entry.Id,
        name: name || `Playlist ${playlists.length + 1}`,
        playlistUrl: await decode(entry.PlaylistUrl),
        epgUrl: await decode(entry.EpgUrl)
      };
      if (entry.Type === 'm3u') playlist.type = 'm3u';
      if (entry.Type === 'xtream') {
        playlist.type = 'xtream';
        playlist.serverUrl = await decode(entry.ServerUrl);
        playlist.username = await decode(entry.Username);
        playlist.password = await decode(entry.Password);
        playlist.epgOverride = await decode(entry.EpgOverride);
        playlist.container = entry.Container;
        if (entry.Account !== undefined) playlist.account = accountMetadata(entry.Account);
        validateXtreamSource(playlist);
      }
      playlists.push(playlist);
      ids.add(entry.Id);
    }
    if (playlists.length) return resolvePlaylistSettings({ playlists, activePlaylistId: data.ActivePlaylistId });
  }
  return resolvePlaylistSettings({
    playlistUrl: await decode(data.PlaylistUrl || data.playlistUrl),
    epgUrl: await decode(data.EpgUrl || data.epgUrl)
  });
}

module.exports = { LEGACY_PLAYLIST_ID, MAX_PLAYLISTS, applyLegacyPlaylistEdit, isPlaylistId, isSourceUrl, validatePlaylistSettings, encodePlaylistSettings, decodePlaylistSettings };
