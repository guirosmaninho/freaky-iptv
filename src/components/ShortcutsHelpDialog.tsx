import { Fragment, useId, useRef } from 'react';
import { useI18n } from '../hooks/useI18n';
import { APP_SHORTCUTS } from '../services/appShortcuts';
import { PLAYER_SHORTCUTS } from '../services/playbackShortcuts';
import { stopDialogKeys, useModalDialog } from './modalDialog';
import './appDialogs.css';

interface ShortcutsHelpDialogProps {
  open: boolean;
  onClose: () => void;
}

export function ShortcutsHelpDialog({ open, onClose }: ShortcutsHelpDialogProps) {
  return open ? <ShortcutsHelpContent onClose={onClose} /> : null;
}

function ShortcutsHelpContent({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useModalDialog(closeRef);
  const close = () => dialogRef.current?.close();
  // Single characters (K, F, ?) are shown as they are; named keys are translated.
  const keyName = (key: string) => key.length > 1 ? t(key) : key;
  const sections = [
    { id: 'app', title: t('General'), rows: APP_SHORTCUTS.map(item => ({ keys: item.keys, action: item.action })) },
    { id: 'player', title: t('Player'), rows: PLAYER_SHORTCUTS.map(item => ({ keys: item.keys, action: item.label })) }
  ];

  return (
    <dialog ref={dialogRef} className="app-dialog app-dialog--wide" aria-labelledby={titleId} onClose={onClose} onKeyDown={stopDialogKeys}>
      <header className="app-dialog-header">
        <h2 id={titleId}>{t('Keyboard shortcuts')}</h2>
        <button ref={closeRef} type="button" className="app-dialog-close" aria-label={t('Close')} onClick={close}>
          <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      </header>
      <div className="app-dialog-body">
        {sections.map(section => (
          <section key={section.id} className="shortcut-section" aria-labelledby={`${titleId}-${section.id}`}>
            <h3 id={`${titleId}-${section.id}`}>{section.title}</h3>
            <dl className="shortcut-list">
              {section.rows.map(row => (
                <div key={row.action}>
                  <dt>{t(row.action)}</dt>
                  <dd>
                    {row.keys.map((key, index) => (
                      <Fragment key={key}>
                        {index > 0 && <span>{t('or')}</span>}
                        <kbd>{keyName(key)}</kbd>
                      </Fragment>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <footer className="app-dialog-footer">
        <button type="button" className="app-dialog-button app-dialog-button--primary" onClick={close}>{t('Close')}</button>
      </footer>
    </dialog>
  );
}
