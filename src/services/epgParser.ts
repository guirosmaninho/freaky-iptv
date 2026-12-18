import { SaxesParser } from 'saxes';
import type { EpgGuide, EPGProgram } from '../types';
import { createIssueCollector } from './parserIssues';
import { parseXmlTvDate } from './programmeTime';
import { normalizeKey } from './utils';
import { UNTITLED_PROGRAMME_TITLE, type EpgParseOptions } from './epgShared';

export { parseXmlTvDate };

export { UNTITLED_PROGRAMME_TITLE, displayProgrammeTitle, guideRetentionWindow } from './epgShared';
export type { EpgParseOptions } from './epgShared';

// Only http(s) icon URLs are kept: an untrusted XMLTV document must not be
// able to smuggle javascript:/data: URLs into the renderer.
function sanitizeIconUrl(url: string): string {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : '';
  } catch {
    return '';
  }
}

export { downloadAndParseEPG } from './epgDownload';

/** Parse XMLTV once, without constructing a second in-memory XML document. */
export function parseEPG(xmlText: string, options: EpgParseOptions = {}): EpgGuide {
  const collector = createIssueCollector('XMLTV');
  const issues = collector.sink;
  // Source identifiers are untrusted, including names such as __proto__.
  const displayNames: Record<string, string> = Object.create(null);
  const normalizedNames: Record<string, string> = Object.create(null);
  const programsByChannel: Record<string, EPGProgram[]> = Object.create(null);
  type Entry = {
    kind: 'channel' | 'programme';
    depth: number;
    index: number;
    attributes: Record<string, string>;
    fields: Record<string, string>;
  };
  let entry: Entry | null = null;
  let field: { name: string; depth: number; text: string } | null = null;
  let depth = 0;
  let channelIndex = 0;
  let programmeIndex = 0;
  const missingStops = new Map<EPGProgram, number>();
  const channelsWithMissingStops = new Set<string>();
  const textFields = new Set(['display-name', 'title', 'sub-title', 'desc', 'category']);
  const parser = new SaxesParser({ xmlns: false });

  const finishEntry = (value: Entry) => {
    const { attributes, fields, index } = value;
    const issue = (message: string) => issues.push({ sourceType: 'XMLTV', lineNumber: index + 1, message });
    if (value.kind === 'channel') {
      const id = attributes.id?.trim();
      if (!id) { issue(`Channel node at index ${index} has no id.`); return; }
      if (Object.hasOwn(displayNames, id)) {
        issue(`Duplicate XMLTV channel id '${id}' encountered; first display name is kept.`);
        return;
      }
      const name = fields['display-name']?.trim() || id;
      displayNames[id] = name;
      const normalized = normalizeKey(name);
      if (normalized && !Object.hasOwn(normalizedNames, normalized)) normalizedNames[normalized] = id;
      return;
    }
    const channelId = attributes.channel?.trim() || '';
    if (!channelId) { issue(`Programme at index ${index} has no channel id.`); return; }
    const rawStart = attributes.start?.trim() || '';
    const rawStop = attributes.stop?.trim() || '';
    const start = parseXmlTvDate(rawStart);
    const stop = parseXmlTvDate(rawStop);
    if (!start || (rawStop && (!stop || stop <= start))) {
      issue(`Programme at index ${index} has invalid start/stop timestamps.`);
      return;
    }
    const programme: EPGProgram = {
      channelId,
      title: fields.title?.trim() || UNTITLED_PROGRAMME_TITLE,
      subTitle: fields['sub-title']?.trim() || '',
      description: fields.desc?.trim() || '',
      category: fields.category?.trim() || '',
      iconUrl: sanitizeIconUrl(fields.icon?.trim() || ''),
      // Raw XMLTV timestamps are not kept: only pre-v2 caches needed them.
      startUtc: start, stopUtc: stop || ''
    } as EPGProgram;
    (programsByChannel[channelId] ||= []).push(programme);
    if (!stop) {
      channelsWithMissingStops.add(channelId);
      missingStops.set(programme, index);
    }
  };

  parser.on('opentag', tag => {
    if (depth === 0 && tag.name !== 'tv') throw new Error('Expected an XMLTV tv root element.');
    depth++;
    if (!entry && (tag.name === 'channel' || tag.name === 'programme')) {
      entry = {
        kind: tag.name, depth, attributes: tag.attributes, fields: Object.create(null),
        index: tag.name === 'channel' ? channelIndex++ : programmeIndex++
      };
    } else if (entry && !field && !Object.hasOwn(entry.fields, tag.name)) {
      if (textFields.has(tag.name)) field = { name: tag.name, depth, text: '' };
      else if (tag.name === 'icon') entry.fields.icon = tag.attributes.src || '';
    }
  });
  const appendText = (text: string) => { if (field) field.text += text; };
  parser.on('text', appendText);
  parser.on('cdata', appendText);
  parser.on('closetag', () => {
    if (field?.depth === depth && entry) {
      entry.fields[field.name] = field.text;
      field = null;
    }
    if (entry?.depth === depth) { finishEntry(entry); entry = null; }
    depth--;
  });
  // Saxes rejects malformed entities, invalid characters and trailing content.
  // It does not fetch DTDs or resolve external entities.
  try { parser.write(xmlText).close(); }
  catch (error) { throw new Error(`XML parsing error: ${error instanceof Error ? error.message : 'invalid XMLTV document'}`, { cause: error }); }

  const hasWindow = options.keepPastMs !== undefined || options.keepFutureMs !== undefined;
  const nowMs = options.nowMs ?? Date.now();
  // ISO strings from parseXmlTvDate sort chronologically, so compare strings.
  const pastCutoff = options.keepPastMs !== undefined ? new Date(nowMs - Math.max(0, options.keepPastMs)).toISOString() : '';
  const futureCutoff = options.keepFutureMs !== undefined ? new Date(nowMs + Math.max(0, options.keepFutureMs)).toISOString() : '';
  for (const [id, programs] of Object.entries(programsByChannel)) {
    programs.sort((a, b) => a.startUtc < b.startUtc ? -1 : a.startUtc > b.startUtc ? 1 : 0);
    if (channelsWithMissingStops.has(id)) {
      // Infer only from a strictly later start on this channel, including unsorted feeds and simultaneous entries.
      let nextStart = '';
      for (let i = programs.length - 1; i >= 0; i--) {
        const current = programs[i];
        if (i + 1 < programs.length && programs[i + 1].startUtc > current.startUtc) nextStart = programs[i + 1].startUtc;
        if (current.stopUtc) continue;
        current.stopUtc = nextStart;
        if (!nextStart) {
          issues.push({ sourceType: 'XMLTV', lineNumber: missingStops.get(current)! + 1, message: 'Programme has no stop or later start on this channel.' });
        }
      }
    }
    // Trim after stop inference so a dropped programme still bounds its predecessor.
    if (!channelsWithMissingStops.has(id) && !hasWindow) continue;
    const kept = programs.filter(programme => programme.stopUtc &&
      (!pastCutoff || programme.stopUtc > pastCutoff) && (!futureCutoff || programme.startUtc <= futureCutoff));
    if (kept.length || !hasWindow) programsByChannel[id] = kept;
    else delete programsByChannel[id];
  }
  return { programsByChannel, displayNames, normalizedNames, issues: collector.finish() };
}
