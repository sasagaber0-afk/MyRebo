import type { AnnotationItem, AnnotationPoint, AnnotationTool } from '@shared/documentModel';
import { makeId } from '@engine/document/documentFactory';
import { eraseItemsAlongSegment, type EraserMode } from './partialEraser';

export interface AnnotationToolSettings {
  tool: AnnotationTool;
  color: string;
  thickness: number; // pt
  opacity: number; // 0..1
  temporary: boolean;
  eraserMode: EraserMode;
  eraserSizePt: number;
  spotlightRadius: number;
  magnifierScale: number;
  magnifierRadius: number;
  focusDimOpacity: number; // 0.1..0.92
  focusBorderOpacity: number; // 0.1..1.0
  focusBorderDashed: boolean;
  mmPerPt: number | null;
  pinQuizHiddenByDefault: boolean;
}

export const DEFAULT_ANNOTATION_SETTINGS: AnnotationToolSettings = {
  tool: 'none',
  color: '#EF4444',
  thickness: 3.5,
  opacity: 0.92,
  temporary: false,
  eraserMode: 'partial',
  eraserSizePt: 16,
  spotlightRadius: 64,
  magnifierScale: 2.5,
  magnifierRadius: 68,
  focusDimOpacity: 0.56,
  focusBorderOpacity: 0.65,
  focusBorderDashed: true,
  mmPerPt: null,
  pinQuizHiddenByDefault: true,
};

interface AnnotationSnapshot {
  slideId: string;
  items: AnnotationItem[];
}

export function computeDistancePt(a: AnnotationPoint, b: AnnotationPoint): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export function computeAngleDeg(a: AnnotationPoint, vertex: AnnotationPoint, c: AnnotationPoint): number {
  const v1x = a.x - vertex.x;
  const v1y = a.y - vertex.y;
  const v2x = c.x - vertex.x;
  const v2y = c.y - vertex.y;
  const mag = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y);
  if (mag < 1e-6) return 0;
  const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / mag));
  return Math.round(((Math.acos(cos) * 180) / Math.PI) * 10) / 10;
}

export class AnnotationStore {
  private bySlide: Record<string, AnnotationItem[]> = {};
  private undoStack: AnnotationSnapshot[] = [];
  private redoStack: AnnotationSnapshot[] = [];
  private activeTransaction: AnnotationSnapshot | null = null;
  private transactionDirty = false;

  public getAll(): Record<string, AnnotationItem[]> {
    return this.bySlide;
  }

  public getForSlide(slideId: string): AnnotationItem[] {
    return this.bySlide[slideId] ?? [];
  }

  public nextPinNumber(slideId: string): number {
    const items = this.bySlide[slideId] ?? [];
    let maxPin = 0;
    for (const it of items) {
      if (it.kind === 'pin') {
        maxPin = Math.max(maxPin, it.pinNumber ?? 0);
      }
    }
    return maxPin + 1;
  }

  public addItem(item: AnnotationItem): void {
    this.pushUndo(item.slideId);
    const list = this.bySlide[item.slideId] ? [...this.bySlide[item.slideId]] : [];
    list.push(item);
    this.bySlide = { ...this.bySlide, [item.slideId]: list };
  }

  public togglePinRevealed(slideId: string, itemId: string): boolean {
    const existing = this.bySlide[slideId];
    if (!existing || existing.length === 0) return false;
    let found = false;
    const next = existing.map((it) => {
      if (it.id === itemId && it.kind === 'pin') {
        found = true;
        return { ...it, revealed: !it.revealed };
      }
      return it;
    });
    if (!found) return false;
    this.bySlide = { ...this.bySlide, [slideId]: next };
    return true;
  }

