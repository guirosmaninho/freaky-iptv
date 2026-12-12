import { useState } from 'react';
import { useI18n } from '../../hooks/useI18n';
import { MAX_PLAYLISTS, MAX_PLAYLIST_NAME_LENGTH } from '../../services/playlistSources';
import { StatusRow } from './SettingsFields';
import { sourceErrors } from './sourceValidation';
import type { PlaylistSource } from '../../types';

interface PlaylistSettingsProps {
  playlists: PlaylistSource[];
  playlist: PlaylistSource;
  disabled: boolean;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onRemove: () => void;
  onChange: (changes: Partial<PlaylistSource>) => void;
}

export function PlaylistSettings({ playlists, playlist, disabled, onSelect, onAdd, onRemove, onChange }: PlaylistSettingsProps) {
  const { t } = useI18n();
  return (
    <>
      <label className="settings-field">
        <span>{t('Saved playlists')}</span>
        <select className="text-input" value={playlist.id} onChange={event => onSelect(event.target.value)} disabled={disabled}>
          {playlists.map((source, index) => (
            <option key={source.id} value={source.id}>{source.name.trim() || `Playlist ${index + 1}`}</option>
          ))}
        </select>
      </label>
      <div className="settings-source-actions">
        <button type="button" className="btn-secondary" onClick={onAdd} disabled={disabled || playlists.length >= MAX_PLAYLISTS}>
          {t('New playlist')}
        </button>
        <button type="button" className="btn-secondary" onClick={onRemove} disabled={disabled || (playlists.length === 1 && playlist.type !== 'xtream' && !playlist.playlistUrl.trim())}>
          {t('Remove playlist')}
        </button>
      </div>
      <PlaylistFields key={playlist.id} playlist={playlist} required={playlists.length > 1} disabled={disabled} onChange={onChange} />
    </>
  );
}

function PlaylistFields({ playlist, required, disabled, onChange }: Pick<PlaylistSettingsProps, 'playlist' | 'disabled' | 'onChange'> & { required: boolean }) {
  const { t, locale } = useI18n();
  const errors = sourceErrors(playlist, required);
  const { account } = playlist;
  return (
    <>
      <label className="settings-field">
        <span>{t('Playlist name')}</span>
        <input
          className="text-input" value={playlist.name} required maxLength={MAX_PLAYLIST_NAME_LENGTH}
          aria-invalid={!playlist.name.trim()} onChange={event => onChange({ name: event.target.value })} disabled={disabled}
        />
      </label>
      <label className="settings-field">
        <span>{t('Source type')}</span>
        <select className="text-input" value={playlist.type || 'm3u'} disabled={disabled}
          onChange={event => onChange({ type: event.target.value === 'xtream' ? 'xtream' : 'm3u' })}>
          <option value="m3u">M3U / XMLTV</option>
          <option value="xtream">Xtream Codes</option>
        </select>
      </label>
      {playlist.type === 'xtream' ? (
        <>
          <SecretField id="settings-server-url" label={t('Server URL')} value={playlist.serverUrl || ''}
            error={errors.server} disabled={disabled} placeholder="https://example.com:8080"
            onChange={serverUrl => onChange({ serverUrl, account: undefined })} />
          <SecretField id="settings-username" label={t('Username')} value={playlist.username || ''} credential
            error={errors.username} disabled={disabled} onChange={username => onChange({ username, account: undefined })} />
          <SecretField id="settings-password" label={t('Password')} value={playlist.password || ''} credential
            error={errors.password} disabled={disabled} onChange={password => onChange({ password, account: undefined })} />
          <label className="settings-field">
            <span>{t('Stream container')}</span>
            <select className="text-input" value={playlist.container || 'ts'} disabled={disabled}
              onChange={event => onChange({ container: event.target.value === 'm3u8' ? 'm3u8' : 'ts' })}>
              <option value="ts">MPEG-TS (.ts)</option>
              <option value="m3u8">HLS (.m3u8)</option>
            </select>
          </label>
          <SecretField id="settings-epg-override" label={t('XMLTV URL override (optional)')}
            value={playlist.epgOverride || ''} error={errors.epg} disabled={disabled}
            placeholder={t('Automatic')} onChange={epgOverride => onChange({ epgOverride })} />
          {account && (
            <div className="settings-status-grid" role="status">
              <StatusRow label={t('Account status')} value={t(account.status)} />
              <StatusRow label={t('Expires')} value={account.expDate ? new Date(account.expDate * 1000).toLocaleDateString(locale) : t('Never')} />
              <StatusRow label={t('Maximum connections')} value={account.maxConnections ? String(account.maxConnections) : t('Unlimited')} />
              <StatusRow label={t('Active connections')} value={String(account.activeCons)} />
            </div>
          )}
        </>
      ) : (
        <>
          <SecretField
            id="settings-playlist-url" label={t('M3U playlist URL')} value={playlist.playlistUrl}
            error={errors.playlist} disabled={disabled}
            placeholder="https://example.com/playlist.m3u" onChange={playlistUrl => onChange({ playlistUrl })}
          />
          <SecretField
            id="settings-epg-url" label={t('XMLTV EPG URL (optional)')} value={playlist.epgUrl}
            error={errors.epg} disabled={disabled}
            placeholder="https://example.com/epg.xml" onChange={epgUrl => onChange({ epgUrl })}
          />
        </>
      )}
    </>
  );
}

function SecretField({ id, label, value, error, disabled, placeholder, onChange, credential = false }: {
  id: string;
  label: string;
  value: string;
  error?: string | null;
  disabled: boolean;
  placeholder?: string;
  credential?: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  const [visible, setVisible] = useState(false);
  return (
    <label className="settings-field" htmlFor={id}>
      <span><span id={`${id}-label`}>{label}</span>{error && <em id={`${id}-error`}>{t(error)}</em>}</span>
      <div className="settings-secret-field">
        <input
          id={id} type={visible ? (credential ? 'text' : 'url') : 'password'} maxLength={credential ? 1024 : 8192} className="text-input" value={value}
          onChange={event => onChange(event.target.value)} onBlur={() => setVisible(false)}
          placeholder={placeholder} disabled={disabled} aria-invalid={Boolean(error)} aria-labelledby={`${id}-label`}
          aria-describedby={error ? `${id}-error` : undefined} spellCheck={false} autoComplete="off"
        />
        <button
          type="button" className="btn-secondary" aria-controls={id} aria-pressed={visible}
          aria-describedby={`${id}-label`}
          onMouseDown={event => event.preventDefault()} onClick={() => setVisible(!visible)} disabled={disabled}
        >{t(visible ? 'Hide' : 'Show')}</button>
      </div>
    </label>
  );
}
