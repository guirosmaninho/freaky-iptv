import type { SourceDownloadFailureCode } from './sourceDownload';
import { sourceFailureMessage } from './sourceDownload';

export type NoticeTone = 'info' | 'success' | 'warning' | 'error';
export type NoticeParams = Record<string, string | number>;

/**
 * A status message. `key` is the English catalogue text (with `{name}`
 * placeholders); it is translated with `params` when rendered, so a notice
 * never needs to be parsed back into a template.
 */
export interface Notice {
  key: string;
  params?: NoticeParams;
  tone: NoticeTone;
}

type Translate = (text: string, params?: NoticeParams) => string;

const make = (tone: NoticeTone) => (key: string, params?: NoticeParams): Notice =>
  params ? { key, params, tone } : { key, tone };

export const infoNotice = make('info');
export const successNotice = make('success');
export const warningNotice = make('warning');
export const errorNotice = make('error');

/** Render a notice in the current language. */
export const renderNotice = (notice: Notice, t: Translate): string => t(notice.key, notice.params);

/** Errors are announced as alerts; other tones are status text. */
export const isAlertNotice = (notice: Notice) => notice.tone === 'error';

export const sameNotice = (left: Notice, right: Notice) => left.key === right.key && left.tone === right.tone &&
  JSON.stringify(left.params ?? {}) === JSON.stringify(right.params ?? {});

/** Explicit, translated copy for a failed playlist or guide download. */
export const sourceFailureNotice = (kind: 'playlist' | 'guide', code: SourceDownloadFailureCode, tone: NoticeTone = 'error'): Notice =>
  ({ key: sourceFailureMessage(kind, code), tone });

/**
 * Wrap an error message that the app created itself (English catalogue text).
 * Messages from elsewhere are kept as-is; translation leaves unknown text unchanged.
 */
export const errorNoticeFrom = (error: unknown, fallback: string): Notice =>
  errorNotice(error instanceof Error && error.message ? error.message : fallback);
