import { useEffect, useState } from 'react';
import type { Engine } from '../services/engineFallback';

export function useAvailableEngines() {
  const [engines, setEngines] = useState<Engine[]>(['direct']);
  useEffect(() => {
    let active = true;
    window.electron.getPlaybackEngines().then(available => {
      if (active) setEngines(available);
    }).catch(() => { /* Direct playback is always available. */ });
    return () => { active = false; };
  }, []);
  return engines;
}
