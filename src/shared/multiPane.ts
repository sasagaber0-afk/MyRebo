import type { DicomWindowLevel } from './dicomModel';
import type { AnnotationItem, MediaElement, SlideFlowDocument, SlideModel } from './documentModel';
import type { NormalizedAudienceViewport, RadiologyFilter, SplitCompareState, WhiteboardState } from './ipc';

export const CANONICAL_PANE_IDS = ['pane-1', 'pane-2', 'pane-3', 'pane-4'] as const;
export type CanonicalPaneId = (typeof CANONICAL_PANE_IDS)[number];

export type MultiPaneLayoutMode = '1x1' | '1x2' | '2x2';

export interface PaneSyncOptions {
  linkZoomPan: boolean;
  linkAnnotations: boolean;
  linkVideoPlayback: boolean;
  linkRadiology: boolean;
  patientSpaceLock: boolean;
}

export const DEFAULT_PANE_SYNC_OPTIONS: PaneSyncOptions = {
  linkZoomPan: false,
  linkAnnotations: false,
  linkVideoPlayback: false,
  linkRadiology: false,
  patientSpaceLock: false,
};

export interface PaneState {
  paneId: string;
  documentId: string;
  slideIndex: number;
  slideId: string;
  normalizedViewport: NormalizedAudienceViewport;
  savedZoomOverview?: NormalizedAudienceViewport | null;
  annotationScopeKey: string;
  radiologyFilter?: RadiologyFilter | null;
  dicomWindowLevel?: DicomWindowLevel | null;
  dicomPrivacyMask?: boolean;
  syncGroupId?: string | null;
}

export interface MultiPaneWorkspaceState {
  layout: MultiPaneLayoutMode;
  activePaneId: string;
  panes: PaneState[];
  retainedPanes: Record<string, PaneState>;
  sync: PaneSyncOptions;
  splitRatio: number;
  version: number;
}

export interface PaneDocumentDescriptor {
  id: string;
  slideWidth: number;
  slideHeight: number;
  slides: Array<{ id: string }>;
}

export interface SlideDimensions {
  width: number;
  height: number;
}

export function createDefaultNormalizedViewport(
  slideWidth = 960,
  slideHeight = 540
): NormalizedAudienceViewport {
  const safeW = Number.isFinite(slideWidth) && slideWidth > 0 ? slideWidth : 960;
  const safeH = Number.isFinite(slideHeight) && slideHeight > 0 ? slideHeight : 540;
  return {
    centerSlideX: safeW / 2,
    centerSlideY: safeH / 2,
    relativeZoom: 1,
  };
}

export function cloneNormalizedViewport(vp: NormalizedAudienceViewport): NormalizedAudienceViewport {
  return {
    centerSlideX: vp.centerSlideX,
    centerSlideY: vp.centerSlideY,
    relativeZoom: vp.relativeZoom,
  };
}

function cloneRadiologyFilter(filter?: RadiologyFilter | null): RadiologyFilter | null | undefined {
  if (filter === undefined) return undefined;
  if (filter === null) return null;
  return {
    brightness: filter.brightness,
    contrast: filter.contrast,
    invert: filter.invert,
    grayscale: filter.grayscale,
  };
}

function cloneWindowLevel(wl?: DicomWindowLevel | null): DicomWindowLevel | null | undefined {
  if (wl === undefined) return undefined;
  if (wl === null) return null;
  return { ...wl };
}

export function clonePaneState(pane: PaneState): PaneState {
  return {
    ...pane,
    normalizedViewport: cloneNormalizedViewport(pane.normalizedViewport),
    ...(pane.savedZoomOverview !== undefined
      ? { savedZoomOverview: pane.savedZoomOverview ? cloneNormalizedViewport(pane.savedZoomOverview) : null }
      : {}),
    ...(pane.radiologyFilter !== undefined ? { radiologyFilter: cloneRadiologyFilter(pane.radiologyFilter) } : {}),
    ...(pane.dicomWindowLevel !== undefined ? { dicomWindowLevel: cloneWindowLevel(pane.dicomWindowLevel) } : {}),
  };
}

export function buildPaneAnnotationScopeKey(
  paneId: string,
  documentId: string,
  slideId: string,
  opts: {
    comparisonActive: boolean;
    linkAnnotations: boolean;
    whiteboardActive?: boolean;
  }
): string {
  const effectiveSlide = opts.whiteboardActive ? '__whiteboard__' : slideId;
  if (!opts.comparisonActive || opts.linkAnnotations) {
    return effectiveSlide;
  }
  return `pane::${paneId}::${documentId}::${effectiveSlide}`;
}

export function parsePaneAnnotationScopeKey(key: string): {
  isPaneScoped: boolean;
  paneId?: string;
  documentId?: string;
  slideId: string;
} {
  if (typeof key === 'string' && key.startsWith('pane::')) {
    const parts = key.split('::');
    if (parts.length >= 4 && parts[1] && parts[2]) {
      return {
        isPaneScoped: true,
        paneId: parts[1],
        documentId: parts[2],
        slideId: parts.slice(3).join('::'),
      };
    }
  }
  return { isPaneScoped: false, slideId: key };
}

