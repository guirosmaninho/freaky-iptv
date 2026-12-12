import { useEffect, useRef, type RefObject } from 'react';

// MediaElementAudioSourceNode can only be created once per element. Keep a
// dry path when disabled, without changing volume, mute or the split-view mix.
export function createNormalizer(video: HTMLVideoElement, context: AudioContext) {
  const compressor = context.createDynamicsCompressor();
  compressor.threshold.value = -24;
  compressor.knee.value = 16;
  compressor.ratio.value = 4;
  compressor.attack.value = 0.008;
  compressor.release.value = 0.35;
  compressor.connect(context.destination);
  const input = context.createMediaElementSource(video);
  let normalized = false;
  input.connect(context.destination);
  return {
    setEnabled(enabled: boolean) {
      if (enabled !== normalized) {
        input.disconnect();
        input.connect(enabled ? compressor : context.destination);
        normalized = enabled;
      }
      if (context.state === 'suspended') void context.resume().catch(() => {});
    },
    close() {
      input.disconnect();
      compressor.disconnect();
      void context.close().catch(() => {});
    }
  };
}

export function useVolumeNormalization(ref: RefObject<HTMLVideoElement | null>, enabled: boolean, native: boolean) {
  const graph = useRef<ReturnType<typeof createNormalizer> | null>(null);
  useEffect(() => {
    // Switching to a native remote file mounts a fresh element. Web Audio
    // would otherwise output silence for media without provider CORS headers.
    return () => {
      graph.current?.close();
      graph.current = null;
    };
  }, [native]);

  useEffect(() => {
    const video = ref.current;
    if (!video || native) return;
    let cancelled = false;
    let pending = false;
    const apply = async () => {
      if (graph.current) return graph.current.setEnabled(enabled);
      if (!enabled || pending || !video.currentSrc.startsWith('blob:') || video.paused) return;
      pending = true;
      let context: AudioContext | undefined;
      try {
        context = new AudioContext();
        if (context.state === 'suspended') await context.resume();
        if (cancelled || context.state !== 'running' || !video.currentSrc.startsWith('blob:')) return;
        graph.current = createNormalizer(video, context);
        context = undefined;
        graph.current.setEnabled(true);
      } catch {
        // Leave the native audio route intact if the audio device is unavailable.
      } finally {
        pending = false;
        void context?.close().catch(() => {});
      }
    };
    void apply();
    video.addEventListener('playing', apply);
    return () => {
      cancelled = true;
      video.removeEventListener('playing', apply);
    };
  }, [enabled, native, ref]);
}
