import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../hooks/useI18n';
import { normalizeSearchText } from '../services/searchText';
import type { Channel } from '../types';
import './splitView.css';

interface SplitViewToolbarProps {
  channels: readonly Channel[];
  secondChannel?: Channel;
  secondAudio: boolean;
  onSelect: (channelId: string) => void;
  onSelectAudio: (second: boolean) => void;
  onClose: () => void;
}

const MAX_SUGGESTIONS = 80;

export function SplitViewToolbar({ channels, secondChannel, secondAudio, onSelect, onSelectAudio, onClose }: SplitViewToolbarProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => { searchRef.current?.focus(); }, []);

  const search = normalizeSearchText(query.trim());
  const matches: Channel[] = [];
  for (const channel of channels) {
    if (!search || normalizeSearchText(channel.name).includes(search)) matches.push(channel);
    if (matches.length === MAX_SUGGESTIONS) break;
  }
  const foundMatches = matches.length > 0;
  if (secondChannel && !matches.some(channel => channel.id === secondChannel.id)) matches.unshift(secondChannel);

  return (
    <div className="split-view-toolbar" role="group" aria-label={t('Watch two channels')}>
      <div className="split-view-source-controls">
        <input ref={searchRef} type="search" value={query} onChange={event => setQuery(event.target.value)}
          aria-label={t('Search for a second channel')} placeholder={t('Search for a second channel')} />
        <select aria-label={t('Second channel')} value={secondChannel?.id ?? ''} onChange={event => onSelect(event.target.value)}>
          <option value="">{t(foundMatches || !query ? 'Select second channel' : 'No matching channels')}</option>
          {matches.map(channel => <option key={channel.id} value={channel.id}>{channel.name}</option>)}
        </select>
      </div>
      <div className="split-view-actions">
        <div className="split-view-audio" role="group" aria-label={t('Playback audio')}>
          <button type="button" aria-pressed={!secondAudio} onClick={() => onSelectAudio(false)}>{t('Primary channel audio')}</button>
          <button type="button" aria-pressed={secondAudio} disabled={!secondChannel} onClick={() => onSelectAudio(true)}>{t('Second channel audio')}</button>
        </div>
        <button type="button" className="split-view-close" aria-label={t('Close side-by-side')} title={t('Close side-by-side')} onClick={onClose}>
          <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" fill="none" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
        </button>
      </div>
    </div>
  );
}
