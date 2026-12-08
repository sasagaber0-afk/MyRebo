import type { AnnotationItem, AnnotationPoint } from '@shared/documentModel';
import { distPt, pointToSegmentDistSq } from './partialEraser';

export interface AnnotationBBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export type SelectionHandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

export function computeAnnotationBounds(item: AnnotationItem): AnnotationBBox {
  const pts = item.points;
  if (pts.length === 0) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
  }
  if (item.kind === 'circle' || item.kind === 'focusCircle') {
    const c = pts[0];
    const r = pts[1] ? Math.max(8, distPt(c, pts[1])) : 18;
    return {
      minX: c.x - r,
      minY: c.y - r,
      maxX: c.x + r,
      maxY: c.y + r,
      width: r * 2,
      height: r * 2,
    };
  }
  if (item.kind === 'pin' || item.kind === 'text') {
    const p = pts[0];
    const estW = item.kind === 'pin' ? 28 : Math.max(64, (item.text?.length ?? 8) * Math.max(7, item.thickness * 3));
    const estH = item.kind === 'pin' ? 28 : 26;
    const minX = item.kind === 'pin' ? p.x - 14 : p.x - 4;
    const minY = item.kind === 'pin' ? p.y - 14 : p.y - 18;
    return {
      minX,
      minY,
      maxX: minX + estW,
      maxY: minY + estH,
      width: estW,
      height: estH,
    };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const pad = Math.max(2, item.thickness * 0.5);
  return {
    minX: minX - pad,
    minY: minY - pad,
    maxX: maxX + pad,
    maxY: maxY + pad,
    width: Math.max(4, maxX - minX + pad * 2),
    height: Math.max(4, maxY - minY + pad * 2),
  };
}

export function computeMultiAnnotationBounds(items: AnnotationItem[]): AnnotationBBox | null {
  if (items.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const it of items) {
    const b = computeAnnotationBounds(it);
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(4, maxX - minX),
    height: Math.max(4, maxY - minY),
  };
}

export function hitTestSingleAnnotation(
  item: AnnotationItem,
  pt: AnnotationPoint,
  tolerancePt = 9
): boolean {
  const pts = item.points;
  if (pts.length === 0) return false;

  if (item.kind === 'text' || item.kind === 'pin') {
    const b = computeAnnotationBounds(item);
    return (
      pt.x >= b.minX - tolerancePt &&
      pt.x <= b.maxX + tolerancePt &&
      pt.y >= b.minY - tolerancePt &&
      pt.y <= b.maxY + tolerancePt
    );
  }

  if (item.kind === 'circle' || item.kind === 'focusCircle') {
    const c = pts[0];
    const r = pts[1] ? distPt(c, pts[1]) : 16;
    const d = distPt(c, pt);
    return d <= r + tolerancePt;
  }

  if ((item.kind === 'rect' || item.kind === 'focusRect' || item.kind === 'roiEllipse') && pts.length >= 2) {
    const p0 = pts[0];
    const p1 = pts[pts.length - 1];
    const minX = Math.min(p0.x, p1.x) - tolerancePt;
    const maxX = Math.max(p0.x, p1.x) + tolerancePt;
    const minY = Math.min(p0.y, p1.y) - tolerancePt;
    const maxY = Math.max(p0.y, p1.y) + tolerancePt;
    return pt.x >= minX && pt.x <= maxX && pt.y >= minY && pt.y <= maxY;
  }

  if (item.kind === 'roiPolygon' && pts.length >= 3) {
    const effTolSq = (tolerancePt + item.thickness * 0.5) ** 2;
    for (let i = 0; i < pts.length; i++) {
      if (pointToSegmentDistSq(pt, pts[i], pts[(i + 1) % pts.length]) <= effTolSq) {
        return true;
      }
    }
    return false;
  }

  if (pts.length === 1) {
    return distPt(pts[0], pt) <= tolerancePt + item.thickness * 0.5;
  }

  const effTolSq = (tolerancePt + item.thickness * 0.5) ** 2;
  for (let i = 1; i < pts.length; i++) {
    if (pointToSegmentDistSq(pt, pts[i - 1], pts[i]) <= effTolSq) {
      return true;
    }
  }
  return false;
}

export function hitTestAnnotationItems(
  items: AnnotationItem[],
  pt: AnnotationPoint,
  tolerancePt = 9
): AnnotationItem | null {
  for (let i = items.length - 1; i >= 0; i--) {
    if (hitTestSingleAnnotation(items[i], pt, tolerancePt)) {
      return items[i];
    }
  }
  return null;
}

