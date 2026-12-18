import { useEffect, useRef } from 'react';
import { useI18n } from '../hooks/useI18n';
import { formatPercent } from '../services/localeFormat';
import './startup.css';

function CatTV() {
  return (
    <svg className="startup-tv" viewBox="0 0 340 226" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="tv-case" x2="0" y2="1">
          <stop stopColor="#b5baff" />
          <stop offset="1" stopColor="#727afa" />
        </linearGradient>
        <linearGradient id="tv-glass" x2="0.4" y2="1">
          <stop stopColor="#40cde9" />
          <stop offset="1" stopColor="#a5ffe0" />
        </linearGradient>
        <pattern id="tv-lines" width="4" height="4" patternUnits="userSpaceOnUse">
          <path stroke="#16204e" strokeOpacity=".3" d="M0 1h4" />
        </pattern>
        <clipPath id="tv-screen">
          <path d="M98 79Q153 73 207 79Q219 80 220 92Q225 128 220 162Q219 174 207 175Q153 181 98 175Q86 174 85 162Q80 127 85 92Q86 80 98 79Z" />
        </clipPath>
        <path id="tv-star" d="M0-15Q2-2 13 0Q2 2 0 15Q-2 2-13 0Q-2-2 0-15" />
      </defs>
      <ellipse cx="170" cy="212" rx="88" ry="6" fill="currentColor" opacity=".1" />
      <g className="startup-float">
        <g transform="rotate(-5 170 130)" stroke="#111639" strokeWidth="4" strokeLinejoin="round" strokeLinecap="round">
          <path d="M92 186v13h19l6-13m111 0 6 13h19v-13" fill="#525998" />
          <g className="startup-aerial">
            <path d="M128 19l43 42 46-33" stroke="#727bb7" strokeWidth="5" fill="none" />
            <circle cx="128" cy="19" r="7" fill="#ff956a" />
            <circle cx="217" cy="28" r="7" fill="#71ffdb" />
          </g>
          <path d="M146 61a25 15 0 0 1 50 0" fill="#555dc4" />
          <rect x="76" y="60" width="200" height="132" rx="22" fill="#414aab" />
          <rect x="65" y="58" width="201" height="132" rx="22" fill="url(#tv-case)" />
          <path d="M71 100V80q0-16 17-16h151" stroke="#e3e7ff" strokeWidth="3" fill="none" />
          <rect x="77" y="70" width="151" height="114" rx="23" fill="#262c5b" strokeWidth="3" />
          <g clipPath="url(#tv-screen)" stroke="none">
            <rect x="80" y="74" width="144" height="108" fill="url(#tv-glass)" />
            <image href={`${import.meta.env.BASE_URL}cat_icon.png`} x="82" y="76" width="130" height="130" />
            <g className="startup-shades">
              <path fill="#08091b" d="M93 116h100v5h-5v10h-5v5h-18v-5h-5v-10h-4v10h-5v5h-20v-5h-5v-10H93z" />
              <path fill="#fff" d="M131 120h5v5h-5zm5 5h5v5h-5zm5-5h4v4h-4zm24 0h5v5h-5zm5 5h5v5h-5z" />
            </g>
            <path className="startup-scan" d="M80 79h144v10H80z" fill="white" opacity=".18" />
            <rect x="80" y="74" width="144" height="108" fill="url(#tv-lines)" />
          </g>
          <circle cx="246" cy="93" r="12" fill="#ff996f" strokeWidth="3" />
          <path d="M241 98l10-10" strokeWidth="3" />
          <circle cx="246" cy="125" r="10" fill="#dddfff" strokeWidth="3" />
          <path d="M242 122l8 6m-11 20h14m-14 7h14m-14 7h14" strokeWidth="3" />
          <circle cx="246" cy="175" r="3" fill="#73ffdb" stroke="none" />
        </g>
      </g>
      <g className="startup-spark">
        <use href="#tv-star" x="43" y="89" fill="#ff996f" />
        <use href="#tv-star" x="302" y="145" fill="#79e8dc" />
      </g>
      <path className="startup-rays" d="M278 40l8-14m2 23 19-9m-15 20 12 1" stroke="#ffb967" strokeWidth="5" strokeLinecap="round" />
    </svg>
  );
}

type Props = { progress: number; onDone: () => void };

const EXIT_DELAY_MS = 120;
const EXIT_DURATION_MS = 160;
// Dismiss even if the exit animation never finishes (hidden window, paused
// animations) or a startup read never settles; App shows its own loading state.
const EXIT_FALLBACK_MS = EXIT_DELAY_MS + EXIT_DURATION_MS + 400;
const STALLED_STARTUP_MS = 15000;

export function StartupScreen({ progress, onDone }: Props) {
  const { t, locale } = useI18n();
  const screen = useRef<HTMLDivElement>(null);
  const done = useRef(false);
  const label = progress === 100 ? t('Ready') : t('Tuning in…');

  useEffect(() => {
    const finish = () => {
      if (done.current) return;
      done.current = true;
      onDone();
    };
    if (progress !== 100) {
      const stalled = window.setTimeout(finish, STALLED_STARTUP_MS);
      return () => window.clearTimeout(stalled);
    }
    if (!screen.current || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      finish();
      return;
    }
    const exit = screen.current.animate([{ opacity: 1 }, { opacity: 0 }], {
      delay: EXIT_DELAY_MS, duration: EXIT_DURATION_MS, easing: 'ease-out', fill: 'forwards'
    });
    exit.onfinish = finish;
    const fallback = window.setTimeout(finish, EXIT_FALLBACK_MS);
    return () => {
      window.clearTimeout(fallback);
      exit.cancel();
    };
  }, [progress, onDone]);

  return (
    <div className="startup-screen" ref={screen}>
      <div className="startup-content">
        <CatTV />
        <div className="startup-brand">Freaky <span>IPTV</span></div>
        <div className="startup-track" role="progressbar" aria-label={label} aria-valuenow={progress}>
          <div style={{ transform: `scaleX(${progress / 100})` }} />
        </div>
        <div className="startup-caption" aria-hidden="true">
          {label}<span>{formatPercent(progress, locale)}</span>
        </div>
      </div>
    </div>
  );
}
