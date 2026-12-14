import { describe, expect, it } from 'vitest';
import { createBlankDocument } from '@engine/document/documentFactory';
import { addSlideAt } from '@engine/editor/slideOperations';
import {
  fromNormalizedViewport,
  toNormalizedViewport,
  fitSlide,
  zoomAtPoint,
} from '@engine/zoom/zoomEngine';
import { assertValidAudienceInput, assertValidAudienceSyncPayload } from '../src/main/security/ipcAuthorization';
import {
  DEFAULT_RADIOLOGY_FILTER,
  type LivePresenterState,
} from '@shared/ipc';
import {
  buildPaneAnnotationScopeKey,
  closePane,
  createDefaultNormalizedViewport,
  createInitialMultiPaneState,
  deriveLegacySplitCompare,
  parsePaneAnnotationScopeKey,
  pruneClosedDocumentFromPanes,
  resetPaneViewport,
  sanitizeMultiPaneWorkspaceState,
  setActivePane,
  setLinkZoomPan,
  setMultiPaneLayout,
  setPaneDocument,
  setPaneRadiologyState,
  setPaneSlide,
  setPaneZoomOverviewBookmark,
  swapPanes,
  updatePaneSyncOptions,
  updatePaneViewport,
  type PaneDocumentDescriptor,
} from '@shared/multiPane';
import {
  TEACHING_SESSION_SCHEMA_VERSION,
  migrateTeachingSession,
  parseTeachingSessionJson,
  remapSessionAnnotationsToDocument,
  serializeTeachingSession,
} from '@shared/teachingSession';

function makeDoc(
  id: string,
  slideCount = 6,
  slideWidth = 960,
  slideHeight = 540
): PaneDocumentDescriptor {
  return {
    id,
    slideWidth,
    slideHeight,
    slides: Array.from({ length: slideCount }, (_, i) => ({ id: `${id}_s${i + 1}` })),
  };
}

