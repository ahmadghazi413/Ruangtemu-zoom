import type { AnnotationPoint, AnnotationStroke } from '../types';

export function renderAnnotationStrokes(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  strokes: AnnotationStroke[],
  draftStroke?: AnnotationStroke | null,
): void {
  if (width <= 0 || height <= 0) return;

  const list = draftStroke ? [...strokes, draftStroke] : strokes;
  const baseScale = Math.min(width, height) / 720;

  for (const stroke of list) {
    if (!stroke.points || stroke.points.length === 0) continue;
    ctx.save();

    const lineWidth = Math.max(1.5, stroke.width * Math.max(0.55, baseScale));
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (stroke.tool === 'highlighter') {
      ctx.globalAlpha = 0.36;
      ctx.lineWidth = lineWidth * 2.8;
    } else {
      ctx.globalAlpha = 0.96;
      ctx.lineWidth = lineWidth;
    }

    if (stroke.tool === 'pen' || stroke.tool === 'highlighter') {
      const pts = stroke.points;
      ctx.beginPath();
      const firstX = pts[0].x * width;
      const firstY = pts[0].y * height;
      ctx.moveTo(firstX, firstY);

      if (pts.length === 1) {
        ctx.lineTo(firstX + 0.01, firstY + 0.01);
      } else if (pts.length === 2) {
        ctx.lineTo(pts[1].x * width, pts[1].y * height);
      } else {
        for (let i = 1; i < pts.length - 1; i++) {
          const currX = pts[i].x * width;
          const currY = pts[i].y * height;
          const nextX = pts[i + 1].x * width;
          const nextY = pts[i + 1].y * height;
          const midX = (currX + nextX) / 2;
          const midY = (currY + nextY) / 2;
          ctx.quadraticCurveTo(currX, currY, midX, midY);
        }
        const last = pts[pts.length - 1];
        ctx.lineTo(last.x * width, last.y * height);
      }
      ctx.stroke();
    } else if (stroke.tool === 'rect' && stroke.points.length >= 2) {
      const p0 = stroke.points[0];
      const p1 = stroke.points[stroke.points.length - 1];
      const x = Math.min(p0.x, p1.x) * width;
      const y = Math.min(p0.y, p1.y) * height;
      const w = Math.abs(p1.x - p0.x) * width;
      const h = Math.abs(p1.y - p0.y) * height;
      ctx.strokeRect(x, y, w, h);
    } else if (stroke.tool === 'arrow' && stroke.points.length >= 2) {
      const p0 = stroke.points[0];
      const p1 = stroke.points[stroke.points.length - 1];
      const x0 = p0.x * width;
      const y0 = p0.y * height;
      const x1 = p1.x * width;
      const y1 = p1.y * height;
      const angle = Math.atan2(y1 - y0, x1 - x0);
      const len = Math.hypot(x1 - x0, y1 - y0);
      const headLen = Math.min(Math.max(10, lineWidth * 4.2), Math.max(8, len * 0.45));

      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();

      if (len > 4) {
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(
          x1 - headLen * Math.cos(angle - Math.PI / 6),
          y1 - headLen * Math.sin(angle - Math.PI / 6),
        );
        ctx.moveTo(x1, y1);
        ctx.lineTo(
          x1 - headLen * Math.cos(angle + Math.PI / 6),
          y1 - headLen * Math.sin(angle + Math.PI / 6),
        );
        ctx.stroke();
      }
    }

    ctx.restore();
  }
}

function distToSegmentSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return (px - ax) ** 2 + (py - ay) ** 2;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  return (px - projX) ** 2 + (py - projY) ** 2;
}

export function findHitStrokeId(
  strokes: AnnotationStroke[],
  pt: AnnotationPoint,
  threshold = 0.028,
): string | null {
  const thrSq = threshold * threshold;
  for (let i = strokes.length - 1; i >= 0; i--) {
    const s = strokes[i];
    if (!s.points || s.points.length === 0) continue;

    if (s.tool === 'rect' && s.points.length >= 2) {
      const p0 = s.points[0];
      const p1 = s.points[s.points.length - 1];
      const minX = Math.min(p0.x, p1.x);
      const maxX = Math.max(p0.x, p1.x);
      const minY = Math.min(p0.y, p1.y);
      const maxY = Math.max(p0.y, p1.y);
      const edges: Array<[number, number, number, number]> = [
        [minX, minY, maxX, minY],
        [maxX, minY, maxX, maxY],
        [maxX, maxY, minX, maxY],
        [minX, maxY, minX, minY],
      ];
      if (edges.some(([ax, ay, bx, by]) => distToSegmentSq(pt.x, pt.y, ax, ay, bx, by) <= thrSq)) {
        return s.id;
      }
      continue;
    }

    if (s.tool === 'arrow' && s.points.length >= 2) {
      const p0 = s.points[0];
      const p1 = s.points[s.points.length - 1];
      if (distToSegmentSq(pt.x, pt.y, p0.x, p0.y, p1.x, p1.y) <= thrSq) {
        return s.id;
      }
      continue;
    }

    if (s.points.length === 1) {
      const p0 = s.points[0];
      if ((pt.x - p0.x) ** 2 + (pt.y - p0.y) ** 2 <= thrSq) return s.id;
      continue;
    }

    for (let j = 0; j < s.points.length - 1; j++) {
      const a = s.points[j];
      const b = s.points[j + 1];
      if (distToSegmentSq(pt.x, pt.y, a.x, a.y, b.x, b.y) <= thrSq) {
        return s.id;
      }
    }
  }
  return null;
}
