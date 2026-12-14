import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AnnotationStore } from '@engine/annotations/annotationEngine';
import {
  applyHandleResizeToBBox,
  computeMultiAnnotationBounds,
  findAnnotationsInMarquee,
  hitTestAnnotationItems,
  resizeAnnotationItem,
  translateAnnotationItem,
} from '@engine/annotations/annotationSelection';
import { eraseItemAlongSegment } from '@engine/annotations/partialEraser';
import {
  clampToolboxPosition,
  computeEdgeSnap,
  defaultToolboxPlacement,
} from '@engine/ui/toolboxLayout';
import type { AnnotationItem } from '@shared/documentModel';
import { matchesAction, resolveShortcuts } from '@shared/shortcuts';

function makeStroke(id = 'stroke-1'): AnnotationItem {
  const pts = [];
  for (let i = 0; i <= 10; i++) {
    pts.push({
      x: i * 20,
      y: 100,
      pressure: 0.2 + i * 0.08,
    });
  }
  return {
    id,
    slideId: 's1',
    kind: 'pen',
    color: '#EF4444',
    thickness: 4,
    opacity: 1,
    temporary: false,
    points: pts,
    createdAt: 1,
  };
}

describe('Task D — Partial Ink Eraser, Annotation Selection & Full-Workspace Toolbox', () => {
  it('splits freehand pen strokes cleanly with swept-capsule partial eraser and preserves interpolated pressure', () => {
    const stroke = makeStroke('s1-ink');
    // Swipe vertically across middle around x=100, radius 16pt
    const res = eraseItemAlongSegment(
      stroke,
      { x: 100, y: 75 },
      { x: 100, y: 125 },
      16,
      'partial'
    );

    expect(res.changed).toBe(true);
    expect(res.result.length).toBe(2);

    const leftPiece = res.result[0];
    const rightPiece = res.result[1];
    expect(leftPiece.points[leftPiece.points.length - 1].x).toBeLessThan(86);
    expect(rightPiece.points[0].x).toBeGreaterThan(114);
    expect(leftPiece.id).toBe('s1-ink');
    expect(rightPiece.id).not.toBe('s1-ink');

    // Pressure at split edges was interpolated smoothly between 0.2 and 1.0
    const endPressure = leftPiece.points[leftPiece.points.length - 1].pressure ?? 0;
    const startPressure = rightPiece.points[0].pressure ?? 0;
    expect(endPressure).toBeGreaterThan(0.2);
    expect(endPressure).toBeLessThan(0.95);
    expect(startPressure).toBeGreaterThan(endPressure);
  });

  it('erases whole shapes or strokes in object mode cleanly', () => {
    const stroke = makeStroke('obj-mode');
    const full = eraseItemAlongSegment(stroke, { x: 100, y: 90 }, { x: 100, y: 110 }, 10, 'object');
    expect(full.changed).toBe(true);
    expect(full.result.length).toBe(0);

    const rect: AnnotationItem = {
      id: 'rect-1',
      slideId: 's1',
      kind: 'rect',
      color: '#3B82F6',
      thickness: 3,
      opacity: 1,
      temporary: false,
      points: [
        { x: 50, y: 50 },
        { x: 150, y: 120 },
      ],
      createdAt: 1,
    };
    const rectErased = eraseItemAlongSegment(rect, { x: 100, y: 80 }, { x: 110, y: 85 }, 8, 'partial');
    expect(rectErased.changed).toBe(true);
    expect(rectErased.result.length).toBe(0);
  });

  it('groups an entire continuous partial-erase drag into one atomic Undo/Redo transaction', () => {
    const store = new AnnotationStore();
    store.addItem(makeStroke('tx-stroke'));

    // Continuous drag across several tiny segments
    store.beginTransaction('s1');
    store.eraseAlongSegment('s1', { x: 96, y: 80 }, { x: 98, y: 100 }, 14, 'partial');
    store.eraseAlongSegment('s1', { x: 98, y: 100 }, { x: 102, y: 118 }, 14, 'partial');
    store.eraseAlongSegment('s1', { x: 140, y: 90 }, { x: 142, y: 110 }, 14, 'partial');
    expect(store.commitTransaction()).toBe(true);

    const afterErase = store.getForSlide('s1');
    expect(afterErase.length).toBeGreaterThanOrEqual(2);

    // ONE single undo restores the entire unbroken original stroke
    store.undo();
    const afterUndo = store.getForSlide('s1');
    expect(afterUndo.length).toBe(1);
    expect(afterUndo[0].points.length).toBe(11);

    store.redo();
    expect(store.getForSlide('s1').length).toBe(afterErase.length);
  });

  it('selects, marquees, moves, resizes, and updates/deletes annotations accurately', () => {
    const stroke = makeStroke('sel-1');
    const rect: AnnotationItem = {
      id: 'sel-2',
      slideId: 's1',
      kind: 'rect',
      color: '#10B981',
      thickness: 2,
      opacity: 1,
      temporary: false,
      points: [
        { x: 300, y: 200 },
        { x: 380, y: 260 },
      ],
      createdAt: 1,
    };

    const hit = hitTestAnnotationItems([stroke, rect], { x: 105, y: 102 }, 8);
    expect(hit?.id).toBe('sel-1');
    expect(hitTestAnnotationItems([stroke, rect], { x: 500, y: 400 }, 8)).toBeNull();

    const mq = findAnnotationsInMarquee([stroke, rect], { x1: 280, y1: 180, x2: 400, y2: 280 });
    expect(mq.map((x) => x.id)).toEqual(['sel-2']);

    const moved = translateAnnotationItem(rect, 40, -25);
    expect(moved.points[0]).toEqual({ x: 340, y: 175 });
    expect(moved.points[1]).toEqual({ x: 420, y: 235 });

    const bbox = computeMultiAnnotationBounds([rect])!;
    const resizedBox = applyHandleResizeToBBox(bbox, 'se', 80, 60);
    const resized = resizeAnnotationItem(rect, bbox, resizedBox);
    expect(resized.points[1].x).toBeGreaterThan(rect.points[1].x);
    expect(resized.points[1].y).toBeGreaterThan(rect.points[1].y);

    const store = new AnnotationStore();
    store.addItem(rect);
    expect(store.updateItemsById('s1', (it) => ({ ...it, color: '#F59E0B' }), ['sel-2'])).toBe(true);
    expect(store.getForSlide('s1')[0].color).toBe('#F59E0B');
    expect(store.deleteItemsById('s1', ['sel-2'])).toBe(true);
    expect(store.getForSlide('s1').length).toBe(0);
    store.undo();
    expect(store.getForSlide('s1').length).toBe(1);
  });

  it('clamps, edge-snaps, and resets floating dock across full workspace bounds', () => {
    const vp = { width: 1280, height: 800 };
    const sz = { width: 480, height: 50 };

    const clamped = clampToolboxPosition({ x: -200, y: 9000 }, sz, vp, 8);
    expect(clamped.x).toBe(8);
    expect(clamped.y).toBe(800 - 50 - 8);

    const snapLeft = computeEdgeSnap({ x: 16, y: 250 }, sz, vp, 24, 10);
    expect(snapLeft.snappedEdge).toBe('left');
    expect(snapLeft.x).toBe(10);

    const snapRight = computeEdgeSnap({ x: 785, y: 250 }, sz, vp, 24, 10);
    expect(snapRight.snappedEdge).toBe('right');
    expect(snapRight.x).toBe(1280 - 480 - 10);

    const snapTop = computeEdgeSnap({ x: 350, y: 15 }, sz, vp, 24, 10);
    expect(snapTop.snappedEdge).toBe('top');
    expect(snapTop.y).toBe(10);

    const free = computeEdgeSnap({ x: 300, y: 300 }, sz, vp, 24, 10);
    expect(free.snappedEdge).toBe('free');

    const def = defaultToolboxPlacement(vp, sz);
    expect(def.orientation).toBe('horizontal');
    expect(def.x).toBeGreaterThan(200);
    expect(def.y).toBeGreaterThan(600);
  });

  it('keeps V for Pan and Shift+V for Select without shortcut collision', () => {
    const keymap = resolveShortcuts();
    const vOnly = { code: 'KeyV', key: 'v', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false } as KeyboardEvent;
    const shiftV = { code: 'KeyV', key: 'V', shiftKey: true, ctrlKey: false, metaKey: false, altKey: false } as KeyboardEvent;

    expect(matchesAction(vOnly, 'toolPan', keymap)).toBe(true);
    expect(matchesAction(vOnly, 'toolSelect', keymap)).toBe(false);
    expect(matchesAction(shiftV, 'toolSelect', keymap)).toBe(true);
    expect(matchesAction(shiftV, 'toolPan', keymap)).toBe(false);
  });

  it('[BUG-08] SlideCanvas handleDoubleClick includes annotationSettings and polygon commit dependencies', () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, '../src/renderer/components/SlideCanvas.tsx'),
      'utf8'
    );
    const match = src.match(/const handleDoubleClick = useCallback\(([\s\S]*?)\n  \);/);
    expect(match).not.toBeNull();
    const block = match![1];
    const depSection = block.slice(block.lastIndexOf('['));
    for (const dep of [
      'annotationSettings',
      'effectiveSlideId',
      'annotationStore',
      'onAnnotationsChanged',
      'onBlockedLockedLayer',
      'onAnnotationAdded',
    ]) {
      expect(depSection).toContain(dep);
    }
  });

  it('[BUG-10] FloatingAnnotationDock and QuickSmartBoardDock commit drag position once on release instead of on every pointermove', () => {
    const toolbarSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/renderer/components/AnnotationToolbar.tsx'),
      'utf8'
    );
    const dockMoveMatch = toolbarSrc.match(/onPointerMove:\s*\(e\)\s*=>\s*\{([\s\S]*?)\},\s*onPointerUp:/);
    expect(dockMoveMatch).not.toBeNull();
    expect(dockMoveMatch![1]).not.toContain('updatePlacement(');
    expect(dockMoveMatch![1]).not.toContain('onChangePlacement(');
    expect(dockMoveMatch![1]).toContain('setDragPosOverride');

    const quickDockSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/renderer/components/QuickSmartBoardDock.tsx'),
      'utf8'
    );
    const quickMoveMatch = quickDockSrc.match(/onPointerMove=\{[\s\S]*?=>\s*\{([\s\S]*?)\}\}\s*onPointerUp=/);
    expect(quickMoveMatch).not.toBeNull();
    expect(quickMoveMatch![1]).not.toContain('onChangeFreePos(');
    expect(quickMoveMatch![1]).not.toContain('onChangeDockPosition(');
    expect(quickMoveMatch![1]).toContain('setDragFreePosOverride');

    // Simulate 40 move updates clamped in memory followed by single release snap
    let lastPos = { x: 200, y: 200 };
    for (let i = 1; i <= 40; i++) {
      lastPos = clampToolboxPosition(
        { x: 200 + i * 5, y: 200 + i * 2 },
        { width: 480, height: 50 },
        { width: 1280, height: 800 },
        8
      );
    }
    const finalSnap = computeEdgeSnap(lastPos, { width: 480, height: 50 }, { width: 1280, height: 800 }, 22, 10);
    expect(finalSnap.x).toBe(400);
    expect(finalSnap.snappedEdge).toBe('free');
  });
});
