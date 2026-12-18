import { useId, type ReactNode, type Ref } from 'react';

type PlayerPopoverProps = {
  label: string;
  button: ReactNode;
  buttonClass: string;
  buttonRef?: Ref<HTMLButtonElement>;
  align?: 'left' | 'right';
  children: ReactNode;
};

export function PlayerPopover({ label, button, buttonClass, buttonRef, align = 'left', children }: PlayerPopoverProps) {
  const id = useId();
  return (
    <>
      <button ref={buttonRef} type="button" className={buttonClass} popoverTarget={id}
        title={label} aria-label={label}>
        {button}
      </button>
      <div id={id} popover="auto" role="group" aria-label={label}
        className={`player-popover player-popover--${align}`}
        onToggle={event => {
          if (event.newState !== 'open') return;
          const panel = event.currentTarget;
          // Choices inside a collapsed section are hidden: focus the first visible item.
          const firstVisible = (selector: string) => Array.from(panel.querySelectorAll<HTMLElement>(selector))
            .find(item => item.getClientRects().length > 0);
          (firstVisible('[aria-checked="true"]') ?? firstVisible('button:enabled, select'))?.focus({ preventScroll: true });
        }}
        onBlur={event => {
          const next = event.relatedTarget;
          // A click on the trigger will toggle the native popover after blur.
          if (next instanceof HTMLButtonElement && next.popoverTargetElement === event.currentTarget) return;
          if (next && !event.currentTarget.contains(next)) event.currentTarget.hidePopover();
        }}
        onClick={event => {
          // A disclosure inside the panel ([data-keep-open]) opens more choices instead of closing it.
          const button = (event.target as Element).closest('button');
          if (button && !button.hasAttribute('data-keep-open')) event.currentTarget.hidePopover();
        }}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.hidePopover();
            return;
          }
          if (event.target instanceof HTMLSelectElement) return;
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
            .filter(item => item.getClientRects().length > 0);
          const index = items.indexOf(event.target as HTMLButtonElement);
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
            : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
          items[next]?.focus();
        }}
      >
        {children}
      </div>
    </>
  );
}
