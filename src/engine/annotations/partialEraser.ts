import type { AnnotationItem, AnnotationPoint } from '@shared/documentModel';
import { makeId } from '@engine/document/documentFactory';

export type EraserMode = 'partial' | 'object';

export function distPt(a: AnnotationPoint, b: AnnotationPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Shortest squared distance from point P to segment AB. */
export function pointToSegmentDistSq(
  p: AnnotationPoint,
  a: AnnotationPoint,
  b: AnnotationPoint
): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const wx = p.x - a.x;
  const wy = p.y - a.y;
  const lenSq = vx * vx + vy * vy;
  if (lenSq <= 1e-9) return wx * wx + wy * wy;
  const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / lenSq));
  const px = a.x + t * vx;
  const py = a.y + t * vy;
  const dx = p.x - px;
  const dy = p.y - py;
  return dx * dx + dy * dy;
}

/** Approximate shortest distance between two line segments AB and CD. */
export function segmentToSegmentDist(
  a: AnnotationPoint,
  b: AnnotationPoint,
  c: AnnotationPoint,
  d: AnnotationPoint
): number {
  // Check strict segment intersection first
  const ccw = (p1: AnnotationPoint, p2: AnnotationPoint, p3: AnnotationPoint) =>
    (p3.y - p1.y) * (p2.x - p1.x) > (p2.y - p1.y) * (p3.x - p1.x);
  if (ccw(a, c, d) !== ccw(b, c, d) && ccw(a, b, c) !== ccw(a, b, d)) {
    return 0;
  }
  return Math.sqrt(
    Math.min(
      pointToSegmentDistSq(a, c, d),
      pointToSegmentDistSq(b, c, d),
      pointToSegmentDistSq(c, a, b),
      pointToSegmentDistSq(d, a, b)
    )
  );
}

function lerpPoint(a: AnnotationPoint, b: AnnotationPoint, t: number): AnnotationPoint {
  const clamped = Math.max(0, Math.min(1, t));
  const p: AnnotationPoint = {
    x: a.x + (b.x - a.x) * clamped,
    y: a.y + (b.y - a.y) * clamped,
  };
  if (a.pressure !== undefined || b.pressure !== undefined) {
    const pa = a.pressure ?? 0.5;
    const pb = b.pressure ?? 0.5;
    p.pressure = pa + (pb - pa) * clamped;
  }
  return p;
}

/**
 * Samples points along stroke segment P->Q against capsule (E0->E1, R) and keeps contiguous
 * outside runs cleanly trimmed at capsule boundary parameters.
 */
function subtractCapsuleFromSegment(
  p: AnnotationPoint,
  q: AnnotationPoint,
  e0: AnnotationPoint,
  e1: AnnotationPoint,
  radius: number
): Array<[AnnotationPoint, AnnotationPoint]> {
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  const segLen = Math.hypot(dx, dy);
  if (segLen < 1e-4) {
    const inside = Math.sqrt(pointToSegmentDistSq(p, e0, e1)) <= radius;
    return inside ? [] : [[p, q]];
  }

  // Adaptive step spacing <= 2pt for smooth boundary clipping
  const steps = Math.max(8, Math.min(48, Math.ceil(segLen / 1.8)));
  const rSq = radius * radius;
  const keptIntervals: Array<[number, number]> = [];
  let activeStart: number | null = null;

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const sample: AnnotationPoint = { x: p.x + dx * t, y: p.y + dy * t };
    const outside = pointToSegmentDistSq(sample, e0, e1) > rSq;
    if (outside && activeStart === null) {
      activeStart = t;
    } else if (!outside && activeStart !== null) {
      const prevOutsideT = (i - 1) / steps;
      const endT = refineBoundaryT(p, q, e0, e1, rSq, prevOutsideT, t);
      const startT =
        activeStart === 0
          ? 0
          : refineBoundaryT(p, q, e0, e1, rSq, activeStart, Math.max(0, activeStart - 1 / steps));
      if (endT - startT > 1e-3) {
        keptIntervals.push([Math.min(startT, endT), Math.max(startT, endT)]);
      }
      activeStart = null;
    }
  }

  if (activeStart !== null) {
    const startT =
      activeStart === 0
        ? 0
        : refineBoundaryT(p, q, e0, e1, rSq, activeStart, Math.max(0, activeStart - 1 / steps));
    if (1 - startT > 1e-3) {
      keptIntervals.push([startT, 1]);
    }
  }

  return keptIntervals.map(([t0, t1]) => [lerpPoint(p, q, t0), lerpPoint(p, q, t1)]);
}

