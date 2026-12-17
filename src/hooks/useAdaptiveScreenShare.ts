import { useEffect, useRef, useState } from 'react';
import type { ScreenQualityTier } from '../types';
import { isUltraLowRamDevice } from '../utils/deviceTier';

export interface AdaptiveRelayFramePayload {
  dataUrl: string;
  width: number;
  height: number;
  fpsMode: 'static' | 'motion';
}

interface UseAdaptiveScreenShareOptions {
  rawScreenStream: MediaStream | null;
  relayMode: boolean;
  qualityTier: ScreenQualityTier;
  onSendRelayFrame: (payload: AdaptiveRelayFramePayload) => boolean;
  onStopRelay: () => void;
}

const SAMPLE_W = 48;
const SAMPLE_H = 27;

function computeScaledDimensions(srcW: number, srcH: number, tier: ScreenQualityTier): { w: number; h: number } {
  const safeW = Math.max(2, srcW);
  const safeH = Math.max(2, srcH);
  const shortSide = Math.min(safeW, safeH);
  const targetShort = tier === '720p' ? 720 : tier === '480p' ? 480 : 360;

  let scale = shortSide > targetShort ? targetShort / shortSide : 1;
  // Also cap extreme 4K long-side widths so 16:9 stays crisp ~1280x720 at 720p tier
  const maxLong = tier === '720p' ? 1280 : tier === '480p' ? 854 : 640;
  const longSide = Math.max(safeW, safeH);
  if (longSide * scale > maxLong) {
    scale = maxLong / longSide;
  }

  const w = Math.max(2, Math.round((safeW * scale) / 2) * 2);
  const h = Math.max(2, Math.round((safeH * scale) / 2) * 2);
  return { w, h };
}

