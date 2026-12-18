import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useI18n } from '../hooks/useI18n';
import { plural } from '../services/plural';
import { filterChannelsByQuery } from '../services/searchText';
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

// Rendered options; the search narrows the rest. Every channel stays reachable.
const MAX_OPTIONS = 100;

export function SplitViewToolbar({ channels, secondChannel, secondAudio, onSelect, onSelectAudio, onClose }: SplitViewToolbarProps) {
  const { t, locale } = useI18n();
  const listId = useId();
  const optionPrefix = useId();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { inputRef.current?.focus(); }, []);

  const { matches, total } = useMemo(() => {
    const found = filterChannelsByQuery(channels, query, undefined, { scope: 'split-view' }).channels;
    return { matches: found.length > MAX_OPTIONS ? found.slice(0, MAX_OPTIONS) : found, total: found.length };
  }, [channels, query]);

  const activeIndex = Math.min(active, Math.max(0, matches.length - 1));
  const expanded = open && matches.length > 0;

  const choose = (channel: Channel) => {
    onSelect(channel.id);
    setQuery('');
    setOpen(false);
  };

  return (
    <div className="split-view-toolbar" role="group" aria-label={t('Watch two channels')}>
      <div className="split-view-source-controls">
        <div className="split-view-combobox">
          <input ref={inputRef} type="text" role="combobox" value={query}
            aria-label={t('Second channel')}
            aria-autocomplete="list"
            aria-expanded={expanded}
            aria-controls={listId}
            aria-activedescendant={expanded ? `${optionPrefix}-${activeIndex}` : undefined}
            placeholder={secondChannel?.name ?? t('Search for a second channel')}
            onFocus={() => setOpen(true)}
            onBlur={event => {
              if (!event.currentTarget.parentElement?.contains(event.relatedTarget)) setOpen(false);
            }}
            onChange={event => {
              setQuery(event.target.value);
              setActive(0);
              setOpen(true);
            }}
            onKeyDown={event => {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                if (!expanded) return setOpen(true);
                const step = event.key === 'ArrowDown' ? 1 : -1;
                setActive((activeIndex + step + matches.length) % matches.length);
              } else if (event.key === 'Enter' && expanded) {
                event.preventDefault();
                choose(matches[activeIndex]);
              } else if (event.key === 'Escape' && expanded) {
                event.preventDefault();
                event.stopPropagation();
                setOpen(false);
              }
            }} />
          <div className="split-view-options" hidden={!expanded}>
            <ul id={listId} role="listbox" aria-label={t('Second channel')}>
              {matches.map((channel, index) => (
                <li key={channel.id} id={`${optionPrefix}-${index}`} role="option"
                  aria-selected={channel.id === secondChannel?.id}
                  className={index === activeIndex ? 'split-view-option split-view-option--active' : 'split-view-option'}
                  onPointerDown={event => event.preventDefault()}
                  onPointerMove={() => setActive(index)}
                  onClick={() => choose(channel)}>
                  {channel.name}
                </li>
              ))}
            </ul>
            {total > matches.length && (
              <p className="split-view-options-more">
                {plural(locale, total, {
                  one: t('Showing {shown} of {count} channel.', { shown: matches.length.toLocaleString(locale) }),
                  other: t('Showing {shown} of {count} channels.', { shown: matches.length.toLocaleString(locale) })
                })}
              </p>
            )}
          </div>
        </div>
        <span className="split-view-result" role="status">
          {open && query.trim() && total === 0 ? t('No matching channels') : ''}
        </span>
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