export function visiblePaneCountForLayout(layout: MultiPaneLayoutMode): 1 | 2 | 4 {
  if (layout === '2x2') return 4;
  if (layout === '1x2') return 2;
  return 1;
}

function clampSlideIndex(index: number, doc: Pick<PaneDocumentDescriptor, 'slides'>): number {
  const maxIdx = Math.max(0, doc.slides.length - 1);
  if (!Number.isFinite(index)) return 0;
  return Math.max(0, Math.min(maxIdx, Math.round(index)));
}

function computeScaledNormalizedViewport(
  sourceVp: NormalizedAudienceViewport,
  sourceDims?: SlideDimensions,
  targetDims?: SlideDimensions
): NormalizedAudienceViewport {
  if (
    !sourceDims ||
    !targetDims ||
    sourceDims.width <= 0 ||
    sourceDims.height <= 0 ||
    targetDims.width <= 0 ||
    targetDims.height <= 0 ||
    (Math.abs(sourceDims.width - targetDims.width) < 0.01 &&
      Math.abs(sourceDims.height - targetDims.height) < 0.01)
  ) {
    return cloneNormalizedViewport(sourceVp);
  }
  return {
    centerSlideX: (sourceVp.centerSlideX / sourceDims.width) * targetDims.width,
    centerSlideY: (sourceVp.centerSlideY / sourceDims.height) * targetDims.height,
    relativeZoom: sourceVp.relativeZoom,
  };
}

function makeFreshPane(
  paneId: string,
  doc: PaneDocumentDescriptor,
  slideIndex: number,
  opts: {
    comparisonActive: boolean;
    linkAnnotations: boolean;
    whiteboardActive?: boolean;
    templateViewport?: NormalizedAudienceViewport;
    templateDims?: SlideDimensions;
  }
): PaneState {
  const idx = clampSlideIndex(slideIndex, doc);
  const slideId = doc.slides[idx]?.id ?? 'slide-1';
  const vp = opts.templateViewport
    ? computeScaledNormalizedViewport(opts.templateViewport, opts.templateDims, {
        width: doc.slideWidth,
        height: doc.slideHeight,
      })
    : createDefaultNormalizedViewport(doc.slideWidth, doc.slideHeight);

  return {
    paneId,
    documentId: doc.id,
    slideIndex: idx,
    slideId,
    normalizedViewport: vp,
    savedZoomOverview: null,
    annotationScopeKey: buildPaneAnnotationScopeKey(paneId, doc.id, slideId, opts),
    syncGroupId: opts.comparisonActive ? 'default' : null,
  };
}

export function createInitialMultiPaneState(
  doc: PaneDocumentDescriptor,
  activeSlideIndex = 0,
  whiteboardActive = false
): MultiPaneWorkspaceState {
  const primary = makeFreshPane(CANONICAL_PANE_IDS[0], doc, activeSlideIndex, {
    comparisonActive: false,
    linkAnnotations: false,
    whiteboardActive,
  });
  return {
    layout: '1x1',
    activePaneId: primary.paneId,
    panes: [primary],
    retainedPanes: {},
    sync: { ...DEFAULT_PANE_SYNC_OPTIONS },
    splitRatio: 0.5,
    version: 1,
  };
}

export function refreshPaneAnnotationScopes(
  state: MultiPaneWorkspaceState,
  whiteboardActive = false
): MultiPaneWorkspaceState {
  const comparisonActive = state.layout !== '1x1';
  const linkAnnotations = state.sync.linkAnnotations;
  const panes = state.panes.map((p, idx) => ({
    ...clonePaneState(p),
    annotationScopeKey: buildPaneAnnotationScopeKey(p.paneId, p.documentId, p.slideId, {
      comparisonActive,
      linkAnnotations,
      whiteboardActive: whiteboardActive && idx === 0,
    }),
  }));
  const retainedPanes: Record<string, PaneState> = {};
  for (const [k, rp] of Object.entries(state.retainedPanes)) {
    retainedPanes[k] = {
      ...clonePaneState(rp),
      annotationScopeKey: buildPaneAnnotationScopeKey(rp.paneId, rp.documentId, rp.slideId, {
        comparisonActive,
        linkAnnotations,
        whiteboardActive: false,
      }),
    };
  }
  return {
    ...state,
    panes,
    retainedPanes,
    sync: { ...state.sync },
    version: state.version + 1,
  };
}