export function useAdaptiveScreenShare({
  rawScreenStream,
  relayMode,
  qualityTier,
  onSendRelayFrame,
  onStopRelay,
}: UseAdaptiveScreenShareOptions) {
  const [adaptiveP2PStream, setAdaptiveP2PStream] = useState<MediaStream | null>(null);
  const [isScreenMoving, setIsScreenMoving] = useState(true);
  const [currentFps, setCurrentFps] = useState<number>(25);

  const qualityTierRef = useRef<ScreenQualityTier>(qualityTier);
  qualityTierRef.current = qualityTier;
  const relayModeRef = useRef<boolean>(relayMode);
  relayModeRef.current = relayMode;
  const sendRelayRef = useRef(onSendRelayFrame);
  sendRelayRef.current = onSendRelayFrame;
  const stopRelayRef = useRef(onStopRelay);
  stopRelayRef.current = onStopRelay;

  const rawVideoTrack = rawScreenStream?.getVideoTracks().find((t) => t.readyState === 'live') ?? null;
  const rawTrackId = rawVideoTrack?.id ?? '';

  useEffect(() => {
    if (!rawScreenStream || !rawVideoTrack) {
      setAdaptiveP2PStream((prev) => {
        prev?.getVideoTracks().forEach((t) => t.stop());
        return null;
      });
      setIsScreenMoving(false);
      setCurrentFps(0);
      stopRelayRef.current();
      return;
    }

    let disposed = false;
    let timerId: number | null = null;
    let captureVideoTrack: MediaStreamTrack | null = null;

    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.autoplay = true;
    video.srcObject = new MediaStream([rawVideoTrack]);

    const outCanvas = document.createElement('canvas');
    const outCtx = outCanvas.getContext('2d', { alpha: false });

    const motionCanvas = document.createElement('canvas');
    motionCanvas.width = SAMPLE_W;
    motionCanvas.height = SAMPLE_H;
    const motionCtx = motionCanvas.getContext('2d', { willReadFrequently: true });

    let prevPixels: Uint8ClampedArray | null = null;
    let lastEmitAt = 0;
    let lastMotionAt = performance.now();
    let lastMovingState = true;
    let settledAfterStop = false;
    let lastRelayForceAt = 0;
    let curW = 0;
    let curH = 0;

    setIsScreenMoving(true);
    setCurrentFps(25);

    const start = async () => {
      await video.play().catch(() => undefined);
      if (disposed) return;

      await new Promise<void>((resolve) => {
        if (video.readyState >= 2 && video.videoWidth > 0) {
          resolve();
          return;
        }
        const onReady = () => {
          if (video.videoWidth > 0) {
            video.removeEventListener('loadeddata', onReady);
            video.removeEventListener('canplay', onReady);
            resolve();
          }
        };
        video.addEventListener('loadeddata', onReady);
        video.addEventListener('canplay', onReady);
        window.setTimeout(resolve, 400);
      });

      if (disposed) return;

      if (!relayModeRef.current && typeof outCanvas.captureStream === 'function') {
        const initDims = computeScaledDimensions(
          video.videoWidth || 1280,
          video.videoHeight || 720,
          qualityTierRef.current,
        );
        curW = initDims.w;
        curH = initDims.h;
        outCanvas.width = curW;
        outCanvas.height = curH;
        if (outCtx && video.readyState >= 2 && video.videoWidth > 0) {
          outCtx.drawImage(video, 0, 0, curW, curH);
        }

        // Capture manual stream (0 fps + requestFrame) only when requestFrame is genuinely supported
        const captured = outCanvas.captureStream(0);
        const track = captured.getVideoTracks()[0];
        const supportsRequestFrame =
          Boolean(track) &&
          typeof (track as MediaStreamTrack & { requestFrame?: unknown }).requestFrame === 'function';

        if (track && supportsRequestFrame) {
          if ('contentHint' in track) {
            try {
              track.contentHint = 'detail';
            } catch {
              // ignore
            }
          }
          captureVideoTrack = track;
          const reqFrame = (track as MediaStreamTrack & { requestFrame?: () => void }).requestFrame;
          try {
            reqFrame?.call(track);
          } catch {
            // ignore
          }
          const combined = new MediaStream([track, ...rawScreenStream.getAudioTracks()]);
          setAdaptiveP2PStream(combined);
        } else {
          track?.stop();
          setAdaptiveP2PStream(rawScreenStream);
        }
      } else if (relayModeRef.current) {
        // Relay mode sends video via server; audio tracks stay available for WebRTC if tab audio was shared
        const audioTracks = rawScreenStream.getAudioTracks();
        setAdaptiveP2PStream(audioTracks.length > 0 ? new MediaStream(audioTracks) : null);
      } else {
        setAdaptiveP2PStream(rawScreenStream);
      }

      const tick = () => {
        if (disposed) return;
        if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0 || !outCtx || !motionCtx) {
          return;
        }

        const now = performance.now();
        motionCtx.drawImage(video, 0, 0, SAMPLE_W, SAMPLE_H);
        const curSample = motionCtx.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data;

        let changedSamples = 0;
        let subtleSamples = 0;

        if (!prevPixels) {
          changedSamples = SAMPLE_W * SAMPLE_H;
          prevPixels = new Uint8ClampedArray(curSample);
        } else {
          for (let i = 0; i < curSample.length; i += 4) {
            const diff =
              Math.abs(curSample[i] - prevPixels[i]) +
              Math.abs(curSample[i + 1] - prevPixels[i + 1]) +
              Math.abs(curSample[i + 2] - prevPixels[i + 2]);
            if (diff > 22) {
              changedSamples += 1;
            } else if (diff > 8) {
              subtleSamples += 1;
            }
          }
        }

        const significantMotion = changedSamples >= 3;
        const microChange = changedSamples >= 1 || subtleSamples >= 5;

        if (significantMotion) {
          lastMotionAt = now;
          settledAfterStop = false;
        }

        const movingNow = now - lastMotionAt <= 1200;
        if (movingNow !== lastMovingState) {
          lastMovingState = movingNow;
          setIsScreenMoving(movingNow);
        }

        const tier = qualityTierRef.current;
        const targetMotionIntervalMs =
          relayModeRef.current
            ? tier === '720p'
              ? 60 // ~16 fps relay while moving
              : tier === '480p'
                ? 80
                : 115
            : tier === '720p'
              ? 40 // ~25 fps P2P while moving
              : tier === '480p'
                ? 66 // 15 fps
                : 100; // 10 fps
        const staticIntervalMs = microChange ? 200 : 1000; // 5 fps subtle, 1 fps idle keepalive for reconnecting peers

        const requiredInterval = movingNow ? targetMotionIntervalMs : staticIntervalMs;
        if (lastEmitAt > 0 && now - lastEmitAt < requiredInterval) {
          return;
        }

        // Update canvas resolution dynamically to match 720p / 480p / 360p tier
        const nextDims = computeScaledDimensions(video.videoWidth, video.videoHeight, tier);
        if (nextDims.w !== curW || nextDims.h !== curH) {
          curW = nextDims.w;
          curH = nextDims.h;
          outCanvas.width = curW;
          outCanvas.height = curH;
        }

        if (relayModeRef.current) {
          const needInitial = lastEmitAt === 0;
          const needSettle = !movingNow && !settledAfterStop;
          const needKeepalive = !movingNow && now - lastRelayForceAt >= 4000;
          if (!needInitial && !significantMotion && !microChange && !needSettle && !needKeepalive) {
            return;
          }
          if (needSettle) settledAfterStop = true;

          prevPixels.set(curSample);
          outCtx.drawImage(video, 0, 0, curW, curH);

          const jpegQuality = tier === '720p' ? 0.78 : tier === '480p' ? 0.68 : 0.56;
          let dataUrl = outCanvas.toDataURL('image/webp', jpegQuality);
          if (!dataUrl.startsWith('data:image/webp')) {
            dataUrl = outCanvas.toDataURL('image/jpeg', jpegQuality);
          }

          const sent = sendRelayRef.current({
            dataUrl,
            width: curW,
            height: curH,
            fpsMode: movingNow ? 'motion' : 'static',
          });
          if (sent) {
            lastEmitAt = now;
            lastRelayForceAt = now;
            setCurrentFps(movingNow ? Math.round(1000 / targetMotionIntervalMs) : microChange ? 5 : 1);
          }
          return;
        }

        // P2P Adaptive Mode: draw frame onto captured canvas & trigger requestFrame (if supported)
        prevPixels.set(curSample);
        outCtx.drawImage(video, 0, 0, curW, curH);
        const captTrack = captureVideoTrack as (MediaStreamTrack & { requestFrame?: () => void }) | null;
        if (captTrack && typeof captTrack.requestFrame === 'function') {
          captTrack.requestFrame();
        }
        lastEmitAt = now;
        setCurrentFps(movingNow ? Math.round(1000 / targetMotionIntervalMs) : microChange ? 5 : 1);
      };

      // Use setInterval (~38ms = up to 25fps normally, ~70ms = ~14fps on 2GB RAM) so capture stays smooth without hogging weak CPUs
      const pollMs = isUltraLowRamDevice() ? 70 : 38;
      timerId = window.setInterval(tick, pollMs);
      tick();
    };

    void start();

    return () => {
      disposed = true;
      if (timerId !== null) window.clearInterval(timerId);
      video.pause();
      video.srcObject = null;
      outCanvas.width = 0;
      outCanvas.height = 0;
      motionCanvas.width = 0;
      motionCanvas.height = 0;
      prevPixels = null;
      if (captureVideoTrack) {
        captureVideoTrack.stop();
      }
      if (relayMode) {
        stopRelayRef.current();
      }
      setAdaptiveP2PStream(null);
    };
  }, [rawScreenStream, rawTrackId, relayMode]);

  return {
    adaptiveP2PStream,
    isScreenMoving,
    currentFps,
  };
}
