import { useId, useMemo, useRef } from 'react';
import { useI18n } from '../hooks/useI18n';
import { displayProgrammeTitle } from '../services/epgShared';
import type { EPGProgram } from '../types';
import { stopDialogKeys, useModalDialog } from './modalDialog';
import './appDialogs.css';

interface ProgrammeDetailDialogProps {
  programme: EPGProgram;
  channelName: string;
  onPlayChannel: () => void;
  onClose: () => void;
}

function formatProgrammeRange(programme: Pick<EPGProgram, 'startUtc' | 'stopUtc'>, locale: string): string {
  const start = new Date(programme.startUtc);
  const stop = new Date(programme.stopUtc);
  if (!Number.isFinite(start.getTime())) return '';
  const format = new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return Number.isFinite(stop.getTime()) && stop > start ? format.formatRange(start, stop) : format.format(start);
}

/** Programme details from the TV guide. Escape or Close returns focus to the programme. */
export function ProgrammeDetailDialog({ programme, channelName, onPlayChannel, onClose }: ProgrammeDetailDialogProps) {
  const { t, locale } = useI18n();
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useModalDialog(closeRef);
  const title = displayProgrammeTitle(programme.title, t);
  const timeRange = useMemo(() => formatProgrammeRange(programme, locale), [programme, locale]);
  const description = programme.description.trim();

  return (
    <dialog ref={dialogRef} className="app-dialog" aria-labelledby={titleId} onClose={onClose} onKeyDown={stopDialogKeys}>
      <header className="app-dialog-header">
        <h2 id={titleId}>{title}</h2>
        <button ref={closeRef} type="button" className="app-dialog-close" aria-label={t('Close')} onClick={() => dialogRef.current?.close()}>
          <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      </header>
      <div className="app-dialog-body">
        <dl className="programme-detail-meta">
          {programme.subTitle.trim() && <><dt>{t('Episode')}</dt><dd>{programme.subTitle}</dd></>}
          <dt>{t('Time')}</dt><dd>{timeRange}</dd>
          <dt>{t('Channel')}</dt><dd>{channelName}</dd>
          <dt>{t('Category')}</dt><dd>{programme.category.trim() || t('None')}</dd>
        </dl>
        <p className="programme-detail-description">{description || t('No description')}</p>
      </div>
      <footer className="app-dialog-footer">
        <button type="button" className="app-dialog-button" onClick={() => dialogRef.current?.close()}>{t('Close')}</button>
        <button type="button" className="app-dialog-button app-dialog-button--primary" onClick={() => {
          dialogRef.current?.close();
          onPlayChannel();
        }}>{t('Play channel')}</button>
      </footer>
    </dialog>
  );
}
