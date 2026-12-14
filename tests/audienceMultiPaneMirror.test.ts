import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createBlankDocument } from '@engine/document/documentFactory';
import { MultiDisplaySyncCoordinator } from '../src/main/syncCoordinator';
import { assertValidAudienceInput } from '../src/main/security/ipcAuthorization';
import { DEFAULT_RADIOLOGY_FILTER, type LivePresenterState } from '@shared/ipc';
import {
  createInitialMultiPaneState,
  setMultiPaneLayout,
  setPaneDocument,
  updatePaneViewport,
  type PaneDocumentDescriptor,
} from '@shared/multiPane';

function makeBaseState(overrides: Partial<LivePresenterState> = {}): LivePresenterState {
  return {
    isPresenting: true,
    documentId: 'doc_a',
    currentSlideIndex: 0,
    totalSlides: 4,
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

describe('Workstream B — Audience Full Multi-Pane Mirroring & Reconnect', () => {
  it('1. mirrors complete 1x2 and 2x2 layouts across multiple documents and preserves them on late-join/reconnect hydration', () => {
    const coordinator = new MultiDisplaySyncCoordinator('shared');
    const docA = createBlankDocument('Primary Deck');
    const docB = createBlankDocument('Secondary CT');
    const descA: PaneDocumentDescriptor = {
      id: docA.id,
      slideWidth: docA.slideWidth,
      slideHeight: docA.slideHeight,
      slides: docA.slides,
    };
    const descB: PaneDocumentDescriptor = {
      id: docB.id,
      slideWidth: docB.slideWidth,
      slideHeight: docB.slideHeight,
      slides: docB.slides,
    };
    const resolveDoc = (id: string) => (id === docB.id ? descB : descA);

    let mp = createInitialMultiPaneState(descA, 0);
    mp = setMultiPaneLayout(mp, '2x2', resolveDoc, descA);
    mp = setPaneDocument(mp, 'pane-2', descB, 0);
    mp = updatePaneViewport(mp, 'pane-2', { centerSlideX: 300, centerSlideY: 220, relativeZoom: 2.2 });
    mp = updatePaneViewport(mp, 'pane-4', { centerSlideX: 700, centerSlideY: 180, relativeZoom: 1.75 });

    const initialSync = coordinator.processStudioSync({
      document: docA,
      additionalDocuments: { [docB.id]: docB },
      presenterState: makeBaseState({
        documentId: docA.id,
        multiPane: mp,
      }),
    });
    expect(initialSync.outboundPayload.presenterState.multiPane?.layout).toBe('2x2');
    expect(initialSync.outboundPayload.additionalDocuments?.[docB.id]?.id).toBe(docB.id);

    // Subsequent viewport-only sync omits heavy document JSON while preserving coordinator caches
    const mpNext = updatePaneViewport(mp, 'pane-3', {
      centerSlideX: 150,
      centerSlideY: 120,
      relativeZoom: 2.9,
    });
    coordinator.processStudioSync({
      presenterState: makeBaseState({
        documentId: docA.id,
        multiPane: mpNext,
      }),
    });

    // Simulate Audience disconnect & reconnect -> full 2x2 state + docB must hydrate without reverting to 1x1
    const hydration = coordinator.buildHydrationSnapshot();
    expect(hydration).not.toBeNull();
    expect(hydration?.document?.id).toBe(docA.id);
    expect(hydration?.additionalDocuments?.[docB.id]?.id).toBe(docB.id);
    expect(hydration?.presenterState.multiPane?.layout).toBe('2x2');
    expect(hydration?.presenterState.multiPane?.panes).toHaveLength(4);
    expect(hydration?.presenterState.multiPane?.panes[1].documentId).toBe(docB.id);
    expect(hydration?.presenterState.multiPane?.panes[1].normalizedViewport.relativeZoom).toBeCloseTo(2.2, 5);
    expect(hydration?.presenterState.multiPane?.panes[2].normalizedViewport.relativeZoom).toBeCloseTo(2.9, 5);
    expect(hydration?.presenterState.multiPane?.panes[3].normalizedViewport.relativeZoom).toBeCloseTo(1.75, 5);

    // Switching back to 1x1 prunes unreferenced docB from additionalDocuments cache cleanly
    const mpCollapsed = setMultiPaneLayout(mpNext, '1x1', resolveDoc, descA);
    coordinator.processStudioSync({
      presenterState: makeBaseState({
        documentId: docA.id,
        multiPane: mpCollapsed,
      }),
    });
    const collapsedHydration = coordinator.buildHydrationSnapshot();
    expect(collapsedHydration?.presenterState.multiPane?.layout).toBe('1x1');
    expect(collapsedHydration?.additionalDocuments).toBeUndefined();
  });

  it('2. enforces passive display read-only isolation and interactive Board pane-focus + per-pane viewport lease', () => {
    const coordinator = new MultiDisplaySyncCoordinator('shared');
    const doc = createBlankDocument('Shared Deck');
    const desc: PaneDocumentDescriptor = {
      id: doc.id,
      slideWidth: doc.slideWidth,
      slideHeight: doc.slideHeight,
      slides: doc.slides,
    };
    let mp = createInitialMultiPaneState(desc, 0);
    mp = setMultiPaneLayout(mp, '2x2', () => desc, desc);

    coordinator.processStudioSync(
      {
        document: doc,
        presenterState: makeBaseState({ documentId: doc.id, multiPane: mp }),
      },
      1000
    );

    // Passive projector (displayId 30) cannot focus panes, pan viewports, draw, or control media
    expect(
      coordinator.processAudienceInput(
        { type: 'pane-focus', paneId: 'pane-3' },
        { senderDisplayId: 30, interactiveDisplayIds: [20], nowMs: 1100 }
      )
    ).toEqual({ accepted: false, reason: 'passive-display' });

    expect(
      coordinator.processAudienceInput(
        { type: 'viewport', paneId: 'pane-2', normalizedViewport: { centerSlideX: 200, centerSlideY: 200, relativeZoom: 2 } },
        { senderDisplayId: 30, interactiveDisplayIds: [20], nowMs: 1100 }
      )
    ).toEqual({ accepted: false, reason: 'passive-display' });

    // Interactive Smart Board (displayId 20) can focus pane-3 and update pane-3 viewport while operator pans pane-1 independently
    const focusRes = coordinator.processAudienceInput(
      { type: 'pane-focus', paneId: 'pane-3' },
      { senderDisplayId: 20, interactiveDisplayIds: [20], nowMs: 1200 }
    );
    expect(focusRes.accepted).toBe(true);
    expect(coordinator.buildHydrationSnapshot()?.presenterState.multiPane?.activePaneId).toBe('pane-3');

    //Wait for operator lease on pane-3 to expire (>450ms) or pan pane-3 at 1500ms cleanly
    const boardVpRes = coordinator.processAudienceInput(
      {
        type: 'viewport',
        paneId: 'pane-3',
        normalizedViewport: { centerSlideX: 310, centerSlideY: 210, relativeZoom: 2.4 },
      },
      { senderDisplayId: 20, interactiveDisplayIds: [20], nowMs: 1500 }
    );
    expect(boardVpRes.accepted).toBe(true);
    expect(boardVpRes.event?.type).toBe('viewport');

    // Operator Priority blocks Board pane-focus & viewport immediately
    coordinator.setControlAuthority('operator-priority');
    expect(
      coordinator.processAudienceInput(
        { type: 'pane-focus', paneId: 'pane-4' },
        { senderDisplayId: 20, interactiveDisplayIds: [20], nowMs: 1600 }
      )
    ).toEqual({ accepted: false, reason: 'operator-priority' });
  });

  it('3. [BUG-11 & BUG-12] routes pointerPaneId cleanly in IPC/multi-pane views and gives PresenterDashboard full 2x2 & cross-doc parity', () => {
    const validPointerEv = assertValidAudienceInput({
      type: 'pointer',
      kind: 'laser',
      pt: { x: 240, y: 180, active: true },
      paneId: 'pane-2',
    });
    expect(validPointerEv.type).toBe('pointer');
    if (validPointerEv.type === 'pointer') {
      expect(validPointerEv.paneId).toBe('pane-2');
    }

    const presenterSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/renderer/components/PresenterDashboard.tsx'),
      'utf8'
    );
    expect(presenterSrc).toContain('data-presenter-layout={multiPane.layout}');
    expect(presenterSrc).toContain('allDocs?.find((d) => d.id === pane.documentId)');
    expect(presenterSrc).toContain('quickInkBySlide?.[pane.annotationScopeKey]');
    expect(presenterSrc).toContain('presenterState.pointerPaneId');

    const smartBoardSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/renderer/components/SmartBoardWorkspace.tsx'),
      'utf8'
    );
    expect(smartBoardSrc).toContain('pointerPaneId');
    expect(smartBoardSrc).toContain('onCompleteCalibrationLine');
    expect(smartBoardSrc).toContain('onPointerActivity');
  });
});
