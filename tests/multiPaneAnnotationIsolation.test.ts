import { describe, expect, it } from 'vitest';
import {
  AnnotationStore,
  DEFAULT_ANNOTATION_SETTINGS,
  createAnnotationItem,
} from '@engine/annotations/annotationEngine';
import { buildPaneAnnotationScopeKey } from '@shared/multiPane';

describe('Workstream B — Strict Per-Pane Annotation & Undo/Redo Isolation', () => {
  it('1. isolates pen, highlighter, ruler, partial eraser, and clear across 4 panes even when displaying the identical slideId', () => {
    const store = new AnnotationStore();
    const sharedSlideId = 'identical_dicom_slice_1';
    const docId = 'ct_study_1';

    const scopes = ['pane-1', 'pane-2', 'pane-3', 'pane-4'].map((paneId) =>
      buildPaneAnnotationScopeKey(paneId, docId, sharedSlideId, {
        comparisonActive: true,
        linkAnnotations: false,
      })
    );
    expect(new Set(scopes).size).toBe(4);

    // Draw distinct pen/highlighter/ruler strokes on identical coordinates in each pane
    const pen1 = createAnnotationItem(
      scopes[0],
      'pen',
      { ...DEFAULT_ANNOTATION_SETTINGS, color: '#EF4444' },
      [
        { x: 100, y: 100 },
        { x: 240, y: 100 },
      ],
      undefined,
      { author: 'operator' }
    );
    const hl2 = createAnnotationItem(
      scopes[1],
      'highlighter',
      { ...DEFAULT_ANNOTATION_SETTINGS, color: '#FACC15' },
      [
        { x: 100, y: 100 },
        { x: 240, y: 100 },
      ],
      undefined,
      { author: 'board' }
    );
    const pen3 = createAnnotationItem(
      scopes[2],
      'pen',
      { ...DEFAULT_ANNOTATION_SETTINGS, color: '#38BDF8' },
      [
        { x: 100, y: 100 },
        { x: 240, y: 100 },
      ],
      undefined,
      { author: 'operator' }
    );
    const ruler4 = createAnnotationItem(
      scopes[3],
      'ruler',
      { ...DEFAULT_ANNOTATION_SETTINGS, mmPerPt: 0.5 },
      [
        { x: 100, y: 100 },
        { x: 240, y: 100 },
      ],
      undefined,
      { author: 'board' }
    );

    expect(store.addItem(pen1)).toBe(true);
    expect(store.addItem(hl2)).toBe(true);
    expect(store.addItem(pen3)).toBe(true);
    expect(store.addItem(ruler4)).toBe(true);

    // Each pane sees strictly its own item; unprefixed slideId has none
    expect(store.getForSlide(sharedSlideId)).toHaveLength(0);
    expect(store.getForSlide(scopes[0]).map((x) => x.id)).toEqual([pen1.id]);
    expect(store.getForSlide(scopes[1]).map((x) => x.id)).toEqual([hl2.id]);
    expect(store.getForSlide(scopes[2]).map((x) => x.id)).toEqual([pen3.id]);
    expect(store.getForSlide(scopes[3]).map((x) => x.id)).toEqual([ruler4.id]);

    // Partial eraser at (170, 100) in Pane 1 splits ONLY Pane 1's pen stroke into 2 segments; panes 2/3/4 remain untouched
    const erased = store.eraseAlongSegment(
      scopes[0],
      { x: 170, y: 80 },
      { x: 170, y: 120 },
      18,
      'partial'
    );
    expect(erased).toBe(true);
    expect(store.getForSlide(scopes[0])).toHaveLength(2);
    expect(store.getForSlide(scopes[1]).map((x) => x.id)).toEqual([hl2.id]);
    expect(store.getForSlide(scopes[2]).map((x) => x.id)).toEqual([pen3.id]);
    expect(store.getForSlide(scopes[3]).map((x) => x.id)).toEqual([ruler4.id]);

    // Clear Pane 3 affects only Pane 3
    store.clearSlide(scopes[2]);
    expect(store.getForSlide(scopes[2])).toHaveLength(0);
    expect(store.getForSlide(scopes[0])).toHaveLength(2);
    expect(store.getForSlide(scopes[1])).toHaveLength(1);
    expect(store.getForSlide(scopes[3])).toHaveLength(1);
  });

  it('2. isolates scope-specific undo and redo across panes and owners without wiping peer redo stacks', () => {
    const store = new AnnotationStore();
    const s1 = buildPaneAnnotationScopeKey('pane-1', 'doc1', 's1', {
      comparisonActive: true,
      linkAnnotations: false,
    });
    const s2 = buildPaneAnnotationScopeKey('pane-2', 'doc1', 's1', {
      comparisonActive: true,
      linkAnnotations: false,
    });

    const p1a = createAnnotationItem(s1, 'pen', DEFAULT_ANNOTATION_SETTINGS, [{ x: 10, y: 10 }, { x: 20, y: 20 }], undefined, { author: 'operator' });
    const p2a = createAnnotationItem(s2, 'pen', DEFAULT_ANNOTATION_SETTINGS, [{ x: 30, y: 30 }, { x: 40, y: 40 }], undefined, { author: 'board' });
    const p1b = createAnnotationItem(s1, 'highlighter', DEFAULT_ANNOTATION_SETTINGS, [{ x: 50, y: 50 }, { x: 80, y: 50 }], undefined, { author: 'operator' });

    store.addItem(p1a);
    store.addItem(p2a);
    store.addItem(p1b);

    // Undo in Pane 1 removes p1b ONLY, keeping Pane 2 intact
    expect(store.canUndo(s1)).toBe(true);
    store.undo(s1);
    expect(store.getForSlide(s1).map((x) => x.id)).toEqual([p1a.id]);
    expect(store.getForSlide(s2).map((x) => x.id)).toEqual([p2a.id]);

    // Drawing a new stroke in Pane 2 must NOT erase Pane 1's redo stack
    const p2b = createAnnotationItem(s2, 'pen', DEFAULT_ANNOTATION_SETTINGS, [{ x: 90, y: 90 }, { x: 110, y: 90 }], undefined, { author: 'operator' });
    store.addItem(p2b);
    expect(store.canRedo(s1)).toBe(true);

    // Owner-scoped undo in Pane 2 removes ONLY p2b (operator) and keeps p2a (board)
    expect(store.undoForOwner('operator', s2)).toBe(true);
    expect(store.getForSlide(s2).map((x) => x.id)).toEqual([p2a.id]);

    // Redo in Pane 1 restores p1b
    store.redo(s1);
    expect(store.getForSlide(s1).map((x) => x.id)).toEqual([p1a.id, p1b.id]);
  });

  it('2b. commitTransaction in Pane 1 preserves peer Pane 2 redo stack (Bug #9)', () => {
    const store = new AnnotationStore();
    const s1 = buildPaneAnnotationScopeKey('pane-1', 'doc1', 's1', {
      comparisonActive: true,
      linkAnnotations: false,
    });
    const s2 = buildPaneAnnotationScopeKey('pane-2', 'doc1', 's1', {
      comparisonActive: true,
      linkAnnotations: false,
    });

    const p1a = createAnnotationItem(s1, 'pen', DEFAULT_ANNOTATION_SETTINGS, [{ x: 10, y: 10 }, { x: 80, y: 10 }], undefined, { author: 'operator' });
    const p2a = createAnnotationItem(s2, 'pen', DEFAULT_ANNOTATION_SETTINGS, [{ x: 10, y: 40 }, { x: 80, y: 40 }], undefined, { author: 'operator' });
    store.addItem(p1a);
    store.addItem(p2a);

    // Undo Pane 2 -> puts p2a addition onto redoStack for s2 / operator
    store.undo(s2);
    expect(store.getForSlide(s2)).toHaveLength(0);
    expect(store.canRedo(s2)).toBe(true);

    // Perform an erase transaction commit in Pane 1 with the SAME owner ('operator')
    expect(store.beginTransaction(s1, 'operator')).toBe(true);
    expect(store.eraseAlongSegment(s1, { x: 40, y: 0 }, { x: 40, y: 20 }, 15, 'object')).toBe(true);
    expect(store.commitTransaction()).toBe(true);
    expect(store.getForSlide(s1)).toHaveLength(0);

    // Pane 2 redo stack must still be intact and redo() must restore p2a!
    expect(store.canRedo(s2)).toBe(true);
    store.redo(s2);
    expect(store.getForSlide(s2).map((x) => x.id)).toEqual([p2a.id]);
  });

  it('3. maintains temporaryCount invariant across multi-pane quick/temporary ink and transaction rollback', () => {
    const store = new AnnotationStore();
    const s1 = buildPaneAnnotationScopeKey('pane-1', 'doc1', 's1', {
      comparisonActive: true,
      linkAnnotations: false,
    });
    const s2 = buildPaneAnnotationScopeKey('pane-2', 'doc1', 's1', {
      comparisonActive: true,
      linkAnnotations: false,
    });

    const temp1 = createAnnotationItem(s1, 'highlighter', { ...DEFAULT_ANNOTATION_SETTINGS, temporary: true }, [{ x: 10, y: 10 }, { x: 80, y: 10 }]);
    const temp2 = createAnnotationItem(s2, 'highlighter', { ...DEFAULT_ANNOTATION_SETTINGS, temporary: true }, [{ x: 10, y: 30 }, { x: 80, y: 30 }]);
    store.addItem(temp1);
    store.addItem(temp2);
    expect(store.getTemporaryCount()).toBe(2);

    // Cancelled erase transaction in Pane 1 rolls back cleanly
    store.beginTransaction(s1);
    store.eraseAlongSegment(s1, { x: 40, y: 0 }, { x: 40, y: 20 }, 15, 'object');
    expect(store.getTemporaryCount()).toBe(1);
    store.cancelTransaction();
    expect(store.getTemporaryCount()).toBe(2);

    // Deleting temp2 decrements count to 1 while temp1 remains in Pane 1
    store.deleteItemsById(s2, [temp2.id]);
    expect(store.getTemporaryCount()).toBe(1);
    expect(store.getForSlide(s1)).toHaveLength(1);
    expect(store.getForSlide(s2)).toHaveLength(0);
  });

  it('4. shares canonical slideId cleanly only when linkAnnotations is explicitly enabled', () => {
    const linkedScopeA = buildPaneAnnotationScopeKey('pane-1', 'doc1', 's1', {
      comparisonActive: true,
      linkAnnotations: true,
    });
    const linkedScopeB = buildPaneAnnotationScopeKey('pane-2', 'doc1', 's1', {
      comparisonActive: true,
      linkAnnotations: true,
    });
    expect(linkedScopeA).toBe('s1');
    expect(linkedScopeB).toBe('s1');

    const wbPane1 = buildPaneAnnotationScopeKey('pane-1', 'doc1', 's1', {
      comparisonActive: true,
      linkAnnotations: false,
      whiteboardActive: true,
    });
    const wbPane2 = buildPaneAnnotationScopeKey('pane-2', 'doc1', 's1', {
      comparisonActive: true,
      linkAnnotations: false,
      whiteboardActive: false,
    });
    expect(wbPane1).toBe('pane::pane-1::doc1::__whiteboard__');
    expect(wbPane2).toBe('pane::pane-2::doc1::s1');
  });
});

