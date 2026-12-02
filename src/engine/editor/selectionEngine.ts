import type {
  GroupElement,
  SlideElement,
  SlideModel,
} from '@shared/documentModel';
import { makeId } from '@engine/document/documentFactory';
import { slideToScreen, type ViewportState } from '@engine/zoom/zoomEngine';

export type HandleKind =
  | 'nw'
  | 'n'
  | 'ne'
  | 'e'
  | 'se'
  | 's'
  | 'sw'
  | 'w'
  | 'rotate'
  | 'lineStart'
  | 'lineEnd';

export interface SelectionBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
}

export interface SnapGuide {
  axis: 'x' | 'y';
  position: number;
  from: number;
  to: number;
  label?: string;
}

export interface SnapResult {
  dx: number;
  dy: number;
  guides: SnapGuide[];
}

export interface SnapOptions {
  snapToGrid: boolean;
  snapToObjects: boolean;
  showSmartGuides: boolean;
  gridSizePt: number;
  slideWidth: number;
  slideHeight: number;
  zoom: number;
}

export function getSelectionBounds(elements: SlideElement[]): SelectionBounds | null {
  if (elements.length === 0) return null;
  if (elements.length === 1) {
    const el = elements[0];
    return {
      x: el.x,
      y: el.y,
      width: el.width,
      height: el.height,
      rotation: el.rotation ?? 0,
    };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const el of elements) {
    minX = Math.min(minX, el.x);
    minY = Math.min(minY, el.y);
    maxX = Math.max(maxX, el.x + el.width);
    maxY = Math.max(maxY, el.y + el.height);
  }
  return {
    x: minX,
    y: minY,
    width: Math.max(4, maxX - minX),
    height: Math.max(4, maxY - minY),
    rotation: 0,
  };
}