export function setMultiPaneLayout(
  state: MultiPaneWorkspaceState,
  nextLayout: MultiPaneLayoutMode,
  resolveDoc: (docId: string) => PaneDocumentDescriptor | undefined,
  fallbackDoc: PaneDocumentDescriptor,
  whiteboardActive = false
): MultiPaneWorkspaceState {
  const targetCount = visiblePaneCountForLayout(nextLayout);
  const nextRetained: Record<string, PaneState> = {};
  for (const [k, rp] of Object.entries(state.retainedPanes)) {
    nextRetained[k] = clonePaneState(rp);
  }
  for (const p of state.panes) {
    nextRetained[p.paneId] = clonePaneState(p);
  }

  const comparisonActive = nextLayout !== '1x1';
  const linkAnnotations = state.sync.linkAnnotations;
  const activeSourcePane =
    state.panes.find((p) => p.paneId === state.activePaneId) ?? state.panes[0];
  const activeSourceDoc = activeSourcePane
    ? resolveDoc(activeSourcePane.documentId) ?? fallbackDoc
    : fallbackDoc;
  const activeTemplateVp = state.sync.linkZoomPan ? activeSourcePane?.normalizedViewport : undefined;
  const activeTemplateDims = activeTemplateVp
    ? { width: activeSourceDoc.slideWidth, height: activeSourceDoc.slideHeight }
    : undefined;

  const nextPanes: PaneState[] = [];
  const usedIds = new Set<string>();

  // Preserve current pane order first up to targetCount
  for (const p of state.panes) {
    if (nextPanes.length >= targetCount) break;
    const doc = resolveDoc(p.documentId) ?? fallbackDoc;
    const idx = clampSlideIndex(p.slideIndex, doc);
    const slideId = doc.slides[idx]?.id ?? p.slideId;
    const updated: PaneState = {
      ...clonePaneState(p),
      documentId: doc.id,
      slideIndex: idx,
      slideId,
      normalizedViewport: activeTemplateVp
        ? computeScaledNormalizedViewport(activeTemplateVp, activeTemplateDims, {
            width: doc.slideWidth,
            height: doc.slideHeight,
          })
        : cloneNormalizedViewport(p.normalizedViewport),
      annotationScopeKey: buildPaneAnnotationScopeKey(p.paneId, doc.id, slideId, {
        comparisonActive,
        linkAnnotations,
        whiteboardActive: whiteboardActive && nextPanes.length === 0,
      }),
    };
    nextPanes.push(updated);
    usedIds.add(p.paneId);
  }

  // Fill additional pane slots from retainedPanes or create fresh slots
  const primaryIdx = nextPanes[0]?.slideIndex ?? 0;
  let offsetSeed = 1;
  for (const cid of CANONICAL_PANE_IDS) {
    if (nextPanes.length >= targetCount) break;
    if (usedIds.has(cid)) continue;

    const retained = nextRetained[cid];
    if (retained) {
      const doc = resolveDoc(retained.documentId) ?? fallbackDoc;
      const idx = clampSlideIndex(retained.slideIndex, doc);
      const slideId = doc.slides[idx]?.id ?? retained.slideId;
      const restored: PaneState = {
        ...clonePaneState(retained),
        documentId: doc.id,
        slideIndex: idx,
        slideId,
        normalizedViewport: activeTemplateVp
          ? computeScaledNormalizedViewport(activeTemplateVp, activeTemplateDims, {
              width: doc.slideWidth,
              height: doc.slideHeight,
            })
          : cloneNormalizedViewport(retained.normalizedViewport),
        annotationScopeKey: buildPaneAnnotationScopeKey(cid, doc.id, slideId, {
          comparisonActive,
          linkAnnotations,
          whiteboardActive: false,
        }),
      };
      nextPanes.push(restored);
      usedIds.add(cid);
    } else {
      const suggestedIdx =
        fallbackDoc.slides.length > 1
          ? Math.min(fallbackDoc.slides.length - 1, primaryIdx + offsetSeed)
          : 0;
      offsetSeed += 1;
      const fresh = makeFreshPane(cid, fallbackDoc, suggestedIdx, {
        comparisonActive,
        linkAnnotations,
        whiteboardActive: false,
        templateViewport: activeTemplateVp,
        templateDims: activeTemplateDims,
      });
      nextPanes.push(fresh);
      nextRetained[cid] = clonePaneState(fresh);
      usedIds.add(cid);
    }
  }

  const nextActivePaneId = nextPanes.some((p) => p.paneId === state.activePaneId)
    ? state.activePaneId
    : nextPanes[0]?.paneId ?? CANONICAL_PANE_IDS[0];

  return {
    ...state,
    layout: nextLayout,
    activePaneId: nextActivePaneId,
    panes: nextPanes,
    retainedPanes: nextRetained,
    sync: { ...state.sync },
    version: state.version + 1,
  };
}

export function setActivePane(state: MultiPaneWorkspaceState, paneId: string): MultiPaneWorkspaceState {
  if (!state.panes.some((p) => p.paneId === paneId)) return state;
  if (state.activePaneId === paneId) return state;
  return {
    ...state,
    activePaneId: paneId,
    version: state.version + 1,
  };
}

