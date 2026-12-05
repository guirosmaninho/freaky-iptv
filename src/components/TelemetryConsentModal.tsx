import React, { useEffect, useRef } from 'react';
import { useI18n } from '../hooks/useI18n';

const PRIVACY_POLICY_URL = 'https://freakyiptv.guirosmaninho.com/privacy';

interface TelemetryConsentModalProps {
  onAccept: () => void;
  onDecline: () => void;
  isSaving?: boolean;
}

export const TelemetryConsentModal: React.FC<TelemetryConsentModalProps> = ({
  onAccept,
  onDecline,
  isSaving = false
}) => {
  const { t } = useI18n();
  const declineButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    declineButtonRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isSaving) {
        event.preventDefault();
        onDecline();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isSaving, onDecline]);

  const openPrivacyPolicy = () => {
    void window.electron.openExternalUrl(PRIVACY_POLICY_URL);
  };

  return (
    <div className="telemetry-modal-backdrop" role="presentation">
      <div
        className="telemetry-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="telemetry-consent-title"
        aria-describedby="telemetry-consent-summary"
      >
        <div className="telemetry-modal-header">
          <span className="telemetry-modal-brand" aria-hidden="true">
            <img src={`${import.meta.env.BASE_URL}cat_icon.png`} alt="" decoding="async" />
          </span>
          <div className="telemetry-modal-heading">
            <span className="telemetry-modal-badge">{t('100% anonymous · Opt-in')}</span>
            <h2 id="telemetry-consent-title">{t('Anonymous usage statistics')}</h2>
            <p id="telemetry-consent-summary">
              {t('Share anonymous usage metrics and crash reports to help improve Freaky IPTV. Off by default.')}
            </p>
          </div>
        </div>

        <div className="telemetry-modal-grid">
          <section className="telemetry-modal-column" aria-labelledby="telemetry-shared-heading">
            <h3 id="telemetry-shared-heading">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="20 6 9 17 4 12" />
              </svg>
              <span>{t('Shared anonymously')}</span>
            </h3>
            <ul>
              <li>{t('Watch time, session counts and data volume')}</li>
              <li>{t('Active usage and peak local hours')}</li>
              <li>{t('Player engine, startup latency and failure codes')}</li>
              <li>{t('Sanitized crash reports, app version and OS')}</li>
            </ul>
          </section>

          <section className="telemetry-modal-column telemetry-modal-column--blocked" aria-labelledby="telemetry-never-heading">
            <h3 id="telemetry-never-heading">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                <line x1="9" y1="9" x2="15" y2="15" />
                <line x1="15" y1="9" x2="9" y2="15" />
              </svg>
              <span>{t('Never collected')}</span>
            </h3>
            <ul>
              <li>{t('Playlist or TV guide URLs and credentials')}</li>
              <li>{t('Channel names, categories or programme titles')}</li>
              <li>{t('Viewing history, favourites or recordings')}</li>
              <li>{t('IP addresses, user paths or persistent device IDs')}</li>
            </ul>
          </section>
        </div>

        <p className="telemetry-modal-note">
          {t('Change or inspect the exact payload anytime in Settings → Privacy.')}
        </p>

        <div className="telemetry-modal-footer">
          <button
            type="button"
            className="telemetry-modal-link"
            onClick={openPrivacyPolicy}
            disabled={isSaving}
          >
            {t('Privacy policy')} ↗
          </button>
          <div className="telemetry-modal-actions">
            <button
              ref={declineButtonRef}
              type="button"
              className="btn-secondary"
              onClick={onDecline}
              disabled={isSaving}
            >
              {t("Don't share")}
            </button>
            <button
              type="button"
              className="btn-primary"
              onClick={onAccept}
              disabled={isSaving}
            >
              {t('Share anonymous statistics')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
