// Guide helpers the UI needs without loading the XMLTV parser (which stays in
// the worker chunk).

/**
 * Stored title for programmes without one. Kept as the stored value for
 * cache compatibility; the UI shows a translation (see displayProgrammeTitle).
 */
export const UNTITLED_PROGRAMME_TITLE = 'Untitled programme';

/** Translate the untitled fallback; provider titles are never translation keys. */
export function displayProgrammeTitle(title: string, translate: (text: string) => string): string {
  return !title || title === UNTITLED_PROGRAMME_TITLE ? translate(UNTITLED_PROGRAMME_TITLE) : title;
}

export interface EpgParseOptions {
  /** Reference time for the retention window; defaults to Date.now(). */
  nowMs?: number;
  /** Drop programmes that ended more than this long before nowMs. */
  keepPastMs?: number;
  /** Drop programmes that start more than this long after nowMs. */
  keepFutureMs?: number;
}

const DAY_MS = 86_400_000;

/**
 * Guide retention for a lineup: the longest catch-up window offered by any
 * channel (at least one day, so earlier programmes today stay visible) and a
 * bounded look-ahead.
 */
export function guideRetentionWindow(
  channels: ReadonlyArray<{ tvArchive?: 0 | 1; tvArchiveDuration?: number }>, nowMs = Date.now(), futureDays = 16
): Required<EpgParseOptions> {
  let archiveDays = 1;
  for (const channel of channels) {
    const days = channel.tvArchive === 1 ? Number(channel.tvArchiveDuration) : 0;
    if (Number.isFinite(days) && days > archiveDays) archiveDays = days;
  }
  return { nowMs, keepPastMs: Math.ceil(archiveDays) * DAY_MS, keepFutureMs: futureDays * DAY_MS };
}