export function getHandlePositions(
  bounds: SelectionBounds,
  zoom: number
): Array<{ kind: HandleKind; x: number; y: number }> {
  const { x, y, width: w, height: h, rotation } = bounds;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const rotOffsetPt = 24 / Math.max(0.1, zoom);

  const raw: Array<{ kind: HandleKind; x: number; y: number }> = [
    { kind: 'nw', x, y },
    { kind: 'n', x: x + w / 2, y },
    { kind: 'ne', x: x + w, y },
    { kind: 'e', x: x + w, y: y + h / 2 },
    { kind: 'se', x: x + w, y: y + h },
    { kind: 's', x: x + w / 2, y: y + h },
    { kind: 'sw', x, y: y + h },
    { kind: 'w', x, y: y + h / 2 },
    { kind: 'rotate', x: x + w / 2, y: y - rotOffsetPt },
  ];

  if (!rotation) return raw;
  const rad = (rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return raw.map((pt) => {
    const dx = pt.x - cx;
    const dy = pt.y - cy;
    return {
      kind: pt.kind,
      x: cx + dx * cos - dy * sin,
      y: cy + dx * sin + dy * cos,
    };
  });
}

/**
 * Zoom-invariant handle hit testing: converts screen tolerance (default 10px, or 16px touch)
 * cleanly across 10%-3600% zoom so handles remain crisp and accurate at every magnification.
 */
export function hitTestSelectionHandles(
  elements: SlideElement[],
  slideX: number,
  slideY: number,
  viewport: ViewportState,
  touchMode = false
): HandleKind | null {
  if (elements.length === 0) return null;
  const hitRadiusScreenPx = touchMode ? 18 : 10;
  const hitRadiusPt = hitRadiusScreenPx / Math.max(0.1, viewport.zoom);

  if (elements.length === 1 && (elements[0].type === 'line' || elements[0].type === 'connector')) {
    const line = elements[0];
    if (Math.hypot(slideX - line.x1, slideY - line.y1) <= hitRadiusPt) return 'lineStart';
    if (Math.hypot(slideX - line.x2, slideY - line.y2) <= hitRadiusPt) return 'lineEnd';
  }

  const bounds = getSelectionBounds(elements);
  if (!bounds) return null;
  const handles = getHandlePositions(bounds, viewport.zoom);
  for (const h of handles) {
    if (Math.hypot(slideX - h.x, slideY - h.y) <= hitRadiusPt) {
      return h.kind;
    }
  }
  return null;
}

export function findElementsInMarquee(
  slide: SlideModel,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): SlideElement[] {
  const minX = Math.min(x1, x2);
  const minY = Math.min(y1, y2);
  const maxX = Math.max(x1, x2);
  const maxY = Math.max(y1, y2);

  return slide.elements.filter((el) => {
    if (el.hidden) return false;
    return el.x + el.width >= minX && el.x <= maxX && el.y + el.height >= minY && el.y <= maxY;
  });
}

export function computeSnapAdjustment(
  movingBounds: { x: number; y: number; width: number; height: number },
  siblingElements: SlideElement[],
  options: SnapOptions
): SnapResult {
  const thresholdPt = 7 / Math.max(0.1, options.zoom);
  let bestDx = 0;
  let bestDistX = thresholdPt + 1;
  let bestDy = 0;
  let bestDistY = thresholdPt + 1;
  const guides: SnapGuide[] = [];

  const mLeft = movingBounds.x;
  const mCenterX = movingBounds.x + movingBounds.width / 2;
  const mRight = movingBounds.x + movingBounds.width;
  const mTop = movingBounds.y;
  const mCenterY = movingBounds.y + movingBounds.height / 2;
  const mBottom = movingBounds.y + movingBounds.height;

  const xTargets: Array<{ pos: number; from: number; to: number; label: string }> = [];
  const yTargets: Array<{ pos: number; from: number; to: number; label: string }> = [];

  if (options.snapToObjects) {
    // Slide center and margins
    xTargets.push({ pos: options.slideWidth / 2, from: 0, to: options.slideHeight, label: 'Center' });
    xTargets.push({ pos: 0, from: 0, to: options.slideHeight, label: 'Edge' });
    xTargets.push({ pos: options.slideWidth, from: 0, to: options.slideHeight, label: 'Edge' });

    yTargets.push({ pos: options.slideHeight / 2, from: 0, to: options.slideWidth, label: 'Middle' });
    yTargets.push({ pos: 0, from: 0, to: options.slideWidth, label: 'Edge' });
    yTargets.push({ pos: options.slideHeight, from: 0, to: options.slideWidth, label: 'Edge' });

    for (const sib of siblingElements) {
      if (sib.hidden) continue;
      const minY = Math.min(mTop, sib.y) - 12;
      const maxY = Math.max(mBottom, sib.y + sib.height) + 12;
      const minX = Math.min(mLeft, sib.x) - 12;
      const maxX = Math.max(mRight, sib.x + sib.width) + 12;

      xTargets.push(
        { pos: sib.x, from: minY, to: maxY, label: 'Align' },
        { pos: sib.x + sib.width / 2, from: minY, to: maxY, label: 'Center' },
        { pos: sib.x + sib.width, from: minY, to: maxY, label: 'Align' }
      );
      yTargets.push(
        { pos: sib.y, from: minX, to: maxX, label: 'Align' },
        { pos: sib.y + sib.height / 2, from: minX, to: maxX, label: 'Middle' },
        { pos: sib.y + sib.height, from: minX, to: maxX, label: 'Align' }
      );
    }

    let matchedXGuide: SnapGuide | null = null;
    for (const t of xTargets) {
      for (const mx of [mLeft, mCenterX, mRight]) {
        const diff = t.pos - mx;
        const abs = Math.abs(diff);
        if (abs <= thresholdPt && abs < bestDistX) {
          bestDistX = abs;
          bestDx = diff;
          matchedXGuide = { axis: 'x', position: t.pos, from: t.from, to: t.to, label: t.label };
        }
      }
    }
    if (matchedXGuide && options.showSmartGuides) guides.push(matchedXGuide);

    let matchedYGuide: SnapGuide | null = null;
    for (const t of yTargets) {
      for (const my of [mTop, mCenterY, mBottom]) {
        const diff = t.pos - my;
        const abs = Math.abs(diff);
        if (abs <= thresholdPt && abs < bestDistY) {
          bestDistY = abs;
          bestDy = diff;
          matchedYGuide = { axis: 'y', position: t.pos, from: t.from, to: t.to, label: t.label };
        }
      }
    }
    if (matchedYGuide && options.showSmartGuides) guides.push(matchedYGuide);
  }

  if (options.snapToGrid && options.gridSizePt > 1) {
    const g = options.gridSizePt;
    if (bestDistX > thresholdPt) {
      const snappedX = Math.round(movingBounds.x / g) * g;
      if (Math.abs(snappedX - movingBounds.x) <= thresholdPt) {
        bestDx = snappedX - movingBounds.x;
      }
    }
    if (bestDistY > thresholdPt) {
      const snappedY = Math.round(movingBounds.y / g) * g;
      if (Math.abs(snappedY - movingBounds.y) <= thresholdPt) {
        bestDy = snappedY - movingBounds.y;
      }
    }
  }

  return { dx: bestDx, dy: bestDy, guides };
}

export function resizeElementWithHandle(
  initial: SlideElement,
  handle: HandleKind,
  deltaX: number,
  deltaY: number,
  keepAspect: boolean
): SlideElement {
  const el = structuredClone(initial);
  if ((el.type === 'line' || el.type === 'connector') && (handle === 'lineStart' || handle === 'lineEnd')) {
    if (handle === 'lineStart') {
      el.x1 += deltaX;
      el.y1 += deltaY;
    } else {
      el.x2 += deltaX;
      el.y2 += deltaY;
    }
    el.x = Math.min(el.x1, el.x2);
    el.y = Math.min(el.y1, el.y2);
    el.width = Math.max(4, Math.abs(el.x2 - el.x1));
    el.height = Math.max(4, Math.abs(el.y2 - el.y1));
    return el;
  }

  const minSize = 10;
  let newX = initial.x;
  let newY = initial.y;
  let newW = initial.width;
  let newH = initial.height;

  if (handle.includes('e')) {
    newW = Math.max(minSize, initial.width + deltaX);
  }
  if (handle.includes('s')) {
    newH = Math.max(minSize, initial.height + deltaY);
  }
  if (handle.includes('w')) {
    const candW = Math.max(minSize, initial.width - deltaX);
    newX = initial.x + (initial.width - candW);
    newW = candW;
  }
  if (handle.includes('n')) {
    const candH = Math.max(minSize, initial.height - deltaY);
    newY = initial.y + (initial.height - candH);
    newH = candH;
  }

  const shouldLockAspect =
    keepAspect || (initial.type === 'image' && initial.lockAspectRatio) || (initial.type === 'shape' && initial.shapeKind === 'circle');

  if (shouldLockAspect && initial.height > 0 && initial.width > 0) {
    const aspect = initial.width / initial.height;
    if (handle === 'n' || handle === 's') {
      newW = newH * aspect;
    } else {
      const targetH = newW / aspect;
      if (handle.includes('n')) {
        newY = initial.y + initial.height - targetH;
      }
      newH = targetH;
    }
  }

  const sx = initial.width > 0 ? newW / initial.width : 1;
  const sy = initial.height > 0 ? newH / initial.height : 1;

  el.x = newX;
  el.y = newY;
  el.width = newW;
  el.height = newH;

  if (
    (el.type === 'line' || el.type === 'connector') &&
    (initial.type === 'line' || initial.type === 'connector')
  ) {
    el.x1 = newX + (initial.x1 - initial.x) * sx;
    el.y1 = newY + (initial.y1 - initial.y) * sy;
    el.x2 = newX + (initial.x2 - initial.x) * sx;
    el.y2 = newY + (initial.y2 - initial.y) * sy;
  } else if (el.type === 'group') {
    el.children = (initial as GroupElement).children.map((child) => {
      const mapped = structuredClone(child);
      mapped.x = newX + (child.x - initial.x) * sx;
      mapped.y = newY + (child.y - initial.y) * sy;
      mapped.width = Math.max(2, child.width * sx);
      mapped.height = Math.max(2, child.height * sy);
      return mapped;
    });
  }

  return el;
}

export function drawSelectionOverlay(
  ctx: CanvasRenderingContext2D,
  elements: SlideElement[],
  viewport: ViewportState,
  dpr: number,
  guides: SnapGuide[],
  marquee?: { x1: number; y1: number; x2: number; y2: number } | null
): void {
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // Smart guides in screen pixels for uniform 1px precision at every zoom
  for (const g of guides) {
    ctx.strokeStyle = '#EC4899';
    ctx.lineWidth = 1.25;
    ctx.setLineDash([5, 4]);
    if (g.axis === 'x') {
      const p1 = slideToScreen(viewport, g.position, g.from);
      const p2 = slideToScreen(viewport, g.position, g.to);
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
    } else {
      const p1 = slideToScreen(viewport, g.from, g.position);
      const p2 = slideToScreen(viewport, g.to, g.position);
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
    }
  }
  ctx.setLineDash([]);

  // Marquee selection box
  if (marquee) {
    const a = slideToScreen(viewport, marquee.x1, marquee.y1);
    const b = slideToScreen(viewport, marquee.x2, marquee.y2);
    const rx = Math.min(a.x, b.x);
    const ry = Math.min(a.y, b.y);
    const rw = Math.abs(b.x - a.x);
    const rh = Math.abs(b.y - a.y);
    ctx.fillStyle = 'rgba(59, 130, 246, 0.14)';
    ctx.strokeStyle = '#3B82F6';
    ctx.lineWidth = 1.5;
    ctx.fillRect(rx, ry, rw, rh);
    ctx.strokeRect(rx, ry, rw, rh);
  }

  if (elements.length === 0) {
    ctx.restore();
    return;
  }

  const bounds = getSelectionBounds(elements);
  if (!bounds) {
    ctx.restore();
    return;
  }

  const anyLocked = elements.some((e) => e.locked);
  const borderColor = anyLocked ? '#F59E0B' : '#3B82F6';

  if (elements.length === 1 && (elements[0].type === 'line' || elements[0].type === 'connector')) {
    const line = elements[0];
    const p1 = slideToScreen(viewport, line.x1, line.y1);
    const p2 = slideToScreen(viewport, line.x2, line.y2);
    for (const pt of [p1, p2]) {
      ctx.fillStyle = '#FFFFFF';
      ctx.strokeStyle = borderColor;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  const centerScreen = slideToScreen(viewport, bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  const screenW = bounds.width * viewport.zoom;
  const screenH = bounds.height * viewport.zoom;

  ctx.save();
  ctx.translate(centerScreen.x, centerScreen.y);
  ctx.rotate((bounds.rotation * Math.PI) / 180);
  ctx.strokeStyle = borderColor;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(-screenW / 2, -screenH / 2, screenW, screenH);

  // Connector stem to rotation handle
  if (!anyLocked) {
    ctx.beginPath();
    ctx.moveTo(0, -screenH / 2);
    ctx.lineTo(0, -screenH / 2 - 24);
    ctx.stroke();
  }
  ctx.restore();

  if (!anyLocked) {
    const handles = getHandlePositions(bounds, viewport.zoom);
    for (const h of handles) {
      const sp = slideToScreen(viewport, h.x, h.y);
      ctx.fillStyle = '#FFFFFF';
      ctx.strokeStyle = borderColor;
      ctx.lineWidth = 1.75;
      if (h.kind === 'rotate') {
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.fillRect(sp.x - 4.5, sp.y - 4.5, 9, 9);
        ctx.strokeRect(sp.x - 4.5, sp.y - 4.5, 9, 9);
      }
    }
  }

  ctx.restore();
}

export type AlignMode = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';

export function alignElements(
  elements: SlideElement[],
  selectedIds: string[],
  mode: AlignMode,
  slideWidth: number,
  slideHeight: number
): SlideElement[] {
  const selected = elements.filter((e) => selectedIds.includes(e.id) && !e.locked);
  if (selected.length === 0) return elements;

  const useSlideBounds = selected.length === 1;
  const ref = useSlideBounds
    ? { x: 0, y: 0, width: slideWidth, height: slideHeight }
    : getSelectionBounds(selected)!;

  return elements.map((el) => {
    if (!selectedIds.includes(el.id) || el.locked) return el;
    let dx = 0;
    let dy = 0;
    switch (mode) {
      case 'left':
        dx = ref.x - el.x;
        break;
      case 'center':
        dx = ref.x + ref.width / 2 - (el.x + el.width / 2);
        break;
      case 'right':
        dx = ref.x + ref.width - (el.x + el.width);
        break;
      case 'top':
        dy = ref.y - el.y;
        break;
      case 'middle':
        dy = ref.y + ref.height / 2 - (el.y + el.height / 2);
        break;
      case 'bottom':
        dy = ref.y + ref.height - (el.y + el.height);
        break;
    }
    return translateElement(el, dx, dy);
  });
}

export function distributeElements(
  elements: SlideElement[],
  selectedIds: string[],
  axis: 'horizontal' | 'vertical'
): SlideElement[] {
  const selected = elements.filter((e) => selectedIds.includes(e.id) && !e.locked);
  if (selected.length < 3) return elements;

  const sorted = [...selected].sort((a, b) => (axis === 'horizontal' ? a.x - b.x : a.y - b.y));
  const first = sorted[0];
  const last = sorted[sorted.length - 1];

  const totalSpan =
    axis === 'horizontal'
      ? last.x + last.width - first.x
      : last.y + last.height - first.y;
  const totalSize = sorted.reduce((acc, el) => acc + (axis === 'horizontal' ? el.width : el.height), 0);
  const gap = (totalSpan - totalSize) / (sorted.length - 1);

  const deltaById = new Map<string, { dx: number; dy: number }>();
  let cursor = axis === 'horizontal' ? first.x : first.y;
  for (const el of sorted) {
    if (axis === 'horizontal') {
      deltaById.set(el.id, { dx: cursor - el.x, dy: 0 });
      cursor += el.width + gap;
    } else {
      deltaById.set(el.id, { dx: 0, dy: cursor - el.y });
      cursor += el.height + gap;
    }
  }

  return elements.map((el) => {
    const d = deltaById.get(el.id);
    return d ? translateElement(el, d.dx, d.dy) : el;
  });
}

export function translateElement(el: SlideElement, dx: number, dy: number): SlideElement {
  const next = structuredClone(el);
  next.x += dx;
  next.y += dy;
  if (next.type === 'line' || next.type === 'connector') {
    next.x1 += dx;
    next.y1 += dy;
    next.x2 += dx;
    next.y2 += dy;
  } else if (next.type === 'group') {
    next.children = next.children.map((c) => translateElement(c, dx, dy));
  }
  return next;
}

export function groupSelectedElements(
  elements: SlideElement[],
  selectedIds: string[]
): { elements: SlideElement[]; groupId: string | null } {
  if (selectedIds.length < 2) return { elements, groupId: null };
  const selected = elements.filter((e) => selectedIds.includes(e.id) && !e.locked);
  if (selected.length < 2) return { elements, groupId: null };

  const bounds = getSelectionBounds(selected)!;
  const group: GroupElement = {
    id: makeId('grp'),
    type: 'group',
    name: 'Group',
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    rotation: 0,
    opacity: 1,
    children: selected.map((c) => structuredClone(c)),
  };

  const firstIndex = elements.findIndex((e) => selectedIds.includes(e.id));
  const remaining = elements.filter((e) => !selectedIds.includes(e.id));
  remaining.splice(Math.max(0, firstIndex), 0, group);
  return { elements: remaining, groupId: group.id };
}

export function ungroupSelectedElements(
  elements: SlideElement[],
  selectedIds: string[]
): { elements: SlideElement[]; ungroupedIds: string[] } {
  const out: SlideElement[] = [];
  const ungroupedIds: string[] = [];

  for (const el of elements) {
    if (el.type === 'group' && selectedIds.includes(el.id) && !el.locked) {
      for (const child of el.children) {
        const cloned = structuredClone(child);
        ungroupedIds.push(cloned.id);
        out.push(cloned);
      }
    } else {
      out.push(el);
    }
  }
  return { elements: out, ungroupedIds };
}

export function reorderElementZOrder(
  elements: SlideElement[],
  selectedIds: string[],
  action: 'forward' | 'backward' | 'front' | 'back'
): SlideElement[] {
  const list = [...elements];
  if (selectedIds.length === 0) return list;

  if (action === 'front') {
    const rest = list.filter((e) => !selectedIds.includes(e.id));
    const sel = list.filter((e) => selectedIds.includes(e.id));
    return [...rest, ...sel];
  }
  if (action === 'back') {
    const sel = list.filter((e) => selectedIds.includes(e.id));
    const rest = list.filter((e) => !selectedIds.includes(e.id));
    return [...sel, ...rest];
  }
  if (action === 'forward') {
    for (let i = list.length - 2; i >= 0; i--) {
      if (selectedIds.includes(list[i].id) && !selectedIds.includes(list[i + 1].id)) {
        [list[i], list[i + 1]] = [list[i + 1], list[i]];
      }
    }
    return list;
  }
  // backward
  for (let i = 1; i < list.length; i++) {
    if (selectedIds.includes(list[i].id) && !selectedIds.includes(list[i - 1].id)) {
      [list[i], list[i - 1]] = [list[i - 1], list[i]];
    }
  }
  return list;
}
