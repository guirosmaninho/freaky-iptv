import { useEffect, useId, useRef, useState } from 'react';
import { useI18n } from '../hooks/useI18n';
import { stopDialogKeys, useModalDialog } from './modalDialog';
import { PARENTAL_PIN_DAMAGED_MESSAGE } from './settings/ParentalLockSection';
import './appDialogs.css';

interface ParentalUnlockDialogProps {
  open: boolean;
  /** The stored PIN could not be read: offer to set a new PIN instead of checking one. */
  damaged?: boolean;
  onUnlocked: () => void;
  onCancel: () => void;
}

export function ParentalUnlockDialog({ open, damaged = false, onUnlocked, onCancel }: ParentalUnlockDialogProps) {
  return open ? <ParentalUnlockContent damaged={damaged} onUnlocked={onUnlocked} onCancel={onCancel} /> : null;
}

const PIN_PATTERN = /^\d{4,8}$/;

type VerifyResult = { ok: boolean; lockedForMs?: number; damaged?: boolean };

function ParentalUnlockContent({ damaged: initiallyDamaged, onUnlocked, onCancel }: Omit<ParentalUnlockDialogProps, 'open'>) {
  const { t } = useI18n();
  const titleId = useId();
  const errorId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useModalDialog(inputRef);
  const unlocked = useRef(false);
  const [damaged, setDamaged] = useState(Boolean(initiallyDamaged));
  const [confirmPin, setConfirmPin] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const [lockedUntil, setLockedUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const lockedSeconds = Math.max(0, Math.ceil((lockedUntil - now) / 1000));

  useEffect(() => {
    if (!lockedUntil) return;
    const timer = window.setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= lockedUntil) {
        window.clearInterval(timer);
        setLockedUntil(0);
        setError('');
        inputRef.current?.focus();
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lockedUntil]);

  /** Damaged PIN record: the recovery path sets a new PIN without the current one (contract C2). */
  const setNewPin = async () => {
    if (pin !== confirmPin) {
      setError(t('The PINs do not match.'));
      inputRef.current?.focus();
      return;
    }
    setChecking(true);
    setError('');
    try {
      const result = await window.electron.setParentalPin({ newPin: pin });
      if (result.ok) {
        unlocked.current = true;
        dialogRef.current?.close();
        return;
      }
      setError(t(result.error === 'locked' ? 'Too many incorrect attempts. Try again later.' : 'Unable to save the parental PIN.'));
    } catch {
      setError(t('Unable to save the parental PIN.'));
    } finally {
      setChecking(false);
      inputRef.current?.focus();
    }
  };

  const submit = async () => {
    if (checking || lockedSeconds > 0) return;
    if (!PIN_PATTERN.test(pin)) {
      setError(t('Enter a PIN of 4 to 8 digits.'));
      inputRef.current?.focus();
      return;
    }
    if (damaged) return setNewPin();
    setChecking(true);
    setError('');
    try {
      const result: VerifyResult = await window.electron.verifyParentalPin(pin);
      if (result.ok) {
        unlocked.current = true;
        dialogRef.current?.close();
        return;
      }
      setPin('');
      if (result.damaged) {
        setDamaged(true);
        return;
      }
      if (result.lockedForMs && result.lockedForMs > 0) {
        const current = Date.now();
        setNow(current);
        setLockedUntil(current + result.lockedForMs);
        setError(t('Too many incorrect attempts.'));
      } else {
        setError(t('Incorrect PIN.'));
      }
    } catch {
      setError(t('Unable to check the PIN.'));
    } finally {
      setChecking(false);
      inputRef.current?.focus();
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="app-dialog pin-dialog"
      aria-labelledby={titleId}
      onKeyDown={stopDialogKeys}
      onClose={() => unlocked.current ? onUnlocked() : onCancel()}
    >
      <form method="dialog" onSubmit={event => { event.preventDefault(); void submit(); }}>
        <header className="app-dialog-header">
          <h2 id={titleId}>{t(damaged ? 'Set a new parental PIN' : 'Enter parental PIN')}</h2>
        </header>
        <div className="app-dialog-body">
          {damaged && <p role="alert">{t(PARENTAL_PIN_DAMAGED_MESSAGE)}</p>}
          <label className="app-dialog-field">
            <span>{t(damaged ? 'New PIN' : 'PIN')}</span>
            <input
              ref={inputRef}
              type="password"
              inputMode="numeric"
              autoComplete={damaged ? 'new-password' : 'off'}
              maxLength={8}
              value={pin}
              disabled={lockedSeconds > 0}
              aria-invalid={error ? true : undefined}
              aria-describedby={errorId}
              onChange={event => { setPin(event.target.value.replace(/\D/g, '')); setError(''); }}
            />
          </label>
          {damaged && (
            <label className="app-dialog-field">
              <span>{t('Confirm new PIN')}</span>
              <input
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                maxLength={8}
                value={confirmPin}
                aria-invalid={error ? true : undefined}
                aria-describedby={errorId}
                onChange={event => { setConfirmPin(event.target.value.replace(/\D/g, '')); setError(''); }}
              />
            </label>
          )}
          <p id={errorId} className="app-dialog-error" role="alert">{error}</p>
          {lockedSeconds > 0 && <p>{t('Try again in {seconds} s.', { seconds: lockedSeconds })}</p>}
        </div>
        <footer className="app-dialog-footer">
          <button type="button" className="app-dialog-button" onClick={() => dialogRef.current?.close()}>{t('Cancel')}</button>
          <button type="submit" className="app-dialog-button app-dialog-button--primary" disabled={checking || lockedSeconds > 0}>
            {t(damaged ? (checking ? 'Setting PIN…' : 'Set PIN') : checking ? 'Checking…' : 'Unlock')}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
