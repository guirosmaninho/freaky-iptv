import { getLocale } from './i18n';

// Display formatting in the active app locale. Values are computed and stored
// independently; these helpers only change how they are shown.

const numberFormats = new Map<string, Intl.NumberFormat>();

function numberFormat(locale: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let format = numberFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, options);
    numberFormats.set(key, format);
  }
  return format;
}

const unit = (locale: string, name: string, value: number, digits = 0, unitDisplay: 'short' | 'narrow' = 'short') =>
  numberFormat(locale, { style: 'unit', unit: name, unitDisplay, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);

const KB = 1024;
const MB = KB * 1024;
const GB = MB * 1024;

/** Binary byte sizes: "0 MB", "512 kB", "12.5 MB", "1.25 GB" (en) or "12,5 MB" (pt-PT). */
export function formatBytes(bytes: number, locale: string = getLocale()): string {
  const value = Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  if (value <= 0) return unit(locale, 'megabyte', 0);
  if (value >= GB) return unit(locale, 'gigabyte', value / GB, 2);
  if (value >= MB) return unit(locale, 'megabyte', value / MB, 1);
  return unit(locale, 'kilobyte', Math.ceil(value / KB));
}

/** Bit rate from kilobits per second: "800 kb/s", "2.5 Mb/s". */
export function formatBitrate(kbps: number, locale: string = getLocale()): string {
  const value = Number.isFinite(kbps) ? Math.max(0, kbps) : 0;
  return value >= 1000
    ? unit(locale, 'megabit-per-second', value / 1000, 1)
    : unit(locale, 'kilobit-per-second', Math.round(value));
}

/** Seconds with one decimal place: "1.5 s" / "1,5 s". */
export function formatSeconds(seconds: number, locale: string = getLocale(), digits = 1): string {
  return unit(locale, 'second', Number.isFinite(seconds) ? seconds : 0, digits, 'narrow');
}

/** Elapsed time: "1h 5m", "15m", "40s" (en) or "1 h 5 min" (pt-PT). */
export function formatDuration(ms: number, locale: string = getLocale()): string {
  const totalSeconds = Math.max(0, ms) / 1000;
  const totalMinutes = totalSeconds / 60;
  if (totalMinutes >= 60) {
    return `${unit(locale, 'hour', Math.floor(totalMinutes / 60), 0, 'narrow')} ${unit(locale, 'minute', Math.floor(totalMinutes % 60), 0, 'narrow')}`;
  }
  if (totalMinutes >= 1) return unit(locale, 'minute', Math.floor(totalMinutes), 0, 'narrow');
  return unit(locale, 'second', Math.floor(totalSeconds), 0, 'narrow');
}

/** Whole numbers with locale grouping. */
export function formatCount(value: number, locale: string = getLocale()): string {
  return numberFormat(locale, {}).format(value);
}

/** Date and time, or `null` for a missing or invalid value. */
export function formatDateTime(value: string | number | Date | null | undefined, locale: string = getLocale()): string | null {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
}

const hourFormats = new Map<string, Intl.DateTimeFormat>();

/** An hour of the day: "6 PM" with a 12-hour clock, "18:00" with a 24-hour clock. */
export function formatHourOfDay(hour: number, locale: string = getLocale()): string {
  let format = hourFormats.get(locale);
  if (!format) {
    const twelveHour = new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions().hour12 === true;
    format = new Intl.DateTimeFormat(locale, twelveHour ? { hour: 'numeric' } : { hour: '2-digit', minute: '2-digit' });
    hourFormats.set(locale, format);
  }
  return format.format(new Date(2000, 0, 1, hour));
}

/** A percentage given from 0 to 100: "40%" (en) or "40 %" (pt-PT). */
export function formatPercent(percent: number, locale: string = getLocale()): string {
  return numberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format((Number.isFinite(percent) ? percent : 0) / 100);
}
