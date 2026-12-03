const formatters = new Map<string, Intl.DateTimeFormat>();

export function formatProgrammeTime(isoString: string, locale: string): string {
  const date = new Date(isoString);
  if (!Number.isFinite(date.getTime())) return '';
  let formatter = formatters.get(locale);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' });
    formatters.set(locale, formatter);
  }
  return formatter.format(date);
}

export function parseXmlTvDate(value: string): string | null {
  if (!value) return null;

  // XMLTV listings may omit seconds and default to UTC without an offset.
  const match = value.trim().match(/^(\d{12}(?:\d{2})?)(?:\s*(Z|[+-]\d{2}:?\d{2}))?$/i);
  if (!match) return null;

  const dateStr = match[1].padEnd(14, '0');
  const year = parseInt(dateStr.slice(0, 4));
  const month = parseInt(dateStr.slice(4, 6)) - 1; // 0-based month in JS
  const day = parseInt(dateStr.slice(6, 8));
  const hour = parseInt(dateStr.slice(8, 10));
  const min = parseInt(dateStr.slice(10, 12));
  const sec = parseInt(dateStr.slice(12, 14));

  const offsetStr = match[2];

  if (month < 0 || month > 11 || day < 1 || day > 31 || hour > 23 || min > 59 || sec > 59) {
    return null;
  }

  const hasValidCalendarDate = (utcMs: number) => {
    const date = new Date(utcMs);
    return date.getUTCFullYear() === year && date.getUTCMonth() === month && date.getUTCDate() === day &&
      date.getUTCHours() === hour && date.getUTCMinutes() === min && date.getUTCSeconds() === sec;
  };

  const utcTime = Date.UTC(year, month, day, hour, min, sec);
  if (!hasValidCalendarDate(utcTime)) return null;
  if (!offsetStr || offsetStr.toUpperCase() === 'Z') return new Date(utcTime).toISOString();

  // Parse offset: +0100, -0500, +01:00
  const cleanOffset = offsetStr.replace(':', '');
  const sign = cleanOffset[0] === '-' ? -1 : 1;
  const offsetHours = parseInt(cleanOffset.slice(1, 3));
  const offsetMins = parseInt(cleanOffset.slice(3, 5)) || 0;
  if (offsetHours > 14 || offsetMins > 59 || (offsetHours === 14 && offsetMins !== 0)) return null;

  const offsetMs = sign * (offsetHours * 60 + offsetMins) * 60 * 1000;
  const adjustedTime = utcTime - offsetMs;

  return new Date(adjustedTime).toISOString();
}