export function findAnnotationsInMarquee(
  items: AnnotationItem[],
  marquee: { x1: number; y1: number; x2: number; y2: number }
): AnnotationItem[] {
  const minX = Math.min(marquee.x1, marquee.x2);
  const maxX = Math.max(marquee.x1, marquee.x2);
  const minY = Math.min(marquee.y1, marquee.y2);
  const maxY = Math.max(marquee.y1, marquee.y2);
  return items.filter((item) => {
    const b = computeAnnotationBounds(item);
    return b.maxX >= minX && b.minX <= maxX && b.maxY >= minY && b.minY <= maxY;
  });
}

export function translateAnnotationItem(
  item: AnnotationItem,
  dx: number,
  dy: number
): AnnotationItem {
  return {
    ...item,
    points: item.points.map((p) => ({
      ...p,
      x: p.x + dx,
      y: p.y + dy,
    })),
  };
}

export function resizeAnnotationItem(
  item: AnnotationItem,
  fromBox: AnnotationBBox,
  toBox: AnnotationBBox
): AnnotationItem {
  const fromW = Math.max(2, fromBox.width);
  const fromH = Math.max(2, fromBox.height);
  const sx = toBox.width / fromW;
  const sy = toBox.height / fromH;

  return {
    ...item,
    points: item.points.map((p) => ({
      ...p,
      x: toBox.minX + (p.x - fromBox.minX) * sx,
      y: toBox.minY + (p.y - fromBox.minY) * sy,
    })),
  };
}

export function applyHandleResizeToBBox(
  origin: AnnotationBBox,
  handle: SelectionHandleId,
  dx: number,
  dy: number,
  minSizePt = 10
): AnnotationBBox {
  let { minX, minY, maxX, maxY } = origin;
  if (handle.includes('w')) minX = Math.min(maxX - minSizePt, origin.minX + dx);
  if (handle.includes('e')) maxX = Math.max(minX + minSizePt, origin.maxX + dx);
  if (handle.includes('n')) minY = Math.min(maxY - minSizePt, origin.minY + dy);
  if (handle.includes('s')) maxY = Math.max(minY + minSizePt, origin.maxY + dy);
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

export function getSelectionHandles(
  bbox: AnnotationBBox
): Array<{ id: SelectionHandleId; x: number; y: number }> {
  const midX = (bbox.minX + bbox.maxX) * 0.5;
  const midY = (bbox.minY + bbox.maxY) * 0.5;
  return [
    { id: 'nw', x: bbox.minX, y: bbox.minY },
    { id: 'n', x: midX, y: bbox.minY },
    { id: 'ne', x: bbox.maxX, y: bbox.minY },
    { id: 'e', x: bbox.maxX, y: midY },
    { id: 'se', x: bbox.maxX, y: bbox.maxY },
    { id: 's', x: midX, y: bbox.maxY },
    { id: 'sw', x: bbox.minX, y: bbox.maxY },
    { id: 'w', x: bbox.minX, y: midY },
  ];
}

export function hitTestSelectionHandle(
  pt: AnnotationPoint,
  bbox: AnnotationBBox,
  tolerancePt = 9
): SelectionHandleId | null {
  for (const h of getSelectionHandles(bbox)) {
    if (Math.hypot(pt.x - h.x, pt.y - h.y) <= tolerancePt) {
      return h.id;
    }
  }
  return null;
}

export function drawAnnotationSelectionOverlay(
  ctx: CanvasRenderingContext2D,
  selectedItems: AnnotationItem[],
  marqueeBox: { x1: number; y1: number; x2: number; y2: number } | null,
  zoom: number
): void {
  const invZ = 1 / Math.max(0.15, zoom);
  ctx.save();

  const union = computeMultiAnnotationBounds(selectedItems);
  if (union) {
    ctx.strokeStyle = '#3b82f6';
    ctx.lineWidth = 1.6 * invZ;
    ctx.setLineDash([5 * invZ, 3 * invZ]);
    ctx.strokeRect(union.minX, union.minY, union.width, union.height);
    ctx.setLineDash([]);

    const handleHalf = 4.2 * invZ;
    for (const h of getSelectionHandles(union)) {
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 1.5 * invZ;
      ctx.fillRect(h.x - handleHalf, h.y - handleHalf, handleHalf * 2, handleHalf * 2);
      ctx.strokeRect(h.x - handleHalf, h.y - handleHalf, handleHalf * 2, handleHalf * 2);
    }
  }

  if (marqueeBox) {
    const x = Math.min(marqueeBox.x1, marqueeBox.x2);
    const y = Math.min(marqueeBox.y1, marqueeBox.y2);
    const w = Math.abs(marqueeBox.x2 - marqueeBox.x1);
    const h = Math.abs(marqueeBox.y2 - marqueeBox.y1);
    ctx.fillStyle = 'rgba(59, 130, 246, 0.14)';
    ctx.strokeStyle = '#3b82f6';
    ctx.lineWidth = 1.2 * invZ;
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
  }

  ctx.restore();
}
