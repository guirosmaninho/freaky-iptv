export function createPlaybackClock() {
  let playingSince: number | null = null;
  let playedMs = 0;

  const elapsedAt = (atMs: number) => playedMs + (playingSince === null ? 0 : Math.max(0, atMs - playingSince));

  return {
    start(atMs: number) {
      playingSince ??= atMs;
    },
    pause(atMs: number) {
      playedMs = elapsedAt(atMs);
      playingSince = null;
    },
    elapsedAt
  };
}
