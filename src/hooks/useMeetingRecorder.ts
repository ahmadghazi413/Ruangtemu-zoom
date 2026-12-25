import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AnnotationStroke,
  EffectivePresentationLayout,
  Participant,
  PresentationViewport,
  RecordedClip,
  RelayedScreenFrame,
  SharedDocumentMeta,
  SharedSnapshot,
} from '../types';
import { renderAnnotationStrokes } from '../utils/annotationDraw';
import { clampPresentationViewport } from '../utils/presentation';
import { isUltraLowRamDevice } from '../utils/deviceTier';
import {
  MAX_RECORDING_SECONDS,
  RECORDING_RETENTION_MS,
  buildRecordingFilename,
  deleteStoredRecording,
  loadValidStoredRecordings,
  saveStoredRecording,
} from '../utils/recordingStorage';

import { tr, type AppLang } from '../utils/i18n';

interface RecordingInputs {
  roomCode: string;
  meetingTitle?: string;
  localPeerId: string;
  localName: string;
  localCamOn: boolean;
  localMicOn?: boolean;
  localStream: MediaStream | null;
  localScreenStream: MediaStream | null;
  relayedScreen?: RelayedScreenFrame | null;
  participants: Participant[];
  remoteStreams: Map<string, MediaStream>;
  remoteScreenStreams: Map<string, MediaStream>;
  sharedSnapshot: SharedSnapshot | null;
  sharedDocument: SharedDocumentMeta | null;
  annotations: AnnotationStroke[];
  effectiveLayout: EffectivePresentationLayout;
  presentationViewport: PresentationViewport;
  viewMode: 'gallery' | 'speaker';
  pinnedPeerId: string | null;
  lang?: AppLang;
  onRecordingStateSound?: (event: 'start' | 'stop') => void;
}

interface RecorderTile {
  key: string;
  id: string;
  label: string;
  camOn: boolean;
  stream: MediaStream | null;
}

type WebCodecsSelection =
  | {
      container: 'mp4';
      muxerVideoCodec: 'avc';
      muxerAudioCodec: 'aac';
      videoCodecString: string;
      audioCodecString: string;
      mimeType: string;
      ext: 'mp4';
    }
  | {
      container: 'webm';
      muxerVideoCodec: 'V_VP9' | 'V_VP8';
      muxerAudioCodec: 'A_OPUS';
      videoCodecString: string;
      audioCodecString: string;
      mimeType: string;
      ext: 'webm';
    };

