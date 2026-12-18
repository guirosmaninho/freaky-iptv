export interface PlaybackTrackOption {
  id: number;
  label: string;
  language: string;
}

export interface PlaybackTracks {
  audio: PlaybackTrackOption[];
  audioId: number | null;
  subtitles: PlaybackTrackOption[];
  /** -1 means subtitles are off. */
  subtitleId: number;
}

export const NO_PLAYBACK_TRACKS: PlaybackTracks = { audio: [], audioId: null, subtitles: [], subtitleId: -1 };

export interface RawTrack {
  name?: string;
  label?: string;
  lang?: string;
  language?: string;
}

function languageName(code: string, locale: string) {
  if (!code || code === 'und') return '';
  try {
    return new Intl.DisplayNames([locale], { type: 'language' }).of(code) ?? '';
  } catch {
    return '';
  }
}

// Labels come from the stream. A missing label falls back to the language name
// and then to a numbered track, so every choice has a distinct accessible name.
export function describeTracks(tracks: readonly RawTrack[], locale: string, fallback: (index: number) => string): PlaybackTrackOption[] {
  const options = tracks.map((track, index) => {
    const language = (track.lang ?? track.language ?? '').trim();
    const named = (track.name ?? track.label ?? '').trim();
    return { id: index, language, label: named || languageName(language, locale) || fallback(index + 1) };
  });
  const counts = new Map<string, number>();
  for (const option of options) counts.set(option.label, (counts.get(option.label) ?? 0) + 1);
  return options.map(option => (counts.get(option.label) ?? 0) > 1
    ? { ...option, label: `${option.label} (${option.id + 1})` }
    : option);
}

export function sameTracks(a: PlaybackTracks, b: PlaybackTracks) {
  const sameList = (x: PlaybackTrackOption[], y: PlaybackTrackOption[]) =>
    x.length === y.length && x.every((option, index) => option.label === y[index].label && option.language === y[index].language);
  return a.audioId === b.audioId && a.subtitleId === b.subtitleId && sameList(a.audio, b.audio) && sameList(a.subtitles, b.subtitles);
}
