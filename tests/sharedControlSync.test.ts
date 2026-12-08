import { describe, expect, it } from 'vitest';
import {
  AnnotationStore,
  DEFAULT_ANNOTATION_SETTINGS,
  createAnnotationItem,
} from '../src/engine/annotations/annotationEngine';
import { createBlankDocument } from '../src/engine/document/documentFactory';
import {
  MultiDisplaySyncCoordinator,
  applyAnnotationDeltaToMap,
} from '../src/main/syncCoordinator';
import type { AudienceSyncPayload, LivePresenterState } from '../src/shared/ipc';
import { DEFAULT_RADIOLOGY_FILTER } from '../src/shared/ipc';

function makeBasePresenterState(overrides: Partial<LivePresenterState> = {}): LivePresenterState {
  return {
    isPresenting: true,
    documentId: 'doc_1',
    currentSlideIndex: 0,
    totalSlides: 3,
    outputState: 'normal',
    showPointer: true,
    laserPoint: null,
    spotlightPoint: null,
    magnifierPoint: null,
    audienceDisplayId: 20,
    presenterDisplayId: 10,
    interactiveDisplayIds: [20],
    windowedAudience: false,
    mirrorMode: true,
    audienceConnected: true,
    audienceViewport: { zoom: 1, panX: 0, panY: 0 },
    normalizedViewport: { centerSlideX: 480, centerSlideY: 270, relativeZoom: 1 },
    radiologyFilter: DEFAULT_RADIOLOGY_FILTER,
    elapsedSeconds: 0,
    countdownSeconds: 900,
    timerRunning: false,
    hasPendingEdits: false,
    ...overrides,
  };
}