async function selectWebCodecsConfig(
  width: number,
  height: number,
  sampleRate: number,
): Promise<WebCodecsSelection | null> {
  if (
    typeof VideoEncoder === 'undefined' ||
    typeof AudioEncoder === 'undefined' ||
    typeof VideoFrame === 'undefined' ||
    typeof AudioData === 'undefined'
  ) {
    return null;
  }

  // Prefer progressive fast-start MP4 (H.264 + AAC) so seeking works everywhere
  const avcCodecs = ['avc1.42001f', 'avc1.4d001f', 'avc1.64001f', 'avc1.42E01E'];
  try {
    const aacSupport = await AudioEncoder.isConfigSupported({
      codec: 'mp4a.40.2',
      numberOfChannels: 2,
      sampleRate,
      bitrate: 128_000,
    });
    if (aacSupport.supported) {
      for (const codec of avcCodecs) {
        const videoSupport = await VideoEncoder.isConfigSupported({
          codec,
          width,
          height,
          bitrate: 2_500_000,
          framerate: 24,
        });
        if (videoSupport.supported) {
          return {
            container: 'mp4',
            muxerVideoCodec: 'avc',
            muxerAudioCodec: 'aac',
            videoCodecString: codec,
            audioCodecString: 'mp4a.40.2',
            mimeType: 'video/mp4',
            ext: 'mp4',
          };
        }
      }
    }
  } catch {
    // Try WebM WebCodecs next
  }

  // Fallback to WebCodecs WebM (VP9/VP8 + Opus) with Cues + 2s keyframes
  try {
    const opusSupport = await AudioEncoder.isConfigSupported({
      codec: 'opus',
      numberOfChannels: 2,
      sampleRate,
      bitrate: 128_000,
    });
    if (opusSupport.supported) {
      const webmVideos: Array<{ codec: string; muxerCodec: 'V_VP9' | 'V_VP8' }> = [
        { codec: 'vp09.00.10.08', muxerCodec: 'V_VP9' },
        { codec: 'vp8', muxerCodec: 'V_VP8' },
      ];
      for (const v of webmVideos) {
        const videoSupport = await VideoEncoder.isConfigSupported({
          codec: v.codec,
          width,
          height,
          bitrate: 2_500_000,
          framerate: 24,
        });
        if (videoSupport.supported) {
          return {
            container: 'webm',
            muxerVideoCodec: v.muxerCodec,
            muxerAudioCodec: 'A_OPUS',
            videoCodecString: v.codec,
            audioCodecString: 'opus',
            mimeType: 'video/webm',
            ext: 'webm',
          };
        }
      }
    }
  } catch {
    // Fall back to MediaRecorder
  }

  return null;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function buildZiiYouWatermarkCanvas(): HTMLCanvasElement | null {
  const measureCanvas = document.createElement('canvas');
  const mCtx = measureCanvas.getContext('2d');
  if (!mCtx) return null;

  const useZiiYou =
    typeof window === 'undefined' || !window.location.hostname.toLowerCase().includes('rapatonline');
  const firstPart = useZiiYou ? 'Zii ' : 'Rapat';
  const secondPart = useZiiYou ? 'You!' : 'Online';

  const fontSpec = '700 30px "Plus Jakarta Sans", Inter, system-ui, sans-serif';
  mCtx.font = fontSpec;
  const firstWidth = mCtx.measureText(firstPart).width;
  const secondWidth = mCtx.measureText(secondPart).width;

  const outH = 66;
  const textX = 66;
  const outW = Math.ceil(textX + firstWidth + secondWidth + 16);

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const ctx = outCanvas.getContext('2d');
  if (!ctx) return null;

  // Clean white pill badge so the purple + teal-green logo reads clearly over any video
  drawRoundedRectPath(ctx, 1, 1, outW - 2, outH - 2, 16);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(226, 232, 240, 0.95)';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Brand emblem (40x40 viewBox scaled to 44x44)
  ctx.save();
  ctx.translate(11, 11);
  ctx.scale(44 / 40, 44 / 40);

  drawRoundedRectPath(ctx, 0.5, 0.5, 39, 39, 9);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 1;
  ctx.stroke();

  if (useZiiYou) {
    const topGrad = ctx.createLinearGradient(4, 6, 36, 18);
    topGrad.addColorStop(0, '#5B6CF9');
    topGrad.addColorStop(1, '#7C5CFA');
    ctx.fillStyle = topGrad;
    ctx.beginPath();
    ctx.moveTo(8, 9);
    ctx.lineTo(32, 9);
    ctx.lineTo(20.5, 18.2);
    ctx.lineTo(8, 18.2);
    ctx.closePath();
    ctx.fill();

    const botGrad = ctx.createLinearGradient(4, 34, 36, 22);
    botGrad.addColorStop(0, '#3B9CE2');
    botGrad.addColorStop(0.55, '#2BB8B3');
    botGrad.addColorStop(1, '#34D399');
    ctx.fillStyle = botGrad;
    ctx.beginPath();
    ctx.moveTo(19.5, 21.8);
    ctx.lineTo(32, 21.8);
    ctx.lineTo(32, 31);
    ctx.lineTo(8, 31);
    ctx.closePath();
    ctx.fill();
  } else {
    const camGrad = ctx.createLinearGradient(4, 6, 36, 34);
    camGrad.addColorStop(0, '#6D5CE7');
    camGrad.addColorStop(1, '#2BB8B3');
    ctx.fillStyle = camGrad;
    drawRoundedRectPath(ctx, 7, 12, 17, 16, 4);
    ctx.fill();

    ctx.fillStyle = '#2BB8B3';
    ctx.beginPath();
    ctx.moveTo(25.5, 16.5);
    ctx.lineTo(33, 12.5);
    ctx.lineTo(33, 27.5);
    ctx.lineTo(25.5, 23.5);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.beginPath();
    ctx.arc(15.5, 20, 2.8, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // Wordmark
  ctx.font = fontSpec;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const textY = outH / 2 + 1;
  ctx.fillStyle = '#0F172A';
  ctx.fillText(firstPart, textX, textY);
  ctx.fillStyle = '#6D5CE7';
  ctx.fillText(secondPart, textX + firstWidth, textY);

  return outCanvas;
}

export function useMeetingRecorder(inputs: RecordingInputs) {
  const [isRecording, setIsRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [recordings, setRecordings] = useState<RecordedClip[]>([]);
  const [recorderError, setRecorderError] = useState<string | null>(null);
  const [autoStoppedNotice, setAutoStoppedNotice] = useState<string | null>(null);

  const inputsRef = useRef(inputs);
  inputsRef.current = inputs;

  const recordingsRef = useRef<RecordedClip[]>(recordings);
  recordingsRef.current = recordings;

  const stopHandlerRef = useRef<(() => void) | null>(null);
  const autoStoppedRef = useRef<boolean>(false);
  const rafRef = useRef<number>(0);
  const intervalRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const startTimeRef = useRef<number>(0);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const mixerDestRef = useRef<MediaStreamAudioDestinationNode | null>(null);
  const connectedAudioSourcesRef = useRef<
    Map<string, { node: MediaStreamAudioSourceNode; trackKey: string }>
  >(new Map());
  const videoElementsRef = useRef<Map<string, HTMLVideoElement>>(new Map());
  const snapshotImgRef = useRef<{ url: string; img: HTMLImageElement } | null>(null);
  const relayImgRef = useRef<{ url: string; img: HTMLImageElement; readyImg: HTMLImageElement | null } | null>(null);
  const docImgRef = useRef<{ url: string; img: HTMLImageElement } | null>(null);
  const watermarkCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const ensureWatermarkLoaded = useCallback((): Promise<void> => {
    if (!watermarkCanvasRef.current) {
      try {
        watermarkCanvasRef.current = buildZiiYouWatermarkCanvas();
      } catch {
        // Ignore canvas creation errors
      }
    }
    return Promise.resolve();
  }, []);

  useEffect(() => {
    void ensureWatermarkLoaded();
  }, [ensureWatermarkLoaded]);

  // Hydrate persisted recordings (24h retention) from IndexedDB on startup & auto-expire
  useEffect(() => {
    let active = true;
    void loadValidStoredRecordings().then((stored) => {
      if (!active || stored.length === 0) return;
      setRecordings((prev) => {
        const existingIds = new Set(prev.map((r) => r.id));
        const hydrated: RecordedClip[] = [];
        for (const item of stored) {
          if (existingIds.has(item.id)) continue;
          const url = URL.createObjectURL(item.cleanBlob);
          const watermarkedUrl =
            item.watermarkedBlob && item.watermarkedBlob.size > 0
              ? URL.createObjectURL(item.watermarkedBlob)
              : undefined;
          hydrated.push({
            id: item.id,
            roomCode: item.roomCode,
            url,
            watermarkedUrl,
            filename: item.filename,
            durationSec: item.durationSec,
            createdAt: item.createdAt,
            expiresAt: item.expiresAt,
            autoStopped: item.autoStopped,
            sizeBytes: item.sizeBytes,
            watermarkedSizeBytes: item.watermarkedSizeBytes,
            mimeType: item.mimeType,
          });
        }
        return hydrated.length > 0 ? [...prev, ...hydrated].sort((a, b) => b.createdAt - a.createdAt) : prev;
      });
    });

    const pruneInterval = window.setInterval(() => {
      const now = Date.now();
      setRecordings((prev) => {
        const hasExpired = prev.some((r) => r.expiresAt && r.expiresAt <= now);
        if (!hasExpired) return prev;
        const kept: RecordedClip[] = [];
        for (const r of prev) {
          if (r.expiresAt && r.expiresAt <= now) {
            URL.revokeObjectURL(r.url);
            if (r.watermarkedUrl) URL.revokeObjectURL(r.watermarkedUrl);
            void deleteStoredRecording(r.id);
          } else {
            kept.push(r);
          }
        }
        return kept;
      });
    }, 60_000);

    return () => {
      active = false;
      window.clearInterval(pruneInterval);
    };
  }, []);

  const getOrCreateVideoEl = useCallback((key: string, stream: MediaStream): HTMLVideoElement => {
    let vid = videoElementsRef.current.get(key);
    if (!vid) {
      vid = document.createElement('video');
      vid.muted = true;
      vid.playsInline = true;
      vid.autoplay = true;
      videoElementsRef.current.set(key, vid);
    }
    if (vid.srcObject !== stream) {
      vid.srcObject = stream;
      vid.play().catch(() => undefined);
    }
    return vid;
  }, []);

  const syncAudioSources = useCallback(() => {
    const audioCtx = audioCtxRef.current;
    const dest = mixerDestRef.current;
    if (!audioCtx || !dest) return;

    const current = inputsRef.current;
    const activeEntries = new Map<string, { tracks: MediaStreamTrack[]; trackKey: string }>();

    const localAudioTracks = current.localStream
      ? current.localStream.getAudioTracks().filter((t) => t.enabled && t.readyState === 'live')
      : [];
    if (current.localMicOn !== false && localAudioTracks.length > 0) {
      activeEntries.set('local-mic', {
        tracks: localAudioTracks,
        trackKey: localAudioTracks.map((t) => t.id).sort().join('|'),
      });
    }
    const localScreenAudio = current.localScreenStream
      ? current.localScreenStream.getAudioTracks().filter((t) => t.readyState === 'live')
      : [];
    if (localScreenAudio.length > 0) {
      activeEntries.set('local-screen', {
        tracks: localScreenAudio,
        trackKey: localScreenAudio.map((t) => t.id).sort().join('|'),
      });
    }
    for (const [peerId, stream] of current.remoteStreams.entries()) {
      const participant = current.participants.find((p) => p.id === peerId);
      if (participant && !participant.micOn) continue;
      const tracks = stream.getAudioTracks().filter((t) => t.readyState === 'live' && t.enabled);
      if (tracks.length > 0) {
        activeEntries.set(`remote-${peerId}`, {
          tracks,
          trackKey: tracks.map((t) => t.id).sort().join('|'),
        });
      }
    }
    for (const [peerId, stream] of current.remoteScreenStreams.entries()) {
      const tracks = stream.getAudioTracks().filter((t) => t.readyState === 'live');
      if (tracks.length > 0) {
        activeEntries.set(`remote-screen-${peerId}`, {
          tracks,
          trackKey: tracks.map((t) => t.id).sort().join('|'),
        });
      }
    }

    // Disconnect removed or replaced tracks
    for (const [key, entry] of connectedAudioSourcesRef.current.entries()) {
      const next = activeEntries.get(key);
      if (!next || next.trackKey !== entry.trackKey) {
        try {
          entry.node.disconnect();
        } catch {
          // ignore
        }
        connectedAudioSourcesRef.current.delete(key);
      }
    }

    // Connect newly active or replaced tracks
    for (const [key, entry] of activeEntries.entries()) {
      if (!connectedAudioSourcesRef.current.has(key)) {
        try {
          const audioOnlyStream = new MediaStream(entry.tracks);
          const src = audioCtx.createMediaStreamSource(audioOnlyStream);
          src.connect(dest);
          connectedAudioSourcesRef.current.set(key, { node: src, trackKey: entry.trackKey });
        } catch {
          // ignore
        }
      }
    }
  }, []);

  const drawContained = (
    ctx: CanvasRenderingContext2D,
    source: HTMLVideoElement | HTMLImageElement,
    srcW: number,
    srcH: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): { x: number; y: number; w: number; h: number } | null => {
    if (!srcW || !srcH) return null;
    const scale = Math.min(dw / srcW, dh / srcH);
    const w = srcW * scale;
    const h = srcH * scale;
    const x = dx + (dw - w) / 2;
    const y = dy + (dh - h) / 2;
    ctx.drawImage(source, x, y, w, h);
    return { x, y, w, h };
  };

  const stopRecording = useCallback((reason: 'manual' | 'auto-limit' | 'leave' = 'manual') => {
    if (reason === 'auto-limit') {
      autoStoppedRef.current = true;
    }
    const hadActiveRecording = Boolean(stopHandlerRef.current);
    if (stopHandlerRef.current) {
      const fn = stopHandlerRef.current;
      stopHandlerRef.current = null;
      fn();
    }
    if (hadActiveRecording) {
      inputsRef.current.onRecordingStateSound?.('stop');
    }
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    if (intervalRef.current !== null) {
      window.clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    for (const vid of videoElementsRef.current.values()) {
      vid.pause();
      vid.srcObject = null;
    }
    videoElementsRef.current.clear();
    setIsRecording(false);
  }, []);

  const startRecording = useCallback(async () => {
    setRecorderError(null);
    setAutoStoppedNotice(null);
    autoStoppedRef.current = false;

    try {
      await Promise.race([
        ensureWatermarkLoaded(),
        new Promise<void>((resolve) => window.setTimeout(resolve, 600)),
      ]);
      const ultraLowRam = isUltraLowRamDevice();
      const canvas = document.createElement('canvas');
      canvas.width = ultraLowRam ? 960 : 1280;
      canvas.height = ultraLowRam ? 540 : 720;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        setRecorderError(
          tr(
            inputsRef.current.lang ?? 'id',
            'Gagal membuat kanvas rekaman.',
            'Failed to create recording canvas.',
          ),
        );
        return;
      }

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      let audioCtx: AudioContext;
      try {
        audioCtx = new AudioCtx({ sampleRate: 48000 });
      } catch {
        audioCtx = new AudioCtx();
      }
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume();
      }
      const mixerDest = audioCtx.createMediaStreamDestination();
      mixerDest.channelCount = 2;
      mixerDest.channelCountMode = 'explicit';
      audioCtxRef.current = audioCtx;
      mixerDestRef.current = mixerDest;
      connectedAudioSourcesRef.current.clear();

      // Add subtle silent oscillator so audio stream runs continuously even when all mics are muted
      const silentGain = audioCtx.createGain();
      silentGain.gain.value = 0;
      const osc = audioCtx.createOscillator();
      osc.connect(silentGain);
      silentGain.connect(mixerDest);
      osc.start();

      syncAudioSources();

      const drawParticipantTile = (
        tile: RecorderTile,
        x: number,
        y: number,
        w: number,
        h: number,
      ) => {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, y, w, h);
        ctx.clip();

        const hasLiveVideo =
          tile.camOn &&
          tile.stream &&
          tile.stream.getVideoTracks().some((t) => t.enabled && t.readyState === 'live');

        ctx.fillStyle = hasLiveVideo ? '#000000' : '#202020';
        ctx.fillRect(x, y, w, h);

        if (hasLiveVideo && tile.stream) {
          const vid = getOrCreateVideoEl(tile.key, tile.stream);
          if (vid.readyState >= 2) {
            drawContained(ctx, vid, vid.videoWidth, vid.videoHeight, x, y, w, h);
          }
        } else {
          const avatarRadius = Math.max(16, Math.min(w, h) * 0.22);
          ctx.fillStyle = '#2E2E2E';
          ctx.beginPath();
          ctx.arc(x + w / 2, y + h / 2 - 8, avatarRadius, 0, Math.PI * 2);
          ctx.fill();

          const initial = (tile.label || 'P').trim().charAt(0).toUpperCase();
          ctx.fillStyle = '#F5F5F5';
          ctx.font = `600 ${Math.max(14, Math.round(avatarRadius * 0.9))}px "Plus Jakarta Sans", sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(initial, x + w / 2, y + h / 2 - 7);
        }

        // Bottom-left participant name label
        const fontSize = w < 180 ? 11 : 13;
        ctx.font = `500 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
        const maxTextW = Math.max(24, w - 24);
        let label = tile.label || tr(inputsRef.current.lang ?? 'id', 'Peserta', 'Participant');
        if (ctx.measureText(label).width > maxTextW) {
          while (label.length > 1 && ctx.measureText(`${label}…`).width > maxTextW) {
            label = label.slice(0, -1);
          }
          label = `${label}…`;
        }
        const badgeW = Math.min(w - 12, ctx.measureText(label).width + 14);
        const badgeH = fontSize + 8;
        ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
        ctx.fillRect(x + 6, y + h - badgeH - 6, badgeW, badgeH);
        ctx.fillStyle = '#F5F5F5';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, x + 13, y + h - badgeH / 2 - 6);

        ctx.strokeStyle = '#323232';
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
        ctx.restore();
      };

      const drawZoomedPresentation = (
        stageX: number,
        stageY: number,
        stageW: number,
        stageH: number,
        source: HTMLVideoElement | HTMLImageElement,
        srcW: number,
        srcH: number,
        strokes: AnnotationStroke[],
        viewport: PresentationViewport,
      ) => {
        ctx.save();
        ctx.beginPath();
        ctx.rect(stageX, stageY, stageW, stageH);
        ctx.clip();

        ctx.fillStyle = '#090909';
        ctx.fillRect(stageX, stageY, stageW, stageH);

        if (srcW > 0 && srcH > 0) {
          const fitScale = Math.min(stageW / srcW, stageH / srcH);
          const baseW = srcW * fitScale;
          const baseH = srcH * fitScale;
          const cx = stageX + stageW / 2;
          const cy = stageY + stageH / 2;
          const vp = clampPresentationViewport(viewport);

          ctx.translate(cx + vp.offsetX * baseW, cy + vp.offsetY * baseH);
          ctx.scale(vp.scale, vp.scale);
          ctx.translate(-baseW / 2, -baseH / 2);

          ctx.drawImage(source, 0, 0, baseW, baseH);
          if (strokes.length > 0) {
            renderAnnotationStrokes(ctx, baseW, baseH, strokes);
          }
        }

        ctx.restore();

        ctx.strokeStyle = '#282828';
        ctx.lineWidth = 1;
        ctx.strokeRect(stageX + 0.5, stageY + 0.5, stageW - 1, stageH - 1);
      };

      const renderBaseSceneToCanvas = (): boolean => {
        const hasWatermark = Boolean(watermarkCanvasRef.current);
        const cur = inputsRef.current;
        syncAudioSources();

        // Dark Zoom charcoal backdrop
        ctx.fillStyle = '#111111';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const tiles: RecorderTile[] = [
          {
            key: 'local-cam',
            id: cur.localPeerId,
            label: cur.localName || tr(cur.lang ?? 'id', 'Anda', 'You'),
            camOn: cur.localCamOn,
            stream: cur.localStream,
          },
          ...cur.participants
            .filter((p) => p.id !== cur.localPeerId)
            .map((p) => ({
              key: `remote-cam-${p.id}`,
              id: p.id,
              label: p.name,
              camOn: p.camOn,
              stream: cur.remoteStreams.get(p.id) ?? null,
            })),
        ];

        const remoteScreenEntry = Array.from(cur.remoteScreenStreams.entries())[0];
        const activeScreenStream =
          cur.localScreenStream && cur.localScreenStream.getVideoTracks().some((t) => t.readyState === 'live')
            ? { key: 'local-screen', stream: cur.localScreenStream }
            : remoteScreenEntry && remoteScreenEntry[1].getVideoTracks().some((t) => t.readyState === 'live')
              ? { key: `remote-screen-${remoteScreenEntry[0]}`, stream: remoteScreenEntry[1] }
              : null;

        let presentationSource: {
          source: HTMLVideoElement | HTMLImageElement;
          w: number;
          h: number;
          scopeKey: string;
        } | null = null;
        let hasPresentation = false;

        if (activeScreenStream) {
          hasPresentation = true;
          const vid = getOrCreateVideoEl(activeScreenStream.key, activeScreenStream.stream);
          if (vid.readyState >= 2 && vid.videoWidth > 0 && vid.videoHeight > 0) {
            presentationSource = {
              source: vid,
              w: vid.videoWidth,
              h: vid.videoHeight,
              scopeKey: 'screen',
            };
          }
        } else if (cur.relayedScreen) {
          hasPresentation = true;
          const url = cur.relayedScreen.dataUrl;
          if (!relayImgRef.current || relayImgRef.current.url !== url) {
            const img = new Image();
            const prevReady = relayImgRef.current?.readyImg ?? null;
            img.src = url;
            relayImgRef.current = { url, img, readyImg: prevReady };
          }
          const holder = relayImgRef.current;
          if (holder.img.complete && holder.img.naturalWidth > 0) {
            holder.readyImg = holder.img;
          }
          const img = holder.readyImg ?? holder.img;
          if (img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
            presentationSource = {
              source: img,
              w: img.naturalWidth,
              h: img.naturalHeight,
              scopeKey: 'screen',
            };
          }
        } else if (cur.sharedDocument) {
          hasPresentation = true;
          const doc = cur.sharedDocument;
          const pageUrl = `/api/rooms/${encodeURIComponent(cur.roomCode)}/document/${encodeURIComponent(doc.id)}/page/${doc.currentPage}?peerId=${encodeURIComponent(cur.localPeerId)}`;
          if (!docImgRef.current || docImgRef.current.url !== pageUrl) {
            const img = new Image();
            img.src = pageUrl;
            docImgRef.current = { url: pageUrl, img };
          }
          const img = docImgRef.current.img;
          if (img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
            presentationSource = {
              source: img,
              w: img.naturalWidth,
              h: img.naturalHeight,
              scopeKey: `doc:${doc.id}:${doc.currentPage}`,
            };
          }
        } else if (cur.sharedSnapshot) {
          hasPresentation = true;
          if (!snapshotImgRef.current || snapshotImgRef.current.url !== cur.sharedSnapshot.dataUrl) {
            const img = new Image();
            img.src = cur.sharedSnapshot.dataUrl;
            snapshotImgRef.current = { url: cur.sharedSnapshot.dataUrl, img };
          }
          const img = snapshotImgRef.current.img;
          if (img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
            presentationSource = {
              source: img,
              w: img.naturalWidth,
              h: img.naturalHeight,
              scopeKey: `snapshot:${cur.sharedSnapshot.id}`,
            };
          }
        }

        if (hasPresentation) {
          const pad = 16;
          const gap = 12;

          let stageX = pad;
          let stageY = pad;
          let stageW = canvas.width - pad * 2;
          let stageH = canvas.height - pad * 2;

          if (cur.effectiveLayout === 'side-by-side') {
            stageW = Math.round((canvas.width - pad * 2 - gap) * 0.74);
            const colX = stageX + stageW + gap;
            const colW = canvas.width - pad - colX;
            const colY = pad;
            const colH = canvas.height - pad * 2;

            const visibleTiles = tiles.slice(0, 5);
            const tileGap = 10;
            const maxTileH = Math.round(colW * 0.62);
            const fittedTileH = Math.floor(
              (colH - tileGap * Math.max(0, visibleTiles.length - 1)) / Math.max(1, visibleTiles.length),
            );
            const tileH = Math.max(48, Math.min(maxTileH, fittedTileH));

            visibleTiles.forEach((tile, idx) => {
              drawParticipantTile(tile, colX, colY + idx * (tileH + tileGap), colW, tileH);
            });
          } else {
            const stripH = 122;
            const stripW = canvas.width - pad * 2;
            const visibleTiles = tiles.slice(0, 6);
            const tileGap = 10;
            const tileW = Math.min(
              205,
              Math.floor((stripW - tileGap * Math.max(0, visibleTiles.length - 1)) / Math.max(1, visibleTiles.length)),
            );
            const totalStripUsed =
              visibleTiles.length * tileW + Math.max(0, visibleTiles.length - 1) * tileGap;
            const startX = pad + Math.max(0, (stripW - totalStripUsed) / 2);

            visibleTiles.forEach((tile, idx) => {
              drawParticipantTile(tile, startX + idx * (tileW + tileGap), pad, tileW, stripH);
            });

            stageY = pad + stripH + gap;
            stageH = canvas.height - pad - stageY;
          }

          if (presentationSource) {
            const scopedStrokes = cur.annotations.filter((s) => s.scopeKey === presentationSource.scopeKey);
            drawZoomedPresentation(
              stageX,
              stageY,
              stageW,
              stageH,
              presentationSource.source,
              presentationSource.w,
              presentationSource.h,
              scopedStrokes,
              cur.presentationViewport,
            );
          } else {
            ctx.fillStyle = '#090909';
            ctx.fillRect(stageX, stageY, stageW, stageH);
            ctx.strokeStyle = '#282828';
            ctx.strokeRect(stageX + 0.5, stageY + 0.5, stageW - 1, stageH - 1);
          }
        } else {
          const speakerFeaturedTile =
            (cur.pinnedPeerId ? tiles.find((t) => t.id === cur.pinnedPeerId) : null) ??
            (cur.viewMode === 'speaker' ? tiles[tiles.length - 1] ?? tiles[0] : null);

          if (speakerFeaturedTile) {
            const pad = 20;
            const gap = 12;
            const remaining = tiles.filter((t) => t.id !== speakerFeaturedTile.id);
            let mainY = pad;

            if (remaining.length > 0) {
              const stripH = 126;
              const stripW = canvas.width - pad * 2;
              const visibleRem = remaining.slice(0, 6);
              const tileGap = 10;
              const tileW = Math.min(
                210,
                Math.floor(
                  (stripW - tileGap * Math.max(0, visibleRem.length - 1)) / Math.max(1, visibleRem.length),
                ),
              );
              const totalUsed = visibleRem.length * tileW + Math.max(0, visibleRem.length - 1) * tileGap;
              const startX = pad + Math.max(0, (stripW - totalUsed) / 2);

              visibleRem.forEach((tile, idx) => {
                drawParticipantTile(tile, startX + idx * (tileW + tileGap), pad, tileW, stripH);
              });

              mainY = pad + stripH + gap;
            }

            drawParticipantTile(
              speakerFeaturedTile,
              pad,
              mainY,
              canvas.width - pad * 2,
              canvas.height - pad - mainY,
            );
          } else {
            const count = tiles.length;
            const cols = count <= 1 ? 1 : count <= 4 ? 2 : 3;
            const rows = Math.ceil(count / cols);
            const gap = 14;
            const pad = 24;
            const cellW = (canvas.width - pad * 2 - gap * (cols - 1)) / cols;
            const cellH = (canvas.height - pad * 2 - gap * (rows - 1)) / rows;

            tiles.forEach((tile, idx) => {
              const c = idx % cols;
              const r = Math.floor(idx / cols);
              const x = pad + c * (cellW + gap);
              const y = pad + r * (cellH + gap);
              drawParticipantTile(tile, x, y, cellW, cellH);
            });
          }
        }

        return hasWatermark;
      };

      const drawWatermarkOnCanvas = (targetCtx: CanvasRenderingContext2D, targetCanvas: HTMLCanvasElement) => {
        const wmCanvas = watermarkCanvasRef.current;
        if (!wmCanvas || wmCanvas.width <= 0 || wmCanvas.height <= 0) return;
        const wmH = 33;
        const wmW = Math.round(wmH * (wmCanvas.width / wmCanvas.height));
        const wmX = targetCanvas.width - wmW - 20;
        const wmY = 16;
        targetCtx.save();
        targetCtx.globalAlpha = 0.92;
        targetCtx.shadowColor = 'rgba(15, 23, 42, 0.35)';
        targetCtx.shadowBlur = 8;
        targetCtx.shadowOffsetX = 0;
        targetCtx.shadowOffsetY = 2;
        targetCtx.drawImage(wmCanvas, wmX, wmY, wmW, wmH);
        targetCtx.restore();
      };

      const renderSceneToCanvas = (includeWatermark = false) => {
        renderBaseSceneToCanvas();
        if (includeWatermark) {
          drawWatermarkOnCanvas(ctx, canvas);
        }
      };

      const cleanupAudioGraph = () => {
        try {
          osc.stop();
          audioCtx.close().catch(() => undefined);
        } catch {
          // ignore
        }
        audioCtxRef.current = null;
        mixerDestRef.current = null;
        connectedAudioSourcesRef.current.clear();
      };

      const pushClip = (
        cleanBlob: Blob,
        watermarkedBlob: Blob | null,
        mimeType: string,
        ext: 'mp4' | 'webm',
      ) => {
        const url = URL.createObjectURL(cleanBlob);
        const watermarkedUrl =
          watermarkedBlob && watermarkedBlob.size > 0
            ? URL.createObjectURL(watermarkedBlob)
            : undefined;
        const createdAt = Date.now();
        const expiresAt = createdAt + RECORDING_RETENTION_MS;
        const durationSec = Math.max(1, Math.round((createdAt - startTimeRef.current) / 1000));
        const room = inputsRef.current.roomCode || 'ziiyou';
        const wasAutoStopped = autoStoppedRef.current;
        autoStoppedRef.current = false;
        const clipId = `${createdAt}-${Math.random().toString(36).slice(2, 6)}`;
        const filename = buildRecordingFilename({
          roomCode: room,
          meetingTitle: inputsRef.current.meetingTitle,
          createdAt,
          ext,
          existingFilenames: recordingsRef.current.map((r) => r.filename),
        });
        const clip: RecordedClip = {
          id: clipId,
          roomCode: room,
          url,
          watermarkedUrl,
          filename,
          durationSec,
          createdAt,
          expiresAt,
          autoStopped: wasAutoStopped,
          sizeBytes: cleanBlob.size,
          watermarkedSizeBytes: watermarkedBlob?.size,
          mimeType,
        };
        setRecordings((prev) => [clip, ...prev]);
        if (wasAutoStopped) {
          setAutoStoppedNotice(
            tr(
              inputsRef.current.lang ?? 'id',
              'Rekaman dihentikan otomatis setelah batas maksimal 60 menit dan disimpan selama 24 jam.',
              'Recording stopped automatically at the 60-minute limit and is saved for 24 hours.',
            ),
          );
        }
        void saveStoredRecording({
          id: clipId,
          roomCode: room,
          filename,
          durationSec,
          createdAt,
          expiresAt,
          autoStopped: wasAutoStopped,
          sizeBytes: cleanBlob.size,
          watermarkedSizeBytes: watermarkedBlob?.size,
          mimeType,
          cleanBlob,
          watermarkedBlob,
        });
      };

      const webCodecsChoice = await selectWebCodecsConfig(
        canvas.width,
        canvas.height,
        audioCtx.sampleRate,
      );

      if (webCodecsChoice) {
        // Primary path: WebCodecs + mp4-muxer (fastStart: 'in-memory') / webm-muxer
        // Produces both clean and Zii You!-watermarked progressive seekable files sharing 1 AudioEncoder
        let closed = false;
        let finalizing = false;

        const mp4Mod = webCodecsChoice.container === 'mp4' ? await import('mp4-muxer') : null;
        const webmMod = webCodecsChoice.container === 'webm' ? await import('webm-muxer') : null;

        const createMuxerPair = () => {
          if (mp4Mod) {
            const target = new mp4Mod.ArrayBufferTarget();
            const muxer = new mp4Mod.Muxer({
              target,
              video: {
                codec: webCodecsChoice.muxerVideoCodec as 'avc',
                width: canvas.width,
                height: canvas.height,
                frameRate: 24,
              },
              audio: {
                codec: webCodecsChoice.muxerAudioCodec as 'aac',
                numberOfChannels: 2,
                sampleRate: audioCtx.sampleRate,
              },
              fastStart: 'in-memory',
              firstTimestampBehavior: 'offset',
            });
            return { target, muxer };
          }
          const target = new webmMod!.ArrayBufferTarget();
          const muxer = new webmMod!.Muxer({
            target,
            video: {
              codec: webCodecsChoice.muxerVideoCodec as 'V_VP9' | 'V_VP8',
              width: canvas.width,
              height: canvas.height,
              frameRate: 24,
            },
            audio: {
              codec: webCodecsChoice.muxerAudioCodec as 'A_OPUS',
              numberOfChannels: 2,
              sampleRate: audioCtx.sampleRate,
            },
            firstTimestampBehavior: 'offset',
          });
          return { target, muxer };
        };

        const cleanPair = createMuxerPair();
        const logoPair = watermarkCanvasRef.current ? createMuxerPair() : null;

        const cleanVideoEncoder = new VideoEncoder({
          output: (chunk, meta) => {
            if (!closed) {
              cleanPair.muxer.addVideoChunk(chunk, meta);
            }
          },
          error: (err) => {
            setRecorderError(
              err?.message ||
                tr(
                  inputsRef.current.lang ?? 'id',
                  'Encoder video berhenti tiba-tiba.',
                  'Video encoder stopped unexpectedly.',
                ),
            );
          },
        });

        const videoEncoderConfig: VideoEncoderConfig = {
          codec: webCodecsChoice.videoCodecString,
          width: canvas.width,
          height: canvas.height,
          bitrate: 2_500_000,
          framerate: 24,
          latencyMode: 'quality',
          ...(webCodecsChoice.container === 'mp4' ? { avc: { format: 'avc' as const } } : {}),
        };
        cleanVideoEncoder.configure(videoEncoderConfig);

        let logoVideoEncoder: VideoEncoder | null = null;
        if (logoPair) {
          try {
            logoVideoEncoder = new VideoEncoder({
              output: (chunk, meta) => {
                if (!closed) {
                  logoPair.muxer.addVideoChunk(chunk, meta);
                }
              },
              error: () => {
                // Keep primary clean recording intact even if secondary encoder stops
                logoVideoEncoder = null;
              },
            });
            logoVideoEncoder.configure(videoEncoderConfig);
          } catch {
            logoVideoEncoder = null;
          }
        }

        const audioEncoder = new AudioEncoder({
          output: (chunk, meta) => {
            if (!closed) {
              cleanPair.muxer.addAudioChunk(chunk, meta);
              logoPair?.muxer.addAudioChunk(chunk, meta);
            }
          },
          error: (err) => {
            setRecorderError(
              err?.message ||
                tr(
                  inputsRef.current.lang ?? 'id',
                  'Encoder audio berhenti tiba-tiba.',
                  'Audio encoder stopped unexpectedly.',
                ),
            );
          },
        });

        audioEncoder.configure({
          codec: webCodecsChoice.audioCodecString,
          numberOfChannels: 2,
          sampleRate: audioCtx.sampleRate,
          bitrate: 128_000,
        });

        const startPerfMs = performance.now();
        let lastEncodedVideoUs = -45_000;
        let lastKeyFrameUs = -3_000_000;
        let cleanFrameCount = 0;
        let logoFrameCount = 0;

        const encodeCanvasFrame = () => {
          if (closed || finalizing) return;
          renderSceneToCanvas(false);

          const nowPerfMs = performance.now();
          const timestampUs = Math.max(lastEncodedVideoUs + 1000, Math.round((nowPerfMs - startPerfMs) * 1000));
          if (timestampUs - lastEncodedVideoUs < 40_000) return;
          if (cleanVideoEncoder.state !== 'configured' || cleanVideoEncoder.encodeQueueSize > 8) return;

          const isKeyFrame = cleanFrameCount === 0 || timestampUs - lastKeyFrameUs >= 2_000_000;
          if (isKeyFrame) {
            lastKeyFrameUs = timestampUs;
          }

          const cleanFrame = new VideoFrame(canvas, {
            timestamp: timestampUs,
            duration: 41_667,
          });
          try {
            cleanVideoEncoder.encode(cleanFrame, { keyFrame: isKeyFrame });
            lastEncodedVideoUs = timestampUs;
            cleanFrameCount += 1;
          } finally {
            cleanFrame.close();
          }

          if (
            logoVideoEncoder &&
            logoVideoEncoder.state === 'configured' &&
            logoVideoEncoder.encodeQueueSize <= 8
          ) {
            drawWatermarkOnCanvas(ctx, canvas);
            const logoFrame = new VideoFrame(canvas, {
              timestamp: timestampUs,
              duration: 41_667,
            });
            try {
              logoVideoEncoder.encode(logoFrame, { keyFrame: isKeyFrame || logoFrameCount === 0 });
              logoFrameCount += 1;
            } finally {
              logoFrame.close();
            }
          }
        };

        // Capture mixed audio PCM cleanly into AudioEncoder
        let audioReader: ReadableStreamDefaultReader<AudioData> | null = null;
        let scriptNode: ScriptProcessorNode | null = null;
        let scriptSource: MediaStreamAudioSourceNode | null = null;
        let scriptSilence: GainNode | null = null;

        const audioTrack = mixerDest.stream.getAudioTracks()[0];
        const ProcessorCtor = (
          window as unknown as {
            MediaStreamTrackProcessor?: new (init: { track: MediaStreamTrack }) => {
              readable: ReadableStream<AudioData>;
            };
          }
        ).MediaStreamTrackProcessor;

        if (audioTrack && ProcessorCtor) {
          const processor = new ProcessorCtor({ track: audioTrack });
          audioReader = processor.readable.getReader();

          void (async () => {
            try {
              while (!closed && !finalizing && audioReader) {
                const { done, value } = await audioReader.read();
                if (done || !value) break;
                try {
                  if (
                    !closed &&
                    !finalizing &&
                    audioEncoder.state === 'configured' &&
                    audioEncoder.encodeQueueSize < 24
                  ) {
                    audioEncoder.encode(value);
                  }
                } finally {
                  value.close();
                }
              }
            } catch {
              // reader closed on stop
            }
          })();
        } else {
          // Safari/fallback audio tap via ScriptProcessorNode -> planar AudioData
          scriptSource = audioCtx.createMediaStreamSource(mixerDest.stream);
          scriptNode = audioCtx.createScriptProcessor(2048, 2, 2);
          scriptSilence = audioCtx.createGain();
          scriptSilence.gain.value = 0;

          let totalSamples = 0;
          scriptNode.onaudioprocess = (ev) => {
            if (closed || finalizing || audioEncoder.state !== 'configured') return;
            const inputBuf = ev.inputBuffer;
            const frames = inputBuf.length;
            const channels = Math.min(2, inputBuf.numberOfChannels);
            const planar = new Float32Array(frames * 2);
            const ch0 = inputBuf.getChannelData(0);
            const ch1 = channels > 1 ? inputBuf.getChannelData(1) : ch0;
            planar.set(ch0, 0);
            planar.set(ch1, frames);

            const audioData = new AudioData({
              format: 'f32-planar',
              sampleRate: audioCtx.sampleRate,
              numberOfFrames: frames,
              numberOfChannels: 2,
              timestamp: Math.round((totalSamples * 1_000_000) / audioCtx.sampleRate),
              data: planar,
            });
            totalSamples += frames;
            try {
              audioEncoder.encode(audioData);
            } finally {
              audioData.close();
            }
          };

          scriptSource.connect(scriptNode);
          scriptNode.connect(scriptSilence);
          scriptSilence.connect(audioCtx.destination);
        }

        const rafLoop = () => {
          if (closed || finalizing) return;
          encodeCanvasFrame();
          rafRef.current = requestAnimationFrame(rafLoop);
        };
        rafRef.current = requestAnimationFrame(rafLoop);

        // Background fallback ensures frames still encode when tab isn't focused
        intervalRef.current = window.setInterval(() => {
          if (closed || finalizing) return;
          const nowUs = Math.round((performance.now() - startPerfMs) * 1000);
          if (nowUs - lastEncodedVideoUs >= 90_000) {
            encodeCanvasFrame();
          }
        }, 42);

        startTimeRef.current = Date.now();
        setElapsedSec(0);
        setIsRecording(true);
        inputsRef.current.onRecordingStateSound?.('start');

        stopHandlerRef.current = () => {
          if (finalizing) return;
          finalizing = true;
          void (async () => {
            try {
              if (audioReader) {
                await audioReader.cancel().catch(() => undefined);
              }
              if (scriptNode) {
                scriptNode.onaudioprocess = null;
                scriptNode.disconnect();
              }
              scriptSource?.disconnect();
              scriptSilence?.disconnect();

              if (cleanVideoEncoder.state === 'configured') {
                await cleanVideoEncoder.flush().catch(() => undefined);
              }
              if (logoVideoEncoder && logoVideoEncoder.state === 'configured') {
                await logoVideoEncoder.flush().catch(() => undefined);
              }
              if (audioEncoder.state === 'configured') {
                await audioEncoder.flush().catch(() => undefined);
              }
              closed = true;
              if (cleanVideoEncoder.state !== 'closed') cleanVideoEncoder.close();
              if (logoVideoEncoder && logoVideoEncoder.state !== 'closed') logoVideoEncoder.close();
              if (audioEncoder.state !== 'closed') audioEncoder.close();

              if (cleanFrameCount > 0) {
                cleanPair.muxer.finalize();
                const cleanBlob = new Blob([cleanPair.target.buffer], { type: webCodecsChoice.mimeType });
                let logoBlob: Blob | null = null;
                if (logoPair && logoFrameCount > 0) {
                  try {
                    logoPair.muxer.finalize();
                    const candidate = new Blob([logoPair.target.buffer], { type: webCodecsChoice.mimeType });
                    if (candidate.size > 0) {
                      logoBlob = candidate;
                    }
                  } catch {
                    logoBlob = null;
                  }
                }
                if (cleanBlob.size > 0) {
                  pushClip(cleanBlob, logoBlob, webCodecsChoice.mimeType, webCodecsChoice.ext);
                }
              }
            } catch (err) {
              setRecorderError(
                err instanceof Error
                  ? err.message
                  : tr(
                      inputsRef.current.lang ?? 'id',
                      'Gagal menyimpan file rekaman.',
                      'Failed to save recording file.',
                    ),
              );
            } finally {
              closed = true;
              cleanupAudioGraph();
            }
          })();
        };

        timerRef.current = window.setInterval(() => {
          const sec = Math.floor((Date.now() - startTimeRef.current) / 1000);
          setElapsedSec(sec);
          if (sec >= MAX_RECORDING_SECONDS) {
            stopRecording('auto-limit');
          }
        }, 500);
        return;
      }

      // Fallback path: MediaRecorder (prefer WebM + fixWebmDuration since Chrome MediaRecorder MP4 is unseekable fMP4)
      if (typeof MediaRecorder === 'undefined') {
        cleanupAudioGraph();
        setRecorderError(
          tr(
            inputsRef.current.lang ?? 'id',
            'Browser ini tidak mendukung perekaman video.',
            'This browser does not support video recording.',
          ),
        );
        return;
      }

      const hasWm = Boolean(watermarkCanvasRef.current);
      const logoCanvas = hasWm ? document.createElement('canvas') : null;
      if (logoCanvas) {
        logoCanvas.width = canvas.width;
        logoCanvas.height = canvas.height;
      }
      const logoCtx = logoCanvas ? logoCanvas.getContext('2d') : null;

      let fallbackStopped = false;
      const rafFallbackLoop = () => {
        if (fallbackStopped) return;
        renderSceneToCanvas(false);
        if (logoCanvas && logoCtx) {
          logoCtx.clearRect(0, 0, logoCanvas.width, logoCanvas.height);
          logoCtx.drawImage(canvas, 0, 0);
          drawWatermarkOnCanvas(logoCtx, logoCanvas);
        }
        if (!fallbackStopped) {
          rafRef.current = requestAnimationFrame(rafFallbackLoop);
        }
      };
      rafRef.current = requestAnimationFrame(rafFallbackLoop);

      const canvasStream = canvas.captureStream(24);
      const combinedStream = new MediaStream([
        ...canvasStream.getVideoTracks(),
        ...mixerDest.stream.getAudioTracks(),
      ]);

      const preferredTypes = [
        'video/webm;codecs=vp9,opus',
        'video/webm;codecs=vp8,opus',
        'video/webm',
        'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
        'video/mp4',
      ];
      const mimeType = preferredTypes.find((t) => MediaRecorder.isTypeSupported(t)) || '';
      const recorder = mimeType
        ? new MediaRecorder(combinedStream, { mimeType, videoBitsPerSecond: 2_500_000 })
        : new MediaRecorder(combinedStream);

      let logoCanvasStream: MediaStream | null = null;
      let logoRecorder: MediaRecorder | null = null;
      const logoChunks: Blob[] = [];
      if (logoCanvas && logoCtx) {
        try {
          logoCanvasStream = logoCanvas.captureStream(24);
          const logoCombined = new MediaStream([
            ...logoCanvasStream.getVideoTracks(),
            ...mixerDest.stream.getAudioTracks(),
          ]);
          logoRecorder = mimeType
            ? new MediaRecorder(logoCombined, { mimeType, videoBitsPerSecond: 2_500_000 })
            : new MediaRecorder(logoCombined);
          logoRecorder.ondataavailable = (e) => {
            if (e.data && e.data.size > 0) logoChunks.push(e.data);
          };
        } catch {
          logoCanvasStream?.getTracks().forEach((t) => t.stop());
          logoCanvasStream = null;
          logoRecorder = null;
        }
      }

      const chunks: Blob[] = [];
      startTimeRef.current = Date.now();
      setElapsedSec(0);

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          chunks.push(e.data);
        }
      };

      const logoStopPromise = logoRecorder
        ? new Promise<Blob | null>((resolve) => {
            logoRecorder!.onstop = async () => {
              const rawType = logoRecorder!.mimeType || mimeType || 'video/webm';
              const isMp4 = rawType.toLowerCase().includes('mp4');
              let blob = new Blob(logoChunks, { type: rawType });
              if (!isMp4 && rawType.toLowerCase().includes('webm') && blob.size > 0) {
                try {
                  const { default: fixWebmDuration } = await import('webm-duration-fix');
                  blob = await fixWebmDuration(blob);
                } catch {
                  // Keep raw blob if EBML fix fails
                }
              }
              resolve(blob.size > 0 ? blob : null);
            };
            logoRecorder!.onerror = () => resolve(null);
          })
        : Promise.resolve(null);

      recorder.onstop = async () => {
        fallbackStopped = true;
        const rawType = recorder.mimeType || mimeType || 'video/webm';
        const isMp4 = rawType.toLowerCase().includes('mp4');
        let cleanBlob = new Blob(chunks, { type: rawType });

        if (!isMp4 && rawType.toLowerCase().includes('webm') && cleanBlob.size > 0) {
          try {
            const { default: fixWebmDuration } = await import('webm-duration-fix');
            cleanBlob = await fixWebmDuration(cleanBlob);
          } catch {
            // Keep raw blob if EBML fix fails
          }
        }

        const logoBlob = await logoStopPromise;
        pushClip(cleanBlob, logoBlob, cleanBlob.type || rawType, isMp4 ? 'mp4' : 'webm');
        cleanupAudioGraph();
        canvasStream.getTracks().forEach((t) => t.stop());
        logoCanvasStream?.getTracks().forEach((t) => t.stop());
      };

      stopHandlerRef.current = () => {
        fallbackStopped = true;
        if (recorder.state !== 'inactive') {
          recorder.stop();
        }
        if (logoRecorder && logoRecorder.state !== 'inactive') {
          logoRecorder.stop();
        }
      };

      // Do not pass timeslice for MP4 so Safari emits a single non-fragmented progressive moov
      if ((mimeType || '').toLowerCase().includes('mp4')) {
        recorder.start();
        logoRecorder?.start();
      } else {
        recorder.start(1000);
        logoRecorder?.start(1000);
      }
      setIsRecording(true);
      inputsRef.current.onRecordingStateSound?.('start');

      timerRef.current = window.setInterval(() => {
        const sec = Math.floor((Date.now() - startTimeRef.current) / 1000);
        setElapsedSec(sec);
        if (sec >= MAX_RECORDING_SECONDS) {
          stopRecording('auto-limit');
        }
      }, 500);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : tr(
              inputsRef.current.lang ?? 'id',
              'Gagal memulai perekaman.',
              'Failed to start recording.',
            );
      setRecorderError(msg);
      stopRecording();
    }
  }, [ensureWatermarkLoaded, getOrCreateVideoEl, stopRecording, syncAudioSources]);

  const deleteRecording = useCallback((id: string) => {
    setRecordings((prev) => {
      const target = prev.find((r) => r.id === id);
      if (target) {
        URL.revokeObjectURL(target.url);
        if (target.watermarkedUrl) {
          URL.revokeObjectURL(target.watermarkedUrl);
        }
      }
      return prev.filter((r) => r.id !== id);
    });
    void deleteStoredRecording(id);
  }, []);

  const clearAutoStoppedNotice = useCallback(() => {
    setAutoStoppedNotice(null);
  }, []);

  useEffect(() => {
    return () => {
      if (stopHandlerRef.current) {
        stopHandlerRef.current();
        stopHandlerRef.current = null;
      }
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (intervalRef.current !== null) window.clearInterval(intervalRef.current);
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
      for (const vid of videoElementsRef.current.values()) {
        vid.pause();
        vid.srcObject = null;
      }
      videoElementsRef.current.clear();
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        audioCtxRef.current.close().catch(() => undefined);
      }
    };
  }, []);

  return {
    isRecording,
    elapsedSec,
    maxRecordingSeconds: MAX_RECORDING_SECONDS,
    recordings,
    recorderError,
    autoStoppedNotice,
    clearAutoStoppedNotice,
    audioCtxRef,
    mixerDestRef,
    startRecording,
    stopRecording,
    deleteRecording,
  };
}