  public setAllPinsRevealed(slideId: string, revealed: boolean): boolean {
    const existing = this.bySlide[slideId];
    if (!existing || existing.length === 0) return false;
    let changed = false;
    const next = existing.map((it) => {
      if (it.kind === 'pin' && Boolean(it.revealed) !== revealed) {
        changed = true;
        return { ...it, revealed };
      }
      return it;
    });
    if (!changed) return false;
    this.bySlide = { ...this.bySlide, [slideId]: next };
    return true;
  }

  public updateFocusMaskStyle(
    slideId: string,
    patch: { dimOpacity?: number; borderOpacity?: number; dashed?: boolean }
  ): boolean {
    const existing = this.bySlide[slideId];
    if (!existing || existing.length === 0) return false;
    let changed = false;
    const next = existing.map((it) => {
      if (it.kind !== 'focusCircle' && it.kind !== 'focusRect' && it.kind !== 'focusFreehand') {
        return it;
      }
      const nextDim = patch.dimOpacity !== undefined ? patch.dimOpacity : it.dimOpacity;
      const nextBorder = patch.borderOpacity !== undefined ? patch.borderOpacity : it.borderOpacity;
      const nextDashed = patch.dashed !== undefined ? patch.dashed : it.dashed;
      if (nextDim !== it.dimOpacity || nextBorder !== it.borderOpacity || nextDashed !== it.dashed) {
        changed = true;
        return {
          ...it,
          dimOpacity: nextDim,
          borderOpacity: nextBorder,
          dashed: nextDashed,
        };
      }
      return it;
    });
    if (!changed) return false;
    this.bySlide = { ...this.bySlide, [slideId]: next };
    return true;
  }

  public hitTestPin(slideId: string, pt: AnnotationPoint, radiusPt = 16): AnnotationItem | null {
    const existing = this.bySlide[slideId];
    if (!existing) return null;
    for (let i = existing.length - 1; i >= 0; i--) {
      const it = existing[i];
      if (it.kind === 'pin' && it.points.length > 0) {
        if (Math.hypot(it.points[0].x - pt.x, it.points[0].y - pt.y) <= radiusPt) {
          return it;
        }
      }
    }
    return null;
  }

  public beginTransaction(slideId: string): boolean {
    if (this.activeTransaction) return false;
    this.activeTransaction = {
      slideId,
      items: structuredClone(this.bySlide[slideId] ?? []),
    };
    this.transactionDirty = false;
    return true;
  }

  public commitTransaction(): boolean {
    const tx = this.activeTransaction;
    this.activeTransaction = null;
    const dirty = this.transactionDirty;
    this.transactionDirty = false;
    if (!tx || !dirty) return false;
    this.undoStack.push(tx);
    if (this.undoStack.length > 80) this.undoStack.shift();
    this.redoStack = [];
    return true;
  }

  public cancelTransaction(): void {
    const tx = this.activeTransaction;
    this.activeTransaction = null;
    this.transactionDirty = false;
    if (tx) {
      this.bySlide = { ...this.bySlide, [tx.slideId]: tx.items };
    }
  }

  public eraseAlongSegment(
    slideId: string,
    segA: AnnotationPoint,
    segB: AnnotationPoint,
    radiusPt = 16,
    mode: EraserMode = 'partial'
  ): boolean {
    const existing = this.bySlide[slideId];
    if (!existing || existing.length === 0) return false;
    const res = eraseItemsAlongSegment(existing, segA, segB, radiusPt, mode);
    if (!res.changed) return false;
    if (this.activeTransaction && this.activeTransaction.slideId === slideId) {
      this.transactionDirty = true;
    } else {
      this.pushUndo(slideId);
    }
    this.bySlide = { ...this.bySlide, [slideId]: res.items };
    return true;
  }

  public replaceSlideItems(slideId: string, items: AnnotationItem[], pushUndo = true): void {
    if (pushUndo) {
      if (this.activeTransaction && this.activeTransaction.slideId === slideId) {
        this.transactionDirty = true;
      } else {
        this.pushUndo(slideId);
      }
    }
    this.bySlide = { ...this.bySlide, [slideId]: structuredClone(items) };
  }

