export interface AppShortcut {
  /** Key names as shown to the user (English lookup keys for t() when longer than one character). */
  readonly keys: readonly string[];
  /** Explicit action name (English lookup key for t()). */
  readonly action: string;
}

// Global shortcuts handled by App. They are ignored while a text field or a
// dialog has focus. Channel shortcuts only apply while a channel is playing.
// Player shortcuts (focus inside the player) live in playbackShortcuts.ts.
export const APP_SHORTCUTS: readonly AppShortcut[] = [
  { keys: ['Page Up', 'Shift + Right arrow'], action: 'Next channel' },
  { keys: ['Page Down', 'Shift + Left arrow'], action: 'Previous channel' },
  { keys: ['0–9'], action: 'Go to channel number' },
  { keys: ['Up arrow'], action: 'Volume up' },
  { keys: ['Down arrow'], action: 'Volume down' },
  { keys: ['?'], action: 'Show keyboard shortcuts' }
];
