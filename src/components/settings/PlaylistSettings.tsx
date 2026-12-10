import { useState } from 'react';
import { useI18n } from '../../hooks/useI18n';
import { MAX_PLAYLISTS, MAX_PLAYLIST_NAME_LENGTH } from '../../services/playlistSources';
import { validateSourceUrl } from '../../services/settingsValidation';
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
        <button type="button" className="btn-secondary" onClick={onRemove} disabled={disabled || (playlists.length === 1 && !playlist.playlistUrl.trim())}>
          {t('Remove playlist')}
        </button>
      </div>
      <PlaylistFields key={playlist.id} playlist={playlist} required={playlists.length > 1} disabled={disabled} onChange={onChange} />
    </>
  );
}

function PlaylistFields({ playlist, required, disabled, onChange }: Pick<PlaylistSettingsProps, 'playlist' | 'disabled' | 'onChange'> & { required: boolean }) {
  const { t } = useI18n();
  return (
    <>
      <label className="settings-field">
        <span>{t('Playlist name')}</span>
        <input
          className="text-input" value={playlist.name} required maxLength={MAX_PLAYLIST_NAME_LENGTH}
          aria-invalid={!playlist.name.trim()} onChange={event => onChange({ name: event.target.value })} disabled={disabled}
        />
      </label>
      <SecretUrlField
        id="settings-playlist-url" label={t('M3U playlist URL')} value={playlist.playlistUrl}
        error={validateSourceUrl(playlist.playlistUrl, required)} disabled={disabled}
        placeholder="https://example.com/playlist.m3u" onChange={playlistUrl => onChange({ playlistUrl })}
      />
      <SecretUrlField
        id="settings-epg-url" label={t('XMLTV EPG URL (optional)')} value={playlist.epgUrl}
        error={validateSourceUrl(playlist.epgUrl, false)} disabled={disabled}
        placeholder="https://example.com/epg.xml" onChange={epgUrl => onChange({ epgUrl })}
      />
    </>
  );
}

function SecretUrlField({ id, label, value, error, disabled, placeholder, onChange }: {
  id: string;
  label: string;
  value: string;
  error: string | null;
  disabled: boolean;
  placeholder: string;
  onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  const [visible, setVisible] = useState(false);
  return (
    <label className="settings-field" htmlFor={id}>
      <span><span id={`${id}-label`}>{label}</span>{error && <em id={`${id}-error`}>{t(error)}</em>}</span>
      <div className="settings-secret-field">
        <input
          id={id} type={visible ? 'url' : 'password'} className="text-input" value={value}
          onChange={event => onChange(event.target.value)} onBlur={() => setVisible(false)}
          placeholder={placeholder} disabled={disabled} aria-invalid={Boolean(error)} aria-labelledby={`${id}-label`}
          aria-describedby={error ? `${id}-error` : undefined} spellCheck={false} autoComplete="off"
        />
        <button
          type="button" className="btn-secondary" aria-controls={id} aria-pressed={visible}
          onMouseDown={event => event.preventDefault()} onClick={() => setVisible(!visible)} disabled={disabled}
        >{t(visible ? 'Hide' : 'Show')}</button>
      </div>
    </label>
  );
}
