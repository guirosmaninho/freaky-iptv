import { useState } from 'react';
import { useI18n } from '../hooks/useI18n';
import type { Engine, EngineMode } from '../services/engineFallback';
import { playbackVariantKey, qualityChoice, rememberQuality } from '../services/playbackRecovery';
import { getChannelQualityLabel } from '../services/utils';
import type { Channel } from '../types';
import { EngineControl } from './EngineControl';
import { PlayerPopover } from './PlayerPopover';

interface Props {
  mode: 'compact' | 'immersive';
  channel: Channel;
  channelKey: string;
  sourceId: string;
  groupKey: string;
  globalEngine: EngineMode;
  activeEngine: Engine | null;
  qualityMappings?: Record<string, string>;
  autoQuality: boolean;
  onPlayChannel: (variant: Channel) => void;
  onRetry: () => void;
}

export function PlaybackQualityMenu({ mode, channel, channelKey, sourceId, groupKey, globalEngine,
  activeEngine, qualityMappings, autoQuality, onPlayChannel, onRetry }: Props) {
  const { t } = useI18n();
  const [manual, setManual] = useState(() => qualityChoice(groupKey)?.mode === 'manual');
  const variants = !channel.archive && channel.variants && channel.variants.length > 1 ? channel.variants : null;
  if (mode === 'compact' && !variants) return null;
  const quality = getChannelQualityLabel(channel.name, qualityMappings);
  const label = variants ? t('Choose stream quality. Current quality: {quality}', { quality })
    : t('Quality and playback engine');
  const automatic = autoQuality && !manual;
  const choose = (variant: Channel, auto = false) => {
    setManual(!auto);
    rememberQuality(groupKey, auto ? null : playbackVariantKey(sourceId, variant), auto ? 'auto' : 'manual');
    if (variant.id === channel.id) return;
    void window.electron.recordTelemetryFeatureEvent?.('quality-switched')?.catch(() => {});
    onPlayChannel(variant);
  };
  return (
    <div className={`player-quality-selector player-quality-selector--${mode}`}>
      <PlayerPopover label={label} buttonClass="player-ghost-button player-quality-button" button={
        <>
          {quality !== 'Source' && <span className="player-quality-current">{quality}</span>}
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M3 7h3m4 0h11M3 17h11m4 0h3" />
            <circle cx="8" cy="7" r="2" /><circle cx="16" cy="17" r="2" />
          </svg>
        </>
      }>
        {variants && (
          <div role="menu" aria-label={t('Stream quality')}>
            <div className="player-quality-title">{t('Quality')}</div>
            {autoQuality && <button type="button" className="player-menu-action" role="menuitemradio"
              aria-checked={automatic} onClick={() => choose(variants[0], true)}>
              {t('Automatic')} {automatic && <span aria-hidden="true">✓</span>}
            </button>}
            {variants.map(variant => (
              <button key={variant.id} type="button" className="player-menu-action"
                role="menuitemradio" aria-checked={!automatic && variant.id === channel.id}
                onClick={() => choose(variant)}>
                {getChannelQualityLabel(variant.name, qualityMappings)}
                {!automatic && variant.id === channel.id && <span aria-hidden="true">✓</span>}
              </button>
            ))}
          </div>
        )}
        <label className="player-engine-field">
          {t('Playback engine')}
          <EngineControl channelKey={channelKey} engine={activeEngine} globalEngine={globalEngine}
            onChange={onRetry} />
        </label>
      </PlayerPopover>
    </div>
  );
}
