import { useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from 'react';

/**
 * Opens a native <dialog> as a modal while the calling component is mounted.
 * The browser traps focus and turns Escape into a `cancel` event; unmounting
 * closes the dialog and returns focus to the element that opened it.
 */
export function useModalDialog<T extends HTMLElement = HTMLElement>(initialFocus?: RefObject<T | null>) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.open) dialog.showModal();
    initialFocus?.current?.focus();
    return () => {
      if (dialog.open) dialog.close();
      if (opener?.isConnected) opener.focus();
    };
    // Runs once per mount: the dialog opens with the component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return dialogRef;
}

/** Keeps dialog keys away from the app's global shortcut handler. */
export const stopDialogKeys = (event: KeyboardEvent) => event.stopPropagation();
