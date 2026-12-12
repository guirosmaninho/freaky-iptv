import type { Channel, EPGProgram } from '../types';

const DAY_MS = 86_400_000;

function archiveWindow(channel: Channel) {
  const days = channel.tvArchiveDuration ?? 0;
  return channel.tvArchive === 1 && channel.streamId && Number.isFinite(days) && days > 0
    ? days * DAY_MS : 0;
}

export function supportsArchive(channel: Channel) {
  return archiveWindow(channel) > 0 || Boolean(channel.variants?.some(variant => archiveWindow(variant) > 0));
}

export function isArchiveAvailable(channel: Channel, programme: EPGProgram, nowMs: number) {
  const start = Date.parse(programme.startUtc);
  const stop = Date.parse(programme.stopUtc);
  return start < stop && stop <= nowMs && start >= nowMs - archiveWindow(channel);
}

export function archiveListings(
  channels: readonly Channel[], schedules: ReadonlyMap<string, EPGProgram[]>, nowMs: number
) {
  const listings: Array<{ channel: Channel; programme: EPGProgram; start: number }> = [];
  for (const channel of channels) {
    const schedule = schedules.get(channel.id);
    if (!schedule?.length) continue;
    // The highest-quality variant may offer a shorter archive or none at all.
    const options = (channel.variants?.length ? channel.variants : [channel])
      .map(variant => ({ variant, duration: archiveWindow(variant) }))
      .filter(option => option.duration > 0);
    if (!options.length) continue;
    const oldest = nowMs - Math.max(...options.map(option => option.duration));
    // XMLTV schedules are immutable and sorted by start, including overlaps.
    for (let index = schedule.length - 1; index >= 0; index--) {
      const programme = schedule[index];
      const start = Date.parse(programme.startUtc);
      if (start < oldest) break;
      if (start >= nowMs) continue;
      const option = options.find(({ duration }) => start >= nowMs - duration);
      if (option && isArchiveAvailable(option.variant, programme, nowMs)) {
        listings.push({ channel: option.variant, programme, start });
      }
    }
  }
  return listings.sort((a, b) => b.start - a.start);
}