describe('Phase 4 — Shared Control Authority, Delta Sync & Per-Owner Undo', () => {
  it('1. enforces Shared, Operator Priority, and Board Priority authority and rejects passive displays', () => {
    const coordinator = new MultiDisplaySyncCoordinator('shared');

    // Passive display 30 (not in interactiveDisplayIds [20]) must always be rejected
    const passiveRes = coordinator.processAudienceInput(
      { type: 'slide-nav', delta: 1 },
      { senderDisplayId: 30, interactiveDisplayIds: [20], nowMs: 1000 }
    );
    expect(passiveRes.accepted).toBe(false);
    expect(passiveRes.reason).toBe('passive-display');

    // Shared mode allows interactive board 20 slide navigation & attributes ink to 'board'
    const sharedNav = coordinator.processAudienceInput(
      { type: 'slide-nav', delta: 1 },
      { senderDisplayId: 20, interactiveDisplayIds: [20], nowMs: 1000 }
    );
    expect(sharedNav.accepted).toBe(true);
    expect(sharedNav.event?.source).toBe('board');

    // Operator Priority blocks board navigation, camera viewport, and pointer takeover, while keeping ink active
    coordinator.setControlAuthority('operator-priority');
    expect(
      coordinator.processAudienceInput(
        { type: 'slide-nav', delta: 1 },
        { senderDisplayId: 20, interactiveDisplayIds: [20], nowMs: 2000 }
      )
    ).toMatchObject({ accepted: false, reason: 'operator-priority' });
    expect(
      coordinator.processAudienceInput(
        { type: 'viewport', normalizedViewport: { centerSlideX: 200, centerSlideY: 200, relativeZoom: 2 } },
        { senderDisplayId: 20, interactiveDisplayIds: [20], nowMs: 2000 }
      )
    ).toMatchObject({ accepted: false, reason: 'operator-priority' });

    const penRes = coordinator.processAudienceInput(
      {
        type: 'annotation-add',
        item: {
          id: 'b_ink_1',
          slideId: 's1',
          kind: 'pen',
          color: '#38BDF8',
          thickness: 3,
          opacity: 1,
          temporary: false,
          points: [{ x: 10, y: 10 }],
          createdAt: 2000,
        },
      },
      { senderDisplayId: 20, interactiveDisplayIds: [20], nowMs: 2000 }
    );
    expect(penRes.accepted).toBe(true);
    expect(penRes.event?.type).toBe('annotation-add');
    if (penRes.event?.type === 'annotation-add') {
      expect(penRes.event.item.author).toBe('board');
    }

    // Board Priority immediately grants Board viewport & navigation control even within operator lease window
    coordinator.processStudioSync(
      {
        presenterState: makeBasePresenterState({
          normalizedViewport: { centerSlideX: 480, centerSlideY: 270, relativeZoom: 1 },
        }),
      },
      2100
    );
    coordinator.setControlAuthority('board-priority');
    const boardPriorityVp = coordinator.processAudienceInput(
      { type: 'viewport', normalizedViewport: { centerSlideX: 300, centerSlideY: 180, relativeZoom: 2.5 } },
      { senderDisplayId: 20, interactiveDisplayIds: [20], nowMs: 2150 }
    );
    expect(boardPriorityVp.accepted).toBe(true);
  });

  it('2. eliminates viewport tug-of-war via lease arbitration and releases stale leases on display disconnect', () => {
    const coordinator = new MultiDisplaySyncCoordinator('shared');

    // Operator pans at t=1000 -> acquires 450ms shared lease
    const s1 = coordinator.processStudioSync(
      {
        presenterState: makeBasePresenterState({
          normalizedViewport: { centerSlideX: 400, centerSlideY: 250, relativeZoom: 1.8 },
        }),
      },
      1000
    );
    expect(s1.outboundPayload.syncSeq).toBe(1);
    expect(s1.outboundPayload.viewportOwner).toBe('operator');

    // Board viewport event during operator's active lease (t=1150) is blocked cleanly
    const blockedBoard = coordinator.processAudienceInput(
      { type: 'viewport', normalizedViewport: { centerSlideX: 500, centerSlideY: 300, relativeZoom: 2.1 } },
      { senderDisplayId: 20, interactiveDisplayIds: [20], nowMs: 1150 }
    );
    expect(blockedBoard.accepted).toBe(false);
    expect(blockedBoard.reason).toBe('viewport-lease-held-by-operator');

    // After lease expires (t=1600), Board pans freely and acquires board lease
    const boardPan = coordinator.processAudienceInput(
      { type: 'viewport', normalizedViewport: { centerSlideX: 610, centerSlideY: 310, relativeZoom: 2.4 } },
      { senderDisplayId: 20, interactiveDisplayIds: [20], nowMs: 1600 }
    );
    expect(boardPan.accepted).toBe(true);

    // Echo from Studio with stale viewport while board lease is active (t=1700) is suppressed
    const staleEcho = coordinator.processStudioSync(
      {
        presenterState: makeBasePresenterState({
          normalizedViewport: { centerSlideX: 400, centerSlideY: 250, relativeZoom: 1.8 },
        }),
      },
      1700
    );
    expect(staleEcho.viewportSuppressed).toBe(true);
    expect(staleEcho.outboundPayload.presenterState.normalizedViewport).toEqual({
      centerSlideX: 610,
      centerSlideY: 310,
      relativeZoom: 2.4,
    });

    // If display 20 disconnects mid-lease, handleDisplayDisconnected frees operator immediately
    coordinator.handleDisplayDisconnected(20);
    const recoveredOp = coordinator.processStudioSync(
      {
        presenterState: makeBasePresenterState({
          normalizedViewport: { centerSlideX: 480, centerSlideY: 270, relativeZoom: 1.0 },
        }),
      },
      1750
    );
    expect(recoveredOp.viewportSuppressed).toBe(false);
    expect(recoveredOp.outboundPayload.presenterState.normalizedViewport?.centerSlideX).toBe(480);
  });

  it('3. applies annotation delta ops accurately and builds full hydration snapshots for hot-plugged displays', () => {
    const doc = createBlankDocument('Sync Delta Deck');
    const slideId = doc.slides[0].id;
    const coordinator = new MultiDisplaySyncCoordinator('shared');

    const initialPayload: AudienceSyncPayload = {
      document: doc,
      annotations: {},
      pdfBytesBase64: null,
      presenterState: makeBasePresenterState({ documentId: doc.id }),
    };
    coordinator.processStudioSync(initialPayload, 100);

    const a1 = createAnnotationItem(
      slideId,
      'pin',
      { ...DEFAULT_ANNOTATION_SETTINGS, activeLayerId: 'quiz-answers' },
      [{ x: 120, y: 140 }],
      'Aorta',
      { pinNumber: 1, revealed: false, author: 'operator' }
    );
    const b1 = createAnnotationItem(
      slideId,
      'pen',
      { ...DEFAULT_ANNOTATION_SETTINGS, activeLayerId: 'pathology' },
      [
        { x: 50, y: 50 },
        { x: 80, y: 80 },
      ],
      undefined,
      { author: 'board' }
    );

    coordinator.processStudioSync(
      {
        presenterState: makeBasePresenterState({ documentId: doc.id }),
        annotationDelta: { kind: 'add', slideId, item: a1, author: 'operator' },
      },
      200
    );
    coordinator.processStudioSync(
      {
        presenterState: makeBasePresenterState({ documentId: doc.id }),
        annotationDelta: { kind: 'add', slideId, item: b1, author: 'board' },
      },
      250
    );
    coordinator.processStudioSync(
      {
        presenterState: makeBasePresenterState({ documentId: doc.id }),
        annotationDelta: { kind: 'pin-toggle', slideId, itemId: a1.id, revealed: true, author: 'board' },
      },
      300
    );

    const snapshot = coordinator.buildHydrationSnapshot();
    expect(snapshot).not.toBeNull();
    expect(snapshot?.syncSeq).toBe(4);
    expect(snapshot?.document?.id).toBe(doc.id);
    expect(snapshot?.annotations?.[slideId]).toHaveLength(2);
    expect(snapshot?.annotations?.[slideId].find((i) => i.id === a1.id)?.revealed).toBe(true);

    // Direct map delta removal and clear-slide checks
    const afterRemove = applyAnnotationDeltaToMap(snapshot!.annotations!, {
      kind: 'remove-ids',
      slideId,
      ids: [b1.id],
      author: 'operator',
    });
    expect(afterRemove[slideId].map((i) => i.id)).toEqual([a1.id]);

    const afterClear = applyAnnotationDeltaToMap(afterRemove, {
      kind: 'clear-slide',
      slideId,
      author: 'operator',
    });
    expect(afterClear[slideId]).toEqual([]);
  });

  it('4. scopes AnnotationStore undo/redo per owner (operator vs board) while keeping locked layers untouched', () => {
    const store = new AnnotationStore();
    const slideId = 'slide_collab';

    const opLocked = createAnnotationItem(
      slideId,
      'pen',
      { ...DEFAULT_ANNOTATION_SETTINGS, activeLayerId: 'anatomy' },
      [{ x: 10, y: 10 }, { x: 20, y: 20 }],
      undefined,
      { author: 'operator' }
    );
    store.addItem(opLocked);
    store.setLayerLocked('anatomy', true);

    const op1 = createAnnotationItem(
      slideId,
      'pen',
      { ...DEFAULT_ANNOTATION_SETTINGS, activeLayerId: 'live-ink' },
      [{ x: 30, y: 30 }, { x: 40, y: 40 }],
      undefined,
      { author: 'operator' }
    );
    const brd1 = createAnnotationItem(
      slideId,
      'pen',
      { ...DEFAULT_ANNOTATION_SETTINGS, activeLayerId: 'live-ink', color: '#38BDF8' },
      [{ x: 50, y: 50 }, { x: 60, y: 60 }],
      undefined,
      { author: 'board' }
    );
    const op2 = createAnnotationItem(
      slideId,
      'pen',
      { ...DEFAULT_ANNOTATION_SETTINGS, activeLayerId: 'live-ink' },
      [{ x: 70, y: 70 }, { x: 80, y: 80 }],
      undefined,
      { author: 'operator' }
    );

    store.addItem(op1);
    store.addItem(brd1);
    store.addItem(op2);

    // Board clicks Undo -> removes brd1 ONLY; opLocked, op1, and op2 remain intact
    expect(store.canUndoForOwner('board')).toBe(true);
    expect(store.undoForOwner('board')).toBe(true);
    expect(store.getForSlide(slideId).map((i) => i.id).sort()).toEqual([opLocked.id, op1.id, op2.id].sort());
    expect(store.canRedoForOwner('board')).toBe(true);

    // Operator adds op3 -> must NOT wipe Board's redo stack
    const op3 = createAnnotationItem(
      slideId,
      'pen',
      { ...DEFAULT_ANNOTATION_SETTINGS, activeLayerId: 'live-ink' },
      [{ x: 90, y: 90 }, { x: 100, y: 100 }],
      undefined,
      { author: 'operator' }
    );
    store.addItem(op3);
    expect(store.canRedoForOwner('board')).toBe(true);

    // Board clicks Redo -> brd1 comes back without disturbing op1/op2/op3/opLocked
    expect(store.redoForOwner('board')).toBe(true);
    const idsAfterBoardRedo = store.getForSlide(slideId).map((i) => i.id);
    expect(idsAfterBoardRedo).toContain(brd1.id);
    expect(idsAfterBoardRedo).toContain(op3.id);
    expect(idsAfterBoardRedo).toContain(opLocked.id);

    // Operator clicks Undo -> removes op3 while keeping brd1 and locked anatomy stroke intact
    expect(store.undoForOwner('operator')).toBe(true);
    const idsAfterOpUndo = store.getForSlide(slideId).map((i) => i.id);
    expect(idsAfterOpUndo).not.toContain(op3.id);
    expect(idsAfterOpUndo).toContain(brd1.id);
    expect(idsAfterOpUndo).toContain(opLocked.id);
  });
});
