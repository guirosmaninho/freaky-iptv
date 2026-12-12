import { normalizeXtreamSource } from '../../services/playlistSources';
import { validateSourceUrl } from '../../services/settingsValidation';
import type { PlaylistSource } from '../../types';

function credentialError(value?: string) {
  if (!value?.trim()) return 'Required';
  if (value === '.' || value === '..' || value.length > 1024 || /\p{Cc}/u.test(value)) return 'Invalid credential.';
  return null;
}

export function sourceErrors(source: PlaylistSource, required: boolean) {
  if (source.type !== 'xtream') {
    return {
      playlist: validateSourceUrl(source.playlistUrl, required),
      epg: validateSourceUrl(source.epgUrl, false)
    };
  }

  const server = source.serverUrl?.trim() || '';
  let serverError = server ? validateSourceUrl(server, true) : 'Required';
  if (!serverError) {
    const { username, password, search, hash } = new URL(server);
    if (username || password || search || hash || /[?#]/.test(server)) serverError = 'Enter the server URL without credentials or query parameters.';
  }
  if (!serverError && normalizeXtreamSource(source).epgUrl.length > 8192) {
    serverError = 'The XMLTV URL is too long.';
  }
  return {
    server: serverError,
    username: credentialError(source.username),
    password: credentialError(source.password),
    epg: validateSourceUrl(source.epgOverride || '', false)
  };
}
