export function formatDuration(totalSeconds: number): string {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const rem = sec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hrs > 0) {
    return `${pad(hrs)}:${pad(mins)}:${pad(rem)}`;
  }
  return `${pad(mins)}:${pad(rem)}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function generateRoomSuffix(): string {
  return String(Math.floor(1000 + Math.random() * 9000));
}

export function generateRoomCode(): string {
  return `ziiyou-${generateRoomSuffix()}`;
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'P';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * Converts unary WAV base64 from Gemini TTS directly into an audio/wav Blob URL
 * without adding a WAV header (Gemini 3.8 TTS unary output already includes RIFF WAV).
 */
export function base64WavToBlobUrl(base64Audio: string): string {
  const binaryString = atob(base64Audio);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: 'audio/wav' });
  return URL.createObjectURL(blob);
}

/**
 * Plays unary WAV base64 audio through the browser's Audio element and optionally
 * routes a copy into a Web Audio mixer destination so active session recordings capture it.
 */
export async function playUnaryWavAudio(
  base64Audio: string,
  audioCtx?: AudioContext | null,
  mixerDest?: MediaStreamAudioDestinationNode | null,
): Promise<void> {
  const url = base64WavToBlobUrl(base64Audio);
  const audio = new Audio(url);

  // If recording mixer is active, decode & route WAV into mixer destination too
  if (audioCtx && mixerDest) {
    try {
      const binaryString = atob(base64Audio);
      const bytes = new Uint8Array(binaryString.length);
      for (let i = 0; i < binaryString.length; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }
      const audioBuffer = await audioCtx.decodeAudioData(bytes.buffer.slice(0));
      const src = audioCtx.createBufferSource();
      src.buffer = audioBuffer;
      src.connect(mixerDest);
      src.start();
    } catch {
      // Fallback: regular <audio> playback still runs
    }
  }

  return new Promise((resolve) => {
    audio.onended = () => {
      URL.revokeObjectURL(url);
      resolve();
    };
    audio.onerror = () => {
      URL.revokeObjectURL(url);
      resolve();
    };
    audio.play().catch(() => {
      URL.revokeObjectURL(url);
      resolve();
    });
  });
}

export const RECORDING_START_SOUND_URL = '/assets/aistudio/start_recording_ziiyou_c0e357cc.wav';
export const RECORDING_STOP_SOUND_URL = '/assets/aistudio/stop_Recording_fc35d7dc.wav';

const audioBufferCache = new Map<string, Promise<ArrayBuffer | null>>();

function fetchAudioBytes(url: string): Promise<ArrayBuffer | null> {
  const existing = audioBufferCache.get(url);
  if (existing) return existing;
  const pending = fetch(url)
    .then((res) => (res.ok ? res.arrayBuffer() : null))
    .catch(() => null);
  audioBufferCache.set(url, pending);
  return pending;
}

/**
 * Plays a static audio cue (such as start/stop recording WAV) audibly through
 * the browser and optionally routes a copy into the active recording mixer.
 */
export async function playPublicAudioCue(
  url: string,
  audioCtx?: AudioContext | null,
  mixerDest?: MediaStreamAudioDestinationNode | null,
): Promise<void> {
  if (audioCtx && mixerDest) {
    try {
      const bytes = await fetchAudioBytes(url);
      if (bytes) {
        const decoded = await audioCtx.decodeAudioData(bytes.slice(0));
        const src = audioCtx.createBufferSource();
        src.buffer = decoded;
        src.connect(mixerDest);
        src.start();
      }
    } catch {
      // ignore mixer routing error; regular playback continues below
    }
  }

  return new Promise((resolve) => {
    const audio = new Audio(url);
    audio.volume = 1;
    audio.setAttribute('playsinline', 'true');
    audio.onended = () => resolve();
    audio.onerror = () => resolve();
    audio.play().catch(async () => {
      // Fallback: decode & play through Web Audio destination if available
      try {
        const FallbackCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx = audioCtx && audioCtx.state !== 'closed' ? audioCtx : new FallbackCtx();
        if (ctx.state === 'suspended') {
          await ctx.resume().catch(() => undefined);
        }
        const bytes = await fetchAudioBytes(url);
        if (bytes) {
          const decoded = await ctx.decodeAudioData(bytes.slice(0));
          const src = ctx.createBufferSource();
          src.buffer = decoded;
          src.connect(ctx.destination);
          src.onended = () => resolve();
          src.start();
          return;
        }
      } catch {
        // ignore
      }
      resolve();
    });
  });
}

