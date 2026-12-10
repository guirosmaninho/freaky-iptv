import { Fragment, useEffect, useRef, useState } from 'react';
import { useI18n } from '../hooks/useI18n';
import './release-notes.css';

function renderInline(text: string) {
  return text.replace(/!?\[([^\]\n]+)\]\([^)\n]+\)/g, '$1')
    .split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g)
    .map((part, index) => {
      if (part.startsWith('**') && part.endsWith('**')) return <strong key={index}>{part.slice(2, -2)}</strong>;
      if (part.startsWith('`') && part.endsWith('`')) return <code key={index}>{part.slice(1, -1)}</code>;
      return <Fragment key={index}>{part}</Fragment>;
    });
}

function ReleaseNotesContent({ notes }: { notes: string }) {
  const sections = notes.replace(/^#{1,6}\s+(?:what['’]s (?:new|changed)|novidades)\s*\r?\n+/i, '')
    .split(/\r?\n\s*\r?\n/);
  const downloads = sections.findIndex(section => /^#{1,6}\s+(?:downloads|assets|transferências)\s*$/i.test(section));
  const summary = downloads > 0 ? sections.slice(0, downloads) : sections;
  return summary.map((section, index) => {
    const lines = section.split(/\r?\n/);
    if (lines.every(line => /^[-*]\s+/.test(line))) {
      return <ul key={index}>{lines.map((line, item) => <li key={item}>{renderInline(line.replace(/^[-*]\s+/, ''))}</li>)}</ul>;
    }
    if (lines.length === 1 && /^#{1,6}\s+/.test(section)) {
      return <h3 key={index}>{renderInline(section.replace(/^#{1,6}\s+/, ''))}</h3>;
    }
    return <p key={index}>{renderInline(section)}</p>;
  });
}

function InstalledReleaseNotesDialog({ version, onClose }: { version: string; onClose: () => void }) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const continueRef = useRef<HTMLButtonElement>(null);
  const [notes, setNotes] = useState<string | null>();
  const [requestNumber, setRequestNumber] = useState(0);
  const [openFailed, setOpenFailed] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    continueRef.current?.focus();
    void window.electron.acknowledgeInstalledRelease().catch(() => {});
    void window.electron.recordTelemetryFeatureEvent?.('release-notes-viewed')?.catch(() => {});
  }, []);

  useEffect(() => {
    let active = true;
    window.electron.getInstalledReleaseNotes().then((result) => {
      if (active) setNotes(result);
    }).catch(() => {
      if (active) setNotes(null);
    });
    return () => { active = false; };
  }, [requestNumber]);

  const close = () => dialogRef.current?.close();
  const retryNotes = () => {
    setNotes(undefined);
    setRequestNumber(attempt => attempt + 1);
  };
  const openFullNotes = async () => {
    setOpenFailed(false);
    try {
      setOpenFailed(!await window.electron.openInstalledReleasePage());
    } catch {
      setOpenFailed(true);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="release-notes-modal"
      aria-labelledby="installed-release-notes-title"
      onClose={onClose}
      onKeyDown={event => event.stopPropagation()}
    >
      <header className="release-notes-header">
        <h2 id="installed-release-notes-title">{t("What's new in version {version}", { version })}</h2>
        <button type="button" className="release-notes-close" aria-label={t('Close')} onClick={close}>
          <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      </header>
      <div className="release-notes-content" tabIndex={0} role="region" aria-label={t('Release notes')}>
        {notes === undefined && <p role="status">{t('Loading release notes…')}</p>}
        {notes === '' && <p>{t('No release notes were published for this version.')}</p>}
        {notes === null && (
          <div className="release-notes-unavailable">
            <p role="status">{t('Release notes are temporarily unavailable.')}</p>
            <button type="button" className="release-notes-link" onClick={retryNotes}>{t('Retry')}</button>
          </div>
        )}
        {notes && <ReleaseNotesContent notes={notes} />}
      </div>
      {openFailed && <p className="release-notes-error" role="alert">{t('Unable to open the release page.')}</p>}
      <footer className="release-notes-footer">
        <button type="button" className="release-notes-link" onClick={() => void openFullNotes()}>
          {t('View full release notes')}
        </button>
        <button ref={continueRef} type="button" className="release-notes-continue" onClick={close}>
          {t('Continue')}
        </button>
      </footer>
    </dialog>
  );
}

export function ReleaseNotesModal({ enabled }: { enabled: boolean }) {
  const [version, setVersion] = useState<string | null>();

  useEffect(() => {
    if (!enabled || version !== undefined) return;
    let active = true;
    window.electron.getPendingInstalledRelease().then((pendingVersion) => {
      if (active) setVersion(pendingVersion);
    }).catch(() => {
      if (active) setVersion(null);
    });
    return () => { active = false; };
  }, [enabled, version]);

  return version ? <InstalledReleaseNotesDialog version={version} onClose={() => setVersion(null)} /> : null;
}
