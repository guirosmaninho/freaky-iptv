import { useEffect, useEffectEvent, useState } from 'react';
import { useI18n } from '../hooks/useI18n';
import { formatProgrammeTime } from '../services/programmeTime';
import type { Reminder } from '../types';
import './reminderNotifications.css';

type Props = {
  onOpen: (reminder: Reminder) => void;
};

// Keep a visible, keyboard-accessible option even if the OS suppresses a toast.
export function ReminderNotifications({ onOpen }: Props) {
  const { t, locale } = useI18n();
  const [pending, setPending] = useState<Reminder[]>([]);
  const current = pending[0];
  const dismiss = (id: string) => setPending(items => items.filter(item => item.id !== id));
  const open = (item: Reminder) => {
    dismiss(item.id);
    onOpen(item);
  };
  const receive = useEffectEvent((item: Reminder & { openChannel?: boolean }) => {
    if (item.openChannel) open(item);
    else setPending(items => [...items.filter(entry => entry.id !== item.id), item]);
  });
  useEffect(() => window.electron.onReminderNotification(item => receive(item)), []);
  useEffect(() => {
    if (!current) return;
    const timeout = window.setTimeout(() => dismiss(current.id), 30_000);
    return () => window.clearTimeout(timeout);
  }, [current]);

  if (!current) return null;
  return (
    <aside className="reminder-notification" aria-label={t('Reminder')}>
      <span role="status">
        <time dateTime={current.programmeStartUtc}>{formatProgrammeTime(current.programmeStartUtc, locale)}</time>
        {current.programmeTitle}
      </span>
      <button type="button" className="btn-secondary" onClick={() => open(current)}>{t('Open channel')}</button>
      <button type="button" className="btn-secondary" onClick={() => dismiss(current.id)} aria-label={t('Close')}>×</button>
    </aside>
  );
}
