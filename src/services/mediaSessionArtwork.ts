import { getChannelInitials, isUsableChannelLogo } from './channelArtwork';
import { selectArtworkBackdrop, type MediaArtworkFit } from './mediaSession';

const ARTWORK_SIZE = 512;
const ARTWORK_PADDING = 56;
const PROBE_SIZE = 48;
const MAX_PNG_DATA_URL_LENGTH = 350_000;
const MAX_CACHE_ENTRIES = 64;
const INLINE_IMAGE_DATA_URL_PATTERN = /^data:image\/(?:png|jpeg|jpg|webp|gif|bmp|x-icon|avif|svg\+xml);base64,/i;

const artworkCache = new Map<string, MediaImage>();
const inFlightArtwork = new Map<string, Promise<MediaImage | null>>();
const initialsCache = new Map<string, MediaImage>();

function getLru(cache: Map<string, MediaImage>, key: string): MediaImage | null {
  const existing = cache.get(key);
  if (!existing) return null;
  cache.delete(key);
  cache.set(key, existing);
  return existing;
}

function setLru(cache: Map<string, MediaImage>, key: string, value: MediaImage) {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
}

function isInlineImageDataUrl(url: string): boolean {
  return INLINE_IMAGE_DATA_URL_PATTERN.test(url);
}

function isFetchableHttpLogoUrl(url: string): boolean {
  if (!isUsableChannelLogo(url)) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function encodeCanvasArtwork(canvas: HTMLCanvasElement): MediaImage {
  const png = canvas.toDataURL('image/png');
  if (png.length <= MAX_PNG_DATA_URL_LENGTH) {
    return { src: png, sizes: `${ARTWORK_SIZE}x${ARTWORK_SIZE}`, type: 'image/png' };
  }
  const jpeg = canvas.toDataURL('image/jpeg', 0.9);
  return { src: jpeg, sizes: `${ARTWORK_SIZE}x${ARTWORK_SIZE}`, type: 'image/jpeg' };
}

export function renderInitialsArtwork(label: string): MediaImage {
  const initials = getChannelInitials(label);
  const cached = getLru(initialsCache, initials);
  if (cached) return cached;

  if (typeof document === 'undefined') {
    return { src: '', sizes: `${ARTWORK_SIZE}x${ARTWORK_SIZE}`, type: 'image/png' };
  }

  const canvas = document.createElement('canvas');
  canvas.width = ARTWORK_SIZE;
  canvas.height = ARTWORK_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { src: '', sizes: `${ARTWORK_SIZE}x${ARTWORK_SIZE}`, type: 'image/png' };
  }

  const bg = ctx.createLinearGradient(0, 0, ARTWORK_SIZE, ARTWORK_SIZE);
  bg.addColorStop(0, '#1d293a');
  bg.addColorStop(1, '#0f1722');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, ARTWORK_SIZE, ARTWORK_SIZE);

  const sheen = ctx.createRadialGradient(
    ARTWORK_SIZE * 0.28,
    ARTWORK_SIZE * 0.22,
    12,
    ARTWORK_SIZE * 0.35,
    ARTWORK_SIZE * 0.3,
    ARTWORK_SIZE * 0.72
  );
  sheen.addColorStop(0, 'rgba(255, 255, 255, 0.14)');
  sheen.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = sheen;
  ctx.fillRect(0, 0, ARTWORK_SIZE, ARTWORK_SIZE);

  const fontSize = initials.length <= 2 ? 184 : initials.length === 3 ? 152 : 120;
  ctx.fillStyle = '#f8fafc';
  ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(initials, ARTWORK_SIZE / 2, ARTWORK_SIZE / 2 + 4, ARTWORK_SIZE - ARTWORK_PADDING * 2);

  const artwork = encodeCanvasArtwork(canvas);
  setLru(initialsCache, initials, artwork);
  return artwork;
}

