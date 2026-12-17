import { useEffect, useRef, useState } from 'react';
import type { ImageSegmenter } from '@mediapipe/tasks-vision';
import type { CameraAspectRatio, VirtualBgMode } from '../types';
import { isUltraLowRamDevice } from '../utils/deviceTier';

const MODEL_ASSET_URL =
  'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite';

let segmenterPromise: Promise<ImageSegmenter> | null = null;

async function getOrCreateSegmenter(): Promise<ImageSegmenter> {
  if (!segmenterPromise) {
    segmenterPromise = (async () => {
      const { FilesetResolver, ImageSegmenter: SegmenterCtor } = await import('@mediapipe/tasks-vision');
      const vision = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
      try {
        return await SegmenterCtor.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: MODEL_ASSET_URL,
            delegate: 'GPU',
          },
          runningMode: 'VIDEO',
          outputConfidenceMasks: true,
          outputCategoryMask: false,
        });
      } catch {
        return await SegmenterCtor.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: MODEL_ASSET_URL,
            delegate: 'CPU',
          },
          runningMode: 'VIDEO',
          outputConfidenceMasks: true,
          outputCategoryMask: false,
        });
      }
    })().catch((err) => {
      segmenterPromise = null;
      throw err;
    });
  }
  return segmenterPromise;
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  targetW: number,
  targetH: number,
  mirror = false,
): void {
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  if (!srcW || !srcH) return;

  const scale = Math.max(targetW / srcW, targetH / srcH);
  const drawW = srcW * scale;
  const drawH = srcH * scale;
  const dx = (targetW - drawW) / 2;
  const dy = (targetH - drawH) / 2;

  if (mirror) {
    ctx.save();
    ctx.translate(targetW, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(img, dx, dy, drawW, drawH);
    ctx.restore();
  } else {
    ctx.drawImage(img, dx, dy, drawW, drawH);
  }
}

interface UseVirtualBackgroundOptions {
  rawVideoTrack: MediaStreamTrack | null;
  camOn: boolean;
  mode: VirtualBgMode;
  blurAmount: number;
  bgImageUrl: string | null;
  mirrorBg?: boolean;
  lowBandwidth?: boolean;
  cameraAspect?: CameraAspectRatio;
}

export function useVirtualBackground({
  rawVideoTrack,
  camOn,
  mode,
  blurAmount,
  bgImageUrl,
  mirrorBg = false,
  lowBandwidth = false,
  cameraAspect = '16:9',
}: UseVirtualBackgroundOptions) {
  const [processedTrack, setProcessedTrack] = useState<MediaStreamTrack | null>(null);
  const [bgLoading, setBgLoading] = useState(false);
  const [bgError, setBgError] = useState<string | null>(null);

  const modeRef = useRef(mode);
  const blurRef = useRef(blurAmount);
  const mirrorBgRef = useRef(mirrorBg);
  const lowBandwidthRef = useRef(lowBandwidth);
  const cameraAspectRef = useRef(cameraAspect);
  modeRef.current = mode;
  blurRef.current = blurAmount;
  mirrorBgRef.current = mirrorBg;
  lowBandwidthRef.current = lowBandwidth;
  cameraAspectRef.current = cameraAspect;

  const bgImageRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    if (!bgImageUrl) {
      bgImageRef.current = null;
      return;
    }
    let cancelled = false;
    const img = new Image();
    if (!bgImageUrl.startsWith('data:') && !bgImageUrl.startsWith('blob:')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => {
      if (!cancelled) {
        bgImageRef.current = img;
      }
    };
    img.onerror = () => {
      if (!cancelled) {
        bgImageRef.current = null;
        setBgError('Gagal memuat gambar latar belakang.');
      }
    };
    img.src = bgImageUrl;
    return () => {
      cancelled = true;
    };
  }, [bgImageUrl]);

  const active = mode !== 'none' && camOn && Boolean(rawVideoTrack) && rawVideoTrack?.readyState === 'live';
  const trackId = rawVideoTrack?.id ?? '';

  useEffect(() => {
    if (!active || !rawVideoTrack) {
      setProcessedTrack((prev) => {
        prev?.stop();
        return null;
      });
      setBgLoading(false);
      return;
    }

    let disposed = false;
    let rafId = 0;
    let captureTrack: MediaStreamTrack | null = null;
    let lastTimestampMs = 0;
    let lastDrawMs = 0;

    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.autoplay = true;
    const sourceStream = new MediaStream([rawVideoTrack]);
    video.srcObject = sourceStream;

    const outCanvas = document.createElement('canvas');
    const outCtx = outCanvas.getContext('2d');
    const fgCanvas = document.createElement('canvas');
    const fgCtx = fgCanvas.getContext('2d');
    const maskCanvas = document.createElement('canvas');
    const maskCtx = maskCanvas.getContext('2d');
    let maskImageData: ImageData | null = null;

    setBgLoading(true);
    setBgError(null);

    const startPipeline = async () => {
      try {
        const segmenter = await getOrCreateSegmenter();
        if (disposed) return;

        await video.play().catch(() => undefined);
        if (disposed) return;

        const waitReady = () =>
          new Promise<void>((resolve) => {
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
          });

        await waitReady();
        if (disposed) return;

        let curW = 0;
        let curH = 0;

        const getSourceCrop = () => {
          const vw = video.videoWidth;
          const vh = video.videoHeight;
          if (cameraAspectRef.current === '4:3' && vw / vh > 4 / 3 + 0.02) {
            const sw = Math.max(2, Math.round(vh * (4 / 3)));
            const sx = Math.max(0, Math.round((vw - sw) / 2));
            return { sx, sy: 0, sw, sh: vh };
          }
          return { sx: 0, sy: 0, sw: vw, sh: vh };
        };

        const ultraLowRam = isUltraLowRamDevice();

        const syncCanvasSize = () => {
          const { sw, sh } = getSourceCrop();
          const isFourThree = cameraAspectRef.current === '4:3';
          const maxW =
            lowBandwidthRef.current || ultraLowRam
              ? isFourThree
                ? 320
                : 426
              : isFourThree
                ? 640
                : 854;
          const scale = sw > maxW ? maxW / sw : 1;
          const nextW = Math.max(2, Math.round(sw * scale));
          const nextH = Math.max(2, Math.round(sh * scale));
          if (nextW !== curW || nextH !== curH) {
            curW = nextW;
            curH = nextH;
            outCanvas.width = curW;
            outCanvas.height = curH;
            fgCanvas.width = curW;
            fgCanvas.height = curH;
          }
        };

        syncCanvasSize();

        const renderFrame = () => {
          if (disposed) return;
          rafId = requestAnimationFrame(renderFrame);

          const nowMs = performance.now();
          const frameIntervalMs = ultraLowRam ? 83 : lowBandwidthRef.current ? 66 : 41; // ~12fps on 2GB RAM, ~15fps sharing, ~24fps normal
          if (nowMs - lastDrawMs < frameIntervalMs) return;
          if (video.readyState < 2 || video.videoWidth === 0 || !outCtx || !fgCtx || !maskCtx) return;

          syncCanvasSize();
          const w = curW;
          const h = curH;
          const crop = getSourceCrop();

          lastDrawMs = nowMs;
          const ts = Math.max(lastTimestampMs + 1, Math.round(nowMs));
          lastTimestampMs = ts;

          try {
            segmenter.segmentForVideo(video, ts, (result) => {
              const masks = result.confidenceMasks;
              if (!masks || masks.length === 0) return;

              const personMask = masks.length >= 2 ? masks[1] : masks[0];
              const maskW = personMask.width;
              const maskH = personMask.height;
              const raw = personMask.getAsFloat32Array();

              if (maskCanvas.width !== maskW || maskCanvas.height !== maskH || !maskImageData) {
                maskCanvas.width = maskW;
                maskCanvas.height = maskH;
                maskImageData = maskCtx.createImageData(maskW, maskH);
              }

              const pixels = maskImageData.data;
              for (let i = 0; i < raw.length; i++) {
                // Smooth threshold ramp around person edge for softer hair/shoulder feathering
                const v = raw[i];
                const alpha = v <= 0.2 ? 0 : v >= 0.78 ? 255 : Math.round(((v - 0.2) / 0.58) * 255);
                const idx = i * 4;
                pixels[idx] = 255;
                pixels[idx + 1] = 255;
                pixels[idx + 2] = 255;
                pixels[idx + 3] = alpha;
              }
              maskCtx.putImageData(maskImageData, 0, 0);

              // Foreground cutout with subtle 2px feather
              const msx = Math.round((crop.sx / video.videoWidth) * maskCanvas.width);
              const msy = Math.round((crop.sy / video.videoHeight) * maskCanvas.height);
              const msw = Math.max(1, Math.round((crop.sw / video.videoWidth) * maskCanvas.width));
              const msh = Math.max(1, Math.round((crop.sh / video.videoHeight) * maskCanvas.height));

              fgCtx.clearRect(0, 0, w, h);
              fgCtx.globalCompositeOperation = 'source-over';
              fgCtx.filter = ultraLowRam ? 'none' : 'blur(2px)';
              fgCtx.drawImage(maskCanvas, msx, msy, msw, msh, 0, 0, w, h);
              fgCtx.filter = 'none';
              fgCtx.globalCompositeOperation = 'source-in';
              fgCtx.drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, w, h);
              fgCtx.globalCompositeOperation = 'source-over';

              // Background layer
              outCtx.clearRect(0, 0, w, h);
              const curMode = modeRef.current;
              const curBgImg = bgImageRef.current;

              if (curMode === 'image' && curBgImg) {
                drawCoverImage(outCtx, curBgImg, w, h, mirrorBgRef.current);
              } else {
                const px = Math.max(4, Math.min(28, blurRef.current));
                outCtx.filter = `blur(${px}px)`;
                // Slight overscan avoids dark edge halo when blurring
                outCtx.drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, -px, -px, w + px * 2, h + px * 2);
                outCtx.filter = 'none';
              }

              // Composite sharp foreground on top
              outCtx.drawImage(fgCanvas, 0, 0, w, h);
            });
          } catch {
            // Skip single transient frame failure
          }

          if (!captureTrack && typeof outCanvas.captureStream === 'function') {
            const captured = outCanvas.captureStream(24);
            const t = captured.getVideoTracks()[0];
            if (t) {
              captureTrack = t;
              setProcessedTrack(t);
              setBgLoading(false);
            }
          }
        };

        renderFrame();
      } catch {
        if (!disposed) {
          setBgLoading(false);
          setBgError('Gagal mengaktifkan efek latar kamera. Pastikan browser mendukung WebGL/WASM.');
        }
      }
    };

    void startPipeline();

    return () => {
      disposed = true;
      if (rafId) cancelAnimationFrame(rafId);
      video.pause();
      video.srcObject = null;
      if (captureTrack) {
        captureTrack.stop();
      }
      outCanvas.width = 0;
      outCanvas.height = 0;
      fgCanvas.width = 0;
      fgCanvas.height = 0;
      maskCanvas.width = 0;
      maskCanvas.height = 0;
      maskImageData = null;
      setProcessedTrack((prev) => {
        if (prev && prev === captureTrack) return null;
        prev?.stop();
        return null;
      });
    };
  }, [active, trackId, rawVideoTrack]);

  return {
    processedTrack,
    bgLoading,
    bgError,
    clearBgError: () => setBgError(null),
  };
}
