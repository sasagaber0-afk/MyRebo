import { describe, expect, it } from 'vitest';
import {
  AnnotationStore,
  DEFAULT_ANNOTATION_SETTINGS,
  createAnnotationItem,
} from '../src/engine/annotations/annotationEngine';
import { createBlankDocument } from '../src/engine/document/documentFactory';
import { addSlideAt } from '../src/engine/editor/slideOperations';
import {
  exportSlideToImageBytes,
  exportSlidesToPdfBytes,
  filterExportAnnotations,
} from '../src/engine/export/exportEngine';
import {
  TEACHING_SESSION_SCHEMA_VERSION,
  migrateTeachingSession,
  parseTeachingSessionJson,
  remapSessionAnnotationsToDocument,
  serializeTeachingSession,
} from '../src/shared/teachingSession';
import { createDefaultAnnotationLayers, type AnnotationItem } from '../src/shared/documentModel';

const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR4nGP8z8DwH4gZGBgAAQwBAf+J6qAAAAAASUVORK5CYII=';

describe('Phase 3 — Unified Annotation Layers & Versioned Teaching Sessions', () => {
  it('1. manages all 5 canonical layers with visibility filtering and strict lock guards across add/erase/update/delete/clear/undo', () => {
    const store = new AnnotationStore();
    const layers = store.getLayers();
    expect(layers.map((l) => l.id)).toEqual([
      'anatomy',
      'pathology',
      'teaching-notes',
      'quiz-answers',
      'live-ink',
    ]);

    const slideId = 'slide_1';
    const anatomySettings = { ...DEFAULT_ANNOTATION_SETTINGS, activeLayerId: 'anatomy' as const, color: '#38BDF8' };
    const pathologySettings = { ...DEFAULT_ANNOTATION_SETTINGS, activeLayerId: 'pathology' as const, color: '#EF4444' };
    const quizSettings = { ...DEFAULT_ANNOTATION_SETTINGS, activeLayerId: 'quiz-answers' as const };

    const a1 = createAnnotationItem(
      slideId,
      'pen',
      anatomySettings,
      [
        { x: 100, y: 100 },
        { x: 200, y: 100 },
      ],
      undefined,
      { author: 'operator' }
    );
    const p1 = createAnnotationItem(
      slideId,
      'line',
      pathologySettings,
      [
        { x: 100, y: 150 },
        { x: 220, y: 150 },
      ],
      undefined,
      { author: 'board' }
    );
    const q1 = createAnnotationItem(
      slideId,
      'pin',
      quizSettings,
      [{ x: 300, y: 200 }],
      'Bronchus',
      { pinNumber: 1, revealed: false }
    );

    expect(store.addItem(a1)).toBe(true);
    expect(store.addItem(p1)).toBe(true);
    expect(store.addItem(q1)).toBe(true);
    expect(store.getVisibleForSlide(slideId)).toHaveLength(3);

    // Hide pathology layer -> visible filters exclude p1 while keeping store intact
    store.setLayerVisible('pathology', false);
    expect(store.getVisibleForSlide(slideId).map((x) => x.id)).toEqual([a1.id, q1.id]);
    expect(store.getVisibleAll()[slideId].map((x) => x.id)).toEqual([a1.id, q1.id]);
    // Hidden pathology layer must also be protected from accidental erasure
    expect(store.eraseAtPoint(slideId, { x: 150, y: 150 }, 20)).toBe(false);
    expect(store.eraseAlongSegment(slideId, { x: 120, y: 150 }, { x: 180, y: 150 }, 20, 'object')).toBe(false);
    store.setLayerVisible('pathology', true);
    expect(store.getVisibleForSlide(slideId)).toHaveLength(3);

    // Lock anatomy & quiz layers -> reject add, update, delete, pin reveal, partial/point erase, clearSlide, clearLayer, and undo
    store.setLayerLocked('anatomy', true);
    store.setLayerLocked('quiz-answers', true);

    const blockedItem = createAnnotationItem(slideId, 'pen', anatomySettings, [
      { x: 10, y: 10 },
      { x: 20, y: 20 },
    ]);
    expect(store.addItem(blockedItem)).toBe(false);
    expect(store.updateItemsById(slideId, (it) => ({ ...it, color: '#000000' }), [a1.id])).toBe(false);
    expect(store.deleteItemsById(slideId, [a1.id])).toBe(false);
    expect(store.togglePinRevealed(slideId, q1.id)).toBe(false);
    expect(store.setAllPinsRevealed(slideId, true)).toBe(false);
    expect(store.eraseAlongSegment(slideId, { x: 140, y: 100 }, { x: 160, y: 100 }, 20, 'partial')).toBe(false);
    expect(store.eraseAtPoint(slideId, { x: 150, y: 100 }, 20)).toBe(false);
    expect(store.clearLayerOnSlide(slideId, 'anatomy')).toBe(false);

    // Clear slide removes unlocked pathology p1 while keeping locked a1 and q1
    store.clearSlide(slideId);
    expect(store.getForSlide(slideId).map((x) => x.id)).toEqual([a1.id, q1.id]);

    // Lock pathology too; undo after slide modifications must preserve locked items
    store.setLayerLocked('pathology', false);
    store.undo();
    expect(store.getForSlide(slideId).map((x) => x.id).sort()).toEqual([a1.id, p1.id, q1.id].sort());

    // Now lock all 3 layers and attempt undo against earlier state -> locked items remain protected
    store.setLayerLocked('pathology', true);
    store.undo();
    const afterLockedUndo = store.getForSlide(slideId).map((x) => x.id);
    expect(afterLockedUndo).toContain(a1.id);
    expect(afterLockedUndo).toContain(p1.id);
    expect(afterLockedUndo).toContain(q1.id);
  });

  it('2. separates transient temporary strokes from persistent teaching annotations and excludes them from sessions', () => {
    const doc = createBlankDocument('Transient vs Persistent');
    const slideId = doc.slides[0].id;
    const store = new AnnotationStore();

    const persistentItem = createAnnotationItem(
      slideId,
      'pen',
      { ...DEFAULT_ANNOTATION_SETTINGS, activeLayerId: 'teaching-notes', temporary: false },
      [
        { x: 50, y: 50 },
        { x: 120, y: 90 },
      ],
      undefined
    );
    const temporaryItem = createAnnotationItem(
      slideId,
      'pen',
      { ...DEFAULT_ANNOTATION_SETTINGS, activeLayerId: 'live-ink', temporary: true },
      [
        { x: 200, y: 200 },
        { x: 260, y: 240 },
      ]
    );
    temporaryItem.createdAt = Date.now() - 8000;

    store.addItem(persistentItem);
    store.addItem(temporaryItem);
    expect(store.getForSlide(slideId)).toHaveLength(2);

    // Persistent extraction and session serialization omit temporary items automatically
    const persistent = store.getPersistentAll();
    expect(persistent[slideId]).toHaveLength(1);
    expect(persistent[slideId][0].id).toBe(persistentItem.id);

    const json = serializeTeachingSession({
      doc,
      activeSlideIndex: 0,
      annotationsBySlide: store.getAll(),
      layers: store.getLayers(),
    });
    const rawSerialized = JSON.parse(json) as { annotationsBySlide: Record<string, AnnotationItem[]> };
    expect(rawSerialized.annotationsBySlide[slideId]).toHaveLength(1);
    const parsed = parseTeachingSessionJson(json);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.session.annotationsBySlide[slideId]).toHaveLength(1);
    expect(parsed.session.annotationsBySlide[slideId][0].id).toBe(persistentItem.id);

    expect(store.pruneExpiredTemporary(5000)).toBe(true);
    expect(store.getForSlide(slideId).map((i) => i.id)).toEqual([persistentItem.id]);
  });

  it('3. serializes and parses versioned .sfsession preserving Arabic/Unicode text, layers, bookmarks, camera bookmarks, calibration, W/L, and split state', () => {
    let doc = createBlankDocument('CT Chest — فحص الصدر');
    doc = addSlideAt(doc, 'blank', 1).doc;
    doc.bookmarks = [doc.slides[1].id];

    const layers = createDefaultAnnotationLayers().map((l) =>
      l.id === 'pathology' ? { ...l, locked: true } : l.id === 'live-ink' ? { ...l, visible: false } : l
    );

    const s0 = doc.slides[0].id;
    const json = serializeTeachingSession({
      doc,
      activeSlideIndex: 1,
      cameraBookmarks: {
        [s0]: [
          {
            slot: 2,
            label: 'Apical Window',
            viewport: { centerSlideX: 410, centerSlideY: 230, relativeZoom: 2.25 },
            filter: { brightness: 1.15, contrast: 1.75, invert: false, grayscale: true },
          },
        ],
      },
      mmPerPt: 0.425,
      radiologyFilter: { brightness: 0.95, contrast: 1.85, invert: true, grayscale: true },
      splitCompare: { active: true, compareSlideIndex: 0, linkZoomPan: false },
      whiteboard: { active: false, theme: 'light', showGrid: false },
      annotationsVisible: true,
      activeLayerId: 'teaching-notes',
      layers,
      annotationsBySlide: {
        [s0]: [
          {
            id: 'note_ar',
            slideId: s0,
            layerId: 'teaching-notes',
            author: 'operator',
            kind: 'text',
            color: '#F59E0B',
            thickness: 3,
            opacity: 0.95,
            temporary: false,
            points: [{ x: 180, y: 120 }],
            text: 'التشريح السريري — Left apex nodule',
            createdAt: 1700000000,
          },
        ],
        __whiteboard__: [
          {
            id: 'wb_stroke',
            slideId: '__whiteboard__',
            layerId: 'anatomy',
            kind: 'pen',
            color: '#38BDF8',
            thickness: 4,
            opacity: 1,
            temporary: false,
            points: [
              { x: 10, y: 10 },
              { x: 90, y: 90 },
            ],
            createdAt: 1700000005,
          },
        ],
      },
    });

    const result = parseTeachingSessionJson(json);
    expect(result.migratedFromVersion).toBe(TEACHING_SESSION_SCHEMA_VERSION);
    expect(result.session.schemaVersion).toBe(TEACHING_SESSION_SCHEMA_VERSION);
    expect(result.session.document.title).toBe('CT Chest — فحص الصدر');
    expect(result.session.activeSlideIndex).toBe(1);
    expect(result.session.bookmarks).toEqual([doc.slides[1].id]);
    expect(result.session.cameraBookmarks[s0][0].label).toBe('Apical Window');
    expect(result.session.mmPerPt).toBeCloseTo(0.425, 6);
    expect(result.session.radiologyFilter).toEqual({
      brightness: 0.95,
      contrast: 1.85,
      invert: true,
      grayscale: true,
    });
    expect(result.session.splitCompare).toEqual({
      active: true,
      compareSlideIndex: 0,
      linkZoomPan: false,
    });
    expect(result.session.whiteboard).toEqual({ active: false, theme: 'light', showGrid: false });
    expect(result.session.activeLayerId).toBe('teaching-notes');
    expect(result.session.layers.find((l) => l.id === 'pathology')?.locked).toBe(true);
    expect(result.session.layers.find((l) => l.id === 'live-ink')?.visible).toBe(false);
    expect(result.session.annotationsBySlide[s0][0].text).toBe('التشريح السريري — Left apex nodule');
    expect(result.session.annotationsBySlide['__whiteboard__']).toHaveLength(1);
  });

  it('4. migrates legacy v0 objects, clamps out-of-range values, and rejects future versions or invalid JSON', () => {
    const legacy = migrateTeachingSession({
      docId: 'legacy_1',
      title: 'Legacy Lecture',
      activeSlideIndex: 0,
      mmPerPt: -5, // invalid, should ignore with warning
      radiologyFilter: { brightness: 10, contrast: 0.05, invert: true, grayscale: false },
      annotations: {
        s1: [
          {
            id: 'old_pin',
            slideId: 's1',
            kind: 'pin',
            color: '#10B981',
            thickness: 3,
            opacity: 1,
            temporary: false,
            points: [{ x: 100, y: 100 }],
            text: 'Apex',
            createdAt: 100,
          },
          {
            id: 'old_temp',
            slideId: 's1',
            kind: 'pen',
            color: '#FFF',
            thickness: 2,
            opacity: 1,
            temporary: true,
            points: [{ x: 10, y: 10 }],
            createdAt: 100,
          },
        ],
      },
    });

    expect(legacy.migratedFromVersion).toBe(0);
    expect(legacy.session.schemaVersion).toBe(TEACHING_SESSION_SCHEMA_VERSION);
    expect(legacy.session.mmPerPt).toBeNull();
    expect(legacy.session.radiologyFilter.brightness).toBe(2.5);
    expect(legacy.session.radiologyFilter.contrast).toBe(0.3);
    expect(legacy.session.layers).toHaveLength(5);
    expect(legacy.warnings.some((w) => w.includes('transient'))).toBe(true);
    expect(legacy.session.annotationsBySlide['s1']).toHaveLength(1);
    // Unlayered pin resolves automatically to 'quiz-answers'
    expect(legacy.session.annotationsBySlide['s1'][0].layerId).toBe('quiz-answers');

    expect(() =>
      migrateTeachingSession({ schemaVersion: 99, document: { docId: 'x', title: 'Future' } })
    ).toThrow(/Unsupported teaching session schemaVersion/);
    expect(() => migrateTeachingSession({ kind: 'wrong-kind' })).toThrow(/Unsupported teaching session kind/);
    expect(() => parseTeachingSessionJson('{not valid json')).toThrow(/Invalid teaching session JSON/);
  });

  it('5. remaps slide annotations, bookmarks, and camera bookmarks across restarts when slide IDs regenerate', () => {
    let originalDoc = createBlankDocument('Session Source');
    originalDoc = addSlideAt(originalDoc, 'blank', 1).doc;
    const orig0 = originalDoc.slides[0].id;
    const orig1 = originalDoc.slides[1].id;
    originalDoc.bookmarks = [orig1];

    const json = serializeTeachingSession({
      doc: originalDoc,
      activeSlideIndex: 1,
      cameraBookmarks: {
        [orig0]: [{ slot: 1, label: 'Hilum', viewport: { centerSlideX: 300, centerSlideY: 200, relativeZoom: 2 } }],
      },
      annotationsBySlide: {
        [orig0]: [
          {
            id: 'a_0',
            slideId: orig0,
            layerId: 'anatomy',
            kind: 'pen',
            color: '#38BDF8',
            thickness: 3,
            opacity: 1,
            temporary: false,
            points: [{ x: 10, y: 10 }],
            createdAt: 1,
          },
        ],
        __whiteboard__: [
          {
            id: 'wb_0',
            slideId: '__whiteboard__',
            layerId: 'live-ink',
            kind: 'pen',
            color: '#A855F7',
            thickness: 3,
            opacity: 1,
            temporary: false,
            points: [{ x: 50, y: 50 }],
            createdAt: 1,
          },
        ],
        missing_slide_99: [
          {
            id: 'a_missing',
            slideId: 'missing_slide_99',
            layerId: 'pathology',
            kind: 'pen',
            color: '#EF4444',
            thickness: 3,
            opacity: 1,
            temporary: false,
            points: [{ x: 20, y: 20 }],
            createdAt: 1,
          },
        ],
      },
    });

    // Simulate reopening the same file in a fresh session where SlideFlow generates new slide IDs
    let reopenedDoc = createBlankDocument('Reopened File');
    reopenedDoc = addSlideAt(reopenedDoc, 'blank', 1).doc;
    expect(reopenedDoc.slides[0].id).not.toBe(orig0);

    const parsed = parseTeachingSessionJson(json);
    const remapped = remapSessionAnnotationsToDocument(parsed.session, reopenedDoc);
    expect(remapped.remappedSlides).toBe(1);
    expect(remapped.unmatchedSlideIds).toEqual(['missing_slide_99']);
    expect(remapped.activeSlideIndex).toBe(1);
    expect(remapped.bookmarks).toEqual([reopenedDoc.slides[1].id]);
    expect(remapped.annotationsBySlide[reopenedDoc.slides[0].id][0].slideId).toBe(reopenedDoc.slides[0].id);
    expect(remapped.annotationsBySlide['__whiteboard__']).toHaveLength(1);
    expect(remapped.cameraBookmarks[reopenedDoc.slides[0].id][0].label).toBe('Hilum');

    const store = new AnnotationStore();
    store.loadPersistentState(remapped.annotationsBySlide, parsed.session.layers);
    expect(store.getForSlide(reopenedDoc.slides[0].id)).toHaveLength(1);
  });

  it('6. filters hidden layers and transient overlays out of exported PDF and raster images cleanly', async () => {
    const doc = createBlankDocument('Layer Export Parity');
    const slideId = doc.slides[0].id;
    const store = new AnnotationStore();

    const anatomyStroke: AnnotationItem = {
      id: 'vis_anat',
      slideId,
      layerId: 'anatomy',
      kind: 'pen',
      color: '#38BDF8',
      thickness: 3,
      opacity: 1,
      temporary: false,
      points: [
        { x: 50, y: 50 },
        { x: 150, y: 120 },
      ],
      createdAt: 1,
    };
    const hiddenPathologyStroke: AnnotationItem = {
      id: 'hid_path',
      slideId,
      layerId: 'pathology',
      kind: 'line',
      color: '#EF4444',
      thickness: 4,
      opacity: 1,
      temporary: false,
      points: [
        { x: 200, y: 200 },
        { x: 300, y: 260 },
      ],
      createdAt: 2,
    };
    const tempInk: AnnotationItem = {
      id: 'temp_laser',
      slideId,
      layerId: 'anatomy',
      kind: 'pen',
      color: '#FBBF24',
      thickness: 4,
      opacity: 1,
      temporary: true,
      points: [
        { x: 400, y: 300 },
        { x: 480, y: 340 },
      ],
      createdAt: 3,
    };

    store.addItem(anatomyStroke);
    store.addItem(hiddenPathologyStroke);
    store.addItem(tempInk);
    store.setLayerVisible('pathology', false);

    const visibleIds = store.getLayers().filter((l) => l.visible).map((l) => l.id);
    const filteredForSlide = filterExportAnnotations(store.getForSlide(slideId), visibleIds);
    expect(filteredForSlide?.map((i) => i.id)).toEqual(['vis_anat']);

    const strokeStylesDrawn: string[] = [];
    const origDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document: unknown }).document = {
      createElement: () => {
        let curStroke = '#000000';
        let curFilter = 'none';
        const ctx = {
          save: () => {},
          restore: () => {},
          setTransform: () => {},
          translate: () => {},
          rotate: () => {},
          clearRect: () => {},
          fillRect: () => {},
          strokeRect: () => {},
          beginPath: () => {},
          closePath: () => {},
          rect: () => {},
          clip: () => {},
          arc: () => {},
          moveTo: () => {},
          lineTo: () => {},
          stroke: () => {
            strokeStylesDrawn.push(curStroke);
          },
          fill: () => {},
          setLineDash: () => {},
          fillText: () => {},
          measureText: (txt: string) => ({ width: txt.length * 6 }),
          drawImage: () => {},
          get strokeStyle() {
            return curStroke;
          },
          set strokeStyle(v: string) {
            curStroke = v;
          },
          get filter() {
            return curFilter;
          },
          set filter(v: string) {
            curFilter = v;
          },
          fillStyle: '#000',
          lineWidth: 1,
          globalAlpha: 1,
          font: '12px sans-serif',
          textAlign: 'left',
          textBaseline: 'alphabetic',
          imageSmoothingEnabled: true,
          imageSmoothingQuality: 'high',
        } as unknown as CanvasRenderingContext2D;
        return {
          width: 100,
          height: 100,
          getContext: () => ctx,
          toBlob: (cb: (b: Blob | null) => void, mime = 'image/png') => {
            cb(new Blob([Uint8Array.from(atob(SAMPLE_PNG_BASE64), (ch) => ch.charCodeAt(0))], { type: mime }));
          },
        } as unknown as HTMLCanvasElement;
      },
    };

    try {
      const imgBytes = await exportSlideToImageBytes(doc, 0, 'png', 1, store.getForSlide(slideId), {
        visibleLayerIds: visibleIds,
      });
      expect(imgBytes.byteLength).toBeGreaterThan(0);
      expect(strokeStylesDrawn).toContain('#38BDF8');
      expect(strokeStylesDrawn).not.toContain('#EF4444');
      expect(strokeStylesDrawn).not.toContain('#FBBF24');

      strokeStylesDrawn.length = 0;
      const pdfBytes = await exportSlidesToPdfBytes(doc, {
        slideIndices: [0],
        scaleFactor: 1,
        includeAnnotations: true,
        annotationsBySlide: store.getAll(),
        visibleLayerIds: visibleIds,
      });
      expect(pdfBytes.byteLength).toBeGreaterThan(100);
      expect(strokeStylesDrawn).toContain('#38BDF8');
      expect(strokeStylesDrawn).not.toContain('#EF4444');
      expect(strokeStylesDrawn).not.toContain('#FBBF24');
    } finally {
      if (origDoc === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document?: unknown }).document = origDoc;
      }
    }
  });
});
