export const getRelativeChannelIndex = (currentIndex: number, offset: number, channelCount: number) => {
  if (channelCount <= 0) return -1;
  if (currentIndex < 0 || currentIndex >= channelCount) return 0;
  return (currentIndex + offset + channelCount) % channelCount;
};

export const nextVolume = (volume: number, direction: -1 | 1) => {
  return Math.max(0, Math.min(100, volume + direction * 5));
};

type ShortcutTarget = {
  tagName?: string;
  isContentEditable?: boolean;
  role?: string | null;
  getAttribute?: (name: string) => string | null;
};

export const isEditableShortcutTarget = (target: ShortcutTarget | null) => {
  if (!target) return false;
  const tagName = target.tagName?.toUpperCase();
  const role = target.role || target.getAttribute?.('role');
  return Boolean(
    target.isContentEditable ||
    tagName === 'INPUT' ||
    tagName === 'SELECT' ||
    tagName === 'TEXTAREA' ||
    role === 'slider' ||
    role === 'textbox'
  );
};

export type ChannelShortcutAction = 'prev-channel' | 'next-channel' | 'volume-up' | 'volume-down' | null;

export interface KeyboardShortcutEvent {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  defaultPrevented?: boolean;
  target?: ShortcutTarget | null;
}

export const resolveChannelShortcut = (
  event: KeyboardShortcutEvent,
  hasActiveChannel: boolean
): ChannelShortcutAction => {
  if (
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    isEditableShortcutTarget(event.target ?? null)
  ) {
    return null;
  }
  if (event.shiftKey && event.key === 'ArrowLeft') return 'prev-channel';
  if (event.shiftKey && event.key === 'ArrowRight') return 'next-channel';
  if (!event.shiftKey && hasActiveChannel && event.key === 'PageDown') return 'prev-channel';
  if (!event.shiftKey && hasActiveChannel && event.key === 'PageUp') return 'next-channel';
  if (!event.shiftKey && event.key === 'ArrowUp') return 'volume-up';
  if (!event.shiftKey && event.key === 'ArrowDown') return 'volume-down';
  return null;
};