export function updatePaneViewport(
  state: MultiPaneWorkspaceState,
  paneId: string,
  normalizedViewport: NormalizedAudienceViewport,
  slideDimsByDocId?: Record<string, SlideDimensions>
): MultiPaneWorkspaceState {
  const sourcePane = state.panes.find((p) => p.paneId === paneId);
  if (!sourcePane) return state;

  const sourceDims = slideDimsByDocId?.[sourcePane.documentId];
  const nextRetained = { ...state.retainedPanes };

  const panes = state.panes.map((p) => {
    const shouldUpdate = state.sync.linkZoomPan || p.paneId === paneId;
    if (!shouldUpdate) return p;
    const nextVp =
      p.paneId === paneId
        ? cloneNormalizedViewport(normalizedViewport)
        : computeScaledNormalizedViewport(
            normalizedViewport,
            sourceDims,
            slideDimsByDocId?.[p.documentId]
          );
    const updated = {
      ...clonePaneState(p),
      normalizedViewport: nextVp,
    };
    nextRetained[p.paneId] = clonePaneState(updated);
    return updated;
  });

  return {
    ...state,
    panes,
    retainedPanes: nextRetained,
    version: state.version + 1,
  };
}

export function setPaneZoomOverviewBookmark(
  state: MultiPaneWorkspaceState,
  paneId: string,
  bookmark: NormalizedAudienceViewport | null
): MultiPaneWorkspaceState {
  const nextRetained = { ...state.retainedPanes };
  const panes = state.panes.map((p) => {
    if (p.paneId !== paneId) return p;
    const updated: PaneState = {
      ...clonePaneState(p),
      savedZoomOverview: bookmark ? cloneNormalizedViewport(bookmark) : null,
    };
    nextRetained[p.paneId] = clonePaneState(updated);
    return updated;
  });
  return {
    ...state,
    panes,
    retainedPanes: nextRetained,
    version: state.version + 1,
  };
}

export function setLinkZoomPan(
  state: MultiPaneWorkspaceState,
  link: boolean,
  slideDimsByDocId?: Record<string, SlideDimensions>
): MultiPaneWorkspaceState {
  const nextRetained = { ...state.retainedPanes };
  if (!link) {
    // Disabling Link MUST preserve every pane's last synchronized transform with fresh clones
    const panes = state.panes.map((p) => {
      const cloned = clonePaneState(p);
      nextRetained[p.paneId] = clonePaneState(cloned);
      return cloned;
    });
    return {
      ...state,
      panes,
      retainedPanes: nextRetained,
      sync: { ...state.sync, linkZoomPan: false },
      version: state.version + 1,
    };
  }

  const master = state.panes.find((p) => p.paneId === state.activePaneId) ?? state.panes[0];
  if (!master) {
    return {
      ...state,
      sync: { ...state.sync, linkZoomPan: true },
      version: state.version + 1,
    };
  }
  const masterDims = slideDimsByDocId?.[master.documentId];
  const panes = state.panes.map((p) => {
    const nextVp =
      p.paneId === master.paneId
        ? cloneNormalizedViewport(master.normalizedViewport)
        : computeScaledNormalizedViewport(
            master.normalizedViewport,
            masterDims,
            slideDimsByDocId?.[p.documentId]
          );
    const updated: PaneState = {
      ...clonePaneState(p),
      normalizedViewport: nextVp,
    };
    nextRetained[p.paneId] = clonePaneState(updated);
    return updated;
  });

  return {
    ...state,
    panes,
    retainedPanes: nextRetained,
    sync: { ...state.sync, linkZoomPan: true },
    version: state.version + 1,
  };
}

export function updatePaneSyncOptions(
  state: MultiPaneWorkspaceState,
  patch: Partial<PaneSyncOptions>,
  opts?: {
    whiteboardActive?: boolean;
    slideDimsByDocId?: Record<string, SlideDimensions>;
  }
): MultiPaneWorkspaceState {
  let next = state;
  if (patch.linkZoomPan !== undefined && patch.linkZoomPan !== state.sync.linkZoomPan) {
    next = setLinkZoomPan(next, patch.linkZoomPan, opts?.slideDimsByDocId);
  }
  const mergedSync: PaneSyncOptions = {
    ...next.sync,
    ...patch,
  };
  next = {
    ...next,
    sync: mergedSync,
  };
  if (patch.linkAnnotations !== undefined && patch.linkAnnotations !== state.sync.linkAnnotations) {
    next = refreshPaneAnnotationScopes(next, opts?.whiteboardActive ?? false);
  } else {
    next = { ...next, version: next.version + 1 };
  }
  return next;
}