function refineBoundaryT(
  p: AnnotationPoint,
  q: AnnotationPoint,
  e0: AnnotationPoint,
  e1: AnnotationPoint,
  rSq: number,
  tOutside: number,
  tInside: number
): number {
  let lo = tOutside;
  let hi = tInside;
  for (let k = 0; k < 6; k++) {
    const mid = (lo + hi) * 0.5;
    const pt: AnnotationPoint = {
      x: p.x + (q.x - p.x) * mid,
      y: p.y + (q.y - p.y) * mid,
    };
    if (pointToSegmentDistSq(pt, e0, e1) > rSq) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function polylineTotalLength(pts: AnnotationPoint[]): number {
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    total += distPt(pts[i - 1], pts[i]);
  }
  return total;
}

function itemIntersectsCapsule(
  item: AnnotationItem,
  e0: AnnotationPoint,
  e1: AnnotationPoint,
  radiusPt: number
): boolean {
  const pts = item.points;
  if (pts.length === 0) return false;
  if (pts.length === 1) {
    return Math.sqrt(pointToSegmentDistSq(pts[0], e0, e1)) <= radiusPt + Math.max(10, item.thickness);
  }
  if (item.kind === 'rect' || item.kind === 'focusRect') {
    const minX = Math.min(pts[0].x, pts[1].x) - radiusPt;
    const maxX = Math.max(pts[0].x, pts[1].x) + radiusPt;
    const minY = Math.min(pts[0].y, pts[1].y) - radiusPt;
    const maxY = Math.max(pts[0].y, pts[1].y) + radiusPt;
    // Check midpoint & endpoints of eraser segment against expanded box
    const mid: AnnotationPoint = { x: (e0.x + e1.x) * 0.5, y: (e0.y + e1.y) * 0.5 };
    return [e0, mid, e1].some(
      (p) => p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY
    );
  }
  if (item.kind === 'circle' || item.kind === 'focusCircle') {
    const c = pts[0];
    const r = Math.max(4, distPt(pts[0], pts[1]));
    return Math.sqrt(pointToSegmentDistSq(c, e0, e1)) <= r + radiusPt;
  }
  for (let i = 1; i < pts.length; i++) {
    if (segmentToSegmentDist(pts[i - 1], pts[i], e0, e1) <= radiusPt + item.thickness * 0.35) {
      return true;
    }
  }
  return false;
}

/**
 * Erases ink along swept eraser capsule `segA -> segB` with radius `radiusPt`.
 * - Freehand `pen` / `highlighter` strokes in `'partial'` mode split cleanly into surviving fragments.
 * - Geometric shapes, text callouts, masks, pins, rulers, and `'object'` mode erase whole items cleanly.
 */
export function eraseItemAlongSegment(
  item: AnnotationItem,
  segA: AnnotationPoint,
  segB: AnnotationPoint,
  radiusPt: number,
  mode: EraserMode = 'partial'
): { result: AnnotationItem[]; changed: boolean } {
  const isFreehand = item.kind === 'pen' || item.kind === 'highlighter';
  if (mode === 'object' || !isFreehand) {
    const hit = itemIntersectsCapsule(item, segA, segB, radiusPt);
    return hit ? { result: [], changed: true } : { result: [item], changed: false };
  }

  const pts = item.points;
  if (pts.length === 0) return { result: [], changed: true };

  // Quick bounding reject before detailed segment checks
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
  const effRadius = radiusPt + Math.min(4, item.thickness * 0.25);
  const segMinX = Math.min(segA.x, segB.x) - effRadius;
  const segMaxX = Math.max(segA.x, segB.x) + effRadius;
  const segMinY = Math.min(segA.y, segB.y) - effRadius;
  const segMaxY = Math.max(segA.y, segB.y) + effRadius;
  if (maxX < segMinX || minX > segMaxX || maxY < segMinY || minY > segMaxY) {
    return { result: [item], changed: false };
  }

  if (pts.length === 1) {
    const inside = Math.sqrt(pointToSegmentDistSq(pts[0], segA, segB)) <= effRadius;
    return inside ? { result: [], changed: true } : { result: [item], changed: false };
  }

  const survivingPolylines: AnnotationPoint[][] = [];
  let currentPoly: AnnotationPoint[] = [];
  let touched = false;

  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (segmentToSegmentDist(a, b, segA, segB) > effRadius) {
      if (currentPoly.length === 0) currentPoly.push(a);
      currentPoly.push(b);
      continue;
    }

    touched = true;
    const keptParts = subtractCapsuleFromSegment(a, b, segA, segB, effRadius);
    if (keptParts.length === 0) {
      if (currentPoly.length >= 2) {
        survivingPolylines.push(currentPoly);
      }
      currentPoly = [];
      continue;
    }

    for (let k = 0; k < keptParts.length; k++) {
      const [ka, kb] = keptParts[k];
      const continuesPrev =
        currentPoly.length > 0 && distPt(currentPoly[currentPoly.length - 1], ka) < 0.75;
      if (continuesPrev) {
        currentPoly.push(kb);
      } else {
        if (currentPoly.length >= 2) {
          survivingPolylines.push(currentPoly);
        }
        currentPoly = [ka, kb];
      }
    }
  }

  if (!touched) {
    return { result: [item], changed: false };
  }
  if (currentPoly.length >= 2) {
    survivingPolylines.push(currentPoly);
  }

  // Drop sub-pixel ink dust fragments < 1.5pt long
  const meaningful = survivingPolylines.filter(
    (poly) => poly.length >= 2 && polylineTotalLength(poly) >= 1.5
  );

  if (meaningful.length === 0) {
    return { result: [], changed: true };
  }

  const result = meaningful.map((poly, idx) => ({
    ...item,
    id: idx === 0 ? item.id : makeId('ann'),
    points: poly,
  }));
  return { result, changed: true };
}

export function eraseItemsAlongSegment(
  items: AnnotationItem[],
  segA: AnnotationPoint,
  segB: AnnotationPoint,
  radiusPt: number,
  mode: EraserMode = 'partial'
): { items: AnnotationItem[]; changed: boolean } {
  let changed = false;
  const out: AnnotationItem[] = [];
  for (const item of items) {
    const res = eraseItemAlongSegment(item, segA, segB, radiusPt, mode);
    if (res.changed) changed = true;
    out.push(...res.result);
  }
  return { items: out, changed };
}
