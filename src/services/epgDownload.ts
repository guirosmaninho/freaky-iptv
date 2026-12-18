import type { EpgGuide } from '../types';
import { downloadText } from './downloadText';
import type { EpgParseOptions } from './epgShared';
import { parseUsingWorker } from './parserWorkerClient';

export async function downloadAndParseEPG(
  epgUrl: string, progressCallback?: (status: string) => void, options?: EpgParseOptions
): Promise<EpgGuide> {
  progressCallback?.('Downloading TV guide…');
  const text = await downloadText(epgUrl, 'Failed to download EPG');
  progressCallback?.('Parsing TV guide…');
  return parseGuideText(text, options);
}

/** Parse XMLTV off the renderer thread when a worker is configured. */
export async function parseGuideText(text: string, options?: EpgParseOptions): Promise<EpgGuide> {
  const pending = parseUsingWorker<EpgGuide>({ kind: 'epg', text, options });
  if (pending) return pending;
  const { parseEPG } = await import('./epgParser');
  return parseEPG(text, options);
}