  public updateItemsById(
    slideId: string,
    updater: (item: AnnotationItem) => AnnotationItem,
    ids: string[],
    pushUndo = true
  ): boolean {
    const existing = this.bySlide[slideId];
    if (!existing || existing.length === 0 || ids.length === 0) return false;
    const idSet = new Set(ids);
    let changed = false;
    const next = existing.map((it) => {
      if (!idSet.has(it.id)) return it;
      changed = true;
      return updater(it);
    });
    if (!changed) return false;
    if (pushUndo) {
      if (this.activeTransaction && this.activeTransaction.slideId === slideId) {
        this.transactionDirty = true;
      } else {
        this.pushUndo(slideId);
      }
    }
    this.bySlide = { ...this.bySlide, [slideId]: next };
    return true;
  }

  public deleteItemsById(slideId: string, ids: string[]): boolean {
    const existing = this.bySlide[slideId];
    if (!existing || existing.length === 0 || ids.length === 0) return false;
    const idSet = new Set(ids);
    const next = existing.filter((it) => !idSet.has(it.id));
    if (next.length === existing.length) return false;
    this.pushUndo(slideId);
    this.bySlide = { ...this.bySlide, [slideId]: next };
    return true;
  }

  public eraseAtPoint(slideId: string, pt: AnnotationPoint, radiusPt = 14): boolean {
    const existing = this.bySlide[slideId];
    if (!existing || existing.length === 0) return false;
    const kept = existing.filter((item) => !this.hitTestAnnotation(item, pt, radiusPt));
    if (kept.length === existing.length) return false;
    this.pushUndo(slideId);
    this.bySlide = { ...this.bySlide, [slideId]: kept };
    return true;
  }

  public clearSlide(slideId: string): void {
    if (!this.bySlide[slideId] || this.bySlide[slideId].length === 0) return;
    this.pushUndo(slideId);
    this.bySlide = { ...this.bySlide, [slideId]: [] };
  }

  public pruneExpiredTemporary(maxAgeMs = 5000): boolean {
    const now = Date.now();
    let changed = false;
    const next: Record<string, AnnotationItem[]> = {};
    for (const [sid, list] of Object.entries(this.bySlide)) {
      const filtered = list.filter((it) => !it.temporary || now - it.createdAt < maxAgeMs);
      if (filtered.length !== list.length) changed = true;
      next[sid] = filtered;
    }
    if (changed) this.bySlide = next;
    return changed;
  }

  public canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  public canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  public undo(): void {
    const snap = this.undoStack.pop();
    if (!snap) return;
    this.redoStack.push({
      slideId: snap.slideId,
      items: structuredClone(this.bySlide[snap.slideId] ?? []),
    });
    this.bySlide = { ...this.bySlide, [snap.slideId]: snap.items };
  }

  public redo(): void {
    const snap = this.redoStack.pop();
    if (!snap) return;
    this.undoStack.push({
      slideId: snap.slideId,
      items: structuredClone(this.bySlide[snap.slideId] ?? []),
    });
    this.bySlide = { ...this.bySlide, [snap.slideId]: snap.items };
  }

  private pushUndo(slideId: string): void {
    this.undoStack.push({
      slideId,
      items: structuredClone(this.bySlide[slideId] ?? []),
    });
    if (this.undoStack.length > 80) this.undoStack.shift();
    this.redoStack = [];
  }

