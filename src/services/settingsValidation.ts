const ALLOWED_SOURCE_PROTOCOLS = new Set(['http:', 'https:']);
const SAFE_QUALITY_KEYS = new Set(['4K', 'FHD', 'HEVC', 'HD', 'SD', 'Low', 'Backup']);
const DANGEROUS_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
export const DEFAULT_QUALITY_MAPPINGS: Record<string, string> = {
  '4K': '4k, 2160p, uhd',
  'FHD': 'fhd, full hd, fullhd, 1080p, 1080',
  'HEVC': 'hevc, h265, h.265',
  'HD': 'hd, 720p, 720',
  'SD': 'sd, 576p, 480p, 576, 480',
  'Low': 'low, mobile',
  'Backup': 'backup'
};

export const DEFAULT_APP_BEHAVIOUR = {
  autoRefreshHours: 4,
  autoplayLastChannel: true,
  liveTimeshiftEnabled: true,
  historyRetentionDays: 365
};

export interface SourceUrlOptions {
  /**
   * Local playlist/guide files are accepted only as `file://` URLs that the
   * host approved through selectLocalSource/approveDroppedSource (contract 2).
   */
  isApprovedLocalSource?: (url: string) => boolean;
}

export const isLocalSourceUrl = (value: string) => /^file:/i.test(value.trim());

/** File name of a local source for display; never the full path. */
export function localSourceDisplayName(value: string): string {
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== 'file:') return '';
    const name = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).at(-1) || '');
    return name.replace(/\p{Cc}/gu, '');
  } catch {
    return '';
  }
}

export function validateSourceUrl(value: string, required: boolean, options: SourceUrlOptions = {}): string | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return required ? 'Playlist URL is required.' : null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return 'Enter a valid URL.';
  }

  if (parsed.protocol === 'file:' && options.isApprovedLocalSource) {
    if (parsed.search || parsed.hash || !options.isApprovedLocalSource(trimmed)) {
      return 'Choose the file again to allow access to it.';
    }
    return null;
  }

  if (!ALLOWED_SOURCE_PROTOCOLS.has(parsed.protocol)) {
    return 'Only HTTP and HTTPS URLs are supported.';
  }

  if (!parsed.hostname) {
    return 'URL must include a host.';
  }

  return null;
}

export function normalizeQualityMappings(input: Record<string, string>): Record<string, string> {
  const normalized: Record<string, string> = {};

  const source = { ...DEFAULT_QUALITY_MAPPINGS, ...(input || {}) };
  for (const [key, value] of Object.entries(source)) {
    if (DANGEROUS_OBJECT_KEYS.has(key) || !SAFE_QUALITY_KEYS.has(key)) {
      continue;
    }

    normalized[key] = value
      .split(',')
      .map(part => part.trim())
      .filter(Boolean)
      .join(', ');

    // Upgrade the previously shipped defaults while preserving custom labels.
    if (key === 'FHD' && normalized[key].toLowerCase() === 'fhd, 1080p, 1080') {
      normalized[key] = DEFAULT_QUALITY_MAPPINGS.FHD;
    }
  }

  return normalized;
}

export function findDuplicateQualityKeywords(mappings: Record<string, string>): string[] {
  const owners = new Map<string, string>();
  const duplicates = new Set<string>();

  for (const [quality, value] of Object.entries(mappings || {})) {
    if (DANGEROUS_OBJECT_KEYS.has(quality)) continue;

    for (const rawKeyword of value.split(',')) {
      const keyword = rawKeyword.trim().toLowerCase();
      if (!keyword) continue;

      const owner = owners.get(keyword);
      if (owner && owner !== quality) {
        duplicates.add(keyword);
      } else {
        owners.set(keyword, quality);
      }
    }
  }

  return Array.from(duplicates).sort((a, b) => a.localeCompare(b));
}

export type VideoFit = 'contain' | 'cover' | 'fill';

/** Renderer-side defaults and bounds of the settings fields added with contract 2/settings list. */
export const DISPLAY_PREFERENCE_LIMITS = {
  hiddenGroupKeys: { items: 2000, length: 600 },
  hiddenChannelIds: { items: 20000, length: 1024 },
  groupOrder: { items: 2000, length: 600 }
} as const;

export interface DisplayPreferences {
  reduceVisualEffects: boolean;
  hiddenGroupKeys: string[];
  hiddenChannelIds: string[];
  groupOrder: string[];
  videoFit: VideoFit;
}

export const DEFAULT_DISPLAY_PREFERENCES: Readonly<DisplayPreferences> = Object.freeze({
  reduceVisualEffects: false,
  hiddenGroupKeys: [],
  hiddenChannelIds: [],
  groupOrder: [],
  videoFit: 'contain'
});

/** Source-scoped group key used by hiddenGroupKeys and groupOrder. */
export const groupPreferenceKey = (playlistId: string, groupTitle: string) => `${playlistId}\n${groupTitle}`;

function boundedUniqueStrings(value: unknown, limits: { items: number; length: number }): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || !item || item.length > limits.length || seen.has(item)) continue;
    seen.add(item);
    if (seen.size === limits.items) break;
  }
  return [...seen];
}

/** Validate the new display fields of loaded settings, applying defaults. */
export function normalizeDisplayPreferences(settings: Partial<Record<keyof DisplayPreferences, unknown>> | null | undefined): DisplayPreferences {
  const value = settings || {};
  return {
    reduceVisualEffects: value.reduceVisualEffects === true,
    hiddenGroupKeys: boundedUniqueStrings(value.hiddenGroupKeys, DISPLAY_PREFERENCE_LIMITS.hiddenGroupKeys),
    hiddenChannelIds: boundedUniqueStrings(value.hiddenChannelIds, DISPLAY_PREFERENCE_LIMITS.hiddenChannelIds),
    groupOrder: boundedUniqueStrings(value.groupOrder, DISPLAY_PREFERENCE_LIMITS.groupOrder),
    videoFit: value.videoFit === 'cover' || value.videoFit === 'fill' ? value.videoFit : 'contain'
  };
}
