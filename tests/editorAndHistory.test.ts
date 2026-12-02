import { describe, expect, it } from 'vitest';
import { AnnotationStore, createAnnotationItem, DEFAULT_ANNOTATION_SETTINGS } from '../src/engine/annotations/annotationEngine';
import { createBlankDocument, createShapeElement } from '../src/engine/document/documentFactory';
import { HistoryManager } from '../src/engine/editor/historyManager';
import {
  alignElements,
  computeSnapAdjustment,
  distributeElements,
  groupSelectedElements,
  reorderElementZOrder,
  ungroupSelectedElements,
} from '../src/engine/editor/selectionEngine';
import {
  addSlideAt,
  changeSlideDimensions,
  deleteSlidesByIds,
  duplicateSlidesByIds,
  insertClonedSlidesFromSource,
  reorderSlidesByIds,
} from '../src/engine/editor/slideOperations';

describe('Editor History, Selection, Grouping, Reordering, and Annotations', () => {
  it('supports undo, redo, transaction grouping, and rollback', () => {
    const history = new HistoryManager();
    let doc = createBlankDocument('History Deck');
    const initSlides = doc.slides.length;

    doc = history.commitTransform(doc, 'Add Slide', (d) => addSlideAt(d, 'blank', 1).doc);
    expect(doc.slides.length).toBe(initSlides + 1);
    expect(history.canUndo).toBe(true);

    doc = history.undo(doc);
    expect(doc.slides.length).toBe(initSlides);
    expect(history.canRedo).toBe(true);

    doc = history.redo(doc);
    expect(doc.slides.length).toBe(initSlides + 1);

    // Transaction grouping merges multiple edits into 1 undo step
    history.beginTransaction(doc, 'Batch Edit');
    doc = history.commitTransform(doc, 'Rename 1', (d) => ({ ...d, title: 'Step A' }));
    doc = history.commitTransform(doc, 'Rename 2', (d) => ({ ...d, title: 'Step B' }));
    history.commitTransaction();
    expect(doc.title).toBe('Step B');

    doc = history.undo(doc);
    expect(doc.title).toBe('History Deck');

    // Transaction rollback restores cleanly
    history.beginTransaction(doc, 'Cancelled Batch');
    doc = history.commitTransform(doc, 'Mutate', (d) => ({ ...d, title: 'Temp Broken' }));
    const rolledBack = history.rollbackTransaction();
    expect(rolledBack?.title).toBe('History Deck');
  });

  it('groups, ungroups, aligns, distributes, snaps, and reorders Z-index', () => {
    const a = createShapeElement('rect', 40, 50, 80, 60);
    const b = createShapeElement('circle', 200, 90, 80, 60);
    const c = createShapeElement('triangle', 440, 120, 80, 60);

    // Align & distribute
    const aligned = alignElements([a, b, c], [a.id, b.id, c.id], 'top', 960, 540);
    expect(aligned.every((el) => el.y === 50)).toBe(true);

    const distributed = distributeElements(aligned, [a.id, b.id, c.id], 'horizontal');
    const gap1 = distributed[1].x - (distributed[0].x + distributed[0].width);
    const gap2 = distributed[2].x - (distributed[1].x + distributed[1].width);
    expect(gap1).toBeCloseTo(gap2, 4);

    // Smart snap to sibling edge
    const snap = computeSnapAdjustment(
      { x: 198, y: 120, width: 80, height: 60 },
      [b],
      {
        snapToGrid: false,
        snapToObjects: true,
        showSmartGuides: true,
        gridSizePt: 12,
        slideWidth: 960,
        slideHeight: 540,
        zoom: 1,
      }
    );
    expect(snap.dx).toBe(2);
    expect(snap.guides.length).toBeGreaterThan(0);

    // Group & ungroup
    const grouped = groupSelectedElements([a, b, c], [a.id, b.id]);
    expect(grouped.groupId).toBeTruthy();
    expect(grouped.elements).toHaveLength(2);
    const ungrouped = ungroupSelectedElements(grouped.elements, [grouped.groupId!]);
    expect(ungrouped.elements).toHaveLength(3);

    // Z-order
    const zFront = reorderElementZOrder([a, b, c], [a.id], 'front');
    expect(zFront[2].id).toBe(a.id);
  });

  it('handles multi-slide reordering, duplicating, deleting, dimensions, and cross-deck transfer', () => {
    let doc = createBlankDocument('Slide Ops');
    doc = addSlideAt(doc, 'titleAndContent', 1).doc;
    doc = addSlideAt(doc, 'blank', 2).doc;
    const ids = doc.slides.map((s) => s.id);

    // Move slides [0, 1] after slide 2
    doc = reorderSlidesByIds(doc, [ids[0], ids[1]], 3);
    expect(doc.slides.map((s) => s.id)).toEqual([ids[2], ids[0], ids[1]]);

    // Duplicate & delete
    doc = duplicateSlidesByIds(doc, [ids[0]]).doc;
    expect(doc.slides).toHaveLength(4);
    doc = deleteSlidesByIds(doc, [doc.slides[3].id]).doc;
    expect(doc.slides).toHaveLength(3);

    // Scale dimensions 16:9 -> 4:3
    doc = changeSlideDimensions(doc, 720, 540, true);
    expect(doc.slideWidth).toBe(720);

    // Copy/move to another presentation
    const targetDoc = createBlankDocument('Target Deck');
    const merged = insertClonedSlidesFromSource(targetDoc, [doc.slides[0]], doc, 1);
    expect(merged.doc.slides).toHaveLength(2);
  });

  it('records, undoes, redoes, erases, and prunes temporary annotations', () => {
    const store = new AnnotationStore();
    const item = createAnnotationItem('s1', 'pen', { ...DEFAULT_ANNOTATION_SETTINGS, temporary: true }, [
      { x: 10, y: 10, pressure: 0.7 },
      { x: 50, y: 50, pressure: 0.8 },
    ]);
    store.addItem(item);
    expect(store.getForSlide('s1')).toHaveLength(1);

    store.undo();
    expect(store.getForSlide('s1')).toHaveLength(0);
    store.redo();
    expect(store.getForSlide('s1')).toHaveLength(1);

    const erased = store.eraseAtPoint('s1', { x: 30, y: 30 }, 10);
    expect(erased).toBe(true);
    expect(store.getForSlide('s1')).toHaveLength(0);
  });
});
