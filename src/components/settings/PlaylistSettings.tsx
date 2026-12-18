import { useState, type DragEvent, type ReactNode } from 'react';
import { useI18n } from '../../hooks/useI18n';
import { MAX_PLAYLISTS, MAX_PLAYLIST_NAME_LENGTH } from '../../services/playlistSources';
import { isLocalSourceUrl, localSourceDisplayName } from '../../services/settingsValidation';
import { StatusRow } from './SettingsFields';
import { sourceErrors } from './sourceValidation';
import { rememberApprovedLocalSource } from './localSourceApprovals';
import type { LocalSourceKind, LocalSourceResult, PlaylistSource } from '../../types';

interface PlaylistSettingsProps {
  playlists: PlaylistSource[];
  playlist: PlaylistSource;
  disabled: boolean;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onRemove: () => void;
  onChange: (changes: Partial<PlaylistSource>) => void;
  /** Accepts file:// sources approved by the host. */
  isApprovedLocalSource?: (url: string) => boolean;
}

export function PlaylistSettings({ playlists, playlist, disabled, onSelect, onAdd, onRemove, onChange, isApprovedLocalSource }: PlaylistSettingsProps) {
  const { t } = useI18n();
  return (
    <>
      <label className="settings-field">
        <span>{t('Saved playlists')}</span>
        <select className="text-input" value={playlist.id} onChange={event => onSelect(event.target.value)} disabled={disabled}>
          {playlists.map((source, index) => (
            <option key={source.id} value={source.id}>{source.name.trim() || t('Playlist {number}', { number: index + 1 })}</option>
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
      <PlaylistFields key={playlist.id} playlist={playlist} required={playlists.length > 1} disabled={disabled} onChange={onChange}
        isApprovedLocalSource={isApprovedLocalSource} />
    </>
  );
}

function PlaylistFields({ playlist, required, disabled, onChange, isApprovedLocalSource }: Pick<PlaylistSettingsProps, 'playlist' | 'disabled' | 'onChange' | 'isApprovedLocalSource'> & { required: boolean }) {
  const { t, locale } = useI18n();
  const errors = sourceErrors(playlist, required, isApprovedLocalSource);
  const localFiles = Boolean(isApprovedLocalSource);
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
          <SourceField id="settings-epg-override" label={t('XMLTV URL override (optional)')} kind="guide" localFiles={localFiles}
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
          <SourceField
            id="settings-playlist-url" label={t('M3U playlist URL')} value={playlist.playlistUrl} kind="playlist" localFiles={localFiles}
            error={errors.playlist} disabled={disabled}
            placeholder="https://example.com/playlist.m3u" onChange={playlistUrl => onChange({ playlistUrl })}
          />
          <SourceField
            id="settings-epg-url" label={t('XMLTV EPG URL (optional)')} value={playlist.epgUrl} kind="guide" localFiles={localFiles}
            error={errors.epg} disabled={disabled}
            placeholder="https://example.com/epg.xml" onChange={epgUrl => onChange({ epgUrl })}
          />
        </>
      )}
    </>
  );
}

const UNREADABLE_FILE = 'The file could not be opened.';

/**
 * A playlist or guide source: a hidden URL field, or a local file chosen with
 * "Choose file…" or dropped on the field. Local files show their name only.
 */
function SourceField({ kind, localFiles, ...field }: Parameters<typeof SecretField>[0] & { kind: LocalSourceKind; localFiles: boolean }) {
  const { t } = useI18n();
  const [problem, setProblem] = useState('');
  const [dragging, setDragging] = useState(false);
  const { id, label, value, error, disabled, onChange } = field;
  if (!localFiles) return <SecretField {...field} />;

  const apply = (result: LocalSourceResult) => {
    if (result.ok && result.url) {
      rememberApprovedLocalSource(result.url);
      setProblem('');
      onChange(result.url);
    } else if (!result.canceled) {
      setProblem(result.error || UNREADABLE_FILE);
    }
  };
  const choose = async () => {
    try { apply(await window.electron.selectLocalSource(kind)); } catch { setProblem(UNREADABLE_FILE); }
  };
  const hasFiles = (event: DragEvent) => !disabled && event.dataTransfer.types.includes('Files');
  const dropHandlers = {
    onDragOver: (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      setDragging(true);
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
    },
    onDrop: (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      setDragging(false);
      const file = event.dataTransfer.files[0];
      if (!file) return;
      void window.electron.approveDroppedSource(file, kind).then(apply).catch(() => setProblem(UNREADABLE_FILE));
    }
  };
  const chooseButton = (
    <button type="button" className="btn-secondary" onClick={() => void choose()} disabled={disabled}
      aria-describedby={`${id}-label`}>{t('Choose file…')}</button>
  );

  return (
    <div className={`settings-source-field${dragging ? ' is-drop-target' : ''}`} {...dropHandlers}>
      {isLocalSourceUrl(value) ? (
        <div className="settings-field">
          <span><span id={`${id}-label`}>{label}</span>{error && <em id={`${id}-error`}>{t(error)}</em>}</span>
          <div className="settings-path-row">
            <input id={id} className="text-input" readOnly value={localSourceDisplayName(value)}
              aria-labelledby={`${id}-label`} aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-error` : undefined} />
            {chooseButton}
            <button type="button" className="btn-secondary" onClick={() => { setProblem(''); onChange(''); }} disabled={disabled}
              aria-describedby={`${id}-label`}>{t('Remove file')}</button>
          </div>
        </div>
      ) : (
        <SecretField {...field}>{chooseButton}</SecretField>
      )}
      {problem && <p className="settings-validation-error" role="alert">{t(problem)}</p>}
    </div>
  );
}

function SecretField({ id, label, value, error, disabled, placeholder, onChange, credential = false, children }: {
  id: string;
  label: string;
  value: string;
  error?: string | null;
  disabled: boolean;
  placeholder?: string;
  credential?: boolean;
  onChange: (value: string) => void;
  children?: ReactNode;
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
        {children}
      </div>
    </label>
  );
}
