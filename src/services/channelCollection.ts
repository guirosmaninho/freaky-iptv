import type { Channel } from '../types';
import { collapseExactUrlDuplicates } from './duplicateDetection';
import { getChannelBaseName, getChannelQualityLabel, getQualityScore, sha256Short } from './utils';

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
  const groups: Record<string, Channel[]> = {};

  for (const ch of collapseExactUrlDuplicates(rawChannels)) {
    const baseName = getChannelBaseName(ch.name, mappings) || ch.name;
    const groupKey = `${ch.groupTitle || ''}\u0000${baseName}`;
    const channelWithoutVariants = { ...ch, variants: undefined };
    if (!groups[groupKey]) {
      groups[groupKey] = [];
    }
    groups[groupKey].push(channelWithoutVariants);
  }

  const result: Channel[] = [];

  for (const groupKey in groups) {
    const list = groups[groupKey];
    // Sort quality descending: 4K (100) > FHD (80) > HD (60) > SD (40) > Backup (20)
    list.sort((a, b) => {
      const scoreA = getQualityScore(getChannelQualityLabel(a.name, mappings));
      const scoreB = getQualityScore(getChannelQualityLabel(b.name, mappings));
      return scoreB - scoreA;
    });

    const variants = list.map(ch => ({ ...ch }));
    const contentRevision = sha256Short(
      variants.map(variant => [
        variant.id,
        variant.name,
        variant.streamUrl,
        variant.tvArchive,
        variant.tvArchiveDuration,
        variant.logoUrl,
        variant.tvgId,
        variant.groupTitle
      ].join('\u0000')).join('\u0001')
    );
    for (const variant of variants) {
      variant.variants = variants;
      variant.contentRevision = contentRevision;
    }

    // The primary channel is the highest quality.
    result.push(variants[0]);
  }

  return result;
};
