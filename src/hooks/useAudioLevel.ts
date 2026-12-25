import { useEffect, useState } from 'react';
import { isUltraLowRamDevice } from '../utils/deviceTier';

let sharedAudioCtx: AudioContext | null = null;

function getSharedAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    sharedAudioCtx = new AudioCtx();
  }
  if (sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => undefined);
  }
  return sharedAudioCtx;
}

export function useAudioLevel(stream: MediaStream | null, enabled: boolean, revision = 0): number {
  const [level, setLevel] = useState(0);

  useEffect(() => {
    if (!stream || !enabled) {
      setLevel(0);
      return;
    }

    const attachedTracks = new Set<MediaStreamTrack>();
    let timerId: number | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let analyser: AnalyserNode | null = null;
    let lastLevel = -1;

    const cleanupGraph = () => {
      if (timerId !== null) {
        window.clearInterval(timerId);
        timerId = null;
      }
      try {
        source?.disconnect();
        analyser?.disconnect();
      } catch {
        // ignore
      }
      source = null;
      analyser = null;
    };

    const startGraph = () => {
      cleanupGraph();
      const audioTracks = stream
        .getAudioTracks()
        .filter((t) => t.readyState === 'live' && t.enabled);
      if (audioTracks.length === 0) {
        lastLevel = 0;
        setLevel(0);
        return;
      }

      try {
        const audioCtx = getSharedAudioContext();
        if (!audioCtx) return;

        analyser = audioCtx.createAnalyser();
        analyser.fftSize = 64;
        analyser.smoothingTimeConstant = 0.5;

        const sourceStream = new MediaStream(audioTracks);
        source = audioCtx.createMediaStreamSource(sourceStream);
        source.connect(analyser);

        const dataArray = new Uint8Array(analyser.frequencyBinCount);
        const sampleIntervalMs = isUltraLowRamDevice() ? 180 : 110;

        const sample = () => {
          if (!analyser) return;
          const activeNow = audioTracks.some((t) => t.readyState === 'live' && t.enabled && !t.muted);
          if (!activeNow) {
            if (lastLevel !== 0) {
              lastLevel = 0;
              setLevel(0);
            }
            return;
          }
          analyser.getByteFrequencyData(dataArray);
          let sum = 0;
          for (let i = 0; i < dataArray.length; i++) {
            sum += dataArray[i];
          }
          const avg = sum / dataArray.length;
          const normalized = Math.round(Math.min(1, avg / 72) * 25) / 25;
          if (Math.abs(normalized - lastLevel) >= 0.04) {
            lastLevel = normalized;
            setLevel(normalized);
          }
        };

        timerId = window.setInterval(sample, sampleIntervalMs);
      } catch {
        setLevel(0);
      }
    };

    const onTrackChange = () => {
      for (const track of stream.getAudioTracks()) {
        if (attachedTracks.has(track)) continue;
        attachedTracks.add(track);
        track.addEventListener('mute', startGraph);
        track.addEventListener('unmute', startGraph);
        track.addEventListener('ended', startGraph);
      }
      startGraph();
    };

    onTrackChange();
    stream.addEventListener('addtrack', onTrackChange);
    stream.addEventListener('removetrack', onTrackChange);

    return () => {
      stream.removeEventListener('addtrack', onTrackChange);
      stream.removeEventListener('removetrack', onTrackChange);
      for (const track of attachedTracks) {
        track.removeEventListener('mute', startGraph);
        track.removeEventListener('unmute', startGraph);
        track.removeEventListener('ended', startGraph);
      }
      cleanupGraph();
      setLevel(0);
    };
  }, [stream, enabled, revision]);

  return level;
}