export function setPaneSlide(
  state: MultiPaneWorkspaceState,
  paneId: string,
  slideIndex: number,
  slideId: string,
  whiteboardActive = false
): MultiPaneWorkspaceState {
  const comparisonActive = state.layout !== '1x1';
  const nextRetained = { ...state.retainedPanes };
  let changed = false;
  const panes = state.panes.map((p, idx) => {
    if (p.paneId !== paneId) return p;
    changed = true;
    const updated: PaneState = {
      ...clonePaneState(p),
      slideIndex,
      slideId,
      annotationScopeKey: buildPaneAnnotationScopeKey(p.paneId, p.documentId, slideId, {
        comparisonActive,
        linkAnnotations: state.sync.linkAnnotations,
        whiteboardActive: whiteboardActive && idx === 0,
      }),
    };
    nextRetained[p.paneId] = clonePaneState(updated);
    return updated;
  });
  if (!changed) return state;
  return {
    ...state,
    panes,
    retainedPanes: nextRetained,
    version: state.version + 1,
  };
}

export function setPaneDocument(
  state: MultiPaneWorkspaceState,
  paneId: string,
  doc: PaneDocumentDescriptor,
  slideIndex = 0,
  whiteboardActive = false,
  slideDimsByDocId?: Record<string, SlideDimensions>
): MultiPaneWorkspaceState {
  const comparisonActive = state.layout !== '1x1';
  const clampedIdx = clampSlideIndex(slideIndex, doc);
  const slideId = doc.slides[clampedIdx]?.id ?? 'slide-1';
  const nextRetained = { ...state.retainedPanes };
  let changed = false;

  const targetDims: SlideDimensions = { width: doc.slideWidth, height: doc.slideHeight };

  const panes = state.panes.map((p, idx) => {
    if (p.paneId !== paneId) return p;
    changed = true;
    const sourceDims = slideDimsByDocId?.[p.documentId];
    const nextVp = state.sync.linkZoomPan
      ? sourceDims
        ? computeScaledNormalizedViewport(p.normalizedViewport, sourceDims, targetDims)
        : cloneNormalizedViewport(p.normalizedViewport)
      : createDefaultNormalizedViewport(doc.slideWidth, doc.slideHeight);
    const updated: PaneState = {
      ...clonePaneState(p),
      documentId: doc.id,
      slideIndex: clampedIdx,
      slideId,
      normalizedViewport: nextVp,
      savedZoomOverview: null,
      annotationScopeKey: buildPaneAnnotationScopeKey(p.paneId, doc.id, slideId, {
        comparisonActive,
        linkAnnotations: state.sync.linkAnnotations,
        whiteboardActive: whiteboardActive && idx === 0,
      }),
    };
    nextRetained[p.paneId] = clonePaneState(updated);
    return updated;
  });

  if (!changed) return state;
  return {
    ...state,
    panes,
    retainedPanes: nextRetained,
    version: state.version + 1,
  };
}

export function setPaneRadiologyState(
  state: MultiPaneWorkspaceState,
  paneId: string,
  patch: {
    radiologyFilter?: RadiologyFilter | null;
    dicomWindowLevel?: DicomWindowLevel | null;
    dicomPrivacyMask?: boolean;
  }
): MultiPaneWorkspaceState {
  const nextRetained = { ...state.retainedPanes };
  const panes = state.panes.map((p) => {
    if (!state.sync.linkRadiology && p.paneId !== paneId) return p;
    const updated: PaneState = {
      ...clonePaneState(p),
      ...(patch.radiologyFilter !== undefined
        ? { radiologyFilter: cloneRadiologyFilter(patch.radiologyFilter) }
        : {}),
      ...(patch.dicomWindowLevel !== undefined
        ? { dicomWindowLevel: cloneWindowLevel(patch.dicomWindowLevel) }
        : {}),
      ...(patch.dicomPrivacyMask !== undefined ? { dicomPrivacyMask: patch.dicomPrivacyMask } : {}),
    };
    nextRetained[p.paneId] = clonePaneState(updated);
    return updated;
  });
  return {
    ...state,
    panes,
    retainedPanes: nextRetained,
    version: state.version + 1,
  };
}

export function swapPanes(
  state: MultiPaneWorkspaceState,
  paneIdA: string,
  paneIdB: string,
  whiteboardActive = false
): MultiPaneWorkspaceState {
  const idxA = state.panes.findIndex((p) => p.paneId === paneIdA);
  const idxB = state.panes.findIndex((p) => p.paneId === paneIdB);
  if (idxA < 0 || idxB < 0 || idxA === idxB) return state;

  const comparisonActive = state.layout !== '1x1';
  const nextPanes = state.panes.map((p) => clonePaneState(p));
  const tmp = nextPanes[idxA];
  nextPanes[idxA] = nextPanes[idxB];
  nextPanes[idxB] = tmp;

  // Re-evaluate whiteboard slot 0 scope if whiteboard is active; all other pane-scoped keys stay keyed by stable paneId
  const normalizedPanes = nextPanes.map((p, idx) => ({
    ...p,
    annotationScopeKey: buildPaneAnnotationScopeKey(p.paneId, p.documentId, p.slideId, {
      comparisonActive,
      linkAnnotations: state.sync.linkAnnotations,
      whiteboardActive: whiteboardActive && idx === 0,
    }),
  }));

  const nextRetained = { ...state.retainedPanes };
  for (const p of normalizedPanes) {
    nextRetained[p.paneId] = clonePaneState(p);
  }

  return {
    ...state,
    panes: normalizedPanes,
    retainedPanes: nextRetained,
    version: state.version + 1,
  };
}

