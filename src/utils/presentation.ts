import type {
  EffectivePresentationLayout,
  PresentationLayoutMode,
  PresentationViewport,
} from '../types';

export const DEFAULT_PRESENTATION_VIEWPORT: PresentationViewport = {
  scale: 1,
  offsetX: 0,
  offsetY: 0,
};

export const PORTRAIT_ASPECT_THRESHOLD = 0.95;

export function resolveEffectiveLayout(
  mode: PresentationLayoutMode,
  aspectRatio: number,
): EffectivePresentationLayout {
  if (mode === 'side-by-side' || mode === 'top-bottom') {
    return mode;
  }
  if (Number.isFinite(aspectRatio) && aspectRatio > 0 && aspectRatio < PORTRAIT_ASPECT_THRESHOLD) {
    return 'side-by-side';
  }
  return 'top-bottom';
}

export function clampPresentationViewport(
  raw?: Partial<PresentationViewport> | null,
): PresentationViewport {
  const rawScale = Number(raw?.scale);
  const scale = Number.isFinite(rawScale)
    ? Math.round(Math.min(3, Math.max(1, rawScale)) * 1000) / 1000
    : 1;

  if (scale <= 1.001) {
    return { scale: 1, offsetX: 0, offsetY: 0 };
  }

  const maxOffset = (scale - 1) / 2;
  const rawX = Number(raw?.offsetX);
  const rawY = Number(raw?.offsetY);
  const offsetX = Number.isFinite(rawX)
    ? Math.round(Math.min(maxOffset, Math.max(-maxOffset, rawX)) * 10000) / 10000
    : 0;
  const offsetY = Number.isFinite(rawY)
    ? Math.round(Math.min(maxOffset, Math.max(-maxOffset, rawY)) * 10000) / 10000
    : 0;

  return { scale, offsetX, offsetY };
}
