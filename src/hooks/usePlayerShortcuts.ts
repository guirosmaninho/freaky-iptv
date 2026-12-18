import { useEffect, useRef, type RefObject } from 'react';
import { isEditableShortcutTarget } from '../services/channelNavigation';
import { controlOwnsShortcutKey, playerShortcutAction, type PlayerShortcutAction } from '../services/playbackShortcuts';

interface PlayerShortcutsOptions {
  containerRef: RefObject<HTMLElement | null>;
  /** Expanded, fullscreen or split: the player owns the keyboard. */
  isImmersive: boolean;
  enabled: boolean;
  /** Returns true when the key did something. */
  onAction: (action: PlayerShortcutAction) => boolean;
}

// Player keys (PLAYER_SHORTCUTS) apply while focus is inside the player, or
// while the player is expanded or fullscreen. Elsewhere the app keeps them.
export function usePlayerShortcuts({ containerRef, isImmersive, enabled, onAction }: PlayerShortcutsOptions) {
  const onActionRef = useRef(onAction);
  useEffect(() => {
    onActionRef.current = onAction;
  }, [onAction]);

  useEffect(() => {
    if (!enabled) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat && event.key === ' ') return;
      const action = playerShortcutAction(event);
      if (!action) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const container = containerRef.current;
      const focusInside = Boolean(container && target && container.contains(target));
      if (!focusInside && !isImmersive) return;
      if (isEditableShortcutTarget(target)) return;
      if (document.querySelector('.annual-review')) return;
      if (container?.querySelector(':popover-open')) return;
      if (controlOwnsShortcutKey(action, target && {
        tagName: target.tagName,
        type: target instanceof HTMLInputElement ? target.type : undefined,
        role: target.getAttribute('role')
      })) return;
      const handled = onActionRef.current(action);
      // An expanded player keeps arrow keys from scrolling or moving the page behind it.
      if (handled || (isImmersive && (action === 'rewind' || action === 'forward'))) event.preventDefault();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [containerRef, enabled, isImmersive]);
}
