import type { EpgGuide, M3UPlaylist } from '../types';
import { parseGuideText } from './epgDownload';
import type { EpgParseOptions } from './epgShared';
import { parseM3U } from './m3uParser';
import { parseUsingWorker } from './parserWorkerClient';
import { sha256Short } from './utils';

/** HTTP cache validators remembered per downloaded source (contract 3). */
export interface SourceValidators {
  etag?: string;
  lastModified?: string;
}

export type SourceDownloadFailureCode =
  'too-large' | 'timeout' | 'unauthorized' | 'forbidden' | 'not-found' | 'http' | 'network' | 'invalid';

/** Mirrors the bridge result of `window.electron.downloadSourceText`. */
export type SourceDownloadOutcome =
  | { ok: true; notModified: false; text: string; etag?: string; lastModified?: string }
  | { ok: true; notModified: true }
  | { ok: false; code: SourceDownloadFailureCode };

type SourceDownloadBridge = {
  downloadSourceText?: (url: string, validators?: SourceValidators) => Promise<SourceDownloadOutcome>;
  downloadText?: (url: string) => Promise<string>;
};

const FAILURE_CODES = new Set<SourceDownloadFailureCode>(
  ['too-large', 'timeout', 'unauthorized', 'forbidden', 'not-found', 'http', 'network', 'invalid']
);
const MAX_ETAG_LENGTH = 1024;
const MAX_LAST_MODIFIED_LENGTH = 128;

/** Keep only well-formed validators; anything else is dropped, never sent. */
export function normalizeSourceValidators(value: unknown): SourceValidators | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { etag, lastModified } = value as Record<string, unknown>;
  const result: SourceValidators = {};
  if (typeof etag === 'string' && etag && etag.length <= MAX_ETAG_LENGTH && !/[\r\n]/.test(etag)) result.etag = etag;
  if (typeof lastModified === 'string' && lastModified && lastModified.length <= MAX_LAST_MODIFIED_LENGTH &&
      !/[\r\n]/.test(lastModified)) result.lastModified = lastModified;
  return result.etag || result.lastModified ? result : undefined;
}

const statusFailure = (status: number): SourceDownloadFailureCode =>
  status === 401 ? 'unauthorized' : status === 403 ? 'forbidden' : status === 404 || status === 410 ? 'not-found' : 'http';

/** Classify an error thrown by the legacy text download without echoing it. */
export function classifySourceError(error: unknown): SourceDownloadFailureCode {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && FAILURE_CODES.has(code as SourceDownloadFailureCode)) return code as SourceDownloadFailureCode;
  const message = error instanceof Error ? error.message : String(error ?? '');
  if (/too large|ERR_FILE_TOO_LARGE|maxOutputLength/i.test(message)) return 'too-large';
  if (/ETIMEDOUT|timed? ?out/i.test(message)) return 'timeout';
  if (/\b401\b/.test(message)) return 'unauthorized';
  if (/\b403\b/.test(message)) return 'forbidden';
  if (/\b(404|410)\b/.test(message)) return 'not-found';
  if (/XML parsing error|invalid XMLTV|Invalid URL|Unsupported URL/i.test(message)) return 'invalid';
  if (/HTTP status/i.test(message)) return 'http';
  return 'network';
}

function bridge(): SourceDownloadBridge | undefined {
  return typeof window !== 'undefined' ? (window as unknown as { electron?: SourceDownloadBridge }).electron : undefined;
}

/**
 * Download playlist or guide text with conditional validators. Uses the
 * host's `downloadSourceText` when present, then the legacy `downloadText`
 * bridge, then `fetch` (tests and browser previews). Never throws.
 */
