import {
  DEFAULT_ANNOTATION_LAYER_ID,
  createDefaultAnnotationLayers,
  resolveAnnotationLayerId,
  type AnnotationItem,
  type AnnotationLayerId,
  type AnnotationLayerState,
  type AnnotationPoint,
  type AnnotationTool,
} from '@shared/documentModel';
import { makeId } from '@engine/document/documentFactory';
import { eraseItemsAlongSegment, type EraserMode } from './partialEraser';

export interface AnnotationToolSettings {
  tool: AnnotationTool;
  activeLayerId: AnnotationLayerId;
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
  activeLayerId: DEFAULT_ANNOTATION_LAYER_ID,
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

export type AnnotationActionOwner = 'operator' | 'board';

interface AnnotationSnapshot {
  slideId: string;
  items: AnnotationItem[];
  owner: AnnotationActionOwner;
}

function resolveAnnotationOwner(item: Pick<AnnotationItem, 'author'>): AnnotationActionOwner {
  return item.author === 'board' ? 'board' : 'operator';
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
  private layers: AnnotationLayerState[] = createDefaultAnnotationLayers();
  private undoStack: AnnotationSnapshot[] = [];
  private redoStack: AnnotationSnapshot[] = [];
  private activeTransaction: AnnotationSnapshot | null = null;
  private transactionDirty = false;
  private temporaryCount = 0;

  private recalculateTemporaryCount(): void {
    let count = 0;
    for (const list of Object.values(this.bySlide)) {
      for (const it of list) {
        if (it.temporary) count += 1;
      }
    }
    this.temporaryCount = count;
  }

  public getTemporaryCount(): number {
    return this.temporaryCount;
  }

  public getLayers(): AnnotationLayerState[] {
    return this.layers.map((l) => ({ ...l }));
  }

  public setLayers(layers: AnnotationLayerState[]): void {
    const byId = new Map(layers.map((l) => [l.id, l]));
    this.layers = createDefaultAnnotationLayers().map((def) => {
      const incoming = byId.get(def.id);
      return incoming
        ? {
            ...def,
            visible: Boolean(incoming.visible),
            locked: Boolean(incoming.locked),
            color: typeof incoming.color === 'string' && incoming.color ? incoming.color : def.color,
          }
        : def;
    });
  }

  public isLayerVisible(layerId: AnnotationLayerId): boolean {
    return this.layers.find((l) => l.id === layerId)?.visible ?? true;
  }

  public isLayerLocked(layerId: AnnotationLayerId): boolean {
    return this.layers.find((l) => l.id === layerId)?.locked ?? false;
  }

  public setLayerVisible(layerId: AnnotationLayerId, visible: boolean): AnnotationLayerState[] {
    this.layers = this.layers.map((l) => (l.id === layerId ? { ...l, visible } : l));
    return this.getLayers();
  }

  public toggleLayerVisible(layerId: AnnotationLayerId): AnnotationLayerState[] {
    this.layers = this.layers.map((l) => (l.id === layerId ? { ...l, visible: !l.visible } : l));
    return this.getLayers();
  }

  public setLayerLocked(layerId: AnnotationLayerId, locked: boolean): AnnotationLayerState[] {
    this.layers = this.layers.map((l) => (l.id === layerId ? { ...l, locked } : l));
    return this.getLayers();
  }

  public toggleLayerLocked(layerId: AnnotationLayerId): AnnotationLayerState[] {
    this.layers = this.layers.map((l) => (l.id === layerId ? { ...l, locked: !l.locked } : l));
    return this.getLayers();
  }

  private canMutateItem(item: AnnotationItem): boolean {
    return !this.isLayerLocked(resolveAnnotationLayerId(item));
  }

  public getAll(): Record<string, AnnotationItem[]> {
    return this.bySlide;
  }

  public getForSlide(slideId: string): AnnotationItem[] {
    return this.bySlide[slideId] ?? [];
  }

  public getVisibleForSlide(slideId: string): AnnotationItem[] {
    const list = this.bySlide[slideId];
    if (!list || list.length === 0) return [];
    return list.filter((it) => this.isLayerVisible(resolveAnnotationLayerId(it)));
  }

  public getVisibleAll(): Record<string, AnnotationItem[]> {
    const out: Record<string, AnnotationItem[]> = {};
    for (const [sid, list] of Object.entries(this.bySlide)) {
      const visible = list.filter((it) => this.isLayerVisible(resolveAnnotationLayerId(it)));
      if (visible.length > 0) {
        out[sid] = visible;
      }
    }
    return out;
  }

  public getPersistentAll(): Record<string, AnnotationItem[]> {
    const out: Record<string, AnnotationItem[]> = {};
    for (const [sid, list] of Object.entries(this.bySlide)) {
      const persistent = list
        .filter((it) => !it.temporary)
        .map((it) => ({ ...it, layerId: resolveAnnotationLayerId(it) }));
      if (persistent.length > 0) {
        out[sid] = persistent;
      }
    }
    return out;
  }

  public loadPersistentState(
    bySlide: Record<string, AnnotationItem[]>,
    layers?: AnnotationLayerState[]
  ): void {
    if (layers) {
      this.setLayers(layers);
    }
    const next: Record<string, AnnotationItem[]> = {};
    for (const [sid, list] of Object.entries(bySlide ?? {})) {
      if (!Array.isArray(list)) continue;
      const cleaned = list
        .filter((it) => it && !it.temporary && Array.isArray(it.points))
        .map((it) => ({
          ...structuredClone(it),
          slideId: sid,
          layerId: resolveAnnotationLayerId(it),
          temporary: false,
        }));
      if (cleaned.length > 0) {
        next[sid] = cleaned;
      }
    }
    this.bySlide = next;
    this.undoStack = [];
    this.redoStack = [];
    this.activeTransaction = null;
    this.transactionDirty = false;
    this.recalculateTemporaryCount();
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

  public addItem(item: AnnotationItem): boolean {
    const layerId = resolveAnnotationLayerId(item);
    if (this.isLayerLocked(layerId)) return false;
    const normalized: AnnotationItem = item.layerId ? item : { ...item, layerId };
    this.pushUndo(normalized.slideId, resolveAnnotationOwner(normalized));
    const list = this.bySlide[normalized.slideId] ? [...this.bySlide[normalized.slideId]] : [];
    list.push(normalized);
    this.bySlide = { ...this.bySlide, [normalized.slideId]: list };
    if (normalized.temporary) {
      this.temporaryCount += 1;
    }
    return true;
  }

  public togglePinRevealed(slideId: string, itemId: string): boolean {
    const existing = this.bySlide[slideId];
    if (!existing || existing.length === 0) return false;
    let found = false;
    const next = existing.map((it) => {
      if (it.id === itemId && it.kind === 'pin' && this.canMutateItem(it)) {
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
      if (it.kind === 'pin' && this.canMutateItem(it) && Boolean(it.revealed) !== revealed) {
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
      if (
        (it.kind !== 'focusCircle' && it.kind !== 'focusRect' && it.kind !== 'focusFreehand') ||
        !this.canMutateItem(it)
      ) {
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

  public beginTransaction(slideId: string, owner: AnnotationActionOwner = 'operator'): boolean {
    if (this.activeTransaction) return false;
    this.activeTransaction = {
      slideId,
      items: structuredClone(this.bySlide[slideId] ?? []),
      owner,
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
    this.redoStack = this.redoStack.filter(
      (r) =>
        r.owner !== tx.owner ||
        ((tx.slideId.startsWith('pane::') || r.slideId.startsWith('pane::')) &&
          r.slideId !== tx.slideId)
    );
    return true;
  }

  public cancelTransaction(): void {
    const tx = this.activeTransaction;
    this.activeTransaction = null;
    this.transactionDirty = false;
    if (tx) {
      this.bySlide = { ...this.bySlide, [tx.slideId]: tx.items };
      this.recalculateTemporaryCount();
    }
  }

  public eraseAlongSegment(
    slideId: string,
    segA: AnnotationPoint,
    segB: AnnotationPoint,
    radiusPt = 16,
    mode: EraserMode = 'partial',
    owner: AnnotationActionOwner = 'operator'
  ): boolean {
    const existing = this.bySlide[slideId];
    if (!existing || existing.length === 0) return false;
    let anyChanged = false;
    const next: AnnotationItem[] = [];
    for (const item of existing) {
      const layerId = resolveAnnotationLayerId(item);
      if (this.isLayerLocked(layerId) || !this.isLayerVisible(layerId)) {
        next.push(item);
        continue;
      }
      const res = eraseItemsAlongSegment([item], segA, segB, radiusPt, mode);
      if (res.changed) anyChanged = true;
      next.push(...res.items);
    }
    if (!anyChanged) return false;
    if (this.activeTransaction && this.activeTransaction.slideId === slideId) {
      this.transactionDirty = true;
    } else {
      this.pushUndo(slideId, owner);
    }
    this.bySlide = { ...this.bySlide, [slideId]: next };
    this.recalculateTemporaryCount();
    return true;
  }

  public replaceSlideItems(
    slideId: string,
    items: AnnotationItem[],
    pushUndo = true,
    owner: AnnotationActionOwner = 'operator'
  ): void {
    const lockedExisting = (this.bySlide[slideId] ?? []).filter((it) => !this.canMutateItem(it));
    const lockedIds = new Set(lockedExisting.map((it) => it.id));
    const unlockedIncoming = structuredClone(items).filter(
      (it) => !lockedIds.has(it.id) && !this.isLayerLocked(resolveAnnotationLayerId(it))
    );
    if (pushUndo) {
      if (this.activeTransaction && this.activeTransaction.slideId === slideId) {
        this.transactionDirty = true;
      } else {
        this.pushUndo(slideId, owner);
      }
    }
    this.bySlide = { ...this.bySlide, [slideId]: [...lockedExisting, ...unlockedIncoming] };
    this.recalculateTemporaryCount();
  }

  public updateItemsById(
    slideId: string,
    updater: (item: AnnotationItem) => AnnotationItem,
    ids: string[],
    pushUndo = true,
    owner: AnnotationActionOwner = 'operator'
  ): boolean {
    const existing = this.bySlide[slideId];
    if (!existing || existing.length === 0 || ids.length === 0) return false;
    const idSet = new Set(ids);
    let changed = false;
    const next = existing.map((it) => {
      if (!idSet.has(it.id) || !this.canMutateItem(it)) return it;
      changed = true;
      return updater(it);
    });
    if (!changed) return false;
    if (pushUndo) {
      if (this.activeTransaction && this.activeTransaction.slideId === slideId) {
        this.transactionDirty = true;
      } else {
        this.pushUndo(slideId, owner);
      }
    }
    this.bySlide = { ...this.bySlide, [slideId]: next };
    this.recalculateTemporaryCount();
    return true;
  }

  public deleteItemsById(slideId: string, ids: string[], owner: AnnotationActionOwner = 'operator'): boolean {
    const existing = this.bySlide[slideId];
    if (!existing || existing.length === 0 || ids.length === 0) return false;
    const idSet = new Set(ids);
    const next = existing.filter((it) => !idSet.has(it.id) || !this.canMutateItem(it));
    if (next.length === existing.length) return false;
    this.pushUndo(slideId, owner);
    this.bySlide = { ...this.bySlide, [slideId]: next };
    this.recalculateTemporaryCount();
    return true;
  }

  public eraseAtPoint(
    slideId: string,
    pt: AnnotationPoint,
    radiusPt = 14,
    owner: AnnotationActionOwner = 'operator'
  ): boolean {
    const existing = this.bySlide[slideId];
    if (!existing || existing.length === 0) return false;
    const kept = existing.filter((item) => {
      const layerId = resolveAnnotationLayerId(item);
      if (this.isLayerLocked(layerId) || !this.isLayerVisible(layerId)) return true;
      return !this.hitTestAnnotation(item, pt, radiusPt);
    });
    if (kept.length === existing.length) return false;
    this.pushUndo(slideId, owner);
    this.bySlide = { ...this.bySlide, [slideId]: kept };
    this.recalculateTemporaryCount();
    return true;
  }

  public clearSlide(slideId: string, owner: AnnotationActionOwner = 'operator'): void {
    const existing = this.bySlide[slideId];
    if (!existing || existing.length === 0) return;
    const keptLocked = existing.filter((it) => !this.canMutateItem(it));
    if (keptLocked.length === existing.length) return;
    this.pushUndo(slideId, owner);
    this.bySlide = { ...this.bySlide, [slideId]: keptLocked };
    this.recalculateTemporaryCount();
  }

  public clearLayerOnSlide(
    slideId: string,
    layerId: AnnotationLayerId,
    owner: AnnotationActionOwner = 'operator'
  ): boolean {
    if (this.isLayerLocked(layerId)) return false;
    const existing = this.bySlide[slideId];
    if (!existing || existing.length === 0) return false;
    const kept = existing.filter((it) => resolveAnnotationLayerId(it) !== layerId);
    if (kept.length === existing.length) return false;
    this.pushUndo(slideId, owner);
    this.bySlide = { ...this.bySlide, [slideId]: kept };
    this.recalculateTemporaryCount();
    return true;
  }

  public pruneDocument(docId: string, slideIds: Iterable<string>): boolean {
    const slideIdSet = new Set(slideIds);
    const belongsToClosedDoc = (scopeKey: string): boolean => {
      if (slideIdSet.has(scopeKey)) return true;
      if (scopeKey.startsWith('pane::')) {
        const parts = scopeKey.split('::');
        const scopeDocId = parts[2];
        const scopeSlideId = parts[3];
        return scopeDocId === docId || (scopeSlideId ? slideIdSet.has(scopeSlideId) : false);
      }
      return false;
    };

    let changed = false;
    const nextBySlide: Record<string, AnnotationItem[]> = {};
    for (const [k, items] of Object.entries(this.bySlide)) {
      if (belongsToClosedDoc(k)) {
        changed = true;
      } else {
        nextBySlide[k] = items;
      }
    }
    this.bySlide = nextBySlide;

    const prevUndoLen = this.undoStack.length;
    this.undoStack = this.undoStack.filter((e) => !belongsToClosedDoc(e.slideId));
    if (this.undoStack.length !== prevUndoLen) changed = true;

    const prevRedoLen = this.redoStack.length;
    this.redoStack = this.redoStack.filter((e) => !belongsToClosedDoc(e.slideId));
    if (this.redoStack.length !== prevRedoLen) changed = true;

    if (this.activeTransaction && belongsToClosedDoc(this.activeTransaction.slideId)) {
      this.activeTransaction = null;
      this.transactionDirty = false;
    }

    this.recalculateTemporaryCount();
    return changed;
  }

  public pruneExpiredTemporary(maxAgeMs = 5000, nowMs = Date.now()): boolean {
    if (this.temporaryCount === 0) return false;
    let changed = false;
    let remainingTemp = 0;
    const next: Record<string, AnnotationItem[]> = {};
    for (const [sid, list] of Object.entries(this.bySlide)) {
      const filtered = list.filter((it) => {
        if (!it.temporary) return true;
        if (nowMs - it.createdAt < maxAgeMs) {
          remainingTemp += 1;
          return true;
        }
        return false;
      });
      if (filtered.length !== list.length) changed = true;
      next[sid] = filtered;
    }
    this.temporaryCount = remainingTemp;
    if (changed) this.bySlide = next;
    return changed;
  }

  public canUndo(scopeKey?: string): boolean {
    if (!scopeKey) return this.undoStack.length > 0;
    return this.undoStack.some((s) => s.slideId === scopeKey);
  }

  public canRedo(scopeKey?: string): boolean {
    if (!scopeKey) return this.redoStack.length > 0;
    return this.redoStack.some((s) => s.slideId === scopeKey);
  }

  public canUndoForOwner(owner: AnnotationActionOwner, scopeKey?: string): boolean {
    return this.undoStack.some((s) => s.owner === owner && (!scopeKey || s.slideId === scopeKey));
  }

  public canRedoForOwner(owner: AnnotationActionOwner, scopeKey?: string): boolean {
    return this.redoStack.some((s) => s.owner === owner && (!scopeKey || s.slideId === scopeKey));
  }

  private mergeRespectingLocked(slideId: string, targetItems: AnnotationItem[]): AnnotationItem[] {
    const current = this.bySlide[slideId] ?? [];
    const currentLocked = current.filter((it) => !this.canMutateItem(it));
    if (currentLocked.length === 0) {
      return targetItems.filter((it) => this.canMutateItem(it));
    }
    const lockedIds = new Set(currentLocked.map((it) => it.id));
    const targetUnlocked = targetItems.filter((it) => !lockedIds.has(it.id) && this.canMutateItem(it));
    return [...currentLocked, ...targetUnlocked];
  }

  private mergeRespectingOwnerAndLocked(
    slideId: string,
    targetItems: AnnotationItem[],
    owner: AnnotationActionOwner
  ): AnnotationItem[] {
    const current = this.bySlide[slideId] ?? [];
    const preserved = current.filter(
      (it) => !this.canMutateItem(it) || resolveAnnotationOwner(it) !== owner
    );
    const preservedIds = new Set(preserved.map((it) => it.id));
    const restoredOwnedUnlocked = targetItems.filter(
      (it) => !preservedIds.has(it.id) && this.canMutateItem(it) && resolveAnnotationOwner(it) === owner
    );
    return [...preserved, ...restoredOwnedUnlocked];
  }

  public undo(scopeKey?: string): void {
    let snap: AnnotationSnapshot | undefined;
    if (!scopeKey) {
      snap = this.undoStack.pop();
    } else {
      for (let i = this.undoStack.length - 1; i >= 0; i--) {
        if (this.undoStack[i].slideId === scopeKey) {
          snap = this.undoStack.splice(i, 1)[0];
          break;
        }
      }
    }
    if (!snap) return;
    this.redoStack.push({
      slideId: snap.slideId,
      items: structuredClone(this.bySlide[snap.slideId] ?? []),
      owner: snap.owner,
    });
    this.bySlide = { ...this.bySlide, [snap.slideId]: this.mergeRespectingLocked(snap.slideId, snap.items) };
    this.recalculateTemporaryCount();
  }

  public redo(scopeKey?: string): void {
    let snap: AnnotationSnapshot | undefined;
    if (!scopeKey) {
      snap = this.redoStack.pop();
    } else {
      for (let i = this.redoStack.length - 1; i >= 0; i--) {
        if (this.redoStack[i].slideId === scopeKey) {
          snap = this.redoStack.splice(i, 1)[0];
          break;
        }
      }
    }
    if (!snap) return;
    this.undoStack.push({
      slideId: snap.slideId,
      items: structuredClone(this.bySlide[snap.slideId] ?? []),
      owner: snap.owner,
    });
    this.bySlide = { ...this.bySlide, [snap.slideId]: this.mergeRespectingLocked(snap.slideId, snap.items) };
    this.recalculateTemporaryCount();
  }

  public undoForOwner(owner: AnnotationActionOwner, scopeKey?: string): boolean {
    let idx = -1;
    for (let i = this.undoStack.length - 1; i >= 0; i--) {
      if (this.undoStack[i].owner === owner && (!scopeKey || this.undoStack[i].slideId === scopeKey)) {
        idx = i;
        break;
      }
    }
    if (idx < 0) return false;
    const [snap] = this.undoStack.splice(idx, 1);
    this.redoStack.push({
      slideId: snap.slideId,
      items: structuredClone(this.bySlide[snap.slideId] ?? []),
      owner,
    });
    this.bySlide = {
      ...this.bySlide,
      [snap.slideId]: this.mergeRespectingOwnerAndLocked(snap.slideId, snap.items, owner),
    };
    this.recalculateTemporaryCount();
    return true;
  }

  public redoForOwner(owner: AnnotationActionOwner, scopeKey?: string): boolean {
    let idx = -1;
    for (let i = this.redoStack.length - 1; i >= 0; i--) {
      if (this.redoStack[i].owner === owner && (!scopeKey || this.redoStack[i].slideId === scopeKey)) {
        idx = i;
        break;
      }
    }
    if (idx < 0) return false;
    const [snap] = this.redoStack.splice(idx, 1);
    this.undoStack.push({
      slideId: snap.slideId,
      items: structuredClone(this.bySlide[snap.slideId] ?? []),
      owner,
    });
    this.bySlide = {
      ...this.bySlide,
      [snap.slideId]: this.mergeRespectingOwnerAndLocked(snap.slideId, snap.items, owner),
    };
    this.recalculateTemporaryCount();
    return true;
  }

  private pushUndo(slideId: string, owner: AnnotationActionOwner = 'operator'): void {
    this.undoStack.push({
      slideId,
      items: structuredClone(this.bySlide[slideId] ?? []),
      owner,
    });
    if (this.undoStack.length > 80) this.undoStack.shift();
    this.redoStack = this.redoStack.filter(
      (r) => r.owner !== owner || ((slideId.startsWith('pane::') || r.slideId.startsWith('pane::')) && r.slideId !== slideId)
    );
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
    if ((item.kind === 'circle' || item.kind === 'focusCircle' || item.kind === 'roiEllipse') && item.points.length >= 2) {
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
      if ((item.kind === 'focusFreehand' || item.kind === 'roiPolygon') && item.points.length >= 3) {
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
  extra?: {
    pinNumber?: number;
    revealed?: boolean;
    layerId?: AnnotationLayerId;
    author?: AnnotationItem['author'];
    roiStats?: AnnotationItem['roiStats'];
  }
): AnnotationItem {
  const isFocusMask = kind === 'focusCircle' || kind === 'focusRect' || kind === 'focusFreehand';
  return {
    id: makeId('ann'),
    slideId,
    layerId: extra?.layerId ?? settings.activeLayerId ?? DEFAULT_ANNOTATION_LAYER_ID,
    author: extra?.author ?? 'operator',
    kind,
    color: settings.color,
    thickness: kind === 'highlighter' ? Math.max(12, settings.thickness * 3.5) : settings.thickness,
    opacity: kind === 'highlighter' ? Math.min(0.42, settings.opacity) : isFocusMask ? 1 : settings.opacity,
    dimOpacity: isFocusMask ? settings.focusDimOpacity : undefined,
    borderOpacity: isFocusMask ? settings.focusBorderOpacity : undefined,
    dashed: isFocusMask ? settings.focusBorderDashed : undefined,
    mmPerPt:
      kind === 'ruler' || kind === 'roiEllipse' || kind === 'roiPolygon'
        ? (settings.mmPerPt ?? undefined)
        : undefined,
    roiStats: extra?.roiStats,
    pinNumber: kind === 'pin' ? extra?.pinNumber : undefined,
    revealed: kind === 'pin' ? (extra?.revealed ?? !settings.pinQuizHiddenByDefault) : undefined,
    temporary: settings.temporary,
    points,
    text,
    createdAt: Date.now(),
  };
}
