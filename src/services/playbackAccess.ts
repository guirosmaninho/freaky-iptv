import type { Channel } from '../types';

/**
 * Where a playback request comes from. `autoplay` is the only request the user
 * did not make directly (the last channel at startup).
 */
export type PlaybackOrigin = 'user' | 'zap' | 'autoplay';

export type PlaybackAccessDecision = 'allow' | 'unlock' | 'deny';

export interface PlaybackAccessInput {
  /** The channel is hidden by its group or by a channel restriction. */
  restricted: boolean;
  /** A parental PIN is set (or its state is unreadable: the lock stays on). */
  lockEnabled: boolean;
  /** The PIN was entered in this session, or for this channel. */
  unlocked: boolean;
  /** Hidden channels are shown in lists (lock off: the user's preference). */
  showHidden: boolean;
  origin: PlaybackOrigin;
}

/**
 * The single playback rule for hidden channels, applied at the playback
 * boundary for every path (autoplay, reminders, archive and resume, zapping,
 * numeric and delayed zaps, home, guide and search):
 * - With the parental lock on, a restricted channel plays only after the PIN.
 *   Explicit requests ask for it; autoplay never opens the PIN dialog and is
 *   skipped.
 * - With the lock off, hiding only removes channels from lists. Explicit
 *   requests (for example a reminder) still play; autoplay skips the channel
 *   unless hidden channels are shown.
 */
export function decidePlaybackAccess(input: PlaybackAccessInput): PlaybackAccessDecision {
  if (!input.restricted) return 'allow';
  if (input.lockEnabled) {
    if (input.unlocked) return 'allow';
    return input.origin === 'autoplay' ? 'deny' : 'unlock';
  }
  if (input.origin === 'autoplay' && !input.showHidden) return 'deny';
  return 'allow';
}

/**
 * Startup autoplay candidate: the first saved id whose channel is still in the
 * visible collection. `channels` holds the exact (ungrouped) channels so the
 * saved quality variant is kept; `visibleIds` covers grouped channels and
 * their variants.
 */
export function resolveAutoplayChannel(
  candidateIds: readonly (string | undefined)[],
  channels: readonly Channel[],
  visibleIds: { has: (id: string) => boolean }
): Channel | null {
  const byId = new Map(channels.map(channel => [channel.id, channel]));
  for (const id of candidateIds) {
    if (!id || !visibleIds.has(id)) continue;
    const channel = byId.get(id);
    if (channel) return channel;
  }
  return null;
}
