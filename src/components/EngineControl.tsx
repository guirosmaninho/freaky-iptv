import { useAvailableEngines } from '../hooks/useAvailableEngines';
import { useState } from 'react';
import { useI18n } from '../hooks/useI18n';
import { ENGINES, enginePreference, pinEngine, type Engine, type EngineMode } from '../services/engineFallback';

export function EngineControl({ channelKey, engine, globalEngine, onChange }: {
  channelKey: string;
  engine: Engine | null;
  globalEngine: EngineMode;
  onChange: () => void;
}) {
  const { t } = useI18n();
  const availableEngines = useAvailableEngines();
  const [selection, setSelection] = useState<{ key: string; mode: EngineMode }>();
  const preference = enginePreference(channelKey);
  const mode = selection?.key === channelKey ? selection.mode :
    preference?.mode === 'manual' ? preference.engine : 'auto';
  const labels = { direct: t('Direct'), ffmpeg: 'FFmpeg', libvlc: 'LibVLC' };
  const automatic = engine && globalEngine === 'auto' ? t('{engine} (auto)', { engine: labels[engine] }) :
    globalEngine !== 'auto' ? t('{engine} (default)', { engine: labels[globalEngine] }) : t('Automatic');
  return (
    <select className="hud-engine" aria-label={t('Channel playback engine')} value={mode}
      onChange={event => {
        const next = event.target.value as EngineMode;
        pinEngine(channelKey, next);
        setSelection({ key: channelKey, mode: next });
        onChange();
      }}>
      <option value="auto">{mode === 'auto' ? automatic : t('Automatic')}</option>
      {ENGINES.map(value => <option key={value} value={value} disabled={!availableEngines.includes(value)}>{labels[value]}</option>)}
    </select>
  );
}