import { mergePaneAnnotationsForExport } from '@shared/multiPane';
import { computeDicomRoiStats, resolveSlideMmPerPt } from '@shared/clinicalTools';
import { computeMediaFrameInfo, STANDARD_VIDEO_FPS_PRESETS } from '@shared/mediaPlayback';

describe('export merge of pane-scoped annotations', () => {
  it('folds pane::scope items back to their slide for the matching doc only', () => {
    const mk = (id: string, slideId: string) => ({ id, slideId, kind: 'pen' }) as never;
    const out = mergePaneAnnotationsForExport(
      {
        s1: [mk('a', 's1')],
        'pane::pane-2::docA::s1': [mk('b', 'pane::pane-2::docA::s1')],
        'pane::pane-3::docB::s1': [mk('c', 'pane::pane-3::docB::s1')],
      },
      { id: 'docA' }
    );
    expect(out.s1.map((i) => i.id).sort()).toEqual(['a', 'b']);
    expect(out.s1.every((i) => i.slideId === 's1')).toBe(true);
  });

  it('[BUG-03] resolveSlideMmPerPt isolates physical scale across two DICOM panes and PPTX+DICOM split', () => {
    const dicomPane1 = { sourceFormat: 'dicom' as const, slideWidth: 512 };
    const dicomSlide1 = {
      id: 'dcm_1',
      dicomMeta: { columns: 512, rows: 512, pixelSpacing: [0.25, 0.25] } as never,
    };
    const dicomPane2 = { sourceFormat: 'dicom' as const, slideWidth: 512 };
    const dicomSlide2 = {
      id: 'dcm_2',
      dicomMeta: { columns: 512, rows: 512, pixelSpacing: [0.75, 0.75] } as never,
    };
    const pptxPane = { sourceFormat: 'pptx' as const, slideWidth: 960 };
    const pptxSlide = { id: 'pptx_1', dicomMeta: undefined };

    const mm1 = resolveSlideMmPerPt(dicomPane1, dicomSlide1, { [pptxSlide.id]: 0.5 });
    const mm2 = resolveSlideMmPerPt(dicomPane2, dicomSlide2, { [pptxSlide.id]: 0.5 });
    const mmPptxUncal = resolveSlideMmPerPt(pptxPane, pptxSlide, {});
    const mmPptxCal = resolveSlideMmPerPt(pptxPane, pptxSlide, { [pptxSlide.id]: 0.5 });

    expect(mm1).toBeCloseTo(0.25, 6);
    expect(mm2).toBeCloseTo(0.75, 6);
    expect(mmPptxUncal).toBeNull();
    expect(mmPptxCal).toBe(0.5);

    const roi1 = computeDicomRoiStats({
      kind: 'roiEllipse',
      points: [
        { x: 100, y: 100 },
        { x: 200, y: 200 },
      ],
      slideWidth: 512,
      slideHeight: 512,
      mmPerPt: mm1,
      slice: null,
    });
    const roi2 = computeDicomRoiStats({
      kind: 'roiEllipse',
      points: [
        { x: 100, y: 100 },
        { x: 200, y: 200 },
      ],
      slideWidth: 512,
      slideHeight: 512,
      mmPerPt: mm2,
      slice: null,
    });
    expect(roi2.areaMm2!).toBeCloseTo(roi1.areaMm2! * 9, 2);
  });
});

describe('frame math across standard CFR presets', () => {
  it('maps one frame step to the next frame index at every preset', () => {
    for (const fps of STANDARD_VIDEO_FPS_PRESETS) {
      const a = computeMediaFrameInfo(10 / fps, 2, fps);
      const b = computeMediaFrameInfo(11 / fps, 2, fps);
      expect(b.frameIndex - a.frameIndex).toBe(1);
      expect(a.totalFrames).toBe(Math.round(2 * fps));
    }
  });
});