export function closePane(
  state: MultiPaneWorkspaceState,
  paneId: string,
  whiteboardActive = false
): MultiPaneWorkspaceState {
  if (state.panes.length <= 1) return state;
  const target = state.panes.find((p) => p.paneId === paneId);
  if (!target) return state;

  const nextRetained = {
    ...state.retainedPanes,
    [target.paneId]: clonePaneState(target),
  };
  const remaining = state.panes.filter((p) => p.paneId !== paneId).map((p) => clonePaneState(p));
  const nextLayout: MultiPaneLayoutMode =
    remaining.length <= 1 ? '1x1' : remaining.length <= 2 ? '1x2' : '2x2';
  const comparisonActive = nextLayout !== '1x1';

  const normalizedPanes = remaining.map((p, idx) => ({
    ...p,
    annotationScopeKey: buildPaneAnnotationScopeKey(p.paneId, p.documentId, p.slideId, {
      comparisonActive,
      linkAnnotations: state.sync.linkAnnotations,
      whiteboardActive: whiteboardActive && idx === 0,
    }),
  }));
  for (const p of normalizedPanes) {
    nextRetained[p.paneId] = clonePaneState(p);
  }

  const nextActivePaneId = normalizedPanes.some((p) => p.paneId === state.activePaneId)
    ? state.activePaneId
    : normalizedPanes[0].paneId;

  return {
    ...state,
    layout: nextLayout,
    activePaneId: nextActivePaneId,
    panes: normalizedPanes,
    retainedPanes: nextRetained,
    version: state.version + 1,
  };
}

export function resetPaneViewport(
  state: MultiPaneWorkspaceState,
  paneId: string,
  resolveDims: (docId: string) => SlideDimensions,
  resetAll = false
): MultiPaneWorkspaceState {
  const nextRetained = { ...state.retainedPanes };
  const panes = state.panes.map((p) => {
    const shouldReset = resetAll || state.sync.linkZoomPan || p.paneId === paneId;
    if (!shouldReset) return p;
    const dims = resolveDims(p.documentId);
    const updated: PaneState = {
      ...clonePaneState(p),
      normalizedViewport: createDefaultNormalizedViewport(dims.width, dims.height),
      savedZoomOverview: null,
    };
    nextRetained[p.paneId] = clonePaneState(updated);
    return updated;
  });

  return {
    ...state,
    panes,
    retainedPanes: nextRetained,
    version: state.version + 1,
  };
}

export function pruneClosedDocumentFromPanes(
  state: MultiPaneWorkspaceState,
  closedDocId: string,
  fallbackDoc: PaneDocumentDescriptor,
  whiteboardActive = false
): MultiPaneWorkspaceState {
  const comparisonActive = state.layout !== '1x1';
  const fallbackSlideId = fallbackDoc.slides[0]?.id ?? 'slide-1';
  const nextRetained: Record<string, PaneState> = {};

  let retainedChanged = false;
  for (const [k, rp] of Object.entries(state.retainedPanes)) {
    if (rp.documentId === closedDocId) {
      retainedChanged = true;
      nextRetained[k] = {
        ...clonePaneState(rp),
        documentId: fallbackDoc.id,
        slideIndex: 0,
        slideId: fallbackSlideId,
        normalizedViewport: createDefaultNormalizedViewport(fallbackDoc.slideWidth, fallbackDoc.slideHeight),
        savedZoomOverview: null,
        annotationScopeKey: buildPaneAnnotationScopeKey(rp.paneId, fallbackDoc.id, fallbackSlideId, {
          comparisonActive,
          linkAnnotations: state.sync.linkAnnotations,
          whiteboardActive: false,
        }),
      };
    } else {
      nextRetained[k] = clonePaneState(rp);
    }
  }

  let changed = false;
  const panes = state.panes.map((p, idx) => {
    if (p.documentId !== closedDocId) return p;
    changed = true;
    const updated: PaneState = {
      ...clonePaneState(p),
      documentId: fallbackDoc.id,
      slideIndex: 0,
      slideId: fallbackSlideId,
      normalizedViewport: createDefaultNormalizedViewport(fallbackDoc.slideWidth, fallbackDoc.slideHeight),
      savedZoomOverview: null,
      annotationScopeKey: buildPaneAnnotationScopeKey(p.paneId, fallbackDoc.id, fallbackSlideId, {
        comparisonActive,
        linkAnnotations: state.sync.linkAnnotations,
        whiteboardActive: whiteboardActive && idx === 0,
      }),
    };
    nextRetained[p.paneId] = clonePaneState(updated);
    return updated;
  });

  if (!changed && !retainedChanged) {
    return state;
  }

  return {
    ...state,
    panes,
    retainedPanes: nextRetained,
    version: state.version + 1,
  };
}

