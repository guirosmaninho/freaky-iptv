import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { DialogContext, type ConfirmOptions, type DialogApi, type DialogRequest as Request, type PromptOptions } from './confirmDialogContext';
import { useI18n } from '../hooks/useI18n';
import './confirmDialog.css';

let nextRequestId = 1;

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [queue, setQueue] = useState<Request[]>([]);
  const confirm = useCallback((options: ConfirmOptions) => new Promise<boolean>(resolve => {
    setQueue(current => [...current, { id: nextRequestId++, kind: 'confirm', options, resolve }]);
  }), []);
  const prompt = useCallback((options: PromptOptions) => new Promise<string | null>(resolve => {
    setQueue(current => [...current, { id: nextRequestId++, kind: 'prompt', options, resolve }]);
  }), []);
  const api = useMemo<DialogApi>(() => ({ confirm, prompt }), [confirm, prompt]);
  const active = queue[0] ?? null;
  const finish = useCallback((request: Request, value: boolean | string | null) => {
    setQueue(current => current.filter(entry => entry !== request));
    if (request.kind === 'confirm') request.resolve(value === true);
    else request.resolve(typeof value === 'string' ? value : null);
  }, []);
  return (
    <DialogContext.Provider value={api}>
      {children}
      {active && <ActiveDialog key={active.id} request={active} onFinish={finish} />}
    </DialogContext.Provider>
  );
}

function ActiveDialog({ request, onFinish }: { request: Request; onFinish: (request: Request, value: boolean | string | null) => void }) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const result = useRef<boolean | string | null>(null);
  const titleId = useId();
  const messageId = useId();
  const errorId = useId();
  const [value, setValue] = useState(request.kind === 'prompt' ? request.options.initialValue ?? '' : '');
  const [error, setError] = useState<string | null>(null);
  const { options } = request;
  const danger = request.kind === 'confirm' && request.options.tone === 'danger';

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    if (request.kind === 'prompt') {
      inputRef.current?.focus();
      inputRef.current?.select();
    } else if (!danger) {
      confirmRef.current?.focus();
    }
    // Destructive confirmations keep the browser's default focus (the cancel button comes first).
  }, [request.kind, danger]);

  const submit = () => {
    if (request.kind === 'prompt') {
      const problem = request.options.validate?.(value) ?? null;
      if (problem) {
        setError(problem);
        inputRef.current?.focus();
        return;
      }
      result.current = value;
    } else {
      result.current = true;
    }
    dialogRef.current?.close();
  };

  return (
    <dialog
      ref={dialogRef}
      className="confirm-dialog"
      aria-labelledby={titleId}
      aria-describedby={request.kind === 'confirm' && request.options.message ? messageId : undefined}
      onClose={() => onFinish(request, result.current)}
    >
      <form method="dialog" onSubmit={event => { event.preventDefault(); submit(); }}>
        <h2 id={titleId}>{options.title}</h2>
        {request.kind === 'confirm' && request.options.message && <p id={messageId}>{request.options.message}</p>}
        {request.kind === 'prompt' && (
          <label className="confirm-dialog-field">
            <span>{request.options.label}</span>
            <input
              ref={inputRef}
              value={value}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              onChange={event => { setValue(event.target.value); setError(null); }}
            />
            {error && <span id={errorId} className="confirm-dialog-error" role="alert">{error}</span>}
          </label>
        )}
        <div className="confirm-dialog-actions">
          <button type="button" className="confirm-dialog-cancel" onClick={() => dialogRef.current?.close()}>
            {options.cancelLabel ?? t('Cancel')}
          </button>
          <button
            ref={confirmRef}
            type="submit"
            className={`confirm-dialog-confirm${danger ? ' confirm-dialog-confirm--danger' : ''}`}
          >
            {options.confirmLabel}
          </button>
        </div>
      </form>
    </dialog>
  );
}
