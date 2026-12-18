import { useId, useState } from 'react';
import { useI18n } from '../../hooks/useI18n';
import type { ParentalPinResult } from '../../types';
import { SettingsSection, StatusRow } from './SettingsFields';

interface ParentalLockSectionProps {
  enabled: boolean;
  /** The stored PIN could not be read: the lock stays on and a new PIN can be set without the current one. */
  damaged?: boolean;
  disabled: boolean;
  /** Called after the host stored or removed the PIN. */
  onEnabledChange: (enabled: boolean) => void;
  /** Hidden channels and groups pending in the settings draft; null when unknown. */
  hiddenCount: number | null;
  onUnhideAll: () => void;
}

const PIN_PATTERN = /^\d{4,8}$/;
const PIN_ERRORS: Record<NonNullable<ParentalPinResult['error']>, string> = {
  'invalid-current': 'The current PIN is incorrect.',
  'invalid-format': 'Enter a PIN of 4 to 8 digits.',
  locked: 'Too many incorrect attempts. Try again later.'
};

type PinAction = 'set' | 'change' | 'remove';

/** Shown in Settings and in the unlock dialog when the host reports a damaged PIN record. */
export const PARENTAL_PIN_DAMAGED_MESSAGE = 'The parental PIN could not be read. Set a new PIN to keep the lock.';

/** Parental PIN for hidden channels and groups. PIN changes apply immediately, outside the settings draft. */
export function ParentalLockSection({ enabled, damaged = false, disabled, onEnabledChange, hiddenCount, onUnhideAll }: ParentalLockSectionProps) {
  const { t } = useI18n();
  const fieldId = useId();
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [busy, setBusy] = useState<PinAction | null>(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');

  const digits = (value: string) => value.replace(/\D/g, '').slice(0, 8);
  const reset = () => { setCurrentPin(''); setNewPin(''); setConfirmPin(''); };

  const run = async (action: PinAction) => {
    setError('');
    setStatus('');
    if (action !== 'remove') {
      if (!PIN_PATTERN.test(newPin)) return setError(t(PIN_ERRORS['invalid-format']));
      if (newPin !== confirmPin) return setError(t('The PINs do not match.'));
    }
    if (action !== 'set' && !PIN_PATTERN.test(currentPin)) return setError(t('Enter the current PIN.'));
    setBusy(action);
    try {
      // Damaged state: the recovery path sets a new PIN without the current one and keeps the hidden lists.
      const result = await window.electron.setParentalPin(action === 'set'
        ? { newPin }
        : { currentPin, newPin: action === 'remove' ? null : newPin });
      if (!result.ok) {
        setError(t(PIN_ERRORS[result.error ?? 'invalid-format']));
        return;
      }
      reset();
      onEnabledChange(action !== 'remove');
      setStatus(t(action === 'set' ? 'Parental PIN set.' : action === 'change' ? 'Parental PIN changed.' : 'Parental PIN removed.'));
    } catch {
      setError(t('Unable to save the parental PIN.'));
    } finally {
      setBusy(null);
    }
  };

  const pinField = (id: string, label: string, value: string, setValue: (value: string) => void, autoComplete: string) => (
    <label className="settings-field" htmlFor={`${fieldId}-${id}`}>
      <span>{label}</span>
      <input id={`${fieldId}-${id}`} type="password" inputMode="numeric" className="text-input" maxLength={8}
        autoComplete={autoComplete} value={value} disabled={disabled || busy !== null}
        aria-invalid={error ? true : undefined} aria-describedby={error ? `${fieldId}-error` : undefined}
        onChange={event => { setValue(digits(event.target.value)); setError(''); }} />
    </label>
  );

  // A damaged record is replaced like a first PIN: no current PIN and no removal.
  const changing = enabled && !damaged;

  return (
    <SettingsSection id="parental-lock" title={t('Parental lock')}>
      <div className="settings-status-grid">
        <StatusRow label={t('Parental lock')} value={t(enabled || damaged ? 'On' : 'Off')} strong={enabled || damaged} />
      </div>
      {damaged && <p className="settings-validation-error" role="alert">{t(PARENTAL_PIN_DAMAGED_MESSAGE)}</p>}
      <form className="settings-pin-form" onSubmit={event => { event.preventDefault(); void run(changing ? 'change' : 'set'); }}>
        {changing && pinField('current', t('Current PIN'), currentPin, setCurrentPin, 'current-password')}
        {pinField('new', t(enabled || damaged ? 'New PIN' : 'PIN (4 to 8 digits)'), newPin, setNewPin, 'new-password')}
        {pinField('confirm', t(enabled || damaged ? 'Confirm new PIN' : 'Confirm PIN'), confirmPin, setConfirmPin, 'new-password')}
        <div className="settings-source-actions">
          <button type="submit" className="btn-secondary" disabled={disabled || busy !== null}>
            {t(changing ? (busy === 'change' ? 'Changing PIN…' : 'Change PIN') : (busy === 'set' ? 'Setting PIN…' : 'Set PIN'))}
          </button>
          {changing && (
            <button type="button" className="btn-secondary" disabled={disabled || busy !== null} onClick={() => void run('remove')}>
              {t(busy === 'remove' ? 'Removing PIN…' : 'Remove PIN')}
            </button>
          )}
        </div>
      </form>
      {error && <p id={`${fieldId}-error`} className="settings-validation-error" role="alert">{error}</p>}
      <p className="settings-source-result" role="status">{status}</p>
      <div className="settings-source-actions">
        <button type="button" className="btn-secondary" disabled={disabled || hiddenCount === 0} onClick={onUnhideAll}>
          {t('Unhide all channels and groups')}
        </button>
      </div>
    </SettingsSection>
  );
}