export function deriveLegacySplitCompare(
  state: MultiPaneWorkspaceState,
  primaryDocId: string
): SplitCompareState {
  const active = state.layout !== '1x1';
  const comparePane = state.panes[1] ?? state.panes[0];
  const compareSlideIndex = comparePane?.slideIndex ?? 0;
  const compareDocId =
    comparePane && comparePane.documentId !== primaryDocId ? comparePane.documentId : null;

  return {
    active,
    compareSlideIndex,
    linkZoomPan: state.sync.linkZoomPan,
    layout: state.layout === '2x2' ? '2x2' : '1x2',
    compareDocId,
    patientSpaceLock: state.sync.patientSpaceLock,
    ...(state.layout === '2x2'
      ? {
          extraSlideIndices: [
            state.panes[2]?.slideIndex ?? compareSlideIndex,
            state.panes[3]?.slideIndex ?? compareSlideIndex,
          ] as [number, number],
        }
      : {}),
  };
}

function sanitizeNormalizedVp(raw: unknown): NormalizedAudienceViewport | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const v = raw as Partial<NormalizedAudienceViewport>;
  if (
    typeof v.centerSlideX !== 'number' ||
    !Number.isFinite(v.centerSlideX) ||
    typeof v.centerSlideY !== 'number' ||
    !Number.isFinite(v.centerSlideY) ||
    typeof v.relativeZoom !== 'number' ||
    !Number.isFinite(v.relativeZoom)
  ) {
    return null;
  }
  return {
    centerSlideX: v.centerSlideX,
    centerSlideY: v.centerSlideY,
    relativeZoom: Math.max(0.05, Math.min(40, v.relativeZoom)),
  };
}

function sanitizePaneEntry(
  raw: unknown,
  comparisonActive: boolean,
  linkAnnotations: boolean
): PaneState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const p = raw as Partial<PaneState>;
  if (typeof p.paneId !== 'string' || !p.paneId || p.paneId.length > 64) return null;
  if (typeof p.documentId !== 'string' || !p.documentId || p.documentId.length > 128) return null;
  if (typeof p.slideId !== 'string' || !p.slideId || p.slideId.length > 128) return null;
  const slideIndex =
    typeof p.slideIndex === 'number' && Number.isInteger(p.slideIndex) && p.slideIndex >= 0
      ? p.slideIndex
      : 0;
  const vp = sanitizeNormalizedVp(p.normalizedViewport) ?? createDefaultNormalizedViewport();
  const savedZoomOverview =
    p.savedZoomOverview === null
      ? null
      : p.savedZoomOverview !== undefined
      ? sanitizeNormalizedVp(p.savedZoomOverview)
      : undefined;

  const rf = p.radiologyFilter;
  const sanitizedRf: RadiologyFilter | null | undefined =
    rf === null
      ? null
      : rf && typeof rf === 'object'
      ? {
          brightness:
            typeof rf.brightness === 'number' && Number.isFinite(rf.brightness)
              ? Math.max(0.3, Math.min(2.5, rf.brightness))
              : 1,
          contrast:
            typeof rf.contrast === 'number' && Number.isFinite(rf.contrast)
              ? Math.max(0.3, Math.min(3.0, rf.contrast))
              : 1,
          invert: Boolean(rf.invert),
          grayscale: Boolean(rf.grayscale),
        }
      : undefined;

  const wl = p.dicomWindowLevel;
  const sanitizedWl: DicomWindowLevel | null | undefined =
    wl === null
      ? null
      : wl &&
        typeof wl === 'object' &&
        typeof wl.windowWidth === 'number' &&
        Number.isFinite(wl.windowWidth) &&
        typeof wl.windowCenter === 'number' &&
        Number.isFinite(wl.windowCenter)
      ? { ...wl }
      : undefined;

  const annotationScopeKey =
    typeof p.annotationScopeKey === 'string' && p.annotationScopeKey.length > 0 && p.annotationScopeKey.length <= 256
      ? p.annotationScopeKey
      : buildPaneAnnotationScopeKey(p.paneId, p.documentId, p.slideId, {
          comparisonActive,
          linkAnnotations,
        });

  return {
    paneId: p.paneId,
    documentId: p.documentId,
    slideIndex,
    slideId: p.slideId,
    normalizedViewport: vp,
    ...(savedZoomOverview !== undefined ? { savedZoomOverview } : {}),
    annotationScopeKey,
    ...(sanitizedRf !== undefined ? { radiologyFilter: sanitizedRf } : {}),
    ...(sanitizedWl !== undefined ? { dicomWindowLevel: sanitizedWl } : {}),
    ...(typeof p.dicomPrivacyMask === 'boolean' ? { dicomPrivacyMask: p.dicomPrivacyMask } : {}),
    ...(typeof p.syncGroupId === 'string' || p.syncGroupId === null ? { syncGroupId: p.syncGroupId } : {}),
  };
}

