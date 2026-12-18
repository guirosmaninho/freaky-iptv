import { useEffect, useMemo, useState } from 'react';
import { useI18n } from '../hooks/useI18n';
import type { Channel, EPGProgram, RecordingEntry, Reminder } from '../types';
import { formatArchiveTime } from '../services/archivePlayback';
import { homeLayout, moveSection, sectionTitles, type HomeLayout, type HomeProgramme } from '../services/homeSections';
import { browserNavigationStorage, loadNavigationState } from '../services/navigationState';
import { readResumePositions, resolveResumePositions, subscribeResumePositions } from '../services/resume';
import { displayProgrammeTitle } from '../services/epgShared';
import './homeSections.css';

export function HomeCustomizer({ layout, onChange }: { layout: HomeLayout; onChange: (layout: HomeLayout) => void }) {
  const { t } = useI18n();
  return <details className="home-customizer">
    <summary>{t('Customise home')}</summary>
    <div className="home-customizer-list">
      {layout.map(({ id, visible }, index) => {
        const name = t(sectionTitles[id]);
        return <div key={id} className="home-customizer-item">
          <label>
            <input type="checkbox" checked={visible} onChange={() => onChange(layout.map(item =>
              item.id === id ? { id, visible: !visible } : item))} />
            {name}
          </label>
          {([-1, 1] as const).map(offset => (
            <button type="button" className="btn-secondary" key={offset}
              aria-label={t(offset < 0 ? 'Move {name} up' : 'Move {name} down', { name })}
              disabled={!layout[index + offset]} onClick={() => onChange(moveSection(layout, index, offset))}>
              <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d={offset < 0 ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'} />
              </svg>
            </button>
          ))}
        </div>;
      })}
      <button type="button" className="btn-secondary" onClick={() => onChange(homeLayout())}>{t('Restore default sections')}</button>
    </div>
  </details>;
}

export type ReminderAction = (channel: Channel, programme: EPGProgram, lead: Reminder['leadMinutes']) => void;

export function ProgrammeSection({ items, title, onPlay, onToggleReminder, nowMs }: {
  items: HomeProgramme[]; title: string; onPlay: (channel: Channel) => void; onToggleReminder: ReminderAction; nowMs: number;
}) {
  const { t, locale } = useI18n();
  if (!items.length) return null;
  const toggle = ({ channel, programme }: HomeProgramme) => {
    onToggleReminder(channel, programme, loadNavigationState(browserNavigationStorage(), 'guide').reminderLeadMinutes);
  };
  return <section className="content-section home-programmes">
    <div className="section-heading"><h3>{t(title)}</h3></div>
    <div className="home-programme-grid">
      {items.map(item => {
        const { programme, channel, start, reminder } = item;
        const title = displayProgrammeTitle(programme.title, t);
        const time = new Date(start);
        const today = time.toDateString() === new Date(nowMs).toDateString();
        return <div key={channel.id + programme.startUtc} className="home-programme-row">
          <button type="button" className="home-programme-copy" onClick={() => onPlay(channel)}
            aria-label={t('Watch {channel} live', { channel: channel.name })}>
            <strong title={title}>{title}</strong>
            <small>
              <time dateTime={programme.startUtc}>{time.toLocaleString(locale, {
                ...(today ? {} : { month: 'short', day: 'numeric' }), hour: '2-digit', minute: '2-digit'
              })}</time> · {channel.name}
            </small>
          </button>
          <button type="button" className="home-reminder" onClick={() => toggle(item)}
            aria-pressed={reminder} title={t(reminder ? 'Reminder set' : 'Remind me')}
            aria-label={t(reminder ? 'Remove reminder for {programme}' : 'Set reminder for {programme}', { programme: title })}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill={reminder ? 'currentColor' : 'none'} stroke="currentColor"
              strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M18 9a6 6 0 0 0-12 0c0 5-2 6-2 8h16c0-2-2-3-2-8M10 20a2.5 2.5 0 0 0 4 0M12 2v1" />
            </svg>
          </button>
        </div>;
      })}
    </div>
  </section>;
}

export interface ContinueWatchingProps {
  channels: Channel[];
  schedules: ReadonlyMap<string, EPGProgram[]>;
  nowMs: number;
  onResumeArchive: (channel: Channel, programme: EPGProgram, position: number) => void;
  onResumeRecording: (id: string) => void;
}

export function ContinueWatching({ channels, schedules, nowMs, onResumeArchive, onResumeRecording }: ContinueWatchingProps) {
  const { t } = useI18n();
  const [positions, setPositions] = useState(readResumePositions);
  const [recordings, setRecordings] = useState<RecordingEntry[]>([]);
  useEffect(() => subscribeResumePositions(() => setPositions(readResumePositions())), []);
  const hasRecordings = positions.some(item => item.startMs === null);
  useEffect(() => {
    if (!hasRecordings) return;
    let active = true;
    void window.electron.listRecordings().then(entries => { if (active) setRecordings(entries); }).catch(() => {});
    return () => { active = false; };
  }, [hasRecordings]);
  const targets = useMemo(() => resolveResumePositions(positions, channels, schedules, recordings, nowMs),
    [positions, channels, schedules, recordings, nowMs]);
  if (!targets.length) return null;
  return <section className="content-section home-resume">
    <div className="section-heading"><h3>{t(sectionTitles.resume)}</h3></div>
    <div className="home-programme-grid">
      {targets.slice(0, 6).map(item => {
        const name = item.kind === 'archive' ? displayProgrammeTitle(item.programme.title, t) : item.recording.name.replace(/\.mkv$/i, '');
        const position = formatArchiveTime(item.position);
        return <button type="button" key={item.key + String(item.startMs)} className="home-programme-row home-resume-button"
          aria-label={t('Resume {name} at {position}', { name, position })}
          onClick={() => item.kind === 'archive' ? onResumeArchive(item.channel, item.programme, item.position)
            : onResumeRecording(item.recording.id)}>
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4.5v15L19 12 7 4.5Z" /></svg>
          <span className="home-programme-copy">
            <strong title={name}>{name}</strong>
            <small>{position}{item.duration > 0 && ' / ' + formatArchiveTime(item.duration)} · {item.kind === 'archive' ? item.channel.name : t('Recordings')}</small>
          </span>
          {item.duration > 0 && <progress aria-hidden="true" value={item.position} max={item.duration} />}
        </button>;
      })}
    </div>
  </section>;
}
