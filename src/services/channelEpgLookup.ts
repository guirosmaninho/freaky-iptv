import type { Channel, EPGProgram, EpgGuide } from '../types';
import { getChannelBaseName, normalizeKey } from './utils';

const EMPTY_PROGRAMS: EPGProgram[] = [];
const IDENTITY_MEMO_LIMIT = 250_000;
const defaultIdentities = new Map<string, string>();
const identitiesByMappings = new WeakMap<Record<string, string>, Map<string, string>>();

// A plus sign can be part of a channel's identity (e.g. Canal vs Canal+).
// Normalize quality markers on each side separately so it is not discarded.
const channelIdentity = (name: string, qualityMappings?: Record<string, string>) => {
  let memo = qualityMappings ? identitiesByMappings.get(qualityMappings) : defaultIdentities;
  if (!memo) {
    memo = new Map();
    identitiesByMappings.set(qualityMappings!, memo);
  }
  const cached = memo.get(name);
  if (cached !== undefined) return cached;
  const identity = name
    .split('+')
    .map(part => normalizeKey(getChannelBaseName(part, qualityMappings)))
    .join('+');
  if (memo.size >= IDENTITY_MEMO_LIMIT) memo.clear();
  memo.set(name, identity);
  return identity;
};

/** The channel followed by its other quality variants, each id once. */
function channelAndVariants(channel: Channel): Channel[] {
  const variants = channel.variants;
  if (!variants?.length) return [channel];
  // Grouped primaries are variants[0]; avoid processing them twice.
  if (variants[0] === channel) return variants;
  const result = [channel];
  for (const variant of variants) if (variant.id !== channel.id) result.push(variant);
  return result;
}

// A descriptive ID such as sporttv1.pt can corroborate the XMLTV display
// name when the playlist also gives that ID to an unrelated entry.
function matchesConflictingGuideId(name: string, id: string, displayName: string | undefined, qualityMappings?: Record<string, string>) {
  const scopedId = /^([\w+-]+)\.([a-z]{2})$/i.exec(id);
  if (!scopedId || !displayName) return false;

  const [, idName, country] = scopedId;
  const expectedIdentity = channelIdentity(idName, qualityMappings);
  if (!expectedIdentity) return false;

  return [name, displayName].every(label => {
    const labelCountry = /^([a-z]{2})\s*[:|-]/i.exec(label)?.[1];
    if (labelCountry && labelCountry.toLowerCase() !== country.toLowerCase()) return false;
    return channelIdentity(label.replace(/\s+(?:hq|\(hq\))\s*$/i, ''), qualityMappings) === expectedIdentity;
  });
}

export type ChannelProgramLookup = { programs: Map<string, EPGProgram[]>; ambiguousIds: Set<string> };

let lastLookup: {
  channels: Channel[]; guide: EpgGuide; qualityMappings?: Record<string, string>; result: ChannelProgramLookup;
} | null = null;

/**
 * Index programmes for channels and their playable quality variants.
 * Channel collections and guides are immutable (AGENTS.md), so the latest
 * result is reused for identical argument identities: startup and the App
 * memo ask for the same lookup. Callers must not mutate the returned maps.
 */
export function buildChannelProgramLookup(
  channels: Channel[], guide: EpgGuide, qualityMappings?: Record<string, string>
): ChannelProgramLookup {
  if (lastLookup && lastLookup.channels === channels && lastLookup.guide === guide &&
      lastLookup.qualityMappings === qualityMappings) return lastLookup.result;
  const result = computeChannelProgramLookup(channels, guide, qualityMappings);
  lastLookup = { channels, guide, qualityMappings, result };
  return result;
}

/** Uncached variant for one-off lookups that should not evict the shared memo. */
export function computeChannelProgramLookup(
  channels: Channel[], guide: EpgGuide, qualityMappings?: Record<string, string>
): ChannelProgramLookup {
  const programs = new Map<string, EPGProgram[]>();
  const ambiguousIds = new Set<string>();
  const namesByGuideId = new Map<string, Set<string>>();

  for (const channel of channels) {
    for (const variant of channelAndVariants(channel)) {
      if (!variant.tvgId) continue;
      const name = channelIdentity(variant.name, qualityMappings);
      if (!name) continue;
      const names = namesByGuideId.get(variant.tvgId) || new Set<string>();
      names.add(name);
      namesByGuideId.set(variant.tvgId, names);
    }
  }

  const conflictingGuideIds = new Set(
    [...namesByGuideId].filter(([, names]) => names.size > 1).map(([id]) => id)
  );

  for (const channel of channels) {
    const variants = channelAndVariants(channel);
    let result: EPGProgram[] | undefined;
    let foundConflict = false;
    for (const variant of variants) {
      if (variant.tvgId && Object.hasOwn(guide.programsByChannel, variant.tvgId) && guide.programsByChannel[variant.tvgId].length) {
        if (conflictingGuideIds.has(variant.tvgId) && !matchesConflictingGuideId(
          variant.name, variant.tvgId, guide.displayNames[variant.tvgId], qualityMappings
        )) {
          foundConflict = true;
          continue;
        }
        result = guide.programsByChannel[variant.tvgId];
        break;
      }
    }
    if (!result) {
      for (const variant of variants) {
        for (const label of [variant.attributes?.['tvg-name'], variant.name]) {
          if (!label) continue;
          const key = normalizeKey(label);
          if (!Object.hasOwn(guide.normalizedNames, key)) continue;
          const id = guide.normalizedNames[key];
          if (!Object.hasOwn(guide.programsByChannel, id) || !guide.programsByChannel[id].length) continue;
          if (conflictingGuideIds.has(id)) {
            foundConflict = true;
            continue;
          }
          result = guide.programsByChannel[id];
          break;
        }
        if (result) break;
      }
    }
    for (const variant of variants) {
      programs.set(variant.id, result || EMPTY_PROGRAMS);
      if (!result && foundConflict) ambiguousIds.add(variant.id);
    }
  }
  return { programs, ambiguousIds };
}