export function sanitizeMultiPaneWorkspaceState(raw: unknown): MultiPaneWorkspaceState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const s = raw as Partial<MultiPaneWorkspaceState>;
  const layout: MultiPaneLayoutMode =
    s.layout === '2x2' ? '2x2' : s.layout === '1x2' ? '1x2' : '1x1';
  const rawSync = (s.sync && typeof s.sync === 'object' && !Array.isArray(s.sync)
    ? s.sync
    : {}) as Partial<PaneSyncOptions>;
  const sync: PaneSyncOptions = {
    linkZoomPan: Boolean(rawSync.linkZoomPan),
    linkAnnotations: Boolean(rawSync.linkAnnotations),
    linkVideoPlayback: Boolean(rawSync.linkVideoPlayback),
    linkRadiology: Boolean(rawSync.linkRadiology),
    patientSpaceLock: Boolean(rawSync.patientSpaceLock),
  };
  const comparisonActive = layout !== '1x1';
  if (!Array.isArray(s.panes) || s.panes.length === 0 || s.panes.length > 4) return null;
  const panes: PaneState[] = [];
  for (const item of s.panes) {
    const clean = sanitizePaneEntry(item, comparisonActive, sync.linkAnnotations);
    if (!clean) return null;
    panes.push(clean);
  }
  const retainedPanes: Record<string, PaneState> = {};
  if (s.retainedPanes && typeof s.retainedPanes === 'object' && !Array.isArray(s.retainedPanes)) {
    for (const [k, v] of Object.entries(s.retainedPanes)) {
      const clean = sanitizePaneEntry(v, comparisonActive, sync.linkAnnotations);
      if (clean) retainedPanes[k] = clean;
    }
  }
  const activePaneId =
    typeof s.activePaneId === 'string' && panes.some((p) => p.paneId === s.activePaneId)
      ? s.activePaneId
      : panes[0].paneId;
  const splitRatio =
    typeof s.splitRatio === 'number' && Number.isFinite(s.splitRatio)
      ? Math.max(0.2, Math.min(0.8, s.splitRatio))
      : 0.5;
  const version =
    typeof s.version === 'number' && Number.isInteger(s.version) && s.version >= 0
      ? s.version
      : 1;

  return {
    layout,
    activePaneId,
    panes,
    retainedPanes,
    sync,
    splitRatio,
    version,
  };
}

export function extractPaneScopedAnnotations(
  allAnnotations: Record<string, AnnotationItem[]>
): Record<string, AnnotationItem[]> {
  const out: Record<string, AnnotationItem[]> = {};
  for (const [key, list] of Object.entries(allAnnotations)) {
    if (key.startsWith('pane::') && Array.isArray(list) && list.length > 0) {
      out[key] = structuredClone(list);
    }
  }
  return out;
}

export type PaneContentKind = 'whiteboard' | 'dicom' | 'video' | 'audio' | 'slide';

export function findPrimaryVideoElement(
  doc: Pick<SlideFlowDocument, 'assets'>,
  slide: Pick<SlideModel, 'elements'>
): MediaElement | null {
  for (const el of slide.elements) {
    if (
      el.type === 'media' &&
      el.mediaKind === 'video' &&
      Boolean(el.mediaAssetId && doc.assets[el.mediaAssetId])
    ) {
      return el;
    }
  }
  return null;
}

export function resolvePaneContentKind(
  doc: Pick<SlideFlowDocument, 'sourceFormat' | 'assets'>,
  slide: Pick<SlideModel, 'dicomMeta' | 'elements'>,
  whiteboard?: WhiteboardState | null
): PaneContentKind {
  if (whiteboard?.active) return 'whiteboard';
  if (doc.sourceFormat === 'dicom' || Boolean(slide.dicomMeta)) return 'dicom';
  if (findPrimaryVideoElement(doc, slide)) return 'video';
  for (const el of slide.elements) {
    if (
      el.type === 'media' &&
      el.mediaKind === 'audio' &&
      Boolean(el.mediaAssetId && doc.assets[el.mediaAssetId])
    ) {
      return 'audio';
    }
  }
  return 'slide';
}

/** Folds pane-scoped annotations (pane::<pane>::<doc>::<slide>) back onto their slide id for export. */
export function mergePaneAnnotationsForExport(
  all: Record<string, AnnotationItem[]>,
  doc: Pick<SlideFlowDocument, 'id'>
): Record<string, AnnotationItem[]> {
  const out: Record<string, AnnotationItem[]> = {};
  for (const [key, list] of Object.entries(all)) {
    const parsed = parsePaneAnnotationScopeKey(key);
    if (!parsed.isPaneScoped) {
      out[key] = [...(out[key] ?? []), ...list];
      continue;
    }
    if (parsed.documentId !== doc.id) continue;
    out[parsed.slideId] = [...(out[parsed.slideId] ?? []), ...list.map((it) => ({ ...it, slideId: parsed.slideId }))];
  }
  return out;
}
