import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { AnnotationPoint, AnnotationStroke, AnnotationTool } from '../types';
import { findHitStrokeId, renderAnnotationStrokes } from '../utils/annotationDraw';

interface AnnotationLayerProps {
  strokes: AnnotationStroke[];
  erasableStrokes?: AnnotationStroke[];
  scopeKey: string;
  localPeerId: string;
  localName: string;
  drawingEnabled: boolean;
  tool: AnnotationTool;
  color: string;
  strokeWidth: number;
  zoomScale?: number;
  onAddStroke: (stroke: AnnotationStroke) => void;
  onRemoveStroke: (strokeId: string) => void;
}

function createStrokeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `st-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export const AnnotationLayer: React.FC<AnnotationLayerProps> = ({
  strokes,
  erasableStrokes,
  scopeKey,
  localPeerId,
  localName,
  drawingEnabled,
  tool,
  color,
  strokeWidth,
  zoomScale = 1,
  onAddStroke,
  onRemoveStroke,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const draftRef = useRef<AnnotationStroke | null>(null);
  const isPointerDownRef = useRef(false);
  const activePointerIdRef = useRef<number | null>(null);
  const erasedIdsRef = useRef<Set<string>>(new Set());
  const strokesRef = useRef<AnnotationStroke[]>(strokes);
  const erasableStrokesRef = useRef<AnnotationStroke[] | undefined>(erasableStrokes);
  const sizeRef = useRef({ width: 0, height: 0 });
  const zoomScaleRef = useRef(zoomScale);
  const rafRef = useRef<number | null>(null);
  const onAddStrokeRef = useRef(onAddStroke);
  const onRemoveStrokeRef = useRef(onRemoveStroke);
  const [size, setSize] = useState({ width: 0, height: 0 });

  // Keep refs synchronized with latest props without recreating callbacks/effects
  strokesRef.current = strokes;
  erasableStrokesRef.current = erasableStrokes;
  zoomScaleRef.current = zoomScale;
  onAddStrokeRef.current = onAddStroke;
  onRemoveStrokeRef.current = onRemoveStroke;

  const paintNow = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(1, Math.round(canvas.clientWidth || sizeRef.current.width || rect.width));
    const cssH = Math.max(1, Math.round(canvas.clientHeight || sizeRef.current.height || rect.height));
    const baseDpr = window.devicePixelRatio || 1;
    const dpr = Math.min(baseDpr * (zoomScaleRef.current > 1.2 ? 2 : 1), 3);

    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    renderAnnotationStrokes(ctx, cssW, cssH, strokesRef.current, draftRef.current);
  }, []);

  const scheduleRedraw = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      paintNow();
    });
  }, [paintNow]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const updateSize = (w: number, h: number) => {
      const rw = Math.round(w);
      const rh = Math.round(h);
      if (rw === sizeRef.current.width && rh === sizeRef.current.height) return;
      sizeRef.current = { width: rw, height: rh };
      setSize({ width: rw, height: rh });
    };

    const updateFromRect = () => {
      const r = canvas.getBoundingClientRect();
      updateSize(r.width, r.height);
    };
    updateFromRect();

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateFromRect);
      return () => window.removeEventListener('resize', updateFromRect);
    }

    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      updateSize(entry.contentRect.width, entry.contentRect.height);
    });
    ro.observe(canvas);
    return () => ro.disconnect();
  }, []);

  // Re-paint whenever committed strokes, canvas size, or zoom change (NEVER cancels active draft!)
  useEffect(() => {
    paintNow();
  }, [strokes, size.width, size.height, zoomScale, paintNow]);

  // Cancel any in-progress draft ONLY when scope changes or drawing is disabled
  useEffect(() => {
    draftRef.current = null;
    isPointerDownRef.current = false;
    activePointerIdRef.current = null;
    erasedIdsRef.current.clear();
    paintNow();
  }, [scopeKey, drawingEnabled, paintNow]);

  // Safety cleanup if window loses focus mid-stroke
  useEffect(() => {
    const handleBlur = () => {
      if (!isPointerDownRef.current) return;
      const draft = draftRef.current;
      draftRef.current = null;
      isPointerDownRef.current = false;
      activePointerIdRef.current = null;
      erasedIdsRef.current.clear();
      if (draft) {
        if (draft.tool === 'arrow' || draft.tool === 'rect') {
          if (draft.points.length >= 2) {
            const p0 = draft.points[0];
            const p1 = draft.points[draft.points.length - 1];
            if (Math.hypot(p1.x - p0.x, p1.y - p0.y) >= 0.008) {
              onAddStrokeRef.current(draft);
            }
          }
        } else if (draft.points.length >= 1) {
          onAddStrokeRef.current(draft);
        }
      }
      paintNow();
    };
    window.addEventListener('blur', handleBlur);
    return () => window.removeEventListener('blur', handleBlur);
  }, [paintNow]);

  const toNormalizedPoint = (e: React.PointerEvent<HTMLCanvasElement>): AnnotationPoint | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    };
  };

  const commitDraft = useCallback(() => {
    const draft = draftRef.current;
    draftRef.current = null;
    if (!draft) {
      paintNow();
      return;
    }

    if (draft.tool === 'arrow' || draft.tool === 'rect') {
      if (draft.points.length >= 2) {
        const p0 = draft.points[0];
        const p1 = draft.points[draft.points.length - 1];
        if (Math.hypot(p1.x - p0.x, p1.y - p0.y) >= 0.008) {
          onAddStrokeRef.current(draft);
        }
      }
    } else if (draft.points.length >= 1) {
      onAddStrokeRef.current(draft);
    }
    paintNow();
  }, [paintNow]);

  const handleEraseAt = (pt: AnnotationPoint) => {
    const hitId = findHitStrokeId(erasableStrokesRef.current ?? strokesRef.current, pt);
    if (hitId && !erasedIdsRef.current.has(hitId)) {
      erasedIdsRef.current.add(hitId);
      onRemoveStrokeRef.current(hitId);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingEnabled) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    e.stopPropagation();

    const pt = toNormalizedPoint(e);
    if (!pt) return;

    // If a previous stroke was somehow left open without pointerup, commit it first instead of dropping the new stroke
    if (isPointerDownRef.current && draftRef.current) {
      commitDraft();
    }

    isPointerDownRef.current = true;
    activePointerIdRef.current = e.pointerId;
    erasedIdsRef.current.clear();

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore if capture unavailable
    }

    if (tool === 'eraser') {
      handleEraseAt(pt);
      return;
    }

    draftRef.current = {
      id: createStrokeId(),
      senderId: localPeerId,
      senderName: localName,
      tool,
      color,
      width: strokeWidth,
      points: [pt],
      scopeKey,
      createdAt: Date.now(),
    };
    paintNow();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingEnabled || !isPointerDownRef.current) return;
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;

    // Recover gracefully if mouse button was released outside window
    if (e.pointerType === 'mouse' && e.buttons === 0) {
      isPointerDownRef.current = false;
      activePointerIdRef.current = null;
      erasedIdsRef.current.clear();
      commitDraft();
      return;
    }

    const pt = toNormalizedPoint(e);
    if (!pt) return;

    if (tool === 'eraser') {
      handleEraseAt(pt);
      return;
    }

    const draft = draftRef.current;
    if (!draft) return;

    if (draft.tool === 'arrow' || draft.tool === 'rect') {
      draft.points = [draft.points[0], pt];
      scheduleRedraw();
      return;
    }

    const last = draft.points[draft.points.length - 1];
    const distSq = (pt.x - last.x) ** 2 + (pt.y - last.y) ** 2;
    if (distSq >= 0.00001) {
      if (draft.points.length >= 960) {
        // Keep every other point to stay within server limit of 1000 while still drawing long strokes
        draft.points = draft.points.filter((_, idx) => idx === 0 || idx % 2 === 0);
      }
      draft.points.push(pt);
      scheduleRedraw();
    }
  };

  const finishStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isPointerDownRef.current) return;
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;

    isPointerDownRef.current = false;
    activePointerIdRef.current = null;
    erasedIdsRef.current.clear();

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }

    commitDraft();
  };

  return (
    <canvas
      ref={canvasRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishStroke}
      onPointerCancel={finishStroke}
      onLostPointerCapture={finishStroke}
      onContextMenu={(e) => {
        if (drawingEnabled) e.preventDefault();
      }}
      className={`absolute inset-0 w-full h-full z-10 select-none ${
        drawingEnabled
          ? tool === 'eraser'
            ? 'pointer-events-auto touch-none cursor-cell'
            : 'pointer-events-auto touch-none cursor-crosshair'
          : 'pointer-events-none'
      }`}
    />
  );
};