function loadImage(dataUrl: string): Promise<HTMLImageElement | null> {
  if (typeof Image === 'undefined') return Promise.resolve(null);
  return new Promise(resolve => {
    const img = new Image();
    let settled = false;
    const finish = (value: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const timer = window.setTimeout(() => finish(null), 5000);
    img.decoding = 'async';
    img.onload = () => {
      window.clearTimeout(timer);
      finish(img.naturalWidth > 0 && img.naturalHeight > 0 ? img : null);
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      finish(null);
    };
    img.src = dataUrl;
  });
}

function probeImageAppearance(img: HTMLImageElement): { isOpaque: boolean; averageLuminance: number } {
  const probe = document.createElement('canvas');
  probe.width = PROBE_SIZE;
  probe.height = PROBE_SIZE;
  const ctx = probe.getContext('2d');
  if (!ctx) return { isOpaque: false, averageLuminance: 0.5 };

  ctx.clearRect(0, 0, PROBE_SIZE, PROBE_SIZE);
  ctx.drawImage(img, 0, 0, PROBE_SIZE, PROBE_SIZE);

  const { data } = ctx.getImageData(0, 0, PROBE_SIZE, PROBE_SIZE);
  const totalPixels = PROBE_SIZE * PROBE_SIZE;
  const cornerOffsets = [
    0,
    (PROBE_SIZE - 1) * 4,
    (PROBE_SIZE - 1) * PROBE_SIZE * 4,
    (totalPixels - 1) * 4
  ];
  const cornersOpaque = cornerOffsets.every(offset => (data[offset + 3] ?? 0) >= 245);

  let opaqueCount = 0;
  let visibleCount = 0;
  let luminanceSum = 0;

  for (let offset = 0; offset < data.length; offset += 4) {
    const alpha = data[offset + 3];
    if (alpha >= 245) opaqueCount += 1;
    if (alpha >= 40) {
      const r = data[offset];
      const g = data[offset + 1];
      const b = data[offset + 2];
      luminanceSum += (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      visibleCount += 1;
    }
  }

  return {
    isOpaque: cornersOpaque && opaqueCount / totalPixels >= 0.95,
    averageLuminance: visibleCount > 0 ? luminanceSum / visibleCount : 0.5
  };
}

export async function renderDataUrlArtwork(
  dataUrl: string,
  fit: MediaArtworkFit = 'contain'
): Promise<MediaImage | null> {
  if (typeof document === 'undefined' || !dataUrl) return null;

  const img = await loadImage(dataUrl);
  if (!img) return null;

  const canvas = document.createElement('canvas');
  canvas.width = ARTWORK_SIZE;
  canvas.height = ARTWORK_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const { isOpaque, averageLuminance } = probeImageAppearance(img);
  const backdrop = selectArtworkBackdrop({
    width: img.naturalWidth,
    height: img.naturalHeight,
    isOpaque,
    averageLuminance,
    fit
  });

  if (backdrop === 'full-bleed') {
    const scale = Math.max(ARTWORK_SIZE / img.naturalWidth, ARTWORK_SIZE / img.naturalHeight);
    const drawWidth = img.naturalWidth * scale;
    const drawHeight = img.naturalHeight * scale;
    const dx = (ARTWORK_SIZE - drawWidth) / 2;
    const dy = (ARTWORK_SIZE - drawHeight) / 2;
    ctx.fillStyle = '#0f1722';
    ctx.fillRect(0, 0, ARTWORK_SIZE, ARTWORK_SIZE);
    ctx.drawImage(img, dx, dy, drawWidth, drawHeight);
    return encodeCanvasArtwork(canvas);
  }

  const bg = ctx.createLinearGradient(0, 0, ARTWORK_SIZE, ARTWORK_SIZE);
  if (backdrop === 'light') {
    bg.addColorStop(0, '#f8fafc');
    bg.addColorStop(1, '#e2e8f0');
  } else {
    bg.addColorStop(0, '#1d293a');
    bg.addColorStop(1, '#0f1722');
  }
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, ARTWORK_SIZE, ARTWORK_SIZE);

  const innerSize = ARTWORK_SIZE - ARTWORK_PADDING * 2;
  const scale = Math.min(innerSize / img.naturalWidth, innerSize / img.naturalHeight);
  const drawWidth = img.naturalWidth * scale;
  const drawHeight = img.naturalHeight * scale;
  const dx = (ARTWORK_SIZE - drawWidth) / 2;
  const dy = (ARTWORK_SIZE - drawHeight) / 2;
  ctx.drawImage(img, dx, dy, drawWidth, drawHeight);

  return encodeCanvasArtwork(canvas);
}

export function resolveChannelMediaArtwork(
  logoUrl: string,
  channelName: string
): { immediate: MediaImage; promise: Promise<MediaImage> | null } {
  const fallback = renderInitialsArtwork(channelName);
  const trimmed = typeof logoUrl === 'string' ? logoUrl.trim() : '';
  const inline = isInlineImageDataUrl(trimmed);
  const fetchable = !inline && isFetchableHttpLogoUrl(trimmed);

  if (!inline && !fetchable) {
    return { immediate: fallback, promise: null };
  }

  const cacheKey = `channel:${trimmed}`;
  const cached = getLru(artworkCache, cacheKey);
  if (cached) {
    return { immediate: cached, promise: null };
  }

  let pending = inFlightArtwork.get(cacheKey);
  if (!pending) {
    pending = (async () => {
      try {
        let sourceDataUrl = '';
        if (inline) {
          sourceDataUrl = trimmed;
        } else {
          const response = await window.electron.fetchMediaArtwork(trimmed);
          if (!response.ok || !response.dataUrl) return null;
          sourceDataUrl = response.dataUrl;
        }
        const composed = await renderDataUrlArtwork(sourceDataUrl, 'contain');
        if (composed && composed.src) {
          setLru(artworkCache, cacheKey, composed);
          return composed;
        }
        return null;
      } catch {
        return null;
      } finally {
        inFlightArtwork.delete(cacheKey);
      }
    })();
    inFlightArtwork.set(cacheKey, pending);
  }

  return {
    immediate: fallback,
    promise: pending.then(resolved => resolved ?? fallback)
  };
}

export async function resolveRecordingMediaArtwork(
  recordingId: string,
  recordingName: string
): Promise<MediaImage> {
  const fallback = renderInitialsArtwork(recordingName);
  if (!recordingId) return fallback;

  const cacheKey = `recording:${recordingId}`;
  const cached = getLru(artworkCache, cacheKey);
  if (cached) return cached;

  let pending = inFlightArtwork.get(cacheKey);
  if (!pending) {
    pending = (async () => {
      try {
        const result = await window.electron.getRecordingThumbnail(recordingId);
        if (!result.ok || !result.dataUrl) return null;
        const composed = await renderDataUrlArtwork(result.dataUrl, 'cover');
        if (composed && composed.src) {
          setLru(artworkCache, cacheKey, composed);
          return composed;
        }
        return null;
      } catch {
        return null;
      } finally {
        inFlightArtwork.delete(cacheKey);
      }
    })();
    inFlightArtwork.set(cacheKey, pending);
  }

  return (await pending) ?? fallback;
}
