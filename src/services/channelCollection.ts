import type { Channel } from '../types';
import { collapseExactUrlDuplicates } from './duplicateDetection';
import { createContentHasher, getChannelBaseName, getChannelQualityLabel, getQualityScore } from './utils';

export const buildCategoryList = (channelList: Channel[]) => {
  const seen = new Set<string>();
  for (const ch of channelList) {
    if (ch.groupTitle) seen.add(ch.groupTitle);
  }

  const sorted = Array.from(seen).sort((a, b) => a.localeCompare(b));
  return ['All channels', ...sorted];
};

export const getChannelVariantIds = (channel: Channel) => {
  const ids = new Set<string>();
  ids.add(channel.id);
  for (const variant of channel.variants || []) {
    ids.add(variant.id);
  }
  return Array.from(ids);
};

export const isChannelFavorite = (channel: Channel, favoriteIds: Set<string>) => {
  return getChannelVariantIds(channel).some(id => favoriteIds.has(id));
};

export const buildPlayableChannelIndex = (channelList: Channel[]) => {
  const channelById = new Map<string, Channel>();
  const indexById = new Map<string, number>();

  channelList.forEach((channel, index) => {
    channelById.set(channel.id, channel);
    indexById.set(channel.id, index);

    for (const variant of channel.variants || []) {
      channelById.set(variant.id, channel);
      indexById.set(variant.id, index);
    }
  });

  return { channelById, indexById };
};

export const attachPlaybackVariants = (channel: Channel, groupedChannels: Channel[]): Channel => {
  if (channel.variants && channel.variants.length > 1) {
    return channel;
  }

  const group = groupedChannels.find(grouped =>
    grouped.id === channel.id || grouped.variants?.some(variant => variant.id === channel.id)
  );

  if (!group?.variants || group.variants.length <= 1) {
    return channel;
  }

  const selectedVariant = group.variants.find(variant => variant.id === channel.id) || group;
  return {
    ...selectedVariant,
    variants: group.variants
  };
};

export const groupChannelsByQuality = (rawChannels: Channel[], mappings?: Record<string, string>): Channel[] => {
  // A Map keeps first-seen group order (as the previous object keys did for
  // these non-numeric keys) without prototype lookups on provider strings.
  const groups = new Map<string, Array<{ channel: Channel; score: number }>>();

  for (const ch of collapseExactUrlDuplicates(rawChannels)) {
    const baseName = getChannelBaseName(ch.name, mappings) || ch.name;
    const groupKey = `${ch.groupTitle || ''}\u0000${baseName}`;
    // One copy per variant: grouped channels never share objects with the raw list.
    const entry = { channel: { ...ch, variants: undefined }, score: getQualityScore(getChannelQualityLabel(ch.name, mappings)) };
    const list = groups.get(groupKey);
    if (list) list.push(entry);
    else groups.set(groupKey, [entry]);
  }

  const result: Channel[] = [];

  for (const list of groups.values()) {
    // Sort quality descending: 4K (100) > FHD (80) > HD (60) > SD (40) > Backup (20).
    // Array sort is stable, so equal qualities keep playlist order.
    if (list.length > 1) list.sort((a, b) => b.score - a.score);
    const variants = list.map(entry => entry.channel);
    // In-memory change detection for rendering only; never persisted.
    const hasher = createContentHasher();
    for (const variant of variants) {
      hasher.add(variant.id).add(variant.name).add(variant.streamUrl).add(variant.tvArchive).add(variant.tvArchiveDuration)
        .add(variant.logoUrl).add(variant.tvgId).add(variant.groupTitle);
    }
    const contentRevision = hasher.digest();
    for (const variant of variants) {
      variant.variants = variants;
      variant.contentRevision = contentRevision;
    }

    // The primary channel is the highest quality.
    result.push(variants[0]);
  }

  return result;
};
