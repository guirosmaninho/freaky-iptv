import type { Channel, EPGProgram } from '../types';

export type ChannelEpgInfo = {
  program: EPGProgram | null;
  progress: number;
  upcoming: EPGProgram[];
  nextChangeAtMs: number | null;
};

export function getUpcomingOverlapFlags(current: EPGProgram | null, upcoming: EPGProgram[]): boolean[] {
  let latestStopMs = current ? getProgramTimes(current).stopMs : Number.NEGATIVE_INFINITY;
  return upcoming.map(program => {
    const { startMs, stopMs } = getProgramTimes(program);
    const overlaps = startMs < latestStopMs;
    latestStopMs = Math.max(latestStopMs, stopMs);
    return overlaps;
  });
}

type ProgramTimeRange = {
  startMs: number;
  stopMs: number;
};

type ProgramScheduleIndex = {
  length: number;
  prefixMaxStopMs: number[];
};

const EMPTY_UPCOMING: EPGProgram[] = [];

export const EMPTY_CHANNEL_EPG_INFO: ChannelEpgInfo = {
  program: null,
  progress: 0,
  upcoming: EMPTY_UPCOMING,
  nextChangeAtMs: null
};

const programTimeCache = new WeakMap<EPGProgram, ProgramTimeRange>();
const programScheduleCache = new WeakMap<EPGProgram[], ProgramScheduleIndex>();

const getProgramTimes = (program: EPGProgram): ProgramTimeRange => {
  const cached = programTimeCache.get(program);
  if (cached) return cached;

  const times = {
    startMs: Date.parse(program.startUtc),
    stopMs: Date.parse(program.stopUtc)
  };
  programTimeCache.set(program, times);
  return times;
};

export function getProgrammeMinutes(program: EPGProgram, nowMs: number) {
  const { startMs, stopMs } = getProgramTimes(program);
  if (!(startMs <= nowMs && nowMs < stopMs)) return null;
  return {
    duration: Math.ceil((stopMs - startMs) / 60_000),
    remaining: Math.ceil((stopMs - nowMs) / 60_000)
  };
}

const getProgramScheduleIndex = (programs: EPGProgram[]): ProgramScheduleIndex => {
  const cached = programScheduleCache.get(programs);
  if (cached?.length === programs.length) return cached;

  const prefixMaxStopMs = new Array<number>(programs.length);
  let maxStopMs = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < programs.length; index += 1) {
    const { stopMs } = getProgramTimes(programs[index]);
    if (Number.isFinite(stopMs)) maxStopMs = Math.max(maxStopMs, stopMs);
    prefixMaxStopMs[index] = maxStopMs;
  }

  const scheduleIndex = { length: programs.length, prefixMaxStopMs };
  programScheduleCache.set(programs, scheduleIndex);
  return scheduleIndex;
};

const findProgramIndexAt = (programs: EPGProgram[], nowMs: number) => {
  let low = 0;
  let high = programs.length;

  // Find the first programme that starts after now. XMLTV feeds commonly
  // contain overlapping entries, so stop times cannot direct this search.
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const { startMs } = getProgramTimes(programs[mid]);

    if (startMs <= nowMs) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }

  // Prefer the active entry with the latest start time. If that entry has
  // ended, walk backwards to support gaps and nested overlaps.
  if (low === 0) return -1;
  // Most feeds have a current entry at the search boundary. Resolve it before
  // building the overlap index across what may be months of guide data.
  if (nowMs < getProgramTimes(programs[low - 1]).stopMs) return low - 1;
  if (getProgramScheduleIndex(programs).prefixMaxStopMs[low - 1] <= nowMs) return -1;

  for (let index = low - 2; index >= 0; index--) {
    if (nowMs < getProgramTimes(programs[index]).stopMs) {
      return index;
    }
  }

  return -1;
};

const findNextProgramIndex = (programs: EPGProgram[], nowMs: number) => {
  let low = 0;
  let high = programs.length;

  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const { startMs } = getProgramTimes(programs[mid]);

    if (startMs <= nowMs) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }

  return low;
};

export const getEpgInfoFromPrograms = (
  programs: EPGProgram[] | undefined,
  nowMs: number
): ChannelEpgInfo => {
  if (!programs?.length) {
    return EMPTY_CHANNEL_EPG_INFO;
  }

  const activeIndex = findProgramIndexAt(programs, nowMs);
  const activeProgram = activeIndex >= 0 ? programs[activeIndex] : null;

  let progress = 0;
  if (activeProgram) {
    const { startMs, stopMs } = getProgramTimes(activeProgram);
    progress = Math.max(0, Math.min(100, ((nowMs - startMs) / (stopMs - startMs)) * 100));
  }

  const nextProgramIndex = findNextProgramIndex(programs, nowMs);
  const nextStartMs = nextProgramIndex < programs.length
    ? getProgramTimes(programs[nextProgramIndex]).startMs
    : Number.POSITIVE_INFINITY;
  const activeStopMs = activeProgram
    ? getProgramTimes(activeProgram).stopMs
    : Number.POSITIVE_INFINITY;
  const nextChangeAtMs = Math.min(nextStartMs, activeStopMs);

  return {
    program: activeProgram,
    progress,
    upcoming: programs.slice(nextProgramIndex, nextProgramIndex + 3),
    nextChangeAtMs: Number.isFinite(nextChangeAtMs) ? nextChangeAtMs : null
  };
};

/** One reader per immutable guide/tick; variants share their schedule result. */
export function createChannelEpgReader(lookup: ReadonlyMap<string, EPGProgram[]>, nowMs: number) {
  const cached = new WeakMap<EPGProgram[], ChannelEpgInfo>();
  return (channel: Channel): ChannelEpgInfo => {
    const programs = lookup.get(channel.id);
    if (!programs?.length) return EMPTY_CHANNEL_EPG_INFO;
    const existing = cached.get(programs);
    if (existing) return existing;
    const info = getEpgInfoFromPrograms(programs, nowMs);
    cached.set(programs, info);
    return info;
  };
}
