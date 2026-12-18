import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '../hooks/useI18n';
import { groupDisplayName, moveGroup, type ChannelVisibilityPatch, type GroupEntry } from '../services/channelVisibility';
import { plural } from '../services/plural';
import { stopDialogKeys, useModalDialog } from './modalDialog';
import './appDialogs.css';

/** Changes cover the active playlist's groups only; see mergeVisibilityPatch. */
export type { ChannelVisibilityPatch };

interface ManageGroupsDialogProps {
  open: boolean;
  groupEntries: readonly GroupEntry[];
  showHiddenChannels: boolean;
  /** When the parental lock is on, hidden groups can only be shown after unlocking. */
  parentalLockEnabled?: boolean;
  onShowHiddenChannelsChange: (show: boolean) => Promise<void>;
  onUpdateChannelVisibility: (patch: ChannelVisibilityPatch) => void;
  onClose: () => void;
}

export function ManageGroupsDialog({ open, ...props }: ManageGroupsDialogProps) {
  return open ? <ManageGroupsContent {...props} /> : null;
}

function ManageGroupsContent({
  groupEntries, showHiddenChannels, parentalLockEnabled = false, onShowHiddenChannelsChange, onUpdateChannelVisibility, onClose
}: Omit<ManageGroupsDialogProps, 'open'>) {
  const { t, locale } = useI18n();
  const titleId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const dialogRef = useModalDialog();
  const pendingFocus = useRef<{ key: string; direction: 'up' | 'down' } | null>(null);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState('');
  const hiddenLocked = parentalLockEnabled && !showHiddenChannels;

  // Reordering re-renders the list; keep focus on the moved group's button.
  useLayoutEffect(() => {
    const pending = pendingFocus.current;
    if (!pending || !listRef.current) return;
    pendingFocus.current = null;
    const row = Array.from(listRef.current.querySelectorAll<HTMLElement>('[data-group-key]'))
      .find(element => element.dataset.groupKey === pending.key);
    const preferred = row?.querySelector<HTMLButtonElement>(`[data-move="${pending.direction}"]`);
    const fallback = row?.querySelector<HTMLButtonElement>(`[data-move="${pending.direction === 'up' ? 'down' : 'up'}"]`);
    (preferred && !preferred.disabled ? preferred : fallback)?.focus();
  }, [groupEntries]);

  // Only this group's key changes: groups missing from the current download keep their restriction.
  const setHidden = (entry: GroupEntry, hidden: boolean) => {
    onUpdateChannelVisibility({ groupVisibility: { key: entry.key, hidden } });
  };

  const move = (entry: GroupEntry, offset: -1 | 1) => {
    pendingFocus.current = { key: entry.key, direction: offset < 0 ? 'up' : 'down' };
    onUpdateChannelVisibility({ groupOrder: moveGroup(groupEntries, entry.key, offset) });
  };

  const changeShowHidden = async (show: boolean) => {
    setSwitching(true);
    setError('');
    try {
      await onShowHiddenChannelsChange(show);
    } catch {
      setError(t('Unable to change hidden channels.'));
    } finally {
      setSwitching(false);
    }
  };

  return (
    <dialog ref={dialogRef} className="app-dialog app-dialog--wide" aria-labelledby={titleId} onClose={onClose} onKeyDown={stopDialogKeys}>
      <header className="app-dialog-header">
        <h2 id={titleId}>{t('Manage groups')}</h2>
      </header>
      <div className="app-dialog-body">
        <label className="app-dialog-switch">
          <input
            type="checkbox"
            role="switch"
            checked={showHiddenChannels}
            disabled={switching}
            onChange={event => void changeShowHidden(event.target.checked)}
          />
          <span>{t('Show hidden channels')}</span>
        </label>
        <p className="app-dialog-error" role="alert">{error}</p>
        {groupEntries.length === 0 ? (
          <p>{t('This playlist has no groups.')}</p>
        ) : (
          <ul ref={listRef} className="group-manager-list" aria-labelledby={titleId}>
            {groupEntries.map((entry, index) => {
              const count = plural(locale, entry.count, { one: t('{count} channel'), other: t('{count} channels') });
              return (
                <li key={entry.key} className="group-manager-row" data-group-key={entry.key} data-hidden={entry.hidden}>
                  <label>
                    <input
                      type="checkbox"
                      checked={!entry.hidden}
                      disabled={entry.hidden && hiddenLocked}
                      aria-label={t('Show {group}', { group: groupDisplayName(entry.title, t) })}
                      onChange={event => setHidden(entry, !event.target.checked)}
                    />
                    <span>{groupDisplayName(entry.title, t)}</span>
                    {entry.hidden && <span className="group-manager-count">{t('Hidden')}</span>}
                  </label>
                  <span className="group-manager-count">{count}</span>
                  <span className="group-manager-move">
                    <button type="button" data-move="up" disabled={index === 0}
                      aria-label={t('Move {name} up', { name: groupDisplayName(entry.title, t) })} onClick={() => move(entry, -1)}>
                      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m6 15 6-6 6 6" /></svg>
                    </button>
                    <button type="button" data-move="down" disabled={index === groupEntries.length - 1}
                      aria-label={t('Move {name} down', { name: groupDisplayName(entry.title, t) })} onClick={() => move(entry, 1)}>
                      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg>
                    </button>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <footer className="app-dialog-footer">
        <button type="button" className="app-dialog-button app-dialog-button--primary" onClick={() => dialogRef.current?.close()}>
          {t('Done')}
        </button>
      </footer>
    </dialog>
  );
}