describe('Workstream B — Unified Multi-Pane State Architecture', () => {
  it('1. creates 1x1 state and preserves all pane state cleanly across 1x1 -> 1x2 -> 2x2 -> 1x2 -> 1x1 -> 2x2 transitions', () => {
    const docA = makeDoc('docA', 8);
    const docB = makeDoc('docB', 4, 512, 512);
    const resolveDoc = (id: string) => (id === 'docB' ? docB : id === 'docA' ? docA : undefined);

    let state = createInitialMultiPaneState(docA, 0);
    expect(state.layout).toBe('1x1');
    expect(state.panes).toHaveLength(1);
    expect(state.panes[0].paneId).toBe('pane-1');
    expect(state.panes[0].normalizedViewport).toEqual({
      centerSlideX: 480,
      centerSlideY: 270,
      relativeZoom: 1,
    });
    expect(state.panes[0].annotationScopeKey).toBe('docA_s1');

    // Expand to 1x2
    state = setMultiPaneLayout(state, '1x2', resolveDoc, docA);
    expect(state.panes.map((p) => p.paneId)).toEqual(['pane-1', 'pane-2']);
    expect(state.sync.linkZoomPan).toBe(false);
    expect(state.sync.linkAnnotations).toBe(false);
    expect(state.panes[0].annotationScopeKey).toBe('pane::pane-1::docA::docA_s1');
    expect(state.panes[1].annotationScopeKey).toBe('pane::pane-2::docA::docA_s2');

    // Configure pane-2 with docB and custom viewport
    state = setPaneDocument(state, 'pane-2', docB, 2);
    state = updatePaneViewport(state, 'pane-2', {
      centerSlideX: 180,
      centerSlideY: 210,
      relativeZoom: 2.5,
    });

    // Expand to 2x2 -> pane-3 and pane-4 appear with distinct slides and scopes
    state = setMultiPaneLayout(state, '2x2', resolveDoc, docA);
    expect(state.panes.map((p) => p.paneId)).toEqual(['pane-1', 'pane-2', 'pane-3', 'pane-4']);
    state = setPaneSlide(state, 'pane-3', 5, 'docA_s6');
    state = setPaneSlide(state, 'pane-4', 7, 'docA_s8');
    state = updatePaneViewport(state, 'pane-3', {
      centerSlideX: 600,
      centerSlideY: 320,
      relativeZoom: 1.8,
    });
    state = updatePaneViewport(state, 'pane-4', {
      centerSlideX: 300,
      centerSlideY: 140,
      relativeZoom: 3.1,
    });

    // Collapse back to 1x2 then 1x1, then re-expand to 2x2 -> pane-2 (docB), pane-3, pane-4 must retain full state
    state = setMultiPaneLayout(state, '1x2', resolveDoc, docA);
    expect(state.panes).toHaveLength(2);
    expect(state.panes[1].documentId).toBe('docB');

    state = setMultiPaneLayout(state, '1x1', resolveDoc, docA);
    expect(state.panes).toHaveLength(1);
    expect(state.panes[0].annotationScopeKey).toBe('docA_s1');

    state = setMultiPaneLayout(state, '2x2', resolveDoc, docA);
    expect(state.panes).toHaveLength(4);
    expect(state.panes[1].documentId).toBe('docB');
    expect(state.panes[1].slideIndex).toBe(2);
    expect(state.panes[1].normalizedViewport).toEqual({
      centerSlideX: 180,
      centerSlideY: 210,
      relativeZoom: 2.5,
    });
    expect(state.panes[2].slideIndex).toBe(5);
    expect(state.panes[2].normalizedViewport.relativeZoom).toBeCloseTo(1.8, 5);
    expect(state.panes[3].slideIndex).toBe(7);
    expect(state.panes[3].normalizedViewport.relativeZoom).toBeCloseTo(3.1, 5);
  });

  it('2. isolates independent viewports across 4 panes with zero shared mutable object references', () => {
    const doc = makeDoc('doc1', 4);
    let state = createInitialMultiPaneState(doc, 0);
    state = setMultiPaneLayout(state, '2x2', () => doc, doc);

    // Every pane owns its own distinct viewport instance
    for (let i = 0; i < 4; i++) {
      for (let j = i + 1; j < 4; j++) {
        expect(state.panes[i].normalizedViewport).not.toBe(state.panes[j].normalizedViewport);
      }
    }

    // Zooming pane-1 leaves pane-2, pane-3, pane-4 untouched
    state = updatePaneViewport(state, 'pane-1', {
      centerSlideX: 120,
      centerSlideY: 90,
      relativeZoom: 3.0,
    });
    expect(state.panes[0].normalizedViewport.relativeZoom).toBe(3.0);
    expect(state.panes[1].normalizedViewport.relativeZoom).toBe(1);
    expect(state.panes[2].normalizedViewport.relativeZoom).toBe(1);
    expect(state.panes[3].normalizedViewport.relativeZoom).toBe(1);

    // Focusing pane-4 and fitting resets only pane-4
    state = updatePaneViewport(state, 'pane-4', {
      centerSlideX: 700,
      centerSlideY: 400,
      relativeZoom: 2.2,
    });
    state = setActivePane(state, 'pane-4');
    state = resetPaneViewport(state, 'pane-4', () => ({ width: 960, height: 540 }), false);
    expect(state.panes[3].normalizedViewport).toEqual({
      centerSlideX: 480,
      centerSlideY: 270,
      relativeZoom: 1,
    });
    expect(state.panes[0].normalizedViewport.relativeZoom).toBe(3.0);
  });

  it('3. handles Link Zoom/Pan deliberately (proportional cross-doc scaling & exact transform preservation on unlink)', () => {
    const docSlide = makeDoc('slideDoc', 4, 960, 540);
    const docCt = makeDoc('ctDoc', 4, 512, 512);
    const resolveDoc = (id: string) => (id === 'ctDoc' ? docCt : docSlide);
    const dimsByDocId = {
      slideDoc: { width: 960, height: 540 },
      ctDoc: { width: 512, height: 512 },
    };

    let state = createInitialMultiPaneState(docSlide, 0);
    state = setMultiPaneLayout(state, '2x2', resolveDoc, docSlide);
    state = setPaneDocument(state, 'pane-2', docCt, 1);

    // Zoom pane-2 (master), focus pane-2, then enable Link All 4
    const ctZoomed = zoomAtPoint(fitSlide(400, 400, 512, 512, 32), 2.5, 200, 200);
    const ctNorm = toNormalizedViewport(ctZoomed, 512, 512, 32);
    state = updatePaneViewport(state, 'pane-2', ctNorm, dimsByDocId);
    state = setActivePane(state, 'pane-2');
    state = setLinkZoomPan(state, true, dimsByDocId);

    // Every visible pane now shares the relative zoom and proportionally scaled slide center without sharing object refs
    expect(state.sync.linkZoomPan).toBe(true);
    expect(state.panes[0].normalizedViewport.relativeZoom).toBeCloseTo(ctNorm.relativeZoom, 4);
    expect(state.panes[0].normalizedViewport.centerSlideX).toBeCloseTo((ctNorm.centerSlideX / 512) * 960, 2);
    expect(state.panes[2].normalizedViewport).toEqual(state.panes[0].normalizedViewport);
    expect(state.panes[0].normalizedViewport).not.toBe(state.panes[2].normalizedViewport);

    // Manipulating pane-4 propagates to all 4 panes cleanly
    state = updatePaneViewport(
      state,
      'pane-4',
      { centerSlideX: 240, centerSlideY: 135, relativeZoom: 2.0 },
      dimsByDocId
    );
    expect(state.panes[0].normalizedViewport.relativeZoom).toBeCloseTo(2.0, 5);
    expect(state.panes[1].normalizedViewport.centerSlideX).toBeCloseTo((240 / 960) * 512, 2);

    // Unlink preserves last synchronized transform on every pane, never resetting
    state = setLinkZoomPan(state, false, dimsByDocId);
    expect(state.sync.linkZoomPan).toBe(false);
    expect(state.panes[0].normalizedViewport.relativeZoom).toBeCloseTo(2.0, 5);
    expect(state.panes[1].normalizedViewport.relativeZoom).toBeCloseTo(2.0, 5);

    // Subsequent pan/zoom in pane-1 leaves pane-2/3/4 untouched
    state = updatePaneViewport(state, 'pane-1', {
      centerSlideX: 480,
      centerSlideY: 270,
      relativeZoom: 1.0,
    });
    expect(state.panes[0].normalizedViewport.relativeZoom).toBe(1.0);
    expect(state.panes[1].normalizedViewport.relativeZoom).toBeCloseTo(2.0, 5);
    expect(state.panes[2].normalizedViewport.relativeZoom).toBeCloseTo(2.0, 5);
  });

  it('4. swaps panes, closes panes, and prunes closed documents while preserving complete pane identity & state', () => {
    const docA = makeDoc('docA', 5);
    const docB = makeDoc('docB', 3, 512, 512);
    const resolveDoc = (id: string) => (id === 'docB' ? docB : docA);

    let state = createInitialMultiPaneState(docA, 1);
    state = setMultiPaneLayout(state, '1x2', resolveDoc, docA);
    state = setPaneDocument(state, 'pane-2', docB, 2);
    state = updatePaneViewport(state, 'pane-1', { centerSlideX: 111, centerSlideY: 222, relativeZoom: 2.75 });
    state = updatePaneViewport(state, 'pane-2', { centerSlideX: 90, centerSlideY: 180, relativeZoom: 1.6 });
    state = setPaneZoomOverviewBookmark(state, 'pane-1', { centerSlideX: 111, centerSlideY: 222, relativeZoom: 2.75 });
    state = setPaneRadiologyState(state, 'pane-2', {
      radiologyFilter: { brightness: 1.4, contrast: 1.9, invert: true, grayscale: true },
    });

    const p1ScopeBefore = state.panes[0].annotationScopeKey;
    const p2ScopeBefore = state.panes[1].annotationScopeKey;

    state = swapPanes(state, 'pane-1', 'pane-2');
    expect(state.panes[0].paneId).toBe('pane-2');
    expect(state.panes[0].documentId).toBe('docB');
    expect(state.panes[0].slideIndex).toBe(2);
    expect(state.panes[0].normalizedViewport.relativeZoom).toBeCloseTo(1.6, 5);
    expect(state.panes[0].radiologyFilter?.invert).toBe(true);
    expect(state.panes[0].annotationScopeKey).toBe(p2ScopeBefore);

    expect(state.panes[1].paneId).toBe('pane-1');
    expect(state.panes[1].documentId).toBe('docA');
    expect(state.panes[1].slideIndex).toBe(1);
    expect(state.panes[1].savedZoomOverview?.relativeZoom).toBeCloseTo(2.75, 5);
    expect(state.panes[1].annotationScopeKey).toBe(p1ScopeBefore);

    // Closing docB safely rebinds pane-2 back to docA without crashing
    state = pruneClosedDocumentFromPanes(state, 'docB', docA);
    expect(state.panes[0].documentId).toBe('docA');
    expect(state.panes[0].slideId).toBe('docA_s1');

    // Closing a pane downshifts 1x2 -> 1x1 cleanly
    state = closePane(state, 'pane-2');
    expect(state.layout).toBe('1x1');
    expect(state.panes).toHaveLength(1);
    expect(state.panes[0].paneId).toBe('pane-1');
    expect(deriveLegacySplitCompare(state, 'docA').active).toBe(false);
  });

  it('5. migrates v1 .sfsession files losslessly to v2 and round-trips v2 multiPane + paneAnnotationsByScope', () => {
    const doc = makeDoc('doc_sess', 4);
    const scope1 = buildPaneAnnotationScopeKey('pane-1', doc.id, doc.slides[0].id, {
      comparisonActive: true,
      linkAnnotations: false,
    });
    const scope2 = buildPaneAnnotationScopeKey('pane-2', doc.id, doc.slides[0].id, {
      comparisonActive: true,
      linkAnnotations: false,
    });
    expect(parsePaneAnnotationScopeKey(scope2)).toEqual({
      isPaneScoped: true,
      paneId: 'pane-2',
      documentId: doc.id,
      slideId: doc.slides[0].id,
    });

    // Legacy v1 migration stays lossless
    const legacyV1Json = JSON.stringify({
      schemaVersion: 1,
      kind: 'slideflow-teaching-session',
      savedAt: 1700000000,
      document: {
        docId: 'doc_old',
        title: 'Old Deck',
        sourceFormat: 'pptx',
        slideCount: 2,
        slideIds: ['old_1', 'old_2'],
      },
      activeSlideIndex: 1,
      bookmarks: ['old_2'],
      cameraBookmarks: {},
      mmPerPt: 0.5,
      radiologyFilter: DEFAULT_RADIOLOGY_FILTER,
      splitCompare: { active: true, compareSlideIndex: 0, linkZoomPan: true },
      whiteboard: { active: false, theme: 'dark', showGrid: true },
      annotationsVisible: true,
      activeLayerId: 'live-ink',
      layers: [],
      annotationsBySlide: {
        old_1: [
          {
            id: 'a1',
            slideId: 'old_1',
            kind: 'pen',
            color: '#EF4444',
            thickness: 3,
            opacity: 1,
            temporary: false,
            points: [{ x: 10, y: 10 }],
            createdAt: 100,
          },
        ],
      },
    });
    const migrated = parseTeachingSessionJson(legacyV1Json);
    expect(migrated.migratedFromVersion).toBe(1);
    expect(migrated.session.schemaVersion).toBe(TEACHING_SESSION_SCHEMA_VERSION);
    expect(migrated.session.annotationsBySlide['old_1']).toHaveLength(1);

    // v2 round-trip with multiPane + paneAnnotationsByScope
    let mp = createInitialMultiPaneState(doc, 0);
    mp = setMultiPaneLayout(mp, '1x2', () => doc, doc);
    mp = updatePaneViewport(mp, 'pane-2', { centerSlideX: 250, centerSlideY: 160, relativeZoom: 2.0 });

    let fullDoc = createBlankDocument('MultiPane Case');
    fullDoc = addSlideAt(fullDoc, 'blank', 1).doc;
    fullDoc.sourceFormat = 'dicom';
    const fullScope1 = buildPaneAnnotationScopeKey('pane-1', fullDoc.id, fullDoc.slides[0].id, {
      comparisonActive: true,
      linkAnnotations: false,
    });
    const fullScope2 = buildPaneAnnotationScopeKey('pane-2', fullDoc.id, fullDoc.slides[0].id, {
      comparisonActive: true,
      linkAnnotations: false,
    });
    const serialized = serializeTeachingSession({
      doc: fullDoc,
      activeSlideIndex: 0,
      multiPane: mp,
      annotationsBySlide: {
        [fullScope1]: [
          {
            id: 'p1_note',
            slideId: fullScope1,
            layerId: 'anatomy',
            kind: 'pen',
            color: '#38BDF8',
            thickness: 3,
            opacity: 1,
            temporary: false,
            points: [{ x: 20, y: 20 }],
            createdAt: 1,
          },
        ],
        [fullScope2]: [
          {
            id: 'p2_note',
            slideId: fullScope2,
            layerId: 'pathology',
            kind: 'pen',
            color: '#EF4444',
            thickness: 4,
            opacity: 1,
            temporary: false,
            points: [{ x: 40, y: 40 }],
            createdAt: 2,
          },
        ],
      },
    });
    const parsedV2 = parseTeachingSessionJson(serialized);
    expect(parsedV2.session.multiPane?.layout).toBe('1x2');
    expect(parsedV2.session.multiPane?.panes[1].normalizedViewport.relativeZoom).toBe(2.0);
    expect(parsedV2.session.paneAnnotationsByScope?.[fullScope1]).toHaveLength(1);
    expect(parsedV2.session.paneAnnotationsByScope?.[fullScope2]).toHaveLength(1);
    expect(parsedV2.session.annotationsBySlide[fullScope1]).toBeUndefined();

    // Remapping preserves distinct pane scopes onto restarted slide IDs
    let restartedDoc = createBlankDocument('Restarted');
    restartedDoc = addSlideAt(restartedDoc, 'blank', 1).doc;
    restartedDoc.slides[0].id = 'new_s1';
    restartedDoc.slides[1].id = 'new_s2';
    const remapped = remapSessionAnnotationsToDocument(parsedV2.session, restartedDoc);
    const expectedNew1 = `pane::pane-1::${restartedDoc.id}::new_s1`;
    const expectedNew2 = `pane::pane-2::${restartedDoc.id}::new_s1`;
    expect(remapped.paneAnnotationsByScope?.[expectedNew1]?.[0].id).toBe('p1_note');
    expect(remapped.paneAnnotationsByScope?.[expectedNew2]?.[0].id).toBe('p2_note');

    // IPC authorization validator accepts valid multiPane & pane-focus and rejects malformed ones
    expect(assertValidAudienceInput({ type: 'pane-focus', paneId: 'pane-3' })).toMatchObject({
      type: 'pane-focus',
      paneId: 'pane-3',
    });
    expect(() => assertValidAudienceInput({ type: 'pane-focus', paneId: '' })).toThrow(/paneId/);
    const validState: LivePresenterState = {
      isPresenting: true,
      documentId: doc.id,
      currentSlideIndex: 0,
      totalSlides: 4,
      outputState: 'normal',
      showPointer: true,
      laserPoint: null,
      spotlightPoint: null,
      magnifierPoint: null,
      audienceDisplayId: 2,
      presenterDisplayId: 1,
      windowedAudience: false,
      mirrorMode: true,
      audienceConnected: true,
      audienceViewport: { zoom: 1, panX: 0, panY: 0 },
      multiPane: mp,
      radiologyFilter: DEFAULT_RADIOLOGY_FILTER,
      elapsedSeconds: 0,
      countdownSeconds: 600,
      timerRunning: false,
      hasPendingEdits: false,
    };
    expect(assertValidAudienceSyncPayload({ presenterState: validState }).presenterState.multiPane?.layout).toBe('1x2');
    expect(sanitizeMultiPaneWorkspaceState({ layout: '2x2', panes: [] })).toBeNull();
    expect(() =>
      assertValidAudienceSyncPayload({
        presenterState: { ...validState, multiPane: { layout: '2x2', panes: [] } as unknown as LivePresenterState['multiPane'] },
      })
    ).toThrow(/multiPane/);
  });

  it('6. aligns multiPane default normalized viewport accurately with zoomEngine fromNormalizedViewport', () => {
    const vp = fromNormalizedViewport(createDefaultNormalizedViewport(800, 600), 400, 300, 800, 600, 0);
    expect(vp.zoom).toBeCloseTo(0.5, 5);
    expect(vp.panX).toBeCloseTo(0, 5);
    expect(vp.panY).toBeCloseTo(0, 5);
  });

  it('7. prunes closed documents from retainedPanes even in 1x1 and resets viewport for fallback doc (Bug #11)', () => {
    const docA = makeDoc('docA', 4, 1000, 500);
    const docB = makeDoc('docB', 4, 800, 600);
    const resolveDoc = (id: string) => (id === 'docB' ? docB : id === 'docA' ? docA : undefined);

    // Build 2x2 state with docB + custom zoom in pane-3, then switch back to 1x1 showing only docA
    let mp = createInitialMultiPaneState(docA, 0);
    mp = setMultiPaneLayout(mp, '2x2', resolveDoc, docA);
    mp = setPaneDocument(mp, 'pane-3', docB, 2);
    mp = updatePaneViewport(mp, 'pane-3', {
      centerSlideX: 250,
      centerSlideY: 160,
      relativeZoom: 2.5,
    });
    mp = setMultiPaneLayout(mp, '1x1', resolveDoc, docA);
    expect(mp.panes.every((p) => p.documentId === docA.id)).toBe(true);
    expect(mp.retainedPanes['pane-3']?.documentId).toBe(docB.id);

    // Close docB while in 1x1 -> retainedPanes['pane-3'] must be pruned and reset to docA default viewport
    const pruned = pruneClosedDocumentFromPanes(mp, docB.id, docA);
    expect(pruned).not.toBe(mp);
    expect(pruned.retainedPanes['pane-3']?.documentId).toBe(docA.id);
    expect(pruned.retainedPanes['pane-3']?.normalizedViewport).toEqual(
      createDefaultNormalizedViewport(docA.slideWidth, docA.slideHeight)
    );
  });

  it('8. preserves pane:: scopes during remapSessionAnnotationsToDocument even when saved from 1x1 or linkAnnotations=true (Bug #7)', () => {
    let doc = createBlankDocument('Session Remap Test');
    doc = addSlideAt(doc, 'blank', 1).doc;
    const savedState = createInitialMultiPaneState(
      {
        id: doc.id,
        slideWidth: doc.slideWidth,
        slideHeight: doc.slideHeight,
        slides: doc.slides,
      },
      0
    );
    // Force linkAnnotations=true on 1x1 workspace while serialized paneAnnotationsByScope still holds isolated pane strokes
    const savedMp = updatePaneSyncOptions(savedState, { linkAnnotations: true });
    const paneScope1 = `pane::pane-1::${doc.id}::${doc.slides[0].id}`;
    const paneScope2 = `pane::pane-2::${doc.id}::${doc.slides[0].id}`;

    const serialized = serializeTeachingSession({
      doc,
      activeSlideIndex: 0,
      multiPane: savedMp,
      annotationsBySlide: {
        [paneScope1]: [
          {
            id: 'keep_p1',
            slideId: paneScope1,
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
        [paneScope2]: [
          {
            id: 'keep_p2',
            slideId: paneScope2,
            layerId: 'pathology',
            kind: 'pen',
            color: '#EF4444',
            thickness: 3,
            opacity: 1,
            temporary: false,
            points: [{ x: 30, y: 30 }],
            createdAt: 2,
          },
        ],
      },
    });
    const parsed = parseTeachingSessionJson(serialized);

    let targetDoc = createBlankDocument('Target Doc');
    targetDoc = addSlideAt(targetDoc, 'blank', 1).doc;
    targetDoc.slides[0].id = 'target_s1';

    const remapped = remapSessionAnnotationsToDocument(parsed.session, targetDoc);
    const outScope1 = `pane::pane-1::${targetDoc.id}::target_s1`;
    const outScope2 = `pane::pane-2::${targetDoc.id}::target_s1`;
    expect(remapped.paneAnnotationsByScope?.[outScope1]?.[0].id).toBe('keep_p1');
    expect(remapped.paneAnnotationsByScope?.[outScope1]?.[0].slideId).toBe(outScope1);
    expect(remapped.paneAnnotationsByScope?.[outScope2]?.[0].id).toBe('keep_p2');
    expect(remapped.paneAnnotationsByScope?.[outScope2]?.[0].slideId).toBe(outScope2);
    expect(remapped.paneAnnotationsByScope?.['target_s1']).toBeUndefined();
  });

  it('[BUG-17] setPaneDocument scales linked normalized viewport center & zoom across different document aspect ratios', () => {
    const docWide = createBlankDocument('Wide 16:9');
    const docSquare = createBlankDocument('Square CT');
    docSquare.slideWidth = 512;
    docSquare.slideHeight = 512;

    const descWide: PaneDocumentDescriptor = {
      id: docWide.id,
      slideWidth: docWide.slideWidth,
      slideHeight: docWide.slideHeight,
      slides: docWide.slides,
    };
    const descSquare: PaneDocumentDescriptor = {
      id: docSquare.id,
      slideWidth: docSquare.slideWidth,
      slideHeight: docSquare.slideHeight,
      slides: docSquare.slides,
    };

    let mp = createInitialMultiPaneState(descWide, 0);
    mp = setMultiPaneLayout(mp, '1x2', () => descWide, descWide);
    mp = setLinkZoomPan(mp, true, { [docWide.id]: { width: docWide.slideWidth, height: docWide.slideHeight } });
    // Center in wide doc is (480, 270); offset quarter width/height -> (240, 135)
    mp = updatePaneViewport(mp, 'pane-2', { centerSlideX: 240, centerSlideY: 135, relativeZoom: 2 });

    // Switch pane-2 from Wide (960x540) to Square (512x512) with linkZoomPan=true
    const next = setPaneDocument(mp, 'pane-2', descSquare, 0, false, {
      [docWide.id]: { width: docWide.slideWidth, height: docWide.slideHeight },
    });
    const p2 = next.panes.find((p) => p.paneId === 'pane-2')!;
    // Center X=240/960=0.25 -> 128 on 512; Center Y=135/540=0.25 -> 128 on 512
    expect(p2.normalizedViewport.centerSlideX).toBeCloseTo(128, 2);
    expect(p2.normalizedViewport.centerSlideY).toBeCloseTo(128, 2);
    expect(p2.normalizedViewport.relativeZoom).toBeCloseTo(2, 4);
  });
});
