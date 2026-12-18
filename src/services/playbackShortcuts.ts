export type PlayerShortcutAction = 'toggle-play' | 'fullscreen' | 'mute' | 'rewind' | 'forward';

export interface PlayerShortcut {
  /** Key names as shown to the user (English lookup keys for t()). */
  readonly keys: readonly string[];
  readonly action: PlayerShortcutAction;
  /** Explicit action name (English lookup key for t()). */
  readonly label: string;
}

// Active only while focus is inside the player, or while it is expanded or
// fullscreen. Rendered by the keyboard help dialog.
export const PLAYER_SHORTCUTS: readonly PlayerShortcut[] = [
  { keys: ['Space', 'K'], action: 'toggle-play', label: 'Play or pause' },
  { keys: ['F'], action: 'fullscreen', label: 'Enter or exit fullscreen' },
  { keys: ['M'], action: 'mute', label: 'Mute or unmute' },
  { keys: ['Left arrow'], action: 'rewind', label: 'Rewind 10 seconds' },
  { keys: ['Right arrow'], action: 'forward', label: 'Forward 10 seconds' }
];

export interface ShortcutKeyEvent {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

export function playerShortcutAction(event: ShortcutKeyEvent): PlayerShortcutAction | null {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  switch (event.key) {
    case ' ':
    case 'k':
    case 'K':
      return 'toggle-play';
    case 'f':
    case 'F':
      return 'fullscreen';
    case 'm':
    case 'M':
      return 'mute';
    case 'ArrowLeft':
      return 'rewind';
    case 'ArrowRight':
      return 'forward';
    default:
      return null;
  }
}

// A focused control keeps its own keys: Space presses a button, arrows move a
// slider, a menu or a tab list.
export function controlOwnsShortcutKey(action: PlayerShortcutAction, target: { tagName?: string; type?: string; role?: string | null } | null) {
  if (!target) return false;
  const tag = target.tagName?.toUpperCase();
  const role = target.role ?? '';
  if (tag === 'SELECT' || tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') return target.type !== 'checkbox' && target.type !== 'button' || action === 'toggle-play';
  if (['tab', 'radio', 'menuitemradio', 'menuitem', 'option', 'slider', 'listbox', 'combobox'].includes(role)) return true;
  if (action === 'toggle-play' && (tag === 'BUTTON' || tag === 'A' || tag === 'VIDEO' || role === 'button')) return true;
  return false;
}
