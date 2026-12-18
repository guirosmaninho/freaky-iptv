import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { redactPlaybackDiagnostic } from '../services/playbackFailure';
import type { RecordingState } from '../types';

const IDLE_RECORDING: RecordingState = { status: 'idle', mode: null, startedAtUtc: null, bytes: 0, error: null };

export interface PlaybackRelayHandle {
  id: string;
  url: string;
  sourceUrl: string;
}

interface RecordingOptions {
  archive: boolean;
  channelName: string;
  sourceUrl: string;
  playbackRelayRef: RefObject<PlaybackRelayHandle | null>;
  showMediaNotice: (message: string) => void;
}

// The host pushes every recording state change; the renderer never polls.
// getRecordingState (side-effect free) only seeds the state once.
// Elapsed time is drawn from startedAtUtc by a local clock (RecordingStatus).
export function useRecordingState({ archive, channelName, sourceUrl, playbackRelayRef, showMediaNotice }: RecordingOptions) {
  const [recordingState, setRecordingState] = useState<RecordingState>(IDLE_RECORDING);
  const showMediaNoticeRef = useRef(showMediaNotice);
  const reconnectingRef = useRef(false);

  useEffect(() => {
    showMediaNoticeRef.current = showMediaNotice;
  }, [showMediaNotice]);

  useEffect(() => {
    let cancelled = false;
    // Announce when a running recording starts waiting for the source again.
    const adopt = (state: RecordingState) => {
      const reconnecting = state.status === 'recording' && state.reconnecting === true;
      if (reconnecting && !reconnectingRef.current) showMediaNoticeRef.current('Reconnecting recording…');
      reconnectingRef.current = reconnecting;
      setRecordingState(state);
    };
    void window.electron.getRecordingState()
      .then(state => { if (!cancelled) adopt(state); })
      .catch(() => {});
    const unsubscribe = window.electron.onRecordingStateChange(state => {
      cancelled = true;
      adopt(state);
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  const finalizingRecording = recordingState.status === 'finalizing';
  const isRecording = recordingState.status === 'recording' || finalizingRecording;

  const toggleRecording = useCallback(async () => {
    if (archive || recordingState.status === 'finalizing') return;
    try {
      if (recordingState.status === 'recording') {
        setRecordingState(current => ({ ...current, status: 'finalizing' }));
        const state = await window.electron.stopSourceRecording();
        setRecordingState(state);
        if (state.status !== 'completed') {
          throw new Error(state.error || 'Recording could not be finalised.');
        }
        showMediaNotice('MKV recording saved.');
        return;
      }
      const relay = playbackRelayRef.current?.sourceUrl === sourceUrl ? playbackRelayRef.current : null;
      const result = await window.electron.startSourceRecording({
        sourceUrl,
        channelName,
        relayId: relay?.id || null
      });
      if (!result.ok) throw new Error(result.error || 'Recording could not start.');
      if (result.state) setRecordingState(result.state);
      showMediaNotice('Recording started.');
    } catch (error) {
      showMediaNotice(error instanceof Error ? redactPlaybackDiagnostic(error.message) : 'Recording action failed.');
    }
  }, [archive, channelName, playbackRelayRef, recordingState.status, showMediaNotice, sourceUrl]);

  return { recordingState, isRecording, finalizingRecording, toggleRecording };
}
