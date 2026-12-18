export const playbackOptionLabels = {
  autoQuality: 'Automatic quality',
  smartEngine: 'Smart engine selection',
  autoReconnect: 'Automatic reconnection',
  normalizeVolume: 'Volume normalisation'
} as const;

export type PlaybackOptions = Record<keyof typeof playbackOptionLabels, boolean>;

export function playbackOptions(settings: Partial<PlaybackOptions> = {}): PlaybackOptions {
  return {
    autoQuality: settings.autoQuality !== false,
    smartEngine: settings.smartEngine !== false,
    autoReconnect: settings.autoReconnect !== false,
    normalizeVolume: settings.normalizeVolume === true
  };
}