export async function downloadSourceText(url: string, validators?: SourceValidators): Promise<SourceDownloadOutcome> {
  const api = bridge();
  const sent = normalizeSourceValidators(validators);
  try {
    if (api?.downloadSourceText) {
      const result = await api.downloadSourceText(url, sent);
      if (result && typeof result === 'object' && result.ok === true) {
        if (result.notModified === true) return sent ? { ok: true, notModified: true } : { ok: false, code: 'http' };
        if (typeof result.text === 'string') {
          return { ok: true, notModified: false, text: result.text, ...normalizeSourceValidators(result) };
        }
      } else if (result && typeof result === 'object' && result.ok === false && FAILURE_CODES.has(result.code)) {
        return { ok: false, code: result.code };
      }
      return { ok: false, code: 'invalid' };
    }
    if (api?.downloadText) return { ok: true, notModified: false, text: await api.downloadText(url) };

    const headers: Record<string, string> = {};
    if (sent?.etag) headers['If-None-Match'] = sent.etag;
    if (sent?.lastModified) headers['If-Modified-Since'] = sent.lastModified;
    const response = await fetch(url, { headers });
    if (response.status === 304 && sent) return { ok: true, notModified: true };
    if (!response.ok) return { ok: false, code: statusFailure(response.status) };
    const text = await response.text();
    return {
      ok: true, notModified: false, text,
      ...normalizeSourceValidators({ etag: response.headers.get('etag') || '', lastModified: response.headers.get('last-modified') || '' })
    };
  } catch (error) {
    return { ok: false, code: classifySourceError(error) };
  }
}

export type SourceFetchResult<T> =
  | { status: 'updated'; value: T; validators?: SourceValidators }
  | { status: 'not-modified' }
  | { status: 'failed'; code: SourceDownloadFailureCode };

export interface SourceFetchOptions {
  validators?: SourceValidators;
  onProgress?: (status: string) => void;
}

/** Download and parse an M3U playlist; a 304 skips parsing entirely. */
export async function fetchPlaylistSource(url: string, options: SourceFetchOptions = {}): Promise<SourceFetchResult<M3UPlaylist>> {
  options.onProgress?.('Downloading playlist…');
  const download = await downloadSourceText(url, options.validators);
  if (!download.ok) return { status: 'failed', code: download.code };
  if (download.notModified) return { status: 'not-modified' };
  options.onProgress?.('Parsing playlist…');
  try {
    const sourceHash = sha256Short(url);
    const value = await (parseUsingWorker<M3UPlaylist>({ kind: 'm3u', text: download.text, sourceHash }) ?? parseM3U(download.text, sourceHash));
    return { status: 'updated', value, validators: normalizeSourceValidators(download) };
  } catch {
    return { status: 'failed', code: 'invalid' };
  }
}

/** Download and parse XMLTV, trimming programmes outside `parse` (see guideRetentionWindow). */
export async function fetchGuideSource(
  url: string, options: SourceFetchOptions & { parse?: EpgParseOptions } = {}
): Promise<SourceFetchResult<EpgGuide>> {
  options.onProgress?.('Downloading TV guide…');
  const download = await downloadSourceText(url, options.validators);
  if (!download.ok) return { status: 'failed', code: download.code };
  if (download.notModified) return { status: 'not-modified' };
  options.onProgress?.('Parsing TV guide…');
  try {
    const value = await parseGuideText(download.text, options.parse);
    return { status: 'updated', value, validators: normalizeSourceValidators(download) };
  } catch {
    return { status: 'failed', code: 'invalid' };
  }
}

/** English copy (translated by the UI via t()) for a failed source refresh. */
export function sourceFailureMessage(kind: 'playlist' | 'guide', code: SourceDownloadFailureCode): string {
  const guide = kind === 'guide';
  switch (code) {
    case 'too-large': return guide
      ? 'The guide source is too large. Automatic refresh is paused until the source changes.'
      : 'The playlist is too large. Automatic refresh is paused until the source changes.';
    case 'timeout': return guide ? 'The guide source timed out.' : 'The playlist source timed out.';
    case 'unauthorized':
    case 'forbidden': return guide ? 'The guide source denied access.' : 'The playlist source denied access.';
    case 'not-found': return guide ? 'The guide source was not found.' : 'The playlist source was not found.';
    case 'network': return guide ? 'The guide source could not be reached.' : 'The playlist source could not be reached.';
    case 'invalid': return guide ? 'The TV guide source returned invalid XMLTV.' : 'The playlist source returned invalid data.';
    default: return guide ? 'Guide refresh failed.' : 'Playlist refresh failed.';
  }
}