  private hitTestAnnotation(item: AnnotationItem, pt: AnnotationPoint, radius: number): boolean {
    const r = Math.max(radius, item.thickness);
    if (item.kind === 'pin' && item.points.length > 0) {
      return Math.hypot(item.points[0].x - pt.x, item.points[0].y - pt.y) <= Math.max(r, 14);
    }
    if ((item.kind === 'rect' || item.kind === 'focusRect') && item.points.length >= 2) {
      const p0 = item.points[0];
      const p1 = item.points[item.points.length - 1];
      const rx = Math.min(p0.x, p1.x);
      const ry = Math.min(p0.y, p1.y);
      const rw = Math.abs(p1.x - p0.x);
      const rh = Math.abs(p1.y - p0.y);
      const tl = { x: rx, y: ry };
      const tr = { x: rx + rw, y: ry };
      const br = { x: rx + rw, y: ry + rh };
      const bl = { x: rx, y: ry + rh };
      return (
        pointToSegmentDistance(pt, tl, tr) <= r ||
        pointToSegmentDistance(pt, tr, br) <= r ||
        pointToSegmentDistance(pt, br, bl) <= r ||
        pointToSegmentDistance(pt, bl, tl) <= r
      );
    }
    if ((item.kind === 'circle' || item.kind === 'focusCircle') && item.points.length >= 2) {
      const p0 = item.points[0];
      const p1 = item.points[item.points.length - 1];
      const cx = (p0.x + p1.x) / 2;
      const cy = (p0.y + p1.y) / 2;
      const ax = Math.max(1, Math.abs(p1.x - p0.x) / 2);
      const ay = Math.max(1, Math.abs(p1.y - p0.y) / 2);
      const segs = 24;
      for (let i = 0; i < segs; i++) {
        const a0 = (i / segs) * Math.PI * 2;
        const a1 = ((i + 1) / segs) * Math.PI * 2;
        const q0 = { x: cx + ax * Math.cos(a0), y: cy + ay * Math.sin(a0) };
        const q1 = { x: cx + ax * Math.cos(a1), y: cy + ay * Math.sin(a1) };
        if (pointToSegmentDistance(pt, q0, q1) <= r) return true;
      }
      return false;
    }

    for (const p of item.points) {
      if (Math.hypot(p.x - pt.x, p.y - pt.y) <= r) return true;
    }
    if (item.points.length >= 2) {
      for (let i = 1; i < item.points.length; i++) {
        const a = item.points[i - 1];
        const b = item.points[i];
        if (pointToSegmentDistance(pt, a, b) <= r) return true;
      }
      if (item.kind === 'focusFreehand' && item.points.length >= 3) {
        const first = item.points[0];
        const last = item.points[item.points.length - 1];
        if (pointToSegmentDistance(pt, last, first) <= r) return true;
      }
    }
    return false;
  }
}

function pointToSegmentDistance(p: AnnotationPoint, a: AnnotationPoint, b: AnnotationPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function createAnnotationItem(
  slideId: string,
  kind: AnnotationItem['kind'],
  settings: AnnotationToolSettings,
  points: AnnotationPoint[],
  text?: string,
  extra?: { pinNumber?: number; revealed?: boolean }
): AnnotationItem {
  const isFocusMask = kind === 'focusCircle' || kind === 'focusRect' || kind === 'focusFreehand';
  return {
    id: makeId('ann'),
    slideId,
    kind,
    color: settings.color,
    thickness: kind === 'highlighter' ? Math.max(12, settings.thickness * 3.5) : settings.thickness,
    opacity: kind === 'highlighter' ? Math.min(0.42, settings.opacity) : isFocusMask ? 1 : settings.opacity,
    dimOpacity: isFocusMask ? settings.focusDimOpacity : undefined,
    borderOpacity: isFocusMask ? settings.focusBorderOpacity : undefined,
    dashed: isFocusMask ? settings.focusBorderDashed : undefined,
    mmPerPt: kind === 'ruler' ? (settings.mmPerPt ?? undefined) : undefined,
    pinNumber: kind === 'pin' ? extra?.pinNumber : undefined,
    revealed: kind === 'pin' ? (extra?.revealed ?? !settings.pinQuizHiddenByDefault) : undefined,
    temporary: settings.temporary,
    points,
    text,
    createdAt: Date.now(),
  };
}
