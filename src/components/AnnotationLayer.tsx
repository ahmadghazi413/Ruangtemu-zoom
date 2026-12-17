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
  const [size, setSize] = useState({ width: 0, height: 0 });

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(1, Math.round(canvas.clientWidth || size.width || rect.width));
    const cssH = Math.max(1, Math.round(canvas.clientHeight || size.height || rect.height));
    const baseDpr = window.devicePixelRatio || 1;
    const dpr = Math.min(baseDpr * (zoomScale > 1.2 ? 2 : 1), 3);

    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    renderAnnotationStrokes(ctx, cssW, cssH, strokes, draftRef.current);
  }, [strokes, size.width, size.height, zoomScale]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const updateFromRect = () => {
      const r = canvas.getBoundingClientRect();
      setSize({
        width: Math.round(r.width),
        height: Math.round(r.height),
      });
    };
    updateFromRect();

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateFromRect);
      return () => window.removeEventListener('resize', updateFromRect);
    }

    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      setSize({
        width: Math.round(entry.contentRect.width),
        height: Math.round(entry.contentRect.height),
      });
    });
    ro.observe(canvas);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    redraw();
  }, [redraw, size]);

  // Cancel any in-progress draft when scope changes or drawing disabled
  useEffect(() => {
    draftRef.current = null;
    isPointerDownRef.current = false;
    activePointerIdRef.current = null;
    redraw();
  }, [scopeKey, drawingEnabled, redraw]);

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

  const handleEraseAt = (pt: AnnotationPoint) => {
    const hitId = findHitStrokeId(erasableStrokes ?? strokes, pt);
    if (hitId && !erasedIdsRef.current.has(hitId)) {
      erasedIdsRef.current.add(hitId);
      onRemoveStroke(hitId);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingEnabled) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    e.stopPropagation();

    const pt = toNormalizedPoint(e);
    if (!pt) return;

    isPointerDownRef.current = true;
    activePointerIdRef.current = e.pointerId;
    erasedIdsRef.current.clear();

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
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
    redraw();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingEnabled || !isPointerDownRef.current) return;
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;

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
      redraw();
      return;
    }

    const last = draft.points[draft.points.length - 1];
    const distSq = (pt.x - last.x) ** 2 + (pt.y - last.y) ** 2;
    if (distSq >= 0.00001 && draft.points.length < 950) {
      draft.points.push(pt);
      redraw();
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

    const draft = draftRef.current;
    draftRef.current = null;
    if (!draft) {
      redraw();
      return;
    }

    if (draft.tool === 'arrow' || draft.tool === 'rect') {
      if (draft.points.length >= 2) {
        const p0 = draft.points[0];
        const p1 = draft.points[draft.points.length - 1];
        if (Math.hypot(p1.x - p0.x, p1.y - p0.y) >= 0.008) {
          onAddStroke(draft);
        }
      }
    } else if (draft.points.length >= 1) {
      onAddStroke(draft);
    }
    redraw();
  };

  return (
    <canvas
      ref={canvasRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishStroke}
      onPointerCancel={finishStroke}
      className={`absolute inset-0 w-full h-full z-10 ${
        drawingEnabled
          ? tool === 'eraser'
            ? 'pointer-events-auto touch-none cursor-cell'
            : 'pointer-events-auto touch-none cursor-crosshair'
          : 'pointer-events-none'
      }`}
    />
  );
};
