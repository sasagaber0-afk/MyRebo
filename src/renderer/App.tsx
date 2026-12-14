import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Eraser,
  FolderOpen,
  Grid2x2,
  Link2,
  Link2Off,
  Presentation,
  RotateCcw,
  ScanSearch,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  AnnotationItem,
  AnnotationLayerId,
  AnnotationLayerState,
  AppMode,
  ImageElement,
  MediaElement,
  ShapeKind,
  SlideBackground,
  SlideElement,
  SlideFlowDocument,
  SlideLayoutKind,
  SlideModel,
} from '@shared/documentModel';
import {
  applyPresetToState,
  computeZoomOverviewToggle,
  CONTROL_MODE_PRESET_LABELS,
  createDefaultControlsModesState,
  loadControlsModesFromStorage,
  patchControlsModes,
  resolveMouseButtonAction,
  saveControlsModesToStorage,
  type ControlsModesPatch,
  type ControlsModesState,
  type EditableControlModePresetId,
  type MouseButtonAction,
  type QuickInkStroke,
  type QuickOverlayMode,
  type SavedZoomBookmark,
} from '@shared/controlsModes';
import {
  DEFAULT_RADIOLOGY_FILTER,
  applyAnnotationDeltaToMap,
  resolvePresentationLaunchStrategy,
  type AnnotationDeltaOp,
  type AppInfoSnapshot,
  type CameraBookmark,
  type ControlAuthorityMode,
  type DicomAudienceSyncDescriptor,
  type DicomAudienceSyncStatus,
  type DicomFolderOpenResult,
  type DisplayDescriptor,
  type DisplayPreferences,
  type FileOpenResult,
  type LivePresenterState,
  type RadiologyFilter,
  type RecoveryEntry,
  type SampleFileDescriptor,
  type SplitCompareState,
  type UpdateStateSnapshot,
  type WhiteboardState,
} from '@shared/ipc';
import { findNearestSlideByPatientZ, resolveSlideMmPerPt } from '@shared/clinicalTools';
import type { DicomWindowLevel } from '@shared/dicomModel';
import { DEFAULT_APP_SETTINGS, type AppSettings, type GestureActionId } from '@shared/settings';
import { buildMediaStateKey, inferMediaMimeType, type LinkedMediaTargetSpec, type MediaControlCommand } from '@shared/mediaPlayback';
import {
  closePane,
  createInitialMultiPaneState,
  deriveLegacySplitCompare,
  extractPaneScopedAnnotations,
  findPrimaryVideoElement,
  mergePaneAnnotationsForExport,
  parsePaneAnnotationScopeKey,
  pruneClosedDocumentFromPanes,
  refreshPaneAnnotationScopes,
  resetPaneViewport,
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
  type MultiPaneLayoutMode,
  type MultiPaneWorkspaceState,
  type PaneDocumentDescriptor,
  type PaneState,
  type PaneSyncOptions,
  type SlideDimensions,
} from '@shared/multiPane';
import { formatFileWriteErrorMessage, formatMenuShortcut } from '@shared/platform';
import {
  evaluateResourcePolicyWithHysteresis,
  type AdaptiveResourcePolicy,
} from '@shared/resourcePolicy';
import { formatShortcut, matchesAction, resolveShortcuts } from '@shared/shortcuts';
import { shouldShowUpdateBanner } from '@shared/updater';
import {
  parseTeachingSessionJson,
  remapSessionAnnotationsToDocument,
  serializeTeachingSession,
  type TeachingSessionV1,
} from '@shared/teachingSession';
import { AnnotationStore, DEFAULT_ANNOTATION_SETTINGS, type AnnotationToolSettings } from '@engine/annotations/annotationEngine';
import {
  cloneElementWithNewIds,
  createBlankDocument,
  createLineConnectorElement,
  createShapeElement,
  createTextElement,
  makeId,
} from '@engine/document/documentFactory';
import { HistoryManager } from '@engine/editor/historyManager';
import type { SearchMatchHit } from '@engine/document/searchIndex';
import type { ToolboxPlacementState } from '@engine/ui/toolboxLayout';
import {
  alignElements,
  distributeElements,
  groupSelectedElements,
  reorderElementZOrder,
  translateElement,
  ungroupSelectedElements,
  type AlignMode,
} from '@engine/editor/selectionEngine';
import {
  addSlideAt,
  changeSlideBackground,
  changeSlideDimensions,
  changeSlideLayout,
  createSectionAtSlide,
  deleteSlidesByIds,
  duplicateSlidesByIds,
  insertClonedSlidesFromSource,
  renameSlide,
  reorderSlidesByIds,
  setSlideHidden,
} from '@engine/editor/slideOperations';
import { exportSlideToImageBytes, exportSlidesToPdfBytes } from '@engine/export/exportEngine';
import { buildAudienceDicomSyncDescriptor } from '@engine/dicom/audienceDicomSync';
import { dicomRuntimeStore } from '@engine/dicom/dicomPixelPipeline';
import { dicomWorkerPool } from '@engine/dicom/dicomWorkerPool';
import { getMprVolumeCacheStats } from '@engine/dicom/mprVolume';
import { isDicomMagic } from '@engine/dicom/dicomParser';
import { loadDicomFilesIntoDocument, loadDicomStudyFromSource } from '@engine/dicom/dicomSeries';
import { base64ToUint8Array, loadDocumentFromBase64, loadDocumentFromBytes, uint8ArrayToBase64 } from '@engine/parser/documentLoader';
import { acquirePdfLease, getPdfBase64, releasePdfBundle } from '@engine/parser/pdfParser';
import { SlideRenderer, type RenderDiagnostics } from '@engine/renderer/slideRenderer';
import { sharedThumbnailService } from '@engine/renderer/thumbnailCache';
import { exportDocumentToPptxBase64 } from '@engine/serializer/pptxWriter';
import {
  actualSize,
  fitHeight,
  fitSlide,
  fitWidth,
  fromNormalizedViewport,
  percentToZoom,
  stepZoomPreset,
  toNormalizedViewport,
  zoomAtPoint,
  type ViewportState,
} from '@engine/zoom/zoomEngine';
import { FloatingAnnotationDock } from './components/AnnotationToolbar';
import { BottomBar } from './components/BottomBar';
import { DicomToolbarStrip } from './components/DicomToolbarStrip';
import { FullScreenSlideBrowser } from './components/FullScreenSlideBrowser';
import { GlobalSearchBar } from './components/GlobalSearchBar';
import {
  DisplayManagerDialog,
  ExportDialog,
  RecoveryDialog,
  SettingsDialog,
  type SettingsTabId,
  ShortcutsDialog,
  WarningsDialog,
} from './components/Dialogs';
import { LeftSidebar } from './components/LeftSidebar';
import { PanelResizer } from './components/PanelResizer';
import { PresenterDashboard } from './components/PresenterDashboard';
import { QuickSmartBoardDock } from './components/QuickSmartBoardDock';
import { RightInspector } from './components/RightInspector';
import { SlideCanvas, type EditCanvasTool } from './components/SlideCanvas';
import { TopBar } from './components/TopBar';
import { createWelcomeShowcaseDoc, type OpenDocSession } from './hooks/welcomeDoc';
import { startRendererDiagnostics, type RendererDiagnosticsController } from './diagnosticsClient';
import { useMediaPlayback } from './hooks/useMediaPlayback';
import {
  releaseAllDocRuntimeResources,
  releaseDocRuntimeResources,
  useDicomClinicalState,
} from './hooks/useDicomClinicalState';
import { getActiveMediaBlobUrlCount } from './components/MediaOverlayPlayer';
import type { HelpSectionId } from './components/HelpOnboardingDialog';
import type { TourId } from './onboarding/tourDefinitions';

function toPaneDocDescriptor(doc: SlideFlowDocument): PaneDocumentDescriptor {
  return {
    id: doc.id,
    slideWidth: doc.slideWidth,
    slideHeight: doc.slideHeight,
    slides: doc.slides,
  };
}

const MprViewer = React.lazy(() =>
  import('./components/MprViewer').then((m) => ({ default: m.MprViewer }))
);
const SmartBoardWorkspace = React.lazy(() =>
  import('./components/SmartBoardWorkspace').then((m) => ({ default: m.SmartBoardWorkspace }))
);
const TeachingCasePanel = React.lazy(() =>
  import('./components/TeachingCasePanel').then((m) => ({ default: m.TeachingCasePanel }))
);
const HelpOnboardingDialog = React.lazy(() =>
  import('./components/HelpOnboardingDialog').then((m) => ({ default: m.HelpOnboardingDialog }))
);
const SpotlightTourOverlay = React.lazy(() =>
  import('./components/SpotlightTourOverlay').then((m) => ({ default: m.SpotlightTourOverlay }))
);

export const App: React.FC = () => {
  const renderer = useMemo(() => new SlideRenderer(), []);
  const annotationStore = useMemo(() => new AnnotationStore(), []);

  const [sessions, setSessions] = useState<OpenDocSession[]>(() => {
    const initial = createWelcomeShowcaseDoc();
    return [
      {
        doc: initial,
        history: new HistoryManager(),
        activeSlideIndex: 0,
        selectedSlideIds: [initial.slides[0].id],
        selectedElementIds: [],
      },
    ];
  });
  const [activeDocId, setActiveDocId] = useState<string>(() => sessions[0].doc.id);
  const [mode, setMode] = useState<AppMode>('reading');
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const settingsRef = useRef<AppSettings>(settings);
  settingsRef.current = settings;
  const pendingSettingsSaveCountRef = useRef(0);
  const persistSettings = useCallback((next: AppSettings) => {
    settingsRef.current = next;
    setSettings(next);
    const savePromise = window.slideflow?.saveSettings(next);
    if (savePromise) {
      pendingSettingsSaveCountRef.current += 1;
      void savePromise.finally(() => {
        pendingSettingsSaveCountRef.current = Math.max(0, pendingSettingsSaveCountRef.current - 1);
      });
    }
  }, []);
  const commitSettingsPatch = useCallback(
    (updater: (prev: AppSettings) => AppSettings) => {
      const next = updater(settingsRef.current);
      persistSettings(next);
    },
    [persistSettings]
  );
  const [audienceSyncNonce, setAudienceSyncNonce] = useState(0);
  const appInfoRef = useRef<AppInfoSnapshot | null>(null);
  const resourcePolicyRef = useRef<AdaptiveResourcePolicy | null>(null);
  const [diagnosticsEnabled, setDiagnosticsEnabled] = useState(false);
  const diagnosticsControllerRef = useRef<RendererDiagnosticsController | null>(null);
  const lastUserInteractionAtRef = useRef(0);
  const applyResourcePolicy = useCallback((info: AppInfoSnapshot, activeDocCount: number) => {
    const policy = evaluateResourcePolicyWithHysteresis(resourcePolicyRef.current, {
      cpuCores: info.cpuCores,
      totalMemoryBytes: info.totalMemoryBytes,
      freeMemoryBytes: info.freeMemoryBytes,
      activeDocCount,
      profileOverride: info.resourceProfileOverride,
    });
    resourcePolicyRef.current = policy;
    dicomWorkerPool.setMaxWorkers(policy.maxWorkers);
    dicomRuntimeStore.configureBudgets({
      maxDecodedBytes: policy.maxDecodedBytes,
      maxRawBytes: policy.maxRawBytes,
      maxRawBytesPerDoc: policy.maxRawBytesPerDoc,
      prefetchOffsets: policy.prefetchOffsets,
      maxEnsureConcurrency: policy.maxEnsureConcurrency,
    });
  }, []);
  const [displays, setDisplays] = useState<DisplayDescriptor[]>([]);
  const [displayPrefs, setDisplayPrefs] = useState<DisplayPreferences>(DEFAULT_APP_SETTINGS.displays);

  const [diagnostics, setDiagnostics] = useState<RenderDiagnostics | null>(null);
  const [editTool, setEditTool] = useState<EditCanvasTool>('select');

  const [annotationSettings, setAnnotationSettings] = useState<AnnotationToolSettings>(DEFAULT_ANNOTATION_SETTINGS);
  const [annotationLayers, setAnnotationLayers] = useState<AnnotationLayerState[]>(() => annotationStore.getLayers());
  const [annotationsVersion, setAnnotationsVersion] = useState(0);
  const annotationsVersionRef = useRef(annotationsVersion);
  annotationsVersionRef.current = annotationsVersion;
  const visibleAnnotationsBySlide = useMemo(
    () => annotationStore.getVisibleAll(),
    [annotationStore, annotationsVersion, annotationLayers]
  );
  const visibleLayerIds = useMemo(
    () => annotationLayers.filter((l) => l.visible).map((l) => l.id),
    [annotationLayers]
  );

  const [elementClipboard, setElementClipboard] = useState<SlideElement[]>([]);
  const [slideClipboard, setSlideClipboard] = useState<{ slides: SlideModel[]; sourceDoc: SlideFlowDocument } | null>(null);

  // Dialog states
  const [exportOpen, setExportOpen] = useState(false);
  const [displaysOpen, setDisplaysOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTabId>('general');
  const [updateState, setUpdateState] = useState<UpdateStateSnapshot | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [helpSection, setHelpSection] = useState<HelpSectionId>('onboarding');
  const [activeTourId, setActiveTourId] = useState<TourId | null>(null);
  const [warningsOpen, setWarningsOpen] = useState(false);
  const [searchBarOpen, setSearchBarOpen] = useState(false);
  const [searchFocusTrigger, setSearchFocusTrigger] = useState(0);
  const [searchMatches, setSearchMatches] = useState<SearchMatchHit[]>([]);
  const [activeSearchMatchIdx, setActiveSearchMatchIdx] = useState(-1);
  const [slideBrowserOpen, setSlideBrowserOpen] = useState(false);
  const [recoveryEntries, setRecoveryEntries] = useState<RecoveryEntry[]>([]);
  const [sampleFiles, setSampleFiles] = useState<SampleFileDescriptor[]>([]);
  const [controlsModes, setControlsModes] = useState<ControlsModesState>(() => loadControlsModesFromStorage());
  const [statusToast, setStatusToast] = useState<string | null>(null);
  const [leftPanelOpen, setLeftPanelOpen] = useState(() => !controlsModes.layout.panelsCollapsed);
  const [rightPanelOpen, setRightPanelOpen] = useState(() => !controlsModes.layout.panelsCollapsed);
  const [presenterLeftOpen, setPresenterLeftOpen] = useState(true);
  const [presenterRightOpen, setPresenterRightOpen] = useState(true);
  const [audienceAspectRatio, setAudienceAspectRatio] = useState(16 / 9);
  const [leftPanelWidth, setLeftPanelWidth] = useState(236);
  const [rightPanelWidth, setRightPanelWidth] = useState(290);
  const [toolbarVisible, setToolbarVisible] = useState(true);
  const [radiologyFilter, setRadiologyFilter] = useState<RadiologyFilter>(DEFAULT_RADIOLOGY_FILTER);
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const [annotationsVisible, setAnnotationsVisible] = useState(true);
  const [favoritesOnlyNav, setFavoritesOnlyNav] = useState(false);
  const [whiteboard, setWhiteboard] = useState<WhiteboardState>({ active: false, theme: 'dark', showGrid: true });
  const [multiPane, setMultiPane] = useState<MultiPaneWorkspaceState>(() => {
    const initSess = sessions[0];
    let base = createInitialMultiPaneState(toPaneDocDescriptor(initSess.doc), initSess.activeSlideIndex, false);
    if (controlsModes.layout.splitViewActive) {
      base = setMultiPaneLayout(
        base,
        '1x2',
        (id) => (id === initSess.doc.id ? toPaneDocDescriptor(initSess.doc) : undefined),
        toPaneDocDescriptor(initSess.doc),
        false
      );
    }
    if (base.sync.linkZoomPan !== controlsModes.layout.splitSyncZoomPan) {
      base = setLinkZoomPan(base, controlsModes.layout.splitSyncZoomPan);
    }
    if (Math.abs(base.splitRatio - controlsModes.layout.splitRatio) > 0.001) {
      base = { ...base, splitRatio: controlsModes.layout.splitRatio };
    }
    return base;
  });
  const multiPaneRef = useRef(multiPane);
  multiPaneRef.current = multiPane;
  const committedMultiPaneRef = useRef(multiPane);
  committedMultiPaneRef.current = multiPane;
  const activePaneRef = useRef<PaneState>(multiPane.panes[0]);
  const activeAnnotationScopeKeyRef = useRef<string>(multiPane.panes[0].annotationScopeKey);
  const paneBoxesRef = useRef<Record<string, { viewportWidth: number; viewportHeight: number }>>({});
  const [paneBoxesTick, setPaneBoxesTick] = useState(0);
  const [syncMenuOpen, setSyncMenuOpen] = useState(false);
  const [quickInkBySlide, setQuickInkBySlide] = useState<Record<string, QuickInkStroke[]>>({});
  const [cinePlaying, setCinePlaying] = useState(false);
  const [cineFps, setCineFps] = useState(4);
  const [cineLockZoom, setCineLockZoom] = useState(true);
  const [cineScrollMode, setCineScrollMode] = useState(false);
  const [cameraBookmarksBySlide, setCameraBookmarksBySlide] = useState<Record<string, CameraBookmark[]>>({});
  const [calibratingRuler, setCalibratingRuler] = useState(false);
  const [calibrateTargetMm, setCalibrateTargetMm] = useState(50);
  const spaceHeldRef = useRef(false);
  const spaceUsedForPanRef = useRef(false);
  const cameraAnimRef = useRef<number | null>(null);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const cameraBookmarksBySlideRef = useRef(cameraBookmarksBySlide);
  cameraBookmarksBySlideRef.current = cameraBookmarksBySlide;
  const controlsModesRef = useRef(controlsModes);
  controlsModesRef.current = controlsModes;

  const applyMultiPaneUpdate = useCallback(
    (updater: (prev: MultiPaneWorkspaceState) => MultiPaneWorkspaceState): MultiPaneWorkspaceState => {
      const next = updater(multiPaneRef.current);
      multiPaneRef.current = next;
      const nextActivePane = next.panes.find((p) => p.paneId === next.activePaneId) ?? next.panes[0];
      if (nextActivePane) {
        activePaneRef.current = nextActivePane;
        activeAnnotationScopeKeyRef.current = nextActivePane.annotationScopeKey;
      }
      setMultiPane(next);
      return next;
    },
    []
  );

  useEffect(() => {
    saveControlsModesToStorage(controlsModes);
  }, [controlsModes]);

  const keymap = useMemo(() => resolveShortcuts(settings.customShortcuts), [settings.customShortcuts]);

  // Live Presenter & Audience state
  const [liveAudienceDoc, setLiveAudienceDoc] = useState<SlideFlowDocument | null>(null);
  const [presenterState, setPresenterState] = useState<LivePresenterState>({
    isPresenting: false,
    documentId: null,
    currentSlideIndex: 0,
    totalSlides: 2,
    outputState: 'normal',
    showPointer: true,
    laserPoint: null,
    spotlightPoint: null,
    magnifierPoint: null,
    audienceDisplayId: null,
    presenterDisplayId: null,
    interactiveDisplayIds: DEFAULT_APP_SETTINGS.displays.interactiveDisplayIds ?? [],
    windowedAudience: false,
    mirrorMode: DEFAULT_APP_SETTINGS.displays.mirrorMode,
    audienceConnected: false,
    audienceViewport: { zoom: 1, panX: 0, panY: 0 },
    normalizedViewport: null,
    radiologyFilter: DEFAULT_RADIOLOGY_FILTER,
    elapsedSeconds: 0,
    countdownSeconds: 15 * 60,
    timerRunning: false,
    hasPendingEdits: false,
  });

  const sessionsMap = useMemo(() => {
    const map = new Map<string, OpenDocSession>();
    for (const s of sessions) {
      map.set(s.doc.id, s);
    }
    return map;
  }, [sessions]);

  const activeSession = useMemo(
    () => sessionsMap.get(activeDocId) ?? sessions[0],
    [sessionsMap, sessions, activeDocId]
  );
  const activeDoc = activeSession.doc;
  const activeSlide = activeDoc.slides[activeSession.activeSlideIndex] ?? activeDoc.slides[0];
  const paneViewports = useMemo(() => {
    const map: Record<string, ViewportState> = {};
    for (const pane of multiPane.panes) {
      const paneDoc = sessionsMap.get(pane.documentId)?.doc ?? activeDoc;
      const box = paneBoxesRef.current[pane.paneId] ?? { viewportWidth: 920, viewportHeight: 620 };
      map[pane.paneId] = fromNormalizedViewport(
        pane.normalizedViewport,
        box.viewportWidth,
        box.viewportHeight,
        paneDoc.slideWidth,
        paneDoc.slideHeight,
        32
      );
    }
    return map;
  }, [multiPane, sessionsMap, activeDoc, paneBoxesTick]);
  const primaryPane = multiPane.panes[0];
  const secondaryPane = multiPane.panes[1] ?? primaryPane;
  const activePane = useMemo(
    () => multiPane.panes.find((p) => p.paneId === multiPane.activePaneId) ?? primaryPane,
    [multiPane, primaryPane]
  );
  const activeAnnotationScopeKey = activePane.annotationScopeKey;
  const viewport = paneViewports[primaryPane.paneId] ?? fitSlide(920, 620, activeDoc.slideWidth, activeDoc.slideHeight, 32);
  const compareViewport = paneViewports[secondaryPane.paneId] ?? viewport;
  const splitCompare = useMemo(
    () => deriveLegacySplitCompare(multiPane, activeDoc.id),
    [multiPane, activeDoc.id]
  );
  const activeSplitPane: 'primary' | 'compare' =
    multiPane.panes.length > 1 && activePane.paneId !== primaryPane.paneId ? 'compare' : 'primary';
  const selectedElements = useMemo(
    () => activeSlide.elements.filter((e) => activeSession.selectedElementIds.includes(e.id)),
    [activeSlide, activeSession.selectedElementIds]
  );

  const searchHighlightForActiveSlide = useMemo(() => {
    if (!searchBarOpen || searchMatches.length === 0) return null;
    const ids = new Set<string>();
    for (const m of searchMatches) {
      if (m.slideIndex === activeSession.activeSlideIndex && m.elementId) {
        ids.add(m.elementId);
      }
    }
    if (ids.size === 0) return null;
    const activeHit = activeSearchMatchIdx >= 0 ? searchMatches[activeSearchMatchIdx] : undefined;
    const activeElementId =
      activeHit && activeHit.slideIndex === activeSession.activeSlideIndex
        ? activeHit.elementId ?? null
        : null;
    return { elementIds: Array.from(ids), activeElementId };
  }, [searchBarOpen, searchMatches, activeSearchMatchIdx, activeSession.activeSlideIndex]);

  const dicomStudyTokensRef = useRef<Record<string, string>>({});
  const toastDurationRef = useRef(3500);
  const showToast = useCallback((msg: string, durationMs = 3500) => {
    toastDurationRef.current = durationMs;
    setStatusToast(msg);
  }, []);

  useEffect(() => {
    if (!statusToast) return;
    const t = window.setTimeout(() => setStatusToast(null), toastDurationRef.current);
    return () => window.clearTimeout(t);
  }, [statusToast]);

  const {
    mediaStates,
    mediaStatesRef,
    handleMediaCommand,
    applyBoardMediaCommand,
    pruneDocumentMediaStates,
  } = useMediaPlayback();

  const {
    dicomWindowLevel,
    setDicomWindowLevel,
    dicomWindowLevelRef,
    dicomPrivacyMask,
    setDicomPrivacyMask,
    dicomPrivacyMaskRef,
    calibrationsBySlide,
    setCalibrationsBySlide,
    calibrationsBySlideRef,
    teachingCaseOpen,
    setTeachingCaseOpen,
    teachingCase,
    setTeachingCase,
    teachingCaseRef,
    mprOpen,
    setMprOpen,
    handleExportAnonymizedDicom,
  } = useDicomClinicalState({
    activeDoc,
    activeSlide,
    setAnnotationSettings,
    showToast,
  });

  // Block accidental Chromium page-level Ctrl+Wheel zoom anywhere outside SlideCanvas
  useEffect(() => {
    const preventBrowserCtrlZoom = (e: WheelEvent) => {
      if (e.ctrlKey) {
        e.preventDefault();
      }
    };
    window.addEventListener('wheel', preventBrowserCtrlZoom, { passive: false });
    return () => window.removeEventListener('wheel', preventBrowserCtrlZoom);
  }, []);

  // Apply theme token attribute
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', settings.theme);
  }, [settings.theme]);

  useEffect(() => {
    if (appInfoRef.current) {
      applyResourcePolicy(appInfoRef.current, sessions.length);
    }
  }, [sessions.length, applyResourcePolicy]);

  // Load initial settings, displays, recovery snapshots, and sample deck
  useEffect(() => {
    const api = window.slideflow;
    if (!api) return;

    void api.getAppInfo?.().then((info) => {
      appInfoRef.current = info;
      applyResourcePolicy(info, sessionsRef.current.length);
      if (info.diagnosticsEnabled) {
        setDiagnosticsEnabled(true);
        diagnosticsControllerRef.current?.stop();
        const ctrl = startRendererDiagnostics({
          windowRole: 'studio',
          getContextStats: () => {
            const storeStats = dicomRuntimeStore.getStats();
            const workerStats = dicomWorkerPool.getWorkerStats();
            const curDoc = activeDocRef.current;
            const curSess = sessionsRef.current.find((s) => s.doc.id === curDoc?.id);
            return {
              activeFormat: curDoc?.sourceFormat ?? null,
              slideCount: curDoc?.slides.length ?? 0,
              activeSlideIndex: curSess?.activeSlideIndex ?? 0,
              dicomStoreBytes: storeStats.totalBytes,
              dicomRawBytes: storeStats.rawBytesTotal,
              workerQueued: workerStats.queuedJobs,
              workerActive: workerStats.activeJobs,
            };
          },
          onHeartbeat: (hb) => {
            api.sendDiagnosticHeartbeat?.(hb);
          },
        });
        diagnosticsControllerRef.current = ctrl;
        (window as unknown as Record<string, unknown>).__slideflowDiagnostics = {
          getStatus: () => api.getDiagnosticsStatus?.(),
          getRecentHeartbeats: () => ctrl.getRecentHeartbeats(),
          markIncident: (note?: string) => api.markDiagnosticIncident?.(note),
          exportBundle: () => api.exportDiagnosticsBundle?.(),
        };
      }
    });

    void api.loadSettings().then((loaded) => {
      settingsRef.current = loaded;
      setSettings(loaded);
      setDisplayPrefs(loaded.displays);
      setAnnotationSettings((prev) => ({
        ...prev,
        eraserMode: loaded.toolbox.defaultEraserMode,
        eraserSizePt: loaded.toolbox.defaultEraserSizePt,
      }));
      setPresenterState((prev) => ({
        ...prev,
        mirrorMode: loaded.displays.mirrorMode,
        interactiveDisplayIds: loaded.displays.interactiveDisplayIds ?? [],
      }));
    });
    const unsubSettingsChanged = api.onSettingsChanged?.((updated) => {
      if (pendingSettingsSaveCountRef.current > 0) return;
      settingsRef.current = updated;
      setSettings(updated);
    });
    void api.getDisplays().then(setDisplays);
    void api.getDisplayPreferences().then((prefs) => {
      setDisplayPrefs(prefs);
      setPresenterState((prev) => ({
        ...prev,
        mirrorMode: prefs.mirrorMode,
        interactiveDisplayIds: prefs.interactiveDisplayIds ?? [],
      }));
    });
    void api.listRecoveries().then((entries) => {
      if (entries.length > 0) setRecoveryEntries(entries);
    });
    void api.listSampleFiles().then(setSampleFiles);
    void api.consumePendingFile().then((pending) => {
      if (pending) void openFileResult(pending);
    });
    void api.consumePendingDicomFolder?.().then((pendingFolder) => {
      if (pendingFolder) void openDicomFolderResultRef.current?.(pendingFolder);
    });

    const unsubDisp = api.onDisplaysChanged((nextDisplays, reason) => {
      setDisplays(nextDisplays);
      if (reason.startsWith('display-removed:')) {
        showToast('External display disconnected — presentation state preserved.');
      } else if (reason.startsWith('display-added:')) {
        showToast('New display detected.');
      }
    });

    const unsubAudClosed = api.onAudienceClosed(() => {
      setAudienceDicomSyncStatus(null);
      setPresenterState((prev) => ({ ...prev, audienceConnected: false }));
    });

    const unsubOpenReq = api.onOpenFileRequest((file) => {
      void openFileResult(file);
    });
    const unsubOpenDicomReq = api.onOpenDicomFolderRequest?.((folder) => {
      void openDicomFolderResultRef.current?.(folder);
    });
    const unsubRelaySliceReq = api.onDicomRelaySliceRequest?.((req) => {
      void dicomRuntimeStore
        .getOrLoadRawFileBytes(req.docId, req.fileName)
        .then((bytes) => {
          if (!bytes) {
            api.sendDicomRelaySliceResponse?.({
              requestId: req.requestId,
              ok: false,
              code: 'NOT_FOUND',
              message: `Slice "${req.fileName}" unavailable in Studio source.`,
            });
            return;
          }
          api.sendDicomRelaySliceResponse?.({
            requestId: req.requestId,
            ok: true,
            bytes,
          });
        })
        .catch((err) => {
          api.sendDicomRelaySliceResponse?.({
            requestId: req.requestId,
            ok: false,
            code: 'RELAY_FAILED',
            message: err instanceof Error ? err.message : String(err),
          });
        });
    });
    const unsubRelayManifestReq = api.onDicomRelayManifestRequest?.((req) => {
      const src = dicomRuntimeStore.getDocumentSource(req.docId);
      const manifestSet = new Set(src?.fileManifest.map((m) => m.fileName) ?? []);
      const missingFiles: string[] = [];
      let verifiedFileCount = 0;
      for (const fname of req.fileNames) {
        if (manifestSet.has(fname) || dicomRuntimeStore.getRawFileBytes(req.docId, fname)) {
          verifiedFileCount += 1;
        } else {
          missingFiles.push(fname);
        }
      }
      api.sendDicomRelayManifestResponse?.({
        requestId: req.requestId,
        ok: Boolean(src) && missingFiles.length === 0,
        verifiedFileCount,
        missingFiles,
        ...(!src ? { message: 'Studio DICOM document source is closed.' } : {}),
      });
    });
    const unsubAudienceDicomStatus = api.onAudienceDicomSyncStatus?.((status) => {
      setAudienceDicomSyncStatus(status);
      if (status.phase === 'incomplete' || status.phase === 'error') {
        showToast(
          status.errorMessage || `Audience DICOM sync ${status.phase}: ${status.missingFiles.length} missing slice(s).`,
          5500
        );
      }
    });

    void api.getUpdateState?.().then((snap) => {
      if (snap) setUpdateState(snap);
    });
    const unsubUpdateState = api.onUpdateStateChanged?.((snap) => {
      setUpdateState(snap);
    });

    return () => {
      diagnosticsControllerRef.current?.stop();
      diagnosticsControllerRef.current = null;
      delete (window as unknown as Record<string, unknown>).__slideflowDiagnostics;
      unsubDisp();
      unsubAudClosed();
      unsubOpenReq();
      unsubOpenDicomReq?.();
      unsubRelaySliceReq?.();
      unsubRelayManifestReq?.();
      unsubAudienceDicomStatus?.();
      unsubSettingsChanged?.();
      unsubUpdateState?.();
    };
  }, []);

  const isPresentationSessionActive =
    mode === 'presenter' ||
    mode === 'smartboard' ||
    presenterState.isPresenting ||
    presenterState.audienceConnected;

  useEffect(() => {
    window.slideflow?.setPresentationActive?.(isPresentationSessionActive);
  }, [isPresentationSessionActive]);

  // Temporary ink pruning timer
  useEffect(() => {
    const id = window.setInterval(() => {
      if (annotationStore.pruneExpiredTemporary(5000)) {
        setAnnotationsVersion((v) => v + 1);
      }
    }, 800);
    return () => window.clearInterval(id);
  }, [annotationStore]);

  // Presenter elapsed & countdown timer
  useEffect(() => {
    if (!presenterState.timerRunning) return;
    const id = window.setInterval(() => {
      setPresenterState((prev) => ({
        ...prev,
        elapsedSeconds: prev.elapsedSeconds + 1,
        countdownSeconds: Math.max(0, prev.countdownSeconds - 1),
      }));
    }, 1000);
    return () => window.clearInterval(id);
  }, [presenterState.timerRunning]);

  // Ensure all PDF workers, document proxies, and thumbnail caches are torn down on real Studio window unload
  // (Not in React effect cleanup, which React StrictMode replays in development without unloading the renderer)
  useEffect(() => {
    const onBeforeUnload = () => {
      releaseAllDocRuntimeResources(sessionsRef.current.map((s) => s.doc));
    };
    (window as unknown as Record<string, unknown>).__slideflowReadTelemetry = () => ({
      role: 'studio',
      activeDocId: activeDocRef.current?.id ?? null,
      openDocCount: sessionsRef.current.length,
      openDocs: sessionsRef.current.map((s) => ({
        id: s.doc.id,
        title: s.doc.title,
        sourceFormat: s.doc.sourceFormat,
        slideCount: s.doc.slides.length,
        activeSlideIndex: s.activeSlideIndex,
      })),
      store: dicomRuntimeStore.getStats(),
      worker: dicomWorkerPool.getWorkerStats(),
      mpr: getMprVolumeCacheStats(),
      resourcePolicy: resourcePolicyRef.current,
    });
    (window as unknown as Record<string, unknown>).__slideflowReadMultiPaneState = () => ({
      multiPane: committedMultiPaneRef.current,
      activeMediaBlobUrlCount: getActiveMediaBlobUrlCount(),
      mediaStates: mediaStatesRef.current,
      annotationsByScope: annotationStore.getVisibleAll(),
    });
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      delete (window as unknown as Record<string, unknown>).__slideflowReadTelemetry;
      delete (window as unknown as Record<string, unknown>).__slideflowReadMultiPaneState;
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [annotationStore, mediaStatesRef]);

  // Keep PDF runtime resources alive while liveAudienceDoc is actively presenting even if its tab closes.
  // Depend on stable document ID rather than object reference so clones/updates never drop the live lease.
  // Invariant: parsePdfBuffer mints a unique docId per PDF; any future in-place replacement under an existing
  // docId must propagate `resourceId` (or the leased `ParsedPdfBundle`) to Presenter and frozen SlideCanvas consumers.
  const liveAudiencePdfDocId = liveAudienceDoc?.sourceFormat === 'pdf' ? liveAudienceDoc.id : null;
  useEffect(() => {
    if (!liveAudiencePdfDocId) return;
    const lease = acquirePdfLease(liveAudiencePdfDocId, 'live-audience-doc');
    return () => {
      if (lease) {
        void lease.release();
      }
    };
  }, [liveAudiencePdfDocId]);

  const buildTeachingSessionSnapshot = useCallback(
    (sess: OpenDocSession): string => {
      const persistentAll = annotationStore.getPersistentAll();
      const slideIds = new Set(sess.doc.slides.map((s) => s.id));
      const docAnnotations: Record<string, AnnotationItem[]> = {};
      for (const [sid, list] of Object.entries(persistentAll)) {
        const parsedScope = parsePaneAnnotationScopeKey(sid);
        const belongsToDoc = parsedScope.isPaneScoped
          ? parsedScope.documentId === sess.doc.id
          : slideIds.has(sid) || (sid === '__whiteboard__' && sess.doc.id === activeDocRef.current.id);
        if (belongsToDoc) {
          docAnnotations[sid] = list;
        }
      }
      const paneScoped = extractPaneScopedAnnotations(docAnnotations);
      const docCamBookmarks: Record<string, CameraBookmark[]> = {};
      for (const [sid, list] of Object.entries(cameraBookmarksBySlideRef.current)) {
        if (slideIds.has(sid)) {
          docCamBookmarks[sid] = list;
        }
      }
      const docCalibrations: Record<string, number> = {};
      for (const [sid, val] of Object.entries(calibrationsBySlideRef.current)) {
        if (slideIds.has(sid)) {
          docCalibrations[sid] = val;
        }
      }
      return serializeTeachingSession({
        doc: sess.doc,
        activeSlideIndex: sess.activeSlideIndex,
        cameraBookmarks: docCamBookmarks,
        calibrationsBySlide: docCalibrations,
        teachingCase: teachingCaseRef.current,
        mmPerPt: annotationSettingsRef.current.mmPerPt,
        radiologyFilter: radiologyFilterRef.current,
        splitCompare: deriveLegacySplitCompare(multiPaneRef.current, sess.doc.id),
        multiPane: multiPaneRef.current,
        whiteboard: whiteboardRef.current,
        annotationsVisible: annotationsVisibleRef.current,
        activeLayerId: annotationSettingsRef.current.activeLayerId,
        layers: annotationStore.getLayers(),
        annotationsBySlide: docAnnotations,
        paneAnnotationsByScope: Object.keys(paneScoped).length > 0 ? paneScoped : undefined,
      });
    },
    [annotationStore]
  );

  const objRevIdsRef = useRef<{ map: WeakMap<object, number>; next: number }>({
    map: new WeakMap<object, number>(),
    next: 1,
  });
  const lastAutosavedRevRef = useRef<Map<string, string>>(new Map());
  const inFlightAutosaveDocsRef = useRef<Set<string>>(new Set());
  const autosaveDeferTimerRef = useRef<number | null>(null);

  const getObjRev = useCallback((obj: object | null | undefined): number => {
    if (!obj) return 0;
    const store = objRevIdsRef.current;
    let id = store.map.get(obj);
    if (id === undefined) {
      id = store.next++;
      store.map.set(obj, id);
    }
    return id;
  }, []);

  // Autosave recovery snapshot only for modified sessions and never mid-gesture
  useEffect(() => {
    if (!settings.autosaveEnabled || !window.slideflow) return;
    const intervalMs = Math.max(10, settings.autosaveIntervalSec) * 1000;

    const computeSessionRev = (s: OpenDocSession): string =>
      `${getObjRev(s.doc)}:${s.doc.dirty ? 1 : 0}:${s.doc.slides.length}:${s.activeSlideIndex}:${annotationsVersionRef.current}:${getObjRev(cameraBookmarksBySlideRef.current)}:${getObjRev(calibrationsBySlideRef.current)}:${getObjRev(radiologyFilterRef.current)}:${getObjRev(whiteboardRef.current)}:${getObjRev(multiPaneRef.current)}:${annotationsVisibleRef.current ? 1 : 0}:${annotationSettingsRef.current.mmPerPt ?? ''}`;

    const flushAutosave = (): void => {
      if (Date.now() - lastUserInteractionAtRef.current < 1500) {
        if (autosaveDeferTimerRef.current === null) {
          autosaveDeferTimerRef.current = window.setTimeout(() => {
            autosaveDeferTimerRef.current = null;
            flushAutosave();
          }, 1500);
        }
        return;
      }

      const curSessions = sessionsRef.current;
      const changedSessions = curSessions.filter(
        (s) =>
          !inFlightAutosaveDocsRef.current.has(s.doc.id) &&
          lastAutosavedRevRef.current.get(s.doc.id) !== computeSessionRev(s)
      );
      if (changedSessions.length === 0) {
        return;
      }

      const started = performance.now();
      const persistentAll = annotationStore.getPersistentAll();
      const persistentKeys = Object.keys(persistentAll);

      for (const s of changedSessions) {
        const docId = s.doc.id;
        const nextRev = computeSessionRev(s);
        let hasPersistentAnns = false;
        if (persistentKeys.length > 0) {
          const slideIdSet = new Set(s.doc.slides.map((sl) => sl.id));
          hasPersistentAnns = persistentKeys.some((sid) => {
            const parsedScope = parsePaneAnnotationScopeKey(sid);
            if (parsedScope.isPaneScoped) {
              return parsedScope.documentId === docId || slideIdSet.has(parsedScope.slideId);
            }
            return slideIdSet.has(sid) || (sid === '__whiteboard__' && docId === activeDocRef.current.id);
          });
        }
        if (s.doc.dirty || hasPersistentAnns) {
          // Omit giant originalPptxBase64 and transient fileToken from JSON recovery snapshot
          const lightweight: SlideFlowDocument = {
            ...s.doc,
            originalPptxBase64: undefined,
            fileToken: undefined,
          };
          inFlightAutosaveDocsRef.current.add(docId);
          void Promise.resolve(
            window.slideflow?.writeRecovery({
              docId,
              title: s.doc.title,
              filePath: s.doc.filePath,
              ...(s.doc.fileToken ? { sourceFileToken: s.doc.fileToken } : {}),
              ...(dicomStudyTokensRef.current[docId]
                ? { sourceStudyToken: dicomStudyTokensRef.current[docId] }
                : {}),
              savedAt: Date.now(),
              documentJson: JSON.stringify(lightweight),
              sessionJson: buildTeachingSessionSnapshot(s),
            })
          )
            .then(() => {
              lastAutosavedRevRef.current.set(docId, nextRev);
            })
            .catch(() => {
              // Keep prior revision so the next autosave tick retries failed persistence.
            })
            .finally(() => {
              inFlightAutosaveDocsRef.current.delete(docId);
            });
        } else {
          lastAutosavedRevRef.current.set(docId, nextRev);
        }
      }
      diagnosticsControllerRef.current?.recordAutosaveDuration(performance.now() - started);
    };

    const id = window.setInterval(flushAutosave, intervalMs);
    return () => {
      window.clearInterval(id);
      if (autosaveDeferTimerRef.current !== null) {
        window.clearTimeout(autosaveDeferTimerRef.current);
        autosaveDeferTimerRef.current = null;
      }
    };
  }, [annotationStore, buildTeachingSessionSnapshot, getObjRev, settings.autosaveEnabled, settings.autosaveIntervalSec]);

  const otherOpenDocs = useMemo(
    () => sessions.filter((s) => s.doc.id !== activeDoc.id).map((s) => s.doc),
    [sessions, activeDoc.id]
  );

  const lightweightAudienceDoc = useMemo(() => {
    const src = liveAudienceDoc ?? activeDoc;
    if (!src.originalPptxBase64) return src;
    const { originalPptxBase64: _omit, ...rest } = src;
    return rest as SlideFlowDocument;
  }, [liveAudienceDoc, activeDoc]);

  const lastSentDocRef = useRef<SlideFlowDocument | null>(null);
  const lastSentAnnVersionRef = useRef(-1);
  const pendingDeltaRef = useRef<AnnotationDeltaOp | null>(null);
  const wasAudienceConnectedRef = useRef(false);
  const dicomSyncGenRef = useRef(0);
  const lastSyncedDicomKeyRef = useRef<string | null>(null);
  const lastSentAdditionalDocKeyRef = useRef<string>('');
  const lastSyncedAdditionalDicomKeyRef = useRef<string>('');
  const dicomRelayRegisteringRef = useRef<Set<string>>(new Set());
  const [dicomRelayTick, setDicomRelayTick] = useState(0);
  const [audienceDicomSyncStatus, setAudienceDicomSyncStatus] = useState<DicomAudienceSyncStatus | null>(null);
  const openDicomFolderResultRef = useRef<((folder: DicomFolderOpenResult) => Promise<void>) | null>(null);

  const ensureDicomRelayRegistered = useCallback(
    (docId: string, docSource: ReturnType<typeof dicomRuntimeStore.getDocumentSource>) => {
      if (
        !docSource ||
        docSource.studyToken ||
        docSource.fileManifest.length === 0 ||
        !window.slideflow?.registerDicomRelayStudy ||
        dicomRelayRegisteringRef.current.has(docId)
      ) {
        return;
      }
      dicomRelayRegisteringRef.current.add(docId);
      void window.slideflow
        .registerDicomRelayStudy({
          docId,
          fileManifest: docSource.fileManifest.map((m) => ({
            fileName: m.fileName,
            sizeBytes: m.sizeBytes,
          })),
        })
        .then((token) => {
          dicomRelayRegisteringRef.current.delete(docId);
          const liveSource = dicomRuntimeStore.getDocumentSource(docId);
          if (!liveSource) {
            void window.slideflow?.releaseDicomStudy?.(token);
            return;
          }
          const prevRelease = liveSource.onRelease;
          liveSource.studyToken = token;
          liveSource.onRelease = () => {
            prevRelease?.();
            void window.slideflow?.releaseDicomStudy?.(token);
          };
          setDicomRelayTick((t) => t + 1);
        })
        .catch(() => {
          dicomRelayRegisteringRef.current.delete(docId);
        });
    },
    []
  );

  const queueAnnotationDelta = useCallback((delta: AnnotationDeltaOp) => {
    if (pendingDeltaRef.current === null) {
      pendingDeltaRef.current = delta;
    } else {
      // Coalesce multiple annotation ops in the same frame into a full visible sync
      pendingDeltaRef.current = { kind: 'full-sync', annotations: {} };
    }
  }, []);
  const activeDocRef = useRef(activeDoc);
  activeDocRef.current = activeDoc;
  const presenterStateRef = useRef(presenterState);
  presenterStateRef.current = presenterState;
  const displayPrefsRef = useRef(displayPrefs);
  displayPrefsRef.current = displayPrefs;
  activePaneRef.current = activePane;
  activeAnnotationScopeKeyRef.current = activeAnnotationScopeKey;
  const radiologyFilterRef = useRef(radiologyFilter);
  radiologyFilterRef.current = radiologyFilter;
  const annotationsVisibleRef = useRef(annotationsVisible);
  annotationsVisibleRef.current = annotationsVisible;
  const whiteboardRef = useRef(whiteboard);
  whiteboardRef.current = whiteboard;
  const splitCompareRef = useRef(splitCompare);
  splitCompareRef.current = splitCompare;
  const mmPerPtRef = useRef(annotationSettings.mmPerPt);
  mmPerPtRef.current = annotationSettings.mmPerPt;
  const compareViewportRef = useRef(compareViewport);
  compareViewportRef.current = compareViewport;
  const lastPointerPosRef = useRef<{ x: number; y: number }>({ x: 480, y: 270 });
  const liveViewportLatestRef = useRef(viewport);
  liveViewportLatestRef.current = viewport;
  const pendingAudienceVpRef = useRef<ViewportState | null>(null);
  const pendingAudienceMpRef = useRef<MultiPaneWorkspaceState | null>(null);
  const audienceVpRafRef = useRef<number | null>(null);

  const getSlideDimsByDocId = useCallback((): Record<string, SlideDimensions> => {
    const map: Record<string, SlideDimensions> = {};
    for (const s of sessionsRef.current) {
      map[s.doc.id] = { width: s.doc.slideWidth, height: s.doc.slideHeight };
    }
    return map;
  }, []);

  const resolveDocFromRef = useCallback((docId: string): SlideFlowDocument => {
    return sessionsRef.current.find((s) => s.doc.id === docId)?.doc ?? activeDocRef.current;
  }, []);

  const getViewportForPane = useCallback(
    (pane: PaneState): ViewportState => {
      const paneDoc = resolveDocFromRef(pane.documentId);
      const box = paneBoxesRef.current[pane.paneId] ?? { viewportWidth: 920, viewportHeight: 620 };
      return fromNormalizedViewport(
        pane.normalizedViewport,
        box.viewportWidth,
        box.viewportHeight,
        paneDoc.slideWidth,
        paneDoc.slideHeight,
        32
      );
    },
    [resolveDocFromRef]
  );

  useEffect(() => {
    return () => {
      if (audienceVpRafRef.current !== null) {
        window.cancelAnimationFrame(audienceVpRafRef.current);
        audienceVpRafRef.current = null;
      }
    };
  }, []);

  const sendLiveViewportToAudience = useCallback(
    (vp: ViewportState, overrideMultiPane?: MultiPaneWorkspaceState) => {
      liveViewportLatestRef.current = vp;
      if (!window.slideflow || !presenterStateRef.current.audienceConnected || !displayPrefsRef.current.mirrorMode) {
        return;
      }
      pendingAudienceVpRef.current = vp;
      pendingAudienceMpRef.current = overrideMultiPane ?? multiPaneRef.current;
      if (audienceVpRafRef.current !== null) return;
      audienceVpRafRef.current = window.requestAnimationFrame(() => {
        audienceVpRafRef.current = null;
        const latestVp = pendingAudienceVpRef.current;
        const latestMp = pendingAudienceMpRef.current;
        pendingAudienceVpRef.current = null;
        pendingAudienceMpRef.current = null;
        if (!latestVp || !window.slideflow || !presenterStateRef.current.audienceConnected || !displayPrefsRef.current.mirrorMode) {
          return;
        }
        const mp = latestMp ?? multiPaneRef.current;
        const doc = activeDocRef.current;
        const pane0 = mp.panes[0];
        const pane1 = mp.panes[1] ?? pane0;
        const norm = pane0 ? pane0.normalizedViewport : toNormalizedViewport(latestVp, doc.slideWidth, doc.slideHeight, 32);
        const cmpNorm = pane1 ? pane1.normalizedViewport : toNormalizedViewport(compareViewportRef.current, doc.slideWidth, doc.slideHeight, 32);
        window.slideflow.syncAudienceState({
          presenterState: {
            ...presenterStateRef.current,
            mirrorMode: true,
            controlAuthority: displayPrefsRef.current.controlAuthority ?? 'shared',
            interactiveDisplayIds: displayPrefsRef.current.interactiveDisplayIds ?? [],
            annotationsVisible: annotationsVisibleRef.current,
            whiteboard: whiteboardRef.current,
            splitCompare: deriveLegacySplitCompare(mp, doc.id),
            multiPane: mp,
            mmPerPt: mmPerPtRef.current,
            normalizedViewport: norm,
            compareNormalizedViewport: cmpNorm,
            radiologyFilter: radiologyFilterRef.current,
            dicomWindowLevel: dicomWindowLevelRef.current,
            dicomPrivacyMask: dicomPrivacyMaskRef.current,
            mediaStates: mediaStatesRef.current,
            audienceViewport: { zoom: latestVp.zoom, panX: latestVp.panX, panY: latestVp.panY },
          },
        });
      });
    },
    []
  );

  const handlePaneViewportChange = useCallback(
    (paneId: string, nextVp: ViewportState) => {
      const prevBox = paneBoxesRef.current[paneId];
      const boxChanged =
        !prevBox ||
        prevBox.viewportWidth !== nextVp.viewportWidth ||
        prevBox.viewportHeight !== nextVp.viewportHeight;
      if (boxChanged) {
        paneBoxesRef.current[paneId] = {
          viewportWidth: nextVp.viewportWidth,
          viewportHeight: nextVp.viewportHeight,
        };
        setPaneBoxesTick((t) => t + 1);
      }

      const curMp = multiPaneRef.current;
      const targetPane = curMp.panes.find((p) => p.paneId === paneId);
      if (!targetPane) return;
      const paneDoc = resolveDocFromRef(targetPane.documentId);
      const norm = toNormalizedViewport(nextVp, paneDoc.slideWidth, paneDoc.slideHeight, 32);
      const prevNorm = targetPane.normalizedViewport;
      const normChanged =
        Math.abs(norm.relativeZoom - prevNorm.relativeZoom) > 1e-4 ||
        Math.abs(norm.centerSlideX - prevNorm.centerSlideX) > 0.25 ||
        Math.abs(norm.centerSlideY - prevNorm.centerSlideY) > 0.25;
      if (!normChanged) return;

      const updated = applyMultiPaneUpdate((prev) =>
        updatePaneViewport(prev, paneId, norm, getSlideDimsByDocId())
      );
      const primary = updated.panes[0];
      if (primary) {
        const primaryVp = getViewportForPane(primary);
        liveViewportLatestRef.current = primaryVp;
        if (
          presenterStateRef.current.audienceConnected &&
          displayPrefsRef.current.mirrorMode &&
          (updated.sync.linkZoomPan || paneId === primary.paneId || updated.panes.length > 1)
        ) {
          sendLiveViewportToAudience(primaryVp, updated);
        }
      }
    },
    [applyMultiPaneUpdate, getSlideDimsByDocId, getViewportForPane, resolveDocFromRef, sendLiveViewportToAudience]
  );

  const handlePaneLiveViewportChange = useCallback(
    (paneId: string, nextVp: ViewportState) => {
      const curMp = multiPaneRef.current;
      const targetPane = curMp.panes.find((p) => p.paneId === paneId);
      if (!targetPane) {
        sendLiveViewportToAudience(nextVp);
        return;
      }
      const paneDoc = resolveDocFromRef(targetPane.documentId);
      const norm = toNormalizedViewport(nextVp, paneDoc.slideWidth, paneDoc.slideHeight, 32);
      const liveUpdated = updatePaneViewport(curMp, paneId, norm, getSlideDimsByDocId());
      const primary = liveUpdated.panes[0];
      const primaryVp = primary ? getViewportForPane(primary) : nextVp;
      sendLiveViewportToAudience(primaryVp, liveUpdated);
    },
    [getSlideDimsByDocId, getViewportForPane, resolveDocFromRef, sendLiveViewportToAudience]
  );

  const applyViewportAndMirror = useCallback(
    (updater: ViewportState | ((prev: ViewportState) => ViewportState)) => {
      const targetPane = activePaneRef.current ?? multiPaneRef.current.panes[0];
      const curVp = targetPane ? getViewportForPane(targetPane) : liveViewportLatestRef.current;
      const next = typeof updater === 'function' ? updater(curVp) : updater;
      if (targetPane) {
        handlePaneViewportChange(targetPane.paneId, next);
      } else {
        liveViewportLatestRef.current = next;
        sendLiveViewportToAudience(next);
      }
    },
    [getViewportForPane, handlePaneViewportChange, sendLiveViewportToAudience]
  );

  const applyActivePaneZoom = useCallback(
    (builder: (vp: ViewportState, slideWidth: number, slideHeight: number) => ViewportState) => {
      const targetPane = activePaneRef.current ?? multiPaneRef.current.panes[0];
      const paneDoc = targetPane ? resolveDocFromRef(targetPane.documentId) : activeDocRef.current;
      applyViewportAndMirror((vp) => builder(vp, paneDoc.slideWidth, paneDoc.slideHeight));
    },
    [applyViewportAndMirror, resolveDocFromRef]
  );

  const panelsHidden = mode === 'presenter' ? !presenterLeftOpen && !presenterRightOpen : !leftPanelOpen && !rightPanelOpen;
  const toggleAllPanels = useCallback(() => {
    if (mode === 'presenter') {
      const nextOpen = !(presenterLeftOpen || presenterRightOpen);
      setPresenterLeftOpen(nextOpen);
      setPresenterRightOpen(nextOpen);
      return;
    }
    const nextOpen = !(leftPanelOpen || rightPanelOpen);
    setLeftPanelOpen(nextOpen);
    setRightPanelOpen(nextOpen);
    setControlsModes((prev) => patchControlsModes(prev, { layout: { panelsCollapsed: !nextOpen } }));
  }, [mode, leftPanelOpen, rightPanelOpen, presenterLeftOpen, presenterRightOpen]);

  const setToolAndClearPointers = useCallback((tool: AnnotationToolSettings['tool']) => {
    setAnnotationSettings((s) => ({ ...s, tool }));
    setPresenterState((p) => ({
      ...p,
      laserPoint: null,
      spotlightPoint: null,
      magnifierPoint: null,
    }));
  }, []);

  const handlePointerActivity = useCallback(
    (
      kind: 'laser' | 'spotlight' | 'magnifier',
      pt: { x: number; y: number; active: boolean } | null,
      paneId?: string
    ) => {
      if (pt) {
        lastPointerPosRef.current = { x: pt.x, y: pt.y };
      }
      const ann = annotationSettingsRef.current;
      const resolvedPaneId = pt ? paneId ?? activePaneRef.current.paneId : null;
      setPresenterState((p) => ({
        ...p,
        pointerPaneId: resolvedPaneId,
        laserPoint: kind === 'laser' ? pt : null,
        spotlightPoint:
          kind === 'spotlight' && pt
            ? { ...pt, radius: ann.spotlightRadius, dimOpacity: ann.focusDimOpacity }
            : null,
        magnifierPoint:
          kind === 'magnifier' && pt
            ? { ...pt, scale: ann.magnifierScale, radius: ann.magnifierRadius }
            : null,
      }));
    },
    []
  );

  const handleChangeAnnotationSettings = useCallback(
    (next: AnnotationToolSettings) => {
      const prev = annotationSettingsRef.current;
      const spotlightChanged =
        prev.spotlightRadius !== next.spotlightRadius || prev.focusDimOpacity !== next.focusDimOpacity;
      const magnifierChanged =
        prev.magnifierRadius !== next.magnifierRadius || prev.magnifierScale !== next.magnifierScale;

      if (
        prev.focusDimOpacity !== next.focusDimOpacity ||
        prev.focusBorderOpacity !== next.focusBorderOpacity ||
        prev.focusBorderDashed !== next.focusBorderDashed
      ) {
        const targetSlideId = whiteboardRef.current.active ? '__whiteboard__' : activeSlide.id;
        if (
          annotationStore.updateFocusMaskStyle(targetSlideId, {
            dimOpacity: next.focusDimOpacity,
            borderOpacity: next.focusBorderOpacity,
            dashed: next.focusBorderDashed,
          })
        ) {
          setAnnotationsVersion((v) => v + 1);
        }
      }

      setAnnotationSettings(next);
      setPresenterState((p) => ({
        ...p,
        spotlightPoint: p.spotlightPoint
          ? { ...p.spotlightPoint, radius: next.spotlightRadius, dimOpacity: next.focusDimOpacity }
          : next.tool === 'spotlight' && spotlightChanged
          ? {
              ...lastPointerPosRef.current,
              radius: next.spotlightRadius,
              dimOpacity: next.focusDimOpacity,
              active: true,
            }
          : null,
        magnifierPoint: p.magnifierPoint
          ? { ...p.magnifierPoint, radius: next.magnifierRadius, scale: next.magnifierScale }
          : next.tool === 'magnifier' && magnifierChanged
          ? {
              ...lastPointerPosRef.current,
              radius: next.magnifierRadius,
              scale: next.magnifierScale,
              active: true,
            }
          : null,
      }));
    },
    [annotationStore, activeSlide.id]
  );

  const adjustPointerSize = useCallback(
    (delta: number) => {
      setAnnotationSettings((prev) => {
        if (prev.tool === 'magnifier') {
          const scaledDelta = prev.magnifierRadius <= 44 ? Math.sign(delta) * Math.min(Math.abs(delta), 6) : delta;
          const nextRadius = Math.max(16, Math.min(260, Math.round(prev.magnifierRadius + scaledDelta)));
          setPresenterState((p) => ({
            ...p,
            magnifierPoint: p.magnifierPoint
              ? { ...p.magnifierPoint, radius: nextRadius, scale: prev.magnifierScale }
              : { ...lastPointerPosRef.current, radius: nextRadius, scale: prev.magnifierScale, active: true },
          }));
          showToast(`Magnifier Size: ${nextRadius}pt`);
          return { ...prev, magnifierRadius: nextRadius };
        }
        const scaledDelta = prev.spotlightRadius <= 44 ? Math.sign(delta) * Math.min(Math.abs(delta), 6) : delta;
        const nextRadius = Math.max(8, Math.min(280, Math.round(prev.spotlightRadius + scaledDelta)));
        setPresenterState((p) => ({
          ...p,
          spotlightPoint: p.spotlightPoint
            ? { ...p.spotlightPoint, radius: nextRadius, dimOpacity: prev.focusDimOpacity }
            : {
                ...lastPointerPosRef.current,
                radius: nextRadius,
                dimOpacity: prev.focusDimOpacity,
                active: true,
              },
        }));
        showToast(`Spotlight Size: ${nextRadius}pt`);
        return { ...prev, spotlightRadius: nextRadius };
      });
    },
    [showToast]
  );

  const adjustMagnifierZoom = useCallback(
    (delta: number) => {
      setAnnotationSettings((prev) => {
        const nextScale = Math.max(1.5, Math.min(6.0, Math.round((prev.magnifierScale + delta) * 100) / 100));
        setPresenterState((p) => ({
          ...p,
          magnifierPoint: p.magnifierPoint
            ? { ...p.magnifierPoint, scale: nextScale, radius: prev.magnifierRadius }
            : { ...lastPointerPosRef.current, scale: nextScale, radius: prev.magnifierRadius, active: true },
        }));
        showToast(`Magnifier Zoom: ${nextScale.toFixed(1)}×`);
        return { ...prev, magnifierScale: nextScale };
      });
    },
    [showToast]
  );

  const toggleShortcutHints = useCallback(() => {
    commitSettingsPatch((prev) => {
      const next = { ...prev, showShortcutHints: !prev.showShortcutHints };
      showToast(next.showShortcutHints ? 'Shortcut Badges: ON' : 'Shortcut Badges: OFF');
      return next;
    });
  }, [commitSettingsPatch, showToast]);

  const toggleAudienceBox = useCallback(() => {
    commitSettingsPatch((prev) => {
      const next = { ...prev, showAudienceFrame: !prev.showAudienceFrame };
      showToast(next.showAudienceFrame ? 'Audience View Box: ON' : 'Audience View Box: OFF');
      return next;
    });
  }, [commitSettingsPatch, showToast]);

  const toggleMirrorMode = useCallback(() => {
    const next = { ...displayPrefsRef.current, mirrorMode: !displayPrefsRef.current.mirrorMode };
    setDisplayPrefs(next);
    setPresenterState((p) => ({ ...p, mirrorMode: next.mirrorMode }));
    void window.slideflow?.setDisplayPreferences(next);
    showToast(next.mirrorMode ? 'Mirror Zoom to Audience: ON' : 'Mirror Zoom to Audience: OFF');
  }, [showToast]);

  const syncSessionSwitch = useCallback(
    (nextDoc: SlideFlowDocument, nextIdx = 0) => {
      setCinePlaying(false);
      const nextDesc = toPaneDocDescriptor(nextDoc);
      applyMultiPaneUpdate((prev) => {
        const targetPaneId = prev.panes[0]?.paneId ?? 'pane-1';
        const slideDimsByDocId: Record<string, { width: number; height: number }> = {
          [nextDoc.id]: { width: nextDoc.slideWidth, height: nextDoc.slideHeight },
        };
        for (const sess of sessionsRef.current) {
          slideDimsByDocId[sess.doc.id] = { width: sess.doc.slideWidth, height: sess.doc.slideHeight };
        }
        let updated = setPaneDocument(
          prev,
          targetPaneId,
          nextDesc,
          nextIdx,
          whiteboardRef.current.active,
          slideDimsByDocId
        );
        updated = resetPaneViewport(
          updated,
          targetPaneId,
          (docId) => {
            const d = docId === nextDoc.id ? nextDoc : resolveDocFromRef(docId);
            return { width: d.slideWidth, height: d.slideHeight };
          },
          false
        );
        return updated;
      });
      if (presenterStateRef.current.isPresenting) {
        const { originalPptxBase64: _omit, ...restDoc } = nextDoc;
        setLiveAudienceDoc(structuredClone(restDoc) as SlideFlowDocument);
        const clampedIdx = Math.max(0, Math.min(Math.max(0, nextDoc.slides.length - 1), nextIdx));
        setPresenterState((prev) => ({
          ...prev,
          documentId: nextDoc.id,
          currentSlideIndex: clampedIdx,
          totalSlides: nextDoc.slides.length,
          hasPendingEdits: false,
        }));
      }
    },
    [applyMultiPaneUpdate, resolveDocFromRef]
  );

  const handleNewBlankDoc = useCallback(() => {
    const fresh = createBlankDocument(`Presentation ${sessions.length + 1}`);
    setSessions((prev) => [
      ...prev,
      {
        doc: fresh,
        history: new HistoryManager(),
        activeSlideIndex: 0,
        selectedSlideIds: [fresh.slides[0].id],
        selectedElementIds: [],
      },
    ]);
    setActiveDocId(fresh.id);
    syncSessionSwitch(fresh, 0);
    setMode('edit');
  }, [sessions.length, syncSessionSwitch]);

  // Sync audience display cleanly: include document/secondary documents/annotations/PDF only when connected or changed
  useEffect(() => {
    if (!window.slideflow || !presenterState.audienceConnected) {
      wasAudienceConnectedRef.current = false;
      lastSyncedDicomKeyRef.current = null;
      lastSentAdditionalDocKeyRef.current = '';
      lastSyncedAdditionalDicomKeyRef.current = '';
      return;
    }
    const justConnected = !wasAudienceConnectedRef.current;
    wasAudienceConnectedRef.current = true;
    const docChanged = lightweightAudienceDoc !== lastSentDocRef.current;
    const annChanged = annotationsVersion !== lastSentAnnVersionRef.current;

    const secondaryDocs: SlideFlowDocument[] = [];
    const seenSecondaryIds = new Set<string>();
    for (const pane of multiPane.panes) {
      if (pane.documentId === lightweightAudienceDoc.id || seenSecondaryIds.has(pane.documentId)) {
        continue;
      }
      const sess = sessionsMap.get(pane.documentId);
      if (!sess) continue;
      seenSecondaryIds.add(pane.documentId);
      const { originalPptxBase64: _omitSec, ...restSec } = sess.doc;
      secondaryDocs.push(restSec as SlideFlowDocument);
    }
    const additionalDocKey = secondaryDocs
      .map((d) => `${d.id}:${d.dirty ? 1 : 0}:${d.slides.length}`)
      .join('|');

    const pane0 = multiPane.panes[0];
    const pane1 = multiPane.panes[1] ?? pane0;

    const payload: import('@shared/ipc').AudienceSyncPayload = {
      presenterState: {
        ...presenterState,
        mirrorMode: displayPrefs.mirrorMode,
        controlAuthority: displayPrefs.controlAuthority ?? 'shared',
        interactiveDisplayIds: displayPrefs.interactiveDisplayIds ?? [],
        annotationsVisible,
        whiteboard,
        splitCompare,
        multiPane,
        mmPerPt: annotationSettings.mmPerPt,
        normalizedViewport: pane0
          ? pane0.normalizedViewport
          : toNormalizedViewport(liveViewportLatestRef.current, activeDoc.slideWidth, activeDoc.slideHeight, 32),
        compareNormalizedViewport: pane1
          ? pane1.normalizedViewport
          : toNormalizedViewport(compareViewportRef.current, activeDoc.slideWidth, activeDoc.slideHeight, 32),
        radiologyFilter,
        dicomWindowLevel,
        dicomPrivacyMask,
        mediaStates,
      },
    };

    if (justConnected || docChanged) {
      payload.document = lightweightAudienceDoc;
      payload.pdfBytesBase64 =
        lightweightAudienceDoc.sourceFormat === 'pdf'
          ? getPdfBase64(lightweightAudienceDoc.id) ?? null
          : null;
      if (lightweightAudienceDoc.sourceFormat !== 'dicom') {
        lastSyncedDicomKeyRef.current = null;
        payload.dicomSync = null;
      }
      lastSentDocRef.current = lightweightAudienceDoc;
    }

    if (justConnected || docChanged || additionalDocKey !== lastSentAdditionalDocKeyRef.current) {
      const secDocMap: Record<string, SlideFlowDocument> = {};
      const pdfMap: Record<string, string> = {};
      for (const sd of secondaryDocs) {
        secDocMap[sd.id] = sd;
        if (sd.sourceFormat === 'pdf') {
          const b64 = getPdfBase64(sd.id);
          if (b64) {
            pdfMap[sd.id] = b64;
          }
        }
      }
      payload.additionalDocuments = secDocMap;
      payload.additionalPdfBytesBase64 = pdfMap;
      lastSentAdditionalDocKeyRef.current = additionalDocKey;
    }

    if (lightweightAudienceDoc.sourceFormat === 'dicom') {
      const docSource = dicomRuntimeStore.getDocumentSource(lightweightAudienceDoc.id);
      if (docSource?.studyToken) {
        const syncKey = `${lightweightAudienceDoc.id}::${docSource.studyToken}`;
        if (justConnected || docChanged || lastSyncedDicomKeyRef.current !== syncKey) {
          dicomSyncGenRef.current += 1;
          lastSyncedDicomKeyRef.current = syncKey;
          payload.dicomSync = buildAudienceDicomSyncDescriptor({
            doc: lightweightAudienceDoc,
            syncGeneration: dicomSyncGenRef.current,
            studyToken: docSource.studyToken,
            sourceKind: docSource.sourceKind === 'disk-backed' ? 'disk-backed' : 'studio-relay',
          });
        }
      } else if (docSource) {
        ensureDicomRelayRegistered(lightweightAudienceDoc.id, docSource);
      } else if (justConnected || docChanged) {
        payload.dicomSync = null;
      }
    }

    const secDicomEntries = secondaryDocs
      .filter((sd) => sd.sourceFormat === 'dicom')
      .map((sd) => ({ sd, docSource: dicomRuntimeStore.getDocumentSource(sd.id) }));
    for (const entry of secDicomEntries) {
      if (entry.docSource && !entry.docSource.studyToken) {
        ensureDicomRelayRegistered(entry.sd.id, entry.docSource);
      }
    }
    const secDicomKey = secDicomEntries
      .map((entry) => `${entry.sd.id}::${entry.docSource?.studyToken ?? ''}`)
      .join('|');
    if (justConnected || docChanged || secDicomKey !== lastSyncedAdditionalDicomKeyRef.current) {
      lastSyncedAdditionalDicomKeyRef.current = secDicomKey;
      const secSyncs: Record<string, DicomAudienceSyncDescriptor> = {};
      for (const entry of secDicomEntries) {
        if (entry.docSource?.studyToken) {
          dicomSyncGenRef.current += 1;
          secSyncs[entry.sd.id] = buildAudienceDicomSyncDescriptor({
            doc: entry.sd,
            syncGeneration: dicomSyncGenRef.current,
            studyToken: entry.docSource.studyToken,
            sourceKind: entry.docSource.sourceKind === 'disk-backed' ? 'disk-backed' : 'studio-relay',
          });
        }
      }
      payload.additionalDicomSyncs = secSyncs;
    }

    if (justConnected || annChanged) {
      const queuedDelta = !justConnected ? pendingDeltaRef.current : null;
      pendingDeltaRef.current = null;
      if (queuedDelta && queuedDelta.kind !== 'full-sync') {
        payload.annotationDelta = queuedDelta;
      } else {
        payload.annotations = annotationStore.getVisibleAll();
      }
      lastSentAnnVersionRef.current = annotationsVersion;
    }

    window.slideflow.syncAudienceState(payload);
  }, [
    presenterState,
    displayPrefs.mirrorMode,
    displayPrefs.controlAuthority,
    radiologyFilter,
    lightweightAudienceDoc,
    activeDoc.slideWidth,
    activeDoc.slideHeight,
    annotationsVersion,
    annotationStore,
    displayPrefs.interactiveDisplayIds,
    annotationsVisible,
    whiteboard,
    splitCompare,
    multiPane,
    sessionsMap,
    annotationSettings.mmPerPt,
    annotationLayers,
    dicomWindowLevel,
    dicomPrivacyMask,
    mediaStates,
    dicomRelayTick,
    audienceSyncNonce,
    ensureDicomRelayRegistered,
  ]);

  const compareDoc = useMemo(
    () =>
      (splitCompare.compareDocId
        ? sessionsMap.get(splitCompare.compareDocId)?.doc
        : undefined) ?? activeDoc,
    [splitCompare.compareDocId, sessionsMap, activeDoc]
  );

  // Z-Lock: synchronize non-active DICOM panes to nearest anatomical Z location relative to active pane
  useEffect(() => {
    if (multiPane.panes.length <= 1 || !multiPane.sync.patientSpaceLock) return;
    const leader = activePane;
    const leaderDoc = sessionsMap.get(leader.documentId)?.doc ?? activeDoc;
    const leaderSlide = leaderDoc.slides[leader.slideIndex];
    if (!leaderSlide?.dicomMeta) return;
    let changed = false;
    let nextState = multiPane;
    for (const pane of multiPane.panes) {
      if (pane.paneId === leader.paneId) continue;
      const paneDoc = sessionsMap.get(pane.documentId)?.doc;
      if (!paneDoc) continue;
      const matched = findNearestSlideByPatientZ(leaderSlide, paneDoc.slides);
      if (matched >= 0 && matched !== pane.slideIndex && paneDoc.slides[matched]) {
        nextState = setPaneSlide(
          nextState,
          pane.paneId,
          matched,
          paneDoc.slides[matched].id,
          whiteboard.active
        );
        changed = true;
      }
    }
    if (changed) {
      const nextCommitted = applyMultiPaneUpdate(() => nextState);
      const nextP0 = nextCommitted.panes[0];
      if (nextP0 && nextP0.documentId === activeDoc.id) {
        setSessions((prev) =>
          prev.map((s) =>
            s.doc.id === activeDoc.id
              ? {
                  ...s,
                  activeSlideIndex: nextP0.slideIndex,
                  selectedSlideIds: [nextP0.slideId],
                }
              : s
          )
        );
        if (presenterStateRef.current.isPresenting) {
          setPresenterState((prev) => ({
            ...prev,
            currentSlideIndex: nextP0.slideIndex,
            totalSlides: activeDoc.slides.length,
          }));
        }
      }
    }
  }, [multiPane, activePane, applyMultiPaneUpdate, sessionsMap, activeDoc, whiteboard.active]);

  // Keep whiteboard annotation scope & 1x1 primary pane synchronized with active session
  useEffect(() => {
    applyMultiPaneUpdate((prev) => {
      let next = refreshPaneAnnotationScopes(prev, whiteboard.active);
      if (next.layout === '1x1' && next.panes[0]) {
        const p0 = next.panes[0];
        if (p0.documentId !== activeDoc.id) {
          next = setPaneDocument(next, p0.paneId, toPaneDocDescriptor(activeDoc), activeSession.activeSlideIndex, whiteboard.active);
        } else if (p0.slideIndex !== activeSession.activeSlideIndex || p0.slideId !== activeSlide.id) {
          next = setPaneSlide(next, p0.paneId, activeSession.activeSlideIndex, activeSlide.id, whiteboard.active);
        }
      }
      return next;
    });
  }, [activeDoc, activeSession.activeSlideIndex, activeSlide.id, applyMultiPaneUpdate, whiteboard.active]);

  const updateActiveSession = useCallback(
    (updater: (sess: OpenDocSession) => OpenDocSession) => {
      setSessions((prev) => prev.map((s) => (s.doc.id === activeDoc.id ? updater(s) : s)));
    },
    [activeDoc.id]
  );

  const commitDocMutation = useCallback(
    (label: string, mutator: (doc: SlideFlowDocument) => SlideFlowDocument, nextSelection?: string[], nextSlideIndex?: number) => {
      updateActiveSession((sess) => {
        const nextDoc = sess.history.commitTransform(sess.doc, label, mutator);
        const safeIdx = Math.max(0, Math.min(nextDoc.slides.length - 1, nextSlideIndex ?? sess.activeSlideIndex));
        return {
          ...sess,
          doc: nextDoc,
          activeSlideIndex: safeIdx,
          selectedElementIds: nextSelection ?? sess.selectedElementIds,
        };
      });
      if (presenterState.isPresenting) {
        setPresenterState((prev) => ({ ...prev, hasPendingEdits: true }));
      }
    },
    [updateActiveSession, presenterState.isPresenting]
  );

  const openFileResult = useCallback(async (file: FileOpenResult) => {
    try {
      const studyToken = file.dicomStudyToken;
      const parsed = await loadDocumentFromBase64(file.base64, {
        filePath: file.filePath,
        fileName: file.fileName,
        extension: file.extension,
        ...(studyToken && typeof window.slideflow?.readDicomStudyFile === 'function'
          ? {
              dicomStudySource: {
                sourceKind: 'disk-backed' as const,
                studyToken,
                readFileBytes: async (fileName: string) => {
                  const res = await window.slideflow!.readDicomStudyFile({ studyToken, fileName });
                  return res.ok && res.bytes ? res.bytes : null;
                },
                onRelease: () => {
                  void window.slideflow?.releaseDicomStudy?.(studyToken);
                },
              },
            }
          : {}),
      });
      parsed.fileToken = file.fileToken;
      if (file.dicomStudyToken) {
        dicomStudyTokensRef.current[parsed.id] = file.dicomStudyToken;
      }
      if (file.canWrite === false) {
        parsed.readOnlySource = true;
      }
      setSessions((prev) => [
        ...prev,
        {
          doc: parsed,
          history: new HistoryManager(),
          activeSlideIndex: 0,
          selectedSlideIds: parsed.slides[0] ? [parsed.slides[0].id] : [],
          selectedElementIds: [],
        },
      ]);
      setActiveDocId(parsed.id);
      syncSessionSwitch(parsed, 0);
      if (parsed.warnings.length > 0) {
        showToast(`Loaded "${parsed.title}" (${parsed.warnings.length} compatibility notice(s))`);
      } else {
        showToast(`Opened "${parsed.title}"`);
      }
    } catch (err) {
      showToast(`Failed to open file: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [showToast, syncSessionSwitch]);

  const handleOpenFileDialog = useCallback(async () => {
    if (!window.slideflow) return;
    const res = await window.slideflow.openPresentationDialog();
    if (res) await openFileResult(res);
  }, [openFileResult]);

  const openDicomFolderResult = useCallback(async (folder: DicomFolderOpenResult) => {
    try {
      let parsed: SlideFlowDocument;
      if (
        folder.studyToken &&
        folder.fileManifest &&
        folder.fileManifest.length > 0 &&
        typeof window.slideflow?.readDicomStudyFile === 'function'
      ) {
        const studyToken = folder.studyToken;
        parsed = await loadDicomStudyFromSource({
          title: folder.folderName,
          filePath: folder.folderName,
          fileManifest: folder.fileManifest,
          studyToken,
          sourceKind: 'disk-backed',
          readFileBytes: async (fileName) => {
            const res = await window.slideflow!.readDicomStudyFile({ studyToken, fileName });
            return res.ok && res.bytes ? res.bytes : null;
          },
          onRelease: () => {
            void window.slideflow?.releaseDicomStudy?.(studyToken);
          },
        });
        dicomStudyTokensRef.current[parsed.id] = studyToken;
      } else {
        const decodedFiles = (folder.files ?? []).map((f) => ({
          fileName: f.fileName,
          bytes: f.base64 ? base64ToUint8Array(f.base64) : new Uint8Array(0),
        }));
        parsed = loadDicomFilesIntoDocument(decodedFiles, { title: folder.folderName });
      }
      setSessions((prev) => [
        ...prev,
        {
          doc: parsed,
          history: new HistoryManager(),
          activeSlideIndex: 0,
          selectedSlideIds: parsed.slides[0] ? [parsed.slides[0].id] : [],
          selectedElementIds: [],
        },
      ]);
      setActiveDocId(parsed.id);
      syncSessionSwitch(parsed, 0);
      const truncNotice = folder.truncated ? ' (series reached configured file cap)' : '';
      const rejectNotice = folder.rejectedCount > 0 ? ` · ${folder.rejectedCount} unsafe symlink(s) skipped` : '';
      showToast(`Loaded DICOM ${parsed.slides.length} slice(s)${truncNotice}${rejectNotice}`);
    } catch (err) {
      if (folder.studyToken) {
        void window.slideflow?.releaseDicomStudy?.(folder.studyToken);
      }
      showToast(`Failed to open DICOM folder: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [showToast, syncSessionSwitch]);
  openDicomFolderResultRef.current = openDicomFolderResult;

  const handleOpenDicomFolder = useCallback(async () => {
    if (!window.slideflow?.openDicomFolderDialog) return;
    try {
      const folder = await window.slideflow.openDicomFolderDialog();
      if (!folder) return;
      await openDicomFolderResult(folder);
    } catch (err) {
      showToast(`Failed to open DICOM folder: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [openDicomFolderResult, showToast]);

  const handleSaveAs = useCallback(async () => {
    try {
      const base64 = await exportDocumentToPptxBase64(activeDoc);
      if (!window.slideflow) return;
      const saved = await window.slideflow.saveFileDialog({
        defaultPath: `${activeDoc.title}.pptx`,
        base64,
        filters: [{ name: 'PowerPoint Presentation', extensions: ['pptx'] }],
      });
      if (saved) {
        const prevToken = activeDoc.fileToken;
        updateActiveSession((sess) => ({
          ...sess,
          doc: {
            ...sess.doc,
            filePath: saved.fileName,
            fileToken: saved.fileToken,
            sourceFormat: 'pptx',
            readOnlySource: !saved.canWrite,
            dirty: false,
            originalPptxBase64: base64,
          },
        }));
        if (prevToken && prevToken !== saved.fileToken) {
          void window.slideflow.revokeFileCapability(prevToken);
        }
        void window.slideflow.clearRecovery(activeDoc.id);
        showToast(`Saved "${saved.fileName}"`);
      }
    } catch (err) {
      showToast(
        formatFileWriteErrorMessage(err, { action: 'save', fileName: `${activeDoc.title}.pptx` }),
        6500
      );
    }
  }, [activeDoc, updateActiveSession, showToast]);

  const handleSave = useCallback(async () => {
    if (!window.slideflow) return;
    if (!activeDoc.fileToken || activeDoc.sourceFormat !== 'pptx' || activeDoc.readOnlySource) {
      await handleSaveAs();
      return;
    }
    const targetName = activeDoc.filePath?.split(/[\\/]/).pop() ?? activeDoc.title;
    const decision = await window.slideflow.confirmOverwriteOriginal(
      targetName,
      'Original file protection is active. You can save a new .pptx copy or explicitly confirm overwriting the original file.'
    );
    if (decision === 'cancel') return;
    if (decision === 'save-copy') {
      await handleSaveAs();
      return;
    }
    try {
      const base64 = await exportDocumentToPptxBase64(activeDoc);
      await window.slideflow.writeAuthorizedFile(activeDoc.fileToken, base64);
      updateActiveSession((sess) => ({
        ...sess,
        doc: { ...sess.doc, dirty: false, originalPptxBase64: base64 },
      }));
      void window.slideflow.clearRecovery(activeDoc.id);
      showToast('Saved changes to original PPTX.');
    } catch (err) {
      showToast(formatFileWriteErrorMessage(err, { action: 'save', fileName: targetName }), 6500);
    }
  }, [activeDoc, handleSaveAs, updateActiveSession, showToast]);

  const applyTeachingSession = useCallback(
    (parsedSession: TeachingSessionV1, targetDoc: SlideFlowDocument) => {
      const remapped = remapSessionAnnotationsToDocument(parsedSession, targetDoc);
      const existingPersistent = annotationStore.getPersistentAll();
      const targetSlideIds = new Set(targetDoc.slides.map((s) => s.id));
      const mergedBySlide: Record<string, AnnotationItem[]> = {};
      for (const [sid, list] of Object.entries(existingPersistent)) {
        if (!targetSlideIds.has(sid) && sid !== '__whiteboard__') {
          mergedBySlide[sid] = list;
        }
      }
      for (const [sid, list] of Object.entries(remapped.annotationsBySlide)) {
        mergedBySlide[sid] = list;
      }
      if (remapped.paneAnnotationsByScope) {
        for (const [scopeKey, list] of Object.entries(remapped.paneAnnotationsByScope)) {
          mergedBySlide[scopeKey] = list;
        }
      }

      annotationStore.loadPersistentState(mergedBySlide, parsedSession.layers);
      setAnnotationLayers(annotationStore.getLayers());
      setAnnotationSettings((prev) => ({
        ...prev,
        activeLayerId: parsedSession.activeLayerId,
        mmPerPt: parsedSession.mmPerPt,
      }));
      setRadiologyFilter(parsedSession.radiologyFilter);
      const targetDesc = toPaneDocDescriptor(targetDoc);
      applyMultiPaneUpdate((prev) => {
        if (parsedSession.multiPane) {
          let restored = parsedSession.multiPane;
          const validDocIds = new Set(sessionsRef.current.map((s) => s.doc.id));
          validDocIds.add(targetDoc.id);
          const restoredPanes = restored.panes.map((p, idx) => {
            const belongsToTarget =
              p.documentId === parsedSession.document.docId || !validDocIds.has(p.documentId);
            const docForPane = belongsToTarget
              ? targetDesc
              : toPaneDocDescriptor(resolveDocFromRef(p.documentId));
            const nextIdx = Math.max(0, Math.min(Math.max(0, docForPane.slides.length - 1), p.slideIndex));
            const nextSlideId = docForPane.slides[nextIdx]?.id ?? targetDesc.slides[0]?.id ?? 'slide-1';
            return {
              ...p,
              documentId: docForPane.id,
              slideIndex: nextIdx,
              slideId: nextSlideId,
              annotationScopeKey:
                restored.layout !== '1x1' && !restored.sync.linkAnnotations
                  ? `pane::${p.paneId}::${docForPane.id}::${
                      parsedSession.whiteboard.active && idx === 0 ? '__whiteboard__' : nextSlideId
                    }`
                  : parsedSession.whiteboard.active && idx === 0
                  ? '__whiteboard__'
                  : nextSlideId,
            };
          });
          restored = {
            ...restored,
            panes: restoredPanes,
            version: prev.version + 1,
          };
          return refreshPaneAnnotationScopes(restored, parsedSession.whiteboard.active);
        }
        const sc = parsedSession.splitCompare;
        const targetLayout: MultiPaneLayoutMode = sc.active ? (sc.layout === '2x2' ? '2x2' : '1x2') : '1x1';
        let next = createInitialMultiPaneState(targetDesc, remapped.activeSlideIndex, parsedSession.whiteboard.active);
        next = setMultiPaneLayout(next, targetLayout, () => targetDesc, targetDesc, parsedSession.whiteboard.active);
        if (sc.active && next.panes[1]) {
          const cmpIdx = Math.max(0, Math.min(Math.max(0, targetDesc.slides.length - 1), sc.compareSlideIndex));
          next = setPaneSlide(
            next,
            next.panes[1].paneId,
            cmpIdx,
            targetDesc.slides[cmpIdx]?.id ?? 'slide-1',
            parsedSession.whiteboard.active
          );
        }
        next = updatePaneSyncOptions(
          next,
          { linkZoomPan: sc.linkZoomPan, patientSpaceLock: Boolean(sc.patientSpaceLock) },
          { whiteboardActive: parsedSession.whiteboard.active }
        );
        return next;
      });
      setWhiteboard(parsedSession.whiteboard);
      setAnnotationsVisible(parsedSession.annotationsVisible);
      setCameraBookmarksBySlide((prev) => ({ ...prev, ...remapped.cameraBookmarks }));
      if (Object.keys(remapped.calibrationsBySlide).length > 0) {
        setCalibrationsBySlide((prev) => ({ ...prev, ...remapped.calibrationsBySlide }));
      }
      if (parsedSession.teachingCase) {
        setTeachingCase(parsedSession.teachingCase);
      }
      setSessions((prev) =>
        prev.map((s) =>
          s.doc.id === targetDoc.id
            ? {
                ...s,
                doc: { ...s.doc, bookmarks: remapped.bookmarks },
                activeSlideIndex: remapped.activeSlideIndex,
                selectedSlideIds: targetDoc.slides[remapped.activeSlideIndex]
                  ? [targetDoc.slides[remapped.activeSlideIndex].id]
                  : [],
              }
            : s
        )
      );
      setAnnotationsVersion((v) => v + 1);
      return remapped;
    },
    [annotationStore]
  );

  const handleSaveTeachingSession = useCallback(async () => {
    if (!window.slideflow) return;
    try {
      const json = buildTeachingSessionSnapshot(activeSession);
      const base64 = uint8ArrayToBase64(new TextEncoder().encode(json));
      const saved = await window.slideflow.saveFileDialog({
        defaultPath: `${activeDoc.title}.sfsession`,
        base64,
        filters: [{ name: 'SlideFlow Teaching Session', extensions: ['sfsession'] }],
      });
      if (saved) {
        showToast(`Saved teaching session "${saved.fileName}"`);
      }
    } catch (err) {
      showToast(
        formatFileWriteErrorMessage(err, {
          action: 'save',
          fileName: `${activeDoc.title}.sfsession`,
        }),
        6500
      );
    }
  }, [activeDoc.title, activeSession, buildTeachingSessionSnapshot, showToast]);

  const handleLoadTeachingSession = useCallback(async () => {
    if (!window.slideflow) return;
    try {
      const opened = await window.slideflow.openSessionDialog();
      if (!opened) return;
      const parsed = parseTeachingSessionJson(opened.json);
      const remapped = applyTeachingSession(parsed.session, activeDoc);
      const suffix =
        remapped.remappedSlides > 0
          ? ` (${remapped.remappedSlides} slide IDs matched by position)`
          : '';
      showToast(`Loaded teaching session "${opened.fileName}"${suffix}`);
    } catch (err) {
      showToast(`Failed to load teaching session: ${err instanceof Error ? err.message : String(err)}`, 6500);
    }
  }, [activeDoc, applyTeachingSession, showToast]);

  const handleSelectLayer = useCallback((layerId: AnnotationLayerId) => {
    setAnnotationSettings((prev) => ({ ...prev, activeLayerId: layerId }));
  }, []);

  const handleToggleLayerVisible = useCallback(
    (layerId: AnnotationLayerId) => {
      const updated = annotationStore.toggleLayerVisible(layerId);
      setAnnotationLayers(updated);
      setAnnotationsVersion((v) => v + 1);
    },
    [annotationStore]
  );

  const handleToggleLayerLocked = useCallback(
    (layerId: AnnotationLayerId) => {
      const updated = annotationStore.toggleLayerLocked(layerId);
      setAnnotationLayers(updated);
    },
    [annotationStore]
  );

  const handleClearActiveLayer = useCallback(() => {
    const targetId = activeAnnotationScopeKeyRef.current;
    const layerId = annotationSettingsRef.current.activeLayerId;
    const layerName = annotationLayers.find((l) => l.id === layerId)?.name ?? layerId;
    if (annotationStore.isLayerLocked(layerId)) {
      showToast(`Layer "${layerName}" is locked`);
      return;
    }
    if (annotationStore.clearLayerOnSlide(targetId, layerId)) {
      setAnnotationsVersion((v) => v + 1);
      showToast(`Cleared "${layerName}" on current pane`);
    } else {
      showToast(`No "${layerName}" annotations in active pane`);
    }
  }, [annotationLayers, annotationStore, showToast]);

  const handleBlockedLockedLayer = useCallback(
    (layerId: AnnotationLayerId) => {
      const layerName = annotationLayers.find((l) => l.id === layerId)?.name ?? layerId;
      showToast(`Layer "${layerName}" is locked — unlock it in Layers to draw`);
    },
    [annotationLayers, showToast]
  );

  const handleUndo = useCallback(() => {
    updateActiveSession((sess) => {
      if (!sess.history.canUndo) return sess;
      const restored = sess.history.undo(sess.doc);
      return {
        ...sess,
        doc: restored,
        activeSlideIndex: Math.min(sess.activeSlideIndex, Math.max(0, restored.slides.length - 1)),
        selectedElementIds: [],
      };
    });
  }, [updateActiveSession]);

  const handleRedo = useCallback(() => {
    updateActiveSession((sess) => {
      if (!sess.history.canRedo) return sess;
      const reapplied = sess.history.redo(sess.doc);
      return {
        ...sess,
        doc: reapplied,
        activeSlideIndex: Math.min(sess.activeSlideIndex, Math.max(0, reapplied.slides.length - 1)),
        selectedElementIds: [],
      };
    });
  }, [updateActiveSession]);

  const handleSelectSlide = useCallback(
    (index: number, multiMode: 'single' | 'toggle' | 'range' = 'single') => {
      const clamped = Math.max(0, Math.min(activeDoc.slides.length - 1, index));
      const targetId = activeDoc.slides[clamped]?.id;
      if (!targetId) return;

      lastUserInteractionAtRef.current = Date.now();
      dicomWorkerPool.notifyUserInteraction(120);
      const navStartMs = performance.now();
      if (diagnosticsControllerRef.current) {
        window.requestAnimationFrame(() => {
          diagnosticsControllerRef.current?.recordSlideNavLatency(performance.now() - navStartMs);
        });
      }

      updateActiveSession((sess) => {
        let nextSel = [targetId];
        if (multiMode === 'toggle') {
          nextSel = sess.selectedSlideIds.includes(targetId)
            ? sess.selectedSlideIds.filter((id) => id !== targetId)
            : [...sess.selectedSlideIds, targetId];
          if (nextSel.length === 0) nextSel = [targetId];
        } else if (multiMode === 'range') {
          const a = Math.min(sess.activeSlideIndex, clamped);
          const b = Math.max(sess.activeSlideIndex, clamped);
          nextSel = sess.doc.slides.slice(a, b + 1).map((s) => s.id);
        }
        return {
          ...sess,
          activeSlideIndex: clamped,
          selectedSlideIds: nextSel,
          selectedElementIds: [],
        };
      });

      const primary = multiPaneRef.current.panes[0];
      if (primary && (primary.documentId === activeDoc.id || multiPaneRef.current.layout === '1x1')) {
        applyMultiPaneUpdate((prev) =>
          setPaneSlide(prev, primary.paneId, clamped, targetId, whiteboardRef.current.active)
        );
      }

      if (presenterState.isPresenting) {
        setPresenterState((prev) => ({
          ...prev,
          currentSlideIndex: clamped,
          totalSlides: activeDoc.slides.length,
        }));
      }
    },
    [activeDoc.id, activeDoc.slides, applyMultiPaneUpdate, updateActiveSession, presenterState.isPresenting]
  );

  const stepSlideRelative = useCallback(
    (delta: number, wrap = false) => {
      const total = activeDoc.slides.length;
      if (total === 0) return;
      if (favoritesOnlyNav && activeDoc.favorites.length > 0) {
        const favIndices = activeDoc.slides
          .map((s, idx) => (activeDoc.favorites.includes(s.id) ? idx : -1))
          .filter((idx) => idx >= 0);
        if (favIndices.length > 0) {
          const curIdx = activeSession.activeSlideIndex;
          const exactPos = favIndices.indexOf(curIdx);
          let nextPos: number;
          if (exactPos >= 0) {
            nextPos = exactPos + (delta >= 0 ? 1 : -1);
          } else if (delta >= 0) {
            const firstAfter = favIndices.findIndex((idx) => idx > curIdx);
            nextPos = firstAfter >= 0 ? firstAfter : wrap ? 0 : favIndices.length - 1;
          } else {
            let lastBefore = -1;
            for (let i = favIndices.length - 1; i >= 0; i--) {
              if (favIndices[i] < curIdx) {
                lastBefore = i;
                break;
              }
            }
            nextPos = lastBefore >= 0 ? lastBefore : wrap ? favIndices.length - 1 : 0;
          }
          if (wrap) {
            nextPos = ((nextPos % favIndices.length) + favIndices.length) % favIndices.length;
          } else {
            nextPos = Math.max(0, Math.min(favIndices.length - 1, nextPos));
          }
          handleSelectSlide(favIndices[nextPos], 'single');
          return;
        }
      }
      const raw = activeSession.activeSlideIndex + delta;
      const target = wrap ? ((raw % total) + total) % total : Math.max(0, Math.min(total - 1, raw));
      handleSelectSlide(target, 'single');
    },
    [activeDoc.slides, activeDoc.favorites, activeSession.activeSlideIndex, favoritesOnlyNav, handleSelectSlide]
  );

  const handleSelectSlideRef = useRef(handleSelectSlide);
  handleSelectSlideRef.current = handleSelectSlide;
  const stepSlideRelativeRef = useRef(stepSlideRelative);
  stepSlideRelativeRef.current = stepSlideRelative;
  const activeSlideIndexRef = useRef(activeSession.activeSlideIndex);
  activeSlideIndexRef.current = activeSession.activeSlideIndex;
  const annotationSettingsRef = useRef(annotationSettings);
  annotationSettingsRef.current = annotationSettings;
  const updateSplitCompareRef = useRef<(patch: Partial<SplitCompareState>) => void>(() => {});
  const handlePaneSelectSlideRef = useRef<(paneId: string, index: number) => void>(() => {});
  const stepPaneSlideRelativeRef = useRef<(paneId: string, delta: number, wrap?: boolean) => void>(() => {});
  const handlePaneMediaCommandRef = useRef<(cmd: MediaControlCommand, fromBoard?: boolean) => void>(() => {});
  const handlePaneViewportChangeRef = useRef<(paneId: string, vp: ViewportState) => void>(() => {});
  const handlePaneRadiologyChangeRef = useRef<
    (
      paneId: string,
      patch: {
        radiologyFilter?: RadiologyFilter | null;
        dicomWindowLevel?: DicomWindowLevel | null;
        dicomPrivacyMask?: boolean;
      }
    ) => void
  >(() => {});

  // Subscribe to multi-display Audience metrics & interactive Smart Board input events
  useEffect(() => {
    const api = window.slideflow;
    if (!api) return;
    const unsubMetrics = api.onAudienceMetrics((m) => {
      if (m.height > 0 && m.width > 0) {
        setAudienceAspectRatio(Math.max(0.4, Math.min(4.0, m.width / m.height)));
      }
    });
    const unsubInput = api.onAudienceInput((ev) => {
      if (ev.type === 'annotation-add') {
        const boardItem: AnnotationItem = { ...ev.item, author: 'board' };
        if (annotationStore.addItem(boardItem)) {
          if (annotationStore.isLayerVisible(boardItem.layerId ?? 'live-ink')) {
            queueAnnotationDelta({
              kind: 'add',
              slideId: boardItem.slideId,
              item: boardItem,
              author: 'board',
            });
          }
          setAnnotationsVersion((v) => v + 1);
        }
      } else if (ev.type === 'annotation-replace-slide') {
        const existingById = new Map(annotationStore.getForSlide(ev.slideId).map((it) => [it.id, it]));
        const attributed = ev.items.map((it) => {
          const prev = existingById.get(it.id);
          return prev ? { ...it, author: prev.author ?? it.author } : { ...it, author: 'board' as const };
        });
        annotationStore.replaceSlideItems(ev.slideId, attributed, true, 'board');
        queueAnnotationDelta({
          kind: 'replace-slide',
          slideId: ev.slideId,
          items: annotationStore.getVisibleForSlide(ev.slideId),
          author: 'board',
        });
        setAnnotationsVersion((v) => v + 1);
      } else if (ev.type === 'annotation-erase') {
        if (annotationStore.eraseAtPoint(ev.slideId, ev.pt, ev.radiusPt, 'board')) {
          queueAnnotationDelta({
            kind: 'replace-slide',
            slideId: ev.slideId,
            items: annotationStore.getVisibleForSlide(ev.slideId),
            author: 'board',
          });
          setAnnotationsVersion((v) => v + 1);
        }
      } else if (ev.type === 'annotation-undo') {
        const scopeKey = ev.scopeKey ?? activeAnnotationScopeKeyRef.current;
        if (annotationStore.undoForOwner('board', scopeKey)) {
          setAnnotationsVersion((v) => v + 1);
        }
      } else if (ev.type === 'annotation-redo') {
        const scopeKey = ev.scopeKey ?? activeAnnotationScopeKeyRef.current;
        if (annotationStore.redoForOwner('board', scopeKey)) {
          setAnnotationsVersion((v) => v + 1);
        }
      } else if (ev.type === 'annotation-clear') {
        annotationStore.clearSlide(ev.slideId, 'board');
        queueAnnotationDelta({
          kind: 'replace-slide',
          slideId: ev.slideId,
          items: annotationStore.getVisibleForSlide(ev.slideId),
          author: 'board',
        });
        setAnnotationsVersion((v) => v + 1);
      } else if (ev.type === 'pane-focus') {
        applyMultiPaneUpdate((prev) => setActivePane(prev, ev.paneId));
      } else if (ev.type === 'viewport') {
        const targetPaneId = ev.paneId ?? activePaneRef.current.paneId;
        const paneState =
          multiPaneRef.current.panes.find((p) => p.paneId === targetPaneId) ?? multiPaneRef.current.panes[0];
        if (paneState) {
          const paneDoc = resolveDocFromRef(paneState.documentId);
          const box = paneBoxesRef.current[paneState.paneId] ?? { viewportWidth: 920, viewportHeight: 620 };
          const nextVp = fromNormalizedViewport(
            ev.normalizedViewport,
            box.viewportWidth,
            box.viewportHeight,
            paneDoc.slideWidth,
            paneDoc.slideHeight,
            32
          );
          handlePaneViewportChangeRef.current(paneState.paneId, nextVp);
        }
      } else if (ev.type === 'slide-nav') {
        const targetPaneId = ev.paneId ?? activePaneRef.current.paneId;
        if (multiPaneRef.current.panes.length > 1 && targetPaneId) {
          stepPaneSlideRelativeRef.current(targetPaneId, ev.delta, false);
        } else {
          stepSlideRelativeRef.current(ev.delta, false);
        }
      } else if (ev.type === 'slide-jump') {
        const targetPaneId = ev.paneId ?? activePaneRef.current.paneId;
        if (multiPaneRef.current.panes.length > 1 && targetPaneId) {
          handlePaneSelectSlideRef.current(targetPaneId, ev.index);
        } else {
          handleSelectSlideRef.current(ev.index, 'single');
        }
      } else if (ev.type === 'pin-toggle') {
        if (annotationStore.togglePinRevealed(ev.slideId, ev.itemId)) {
          const toggled = annotationStore.getForSlide(ev.slideId).find((it) => it.id === ev.itemId);
          if (toggled) {
            queueAnnotationDelta({
              kind: 'pin-toggle',
              slideId: ev.slideId,
              itemId: ev.itemId,
              revealed: Boolean(toggled.revealed),
              author: 'board',
            });
          }
          setAnnotationsVersion((v) => v + 1);
        }
      } else if (ev.type === 'pointer') {
        handlePointerActivity(ev.kind, ev.pt, ev.paneId);
      } else if (ev.type === 'radiology-filter') {
        const targetPaneId = ev.paneId ?? activePaneRef.current.paneId;
        handlePaneRadiologyChangeRef.current(targetPaneId, { radiologyFilter: ev.filter });
      } else if (ev.type === 'annotations-visible') {
        setAnnotationsVisible(ev.visible);
      } else if (ev.type === 'whiteboard-toggle') {
        setWhiteboard((w) => ({
          ...w,
          active: ev.active !== undefined ? ev.active : !w.active,
        }));
      } else if (ev.type === 'split-toggle') {
        updateSplitCompareRef.current({
          active: ev.active !== undefined ? ev.active : !splitCompareRef.current.active,
        });
      } else if (ev.type === 'pins-reveal-all') {
        const targetId = activeAnnotationScopeKeyRef.current;
        annotationStore.setAllPinsRevealed(targetId, ev.revealed);
        queueAnnotationDelta({
          kind: 'replace-slide',
          slideId: targetId,
          items: annotationStore.getVisibleForSlide(targetId),
          author: 'board',
        });
        setAnnotationsVersion((v) => v + 1);
      } else if (ev.type === 'media-command') {
        handlePaneMediaCommandRef.current(ev.command, true);
      } else if (ev.type === 'dicom-window-level') {
        const targetPaneId = ev.paneId ?? activePaneRef.current.paneId;
        handlePaneRadiologyChangeRef.current(targetPaneId, { dicomWindowLevel: ev.windowLevel });
      } else if (ev.type === 'dicom-privacy') {
        const targetPaneId = ev.paneId ?? activePaneRef.current.paneId;
        handlePaneRadiologyChangeRef.current(targetPaneId, { dicomPrivacyMask: ev.maskPatientOverlay });
      }
    });
    return () => {
      unsubMetrics();
      unsubInput();
    };
  }, [annotationStore, applyMultiPaneUpdate, handlePointerActivity, queueAnnotationDelta, resolveDocFromRef]);

  const toggleFavoriteSlide = useCallback(
    (slideId: string) => {
      let added = false;
      updateActiveSession((sess) => {
        const has = sess.doc.favorites.includes(slideId);
        added = !has;
        return {
          ...sess,
          doc: {
            ...sess.doc,
            favorites: has
              ? sess.doc.favorites.filter((id) => id !== slideId)
              : [...sess.doc.favorites, slideId],
          },
        };
      });
      showToast(added ? 'Added slide to Favorites' : 'Removed slide from Favorites');
    },
    [updateActiveSession, showToast]
  );

  const toggleAnnotationsVisible = useCallback(() => {
    setAnnotationsVisible((v) => {
      const next = !v;
      showToast(next ? 'After — Annotations & Highlights Shown' : 'Before — Original Scan View');
      return next;
    });
  }, [showToast]);

  const toolboxPlacement = useMemo<ToolboxPlacementState>(
    () => ({
      x: settings.toolbox.x,
      y: settings.toolbox.y,
      orientation: settings.toolbox.orientation,
      compact: settings.toolbox.compact,
      snappedEdge: settings.toolbox.snappedEdge,
    }),
    [settings.toolbox]
  );

  const handleChangeToolboxPlacement = useCallback(
    (nextPlace: ToolboxPlacementState) => {
      commitSettingsPatch((prev) => ({
        ...prev,
        toolbox: {
          ...prev.toolbox,
          x: nextPlace.x,
          y: nextPlace.y,
          orientation: nextPlace.orientation,
          compact: nextPlace.compact,
          snappedEdge: nextPlace.snappedEdge,
        },
      }));
    },
    [commitSettingsPatch]
  );

  const handleGestureAction = useCallback(
    (actionId: GestureActionId) => {
      switch (actionId) {
        case 'prevSlide':
          if (multiPaneRef.current.panes.length > 1) {
            stepPaneSlideRelativeRef.current(activePaneRef.current.paneId, -1, false);
          } else {
            stepSlideRelative(-1);
          }
          break;
        case 'nextSlide':
          if (multiPaneRef.current.panes.length > 1) {
            stepPaneSlideRelativeRef.current(activePaneRef.current.paneId, 1, false);
          } else {
            stepSlideRelative(1);
          }
          break;
        case 'zoomReset':
          applyActivePaneZoom((vp, sw, sh) => fitSlide(vp.viewportWidth, vp.viewportHeight, sw, sh, 32));
          break;
        case 'toggleToolbox':
          setToolbarVisible((v) => !v);
          break;
        case 'toggleSlideBrowser':
          setSlideBrowserOpen((v) => !v);
          break;
        case 'togglePanels':
          toggleAllPanels();
          break;
        case 'toggleAnnotations':
          toggleAnnotationsVisible();
          break;
        default:
          break;
      }
    },
    [stepSlideRelative, applyActivePaneZoom, toggleAllPanels, toggleAnnotationsVisible]
  );

  const toggleWhiteboard = useCallback(() => {
    setWhiteboard((w) => {
      const next = !w.active;
      showToast(next ? 'Blank Teaching Whiteboard On' : 'Returned to Slide');
      return { ...w, active: next };
    });
  }, [showToast]);

  const clearWhiteboard = useCallback(() => {
    const scopeKey = multiPaneRef.current.panes[0]?.annotationScopeKey ?? '__whiteboard__';
    annotationStore.clearSlide(scopeKey);
    if (scopeKey !== '__whiteboard__') {
      annotationStore.clearSlide('__whiteboard__');
    }
    setAnnotationsVersion((v) => v + 1);
    showToast('Cleared whiteboard ink');
  }, [annotationStore, showToast]);

  const handleFocusPane = useCallback(
    (paneId: string) => {
      applyMultiPaneUpdate((prev) => setActivePane(prev, paneId));
    },
    [applyMultiPaneUpdate]
  );

  const handleSetMultiPaneLayout = useCallback(
    (nextLayout: MultiPaneLayoutMode) => {
      const resolveDesc = (docId: string): PaneDocumentDescriptor | undefined => {
        const found = sessionsRef.current.find((s) => s.doc.id === docId)?.doc;
        return found ? toPaneDocDescriptor(found) : undefined;
      };
      const fallback = toPaneDocDescriptor(activeDocRef.current);
      const next = applyMultiPaneUpdate((prev) =>
        setMultiPaneLayout(prev, nextLayout, resolveDesc, fallback, whiteboardRef.current.active)
      );
      if (nextLayout === '1x1') {
        setSyncMenuOpen(false);
      }
      const nextCm = patchControlsModes(controlsModesRef.current, {
        layout: {
          splitViewActive: next.layout !== '1x1',
          splitSyncZoomPan: next.sync.linkZoomPan,
        },
      });
      controlsModesRef.current = nextCm;
      setControlsModes(nextCm);
    },
    [applyMultiPaneUpdate]
  );

  const handleUpdatePaneSyncOptions = useCallback(
    (patch: Partial<PaneSyncOptions>) => {
      const next = applyMultiPaneUpdate((prev) =>
        updatePaneSyncOptions(prev, patch, {
          whiteboardActive: whiteboardRef.current.active,
          slideDimsByDocId: getSlideDimsByDocId(),
        })
      );
      if (patch.linkZoomPan !== undefined) {
        const nextCm = patchControlsModes(controlsModesRef.current, {
          layout: {
            splitSyncZoomPan: next.sync.linkZoomPan,
          },
        });
        controlsModesRef.current = nextCm;
        setControlsModes(nextCm);
      }
    },
    [applyMultiPaneUpdate, getSlideDimsByDocId]
  );

  const handleToggleLinkZoomPan = useCallback(() => {
    handleUpdatePaneSyncOptions({ linkZoomPan: !multiPaneRef.current.sync.linkZoomPan });
  }, [handleUpdatePaneSyncOptions]);

  const handlePaneSelectSlide = useCallback(
    (paneId: string, slideIndex: number) => {
      const mp = multiPaneRef.current;
      const target = mp.panes.find((p) => p.paneId === paneId);
      if (!target) return;
      const paneDoc = resolveDocFromRef(target.documentId);
      const clamped = Math.max(0, Math.min(Math.max(0, paneDoc.slides.length - 1), slideIndex));
      const slideId = paneDoc.slides[clamped]?.id;
      if (!slideId) return;

      if (paneId === mp.panes[0]?.paneId && target.documentId === activeDocRef.current.id) {
        handleSelectSlideRef.current(clamped, 'single');
        return;
      }

      applyMultiPaneUpdate((prev) =>
        setPaneSlide(prev, paneId, clamped, slideId, whiteboardRef.current.active)
      );
    },
    [applyMultiPaneUpdate, resolveDocFromRef]
  );
  handlePaneSelectSlideRef.current = handlePaneSelectSlide;

  const stepPaneSlideRelative = useCallback(
    (paneId: string, delta: number, wrap = false) => {
      const mp = multiPaneRef.current;
      const target = mp.panes.find((p) => p.paneId === paneId) ?? mp.panes[0];
      if (!target) return;
      if (target.paneId === mp.panes[0]?.paneId && target.documentId === activeDocRef.current.id) {
        stepSlideRelativeRef.current(delta, wrap);
        return;
      }
      const paneDoc = resolveDocFromRef(target.documentId);
      const total = paneDoc.slides.length;
      if (total <= 0) return;
      const raw = target.slideIndex + delta;
      const nextIdx = wrap ? ((raw % total) + total) % total : Math.max(0, Math.min(total - 1, raw));
      const slideId = paneDoc.slides[nextIdx]?.id;
      if (!slideId) return;
      applyMultiPaneUpdate((prev) =>
        setPaneSlide(prev, target.paneId, nextIdx, slideId, whiteboardRef.current.active)
      );
    },
    [applyMultiPaneUpdate, resolveDocFromRef]
  );
  stepPaneSlideRelativeRef.current = stepPaneSlideRelative;

  const handlePaneSelectDoc = useCallback(
    (paneId: string, docId: string) => {
      const found = sessionsRef.current.find((s) => s.doc.id === docId);
      if (!found) return;
      const desc = toPaneDocDescriptor(found.doc);
      const slideDimsByDocId: Record<string, { width: number; height: number }> = {};
      for (const sess of sessionsRef.current) {
        slideDimsByDocId[sess.doc.id] = { width: sess.doc.slideWidth, height: sess.doc.slideHeight };
      }
      applyMultiPaneUpdate((prev) =>
        setPaneDocument(prev, paneId, desc, found.activeSlideIndex, whiteboardRef.current.active, slideDimsByDocId)
      );
    },
    [applyMultiPaneUpdate]
  );

  const handleClosePane = useCallback(
    (paneId: string) => {
      const next = applyMultiPaneUpdate((prev) => closePane(prev, paneId, whiteboardRef.current.active));
      const p0 = next.panes[0];
      if (p0) {
        if (next.layout === '1x1' && p0.documentId !== activeDocRef.current.id) {
          const targetDoc = resolveDocFromRef(p0.documentId);
          setActiveDocId(p0.documentId);
          setSessions((prev) =>
            prev.map((s) =>
              s.doc.id === p0.documentId
                ? {
                    ...s,
                    activeSlideIndex: p0.slideIndex,
                    selectedSlideIds: [p0.slideId],
                  }
                : s
            )
          );
          if (presenterStateRef.current.isPresenting) {
            const { originalPptxBase64: _omit, ...restDoc } = targetDoc;
            setLiveAudienceDoc(structuredClone(restDoc) as SlideFlowDocument);
            setPresenterState((prev) => ({
              ...prev,
              documentId: targetDoc.id,
              currentSlideIndex: p0.slideIndex,
              totalSlides: targetDoc.slides.length,
              hasPendingEdits: false,
            }));
          }
        } else if (p0.documentId === activeDocRef.current.id) {
          updateActiveSession((sess) => ({
            ...sess,
            activeSlideIndex: p0.slideIndex,
            selectedSlideIds: [p0.slideId],
          }));
        }
      }
      const nextCm = patchControlsModes(controlsModesRef.current, {
        layout: {
          splitViewActive: next.layout !== '1x1',
        },
      });
      controlsModesRef.current = nextCm;
      setControlsModes(nextCm);
    },
    [applyMultiPaneUpdate, resolveDocFromRef, updateActiveSession]
  );

  const handlePaneRadiologyChange = useCallback(
    (
      paneId: string,
      patch: {
        radiologyFilter?: RadiologyFilter | null;
        dicomWindowLevel?: DicomWindowLevel | null;
        dicomPrivacyMask?: boolean;
      }
    ) => {
      const updated = applyMultiPaneUpdate((prev) => setPaneRadiologyState(prev, paneId, patch));
      const syncAll = updated.sync.linkRadiology || paneId === updated.panes[0]?.paneId;
      if (syncAll) {
        if (patch.radiologyFilter !== undefined && patch.radiologyFilter !== null) {
          setRadiologyFilter(patch.radiologyFilter);
        }
        if (patch.dicomWindowLevel !== undefined) {
          setDicomWindowLevel(patch.dicomWindowLevel);
        }
        if (patch.dicomPrivacyMask !== undefined) {
          setDicomPrivacyMask(patch.dicomPrivacyMask);
        }
      }
    },
    [applyMultiPaneUpdate]
  );
  handlePaneRadiologyChangeRef.current = handlePaneRadiologyChange;

  const applyActivePaneRadiologyFilter = useCallback(
    (nextOrUpdater: RadiologyFilter | ((prev: RadiologyFilter) => RadiologyFilter)) => {
      const pane = activePaneRef.current ?? multiPaneRef.current.panes[0];
      const curFilter =
        multiPaneRef.current.sync.linkRadiology || !pane?.radiologyFilter
          ? radiologyFilterRef.current
          : pane.radiologyFilter;
      const nextFilter =
        typeof nextOrUpdater === 'function' ? nextOrUpdater(curFilter) : nextOrUpdater;
      if (pane) {
        handlePaneRadiologyChange(pane.paneId, { radiologyFilter: nextFilter });
      } else {
        setRadiologyFilter(nextFilter);
      }
    },
    [handlePaneRadiologyChange]
  );

  const handlePaneMediaCommand = useCallback(
    (cmd: MediaControlCommand, fromBoard = false) => {
      const mp = multiPaneRef.current;
      let linkedTargets: LinkedMediaTargetSpec[] | undefined;
      if (mp.sync.linkVideoPlayback && mp.panes.length > 1) {
        linkedTargets = [];
        for (const pane of mp.panes) {
          const paneDoc = resolveDocFromRef(pane.documentId);
          const paneSlide = paneDoc.slides[pane.slideIndex] ?? paneDoc.slides[0];
          if (!paneSlide) continue;
          const videoEl = findPrimaryVideoElement(paneDoc, paneSlide);
          if (videoEl) {
            linkedTargets.push({
              key: buildMediaStateKey({
                paneId: pane.paneId,
                documentId: paneDoc.id,
                slideId: paneSlide.id,
                elementId: videoEl.id,
              }),
              paneId: pane.paneId,
              documentId: paneDoc.id,
              slideId: paneSlide.id,
              elementId: videoEl.id,
            });
          }
        }
      }
      const opts = linkedTargets ? { linkedTargets } : undefined;
      if (fromBoard) {
        applyBoardMediaCommand(cmd, opts);
      } else {
        handleMediaCommand(cmd, opts);
      }
    },
    [applyBoardMediaCommand, handleMediaCommand, resolveDocFromRef]
  );
  handlePaneMediaCommandRef.current = handlePaneMediaCommand;
  handlePaneViewportChangeRef.current = handlePaneViewportChange;

  const updateSplitCompare = useCallback(
    (patch: Partial<SplitCompareState>) => {
      const curMp = multiPaneRef.current;
      const resolveDesc = (docId: string): PaneDocumentDescriptor | undefined => {
        const found = sessionsRef.current.find((s) => s.doc.id === docId)?.doc;
        return found ? toPaneDocDescriptor(found) : undefined;
      };
      const fallbackDesc = toPaneDocDescriptor(activeDocRef.current);

      let next = curMp;
      if (patch.active !== undefined || patch.layout !== undefined) {
        const targetActive = patch.active ?? curMp.layout !== '1x1';
        const targetLayout: MultiPaneLayoutMode = !targetActive
          ? '1x1'
          : patch.layout === '2x2'
          ? '2x2'
          : patch.layout === '1x2'
          ? '1x2'
          : curMp.layout === '2x2'
          ? '2x2'
          : '1x2';
        if (targetLayout !== next.layout) {
          next = setMultiPaneLayout(next, targetLayout, resolveDesc, fallbackDesc, whiteboardRef.current.active);
        }
      }
      if (patch.compareDocId !== undefined && next.panes[1]) {
        const targetDocId = patch.compareDocId ?? activeDocRef.current.id;
        const targetDoc = resolveDocFromRef(targetDocId);
        const slideDimsByDocId: Record<string, { width: number; height: number }> = {
          [targetDoc.id]: { width: targetDoc.slideWidth, height: targetDoc.slideHeight },
        };
        for (const sess of sessionsRef.current) {
          slideDimsByDocId[sess.doc.id] = { width: sess.doc.slideWidth, height: sess.doc.slideHeight };
        }
        next = setPaneDocument(
          next,
          next.panes[1].paneId,
          toPaneDocDescriptor(targetDoc),
          patch.compareSlideIndex ?? 0,
          whiteboardRef.current.active,
          slideDimsByDocId
        );
      } else if (patch.compareSlideIndex !== undefined && next.panes[1]) {
        const p1Doc = resolveDocFromRef(next.panes[1].documentId);
        const clamped = Math.max(0, Math.min(Math.max(0, p1Doc.slides.length - 1), patch.compareSlideIndex));
        next = setPaneSlide(
          next,
          next.panes[1].paneId,
          clamped,
          p1Doc.slides[clamped]?.id ?? 'slide-1',
          whiteboardRef.current.active
        );
      }
      if (patch.extraSlideIndices && next.panes.length >= 3) {
        const [idxA, idxB] = patch.extraSlideIndices;
        if (next.panes[2]) {
          const d2 = resolveDocFromRef(next.panes[2].documentId);
          const c2 = Math.max(0, Math.min(Math.max(0, d2.slides.length - 1), idxA));
          next = setPaneSlide(next, next.panes[2].paneId, c2, d2.slides[c2]?.id ?? 'slide-1', whiteboardRef.current.active);
        }
        if (next.panes[3]) {
          const d3 = resolveDocFromRef(next.panes[3].documentId);
          const c3 = Math.max(0, Math.min(Math.max(0, d3.slides.length - 1), idxB));
          next = setPaneSlide(next, next.panes[3].paneId, c3, d3.slides[c3]?.id ?? 'slide-1', whiteboardRef.current.active);
        }
      }
      if (patch.linkZoomPan !== undefined || patch.patientSpaceLock !== undefined) {
        next = updatePaneSyncOptions(
          next,
          {
            ...(patch.linkZoomPan !== undefined ? { linkZoomPan: patch.linkZoomPan } : {}),
            ...(patch.patientSpaceLock !== undefined ? { patientSpaceLock: patch.patientSpaceLock } : {}),
          },
          { whiteboardActive: whiteboardRef.current.active, slideDimsByDocId: getSlideDimsByDocId() }
        );
      }

      multiPaneRef.current = next;
      setMultiPane(next);
      if (next.layout === '1x1') {
        setSyncMenuOpen(false);
      }
      const nextCm = patchControlsModes(controlsModesRef.current, {
        layout: {
          splitViewActive: next.layout !== '1x1',
          splitSyncZoomPan: next.sync.linkZoomPan,
        },
      });
      controlsModesRef.current = nextCm;
      setControlsModes(nextCm);
    },
    [getSlideDimsByDocId, resolveDocFromRef]
  );
  updateSplitCompareRef.current = updateSplitCompare;

  const handlePrimaryViewportChange = useCallback(
    (nextVp: ViewportState) => {
      const p0 = multiPaneRef.current.panes[0];
      if (p0) handlePaneViewportChange(p0.paneId, nextVp);
    },
    [handlePaneViewportChange]
  );

  const handleCompareViewportChange = useCallback(
    (nextCmpVp: ViewportState) => {
      const p1 = multiPaneRef.current.panes[1] ?? multiPaneRef.current.panes[0];
      if (p1) handlePaneViewportChange(p1.paneId, nextCmpVp);
    },
    [handlePaneViewportChange]
  );

  const animateViewportForPane = useCallback(
    (paneId: string, targetVp: ViewportState, durationMs = 175) => {
      if (cameraAnimRef.current !== null) {
        cancelAnimationFrame(cameraAnimRef.current);
        cameraAnimRef.current = null;
      }
      const prefersReduced =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (prefersReduced || durationMs <= 0) {
        handlePaneViewportChange(paneId, targetVp);
        return;
      }
      const targetPane =
        multiPaneRef.current.panes.find((p) => p.paneId === paneId) ?? multiPaneRef.current.panes[0];
      const startVp = targetPane ? getViewportForPane(targetPane) : liveViewportLatestRef.current;
      const startAt = performance.now();
      const tick = (now: number) => {
        const t = Math.min(1, (now - startAt) / durationMs);
        const ease = 1 - Math.pow(1 - t, 3);
        const interp: ViewportState = {
          ...targetVp,
          zoom: startVp.zoom + (targetVp.zoom - startVp.zoom) * ease,
          panX: startVp.panX + (targetVp.panX - startVp.panX) * ease,
          panY: startVp.panY + (targetVp.panY - startVp.panY) * ease,
        };
        handlePaneViewportChange(paneId, interp);
        if (t < 1) {
          cameraAnimRef.current = requestAnimationFrame(tick);
        } else {
          cameraAnimRef.current = null;
        }
      };
      cameraAnimRef.current = requestAnimationFrame(tick);
    },
    [getViewportForPane, handlePaneViewportChange]
  );

  const handleToggleZoomOverview = useCallback(() => {
    const pane = activePaneRef.current ?? multiPaneRef.current.panes[0];
    if (!pane) return;
    const paneDoc = resolveDocFromRef(pane.documentId);
    const curVp = getViewportForPane(pane);
    const res = computeZoomOverviewToggle(
      curVp,
      paneDoc.slideWidth,
      paneDoc.slideHeight,
      pane.savedZoomOverview ?? null
    );
    applyMultiPaneUpdate((prev) =>
      setPaneZoomOverviewBookmark(prev, pane.paneId, res.nextSaved ?? null)
    );
    animateViewportForPane(pane.paneId, res.nextViewport);
    showToast(res.zoomedOutToOverview ? 'Zoom Overview (1x Fit)' : 'Zoomed to Detail View');
  }, [animateViewportForPane, applyMultiPaneUpdate, getViewportForPane, resolveDocFromRef, showToast]);

  const handleResetActivePaneZoom = useCallback(
    (resetAll = false) => {
      const targetPane = activePaneRef.current ?? multiPaneRef.current.panes[0];
      if (!targetPane) return;
      const next = applyMultiPaneUpdate((prev) =>
        resetPaneViewport(
          prev,
          targetPane.paneId,
          (docId) => {
            const d = resolveDocFromRef(docId);
            return { width: d.slideWidth, height: d.slideHeight };
          },
          resetAll
        )
      );
      const p0 = next.panes[0];
      if (p0) {
        const vp0 = getViewportForPane(p0);
        liveViewportLatestRef.current = vp0;
        sendLiveViewportToAudience(vp0);
      }
      showToast(
        resetAll
          ? 'Reset All Panes Zoom (1x Fit)'
          : next.panes.length > 1
          ? `Reset ${targetPane.paneId.replace('pane-', 'Pane ')} Zoom`
          : 'Reset Zoom (1x Fit)'
      );
    },
    [applyMultiPaneUpdate, getViewportForPane, resolveDocFromRef, sendLiveViewportToAudience, showToast]
  );

  const handleSwapSplitPanes = useCallback(() => {
    const curMp = multiPaneRef.current;
    if (curMp.panes.length < 2) return;
    const paneA = curMp.panes[0];
    const paneB =
      curMp.activePaneId !== paneA.paneId
        ? curMp.panes.find((p) => p.paneId === curMp.activePaneId) ?? curMp.panes[1]
        : curMp.panes[1];
    const next = applyMultiPaneUpdate((prev) =>
      swapPanes(prev, paneA.paneId, paneB.paneId, whiteboardRef.current.active)
    );
    const p0 = next.panes[0];
    if (p0 && p0.documentId === activeDocRef.current.id) {
      updateActiveSession((s) => ({
        ...s,
        activeSlideIndex: p0.slideIndex,
        selectedSlideIds: [p0.slideId],
      }));
    }
    if (p0) {
      const vp0 = getViewportForPane(p0);
      liveViewportLatestRef.current = vp0;
      sendLiveViewportToAudience(vp0);
    }
    showToast(`Swapped ${paneA.paneId.replace('pane-', 'Pane ')} & ${paneB.paneId.replace('pane-', 'Pane ')}`);
  }, [applyMultiPaneUpdate, getViewportForPane, sendLiveViewportToAudience, showToast, updateActiveSession]);

  const handleAddQuickOverlayStroke = useCallback((scopeKey: string, stroke: QuickInkStroke) => {
    setQuickInkBySlide((prev) => ({
      ...prev,
      [scopeKey]: [...(prev[scopeKey] ?? []), stroke],
    }));
  }, []);

  const handleClearQuickOverlay = useCallback(() => {
    const scopeKey = activeAnnotationScopeKeyRef.current;
    setQuickInkBySlide((prev) => {
      const next = { ...prev };
      delete next[scopeKey];
      return next;
    });
    showToast('Cleared quick overlay ink');
  }, [showToast]);

  const handleApplyControlsPreset = useCallback(
    (preset: EditableControlModePresetId) => {
      const next = applyPresetToState(controlsModesRef.current, preset);
      controlsModesRef.current = next;
      setControlsModes(next);
      if (next.smartBoard.autoCollapsePanels) {
        setLeftPanelOpen(false);
        setRightPanelOpen(false);
      }
      showToast(`Preset active: ${CONTROL_MODE_PRESET_LABELS[preset]}`);
    },
    [showToast]
  );

  const handlePatchControlsModes = useCallback(
    (patch: ControlsModesPatch) => {
      let next = patchControlsModes(controlsModesRef.current, patch);
      if (patch.smartBoard?.autoCollapsePanels === true && !next.layout.panelsCollapsed) {
        next = patchControlsModes(next, { layout: { panelsCollapsed: true } });
        setLeftPanelOpen(false);
        setRightPanelOpen(false);
      }
      controlsModesRef.current = next;
      setControlsModes(next);
      if (patch.layout?.panelsCollapsed !== undefined) {
        setLeftPanelOpen(!patch.layout.panelsCollapsed);
        setRightPanelOpen(!patch.layout.panelsCollapsed);
      }
      if (patch.layout?.splitRatio !== undefined) {
        const nextRatio = next.layout.splitRatio;
        applyMultiPaneUpdate((prev) => ({ ...prev, splitRatio: nextRatio, version: prev.version + 1 }));
      }
      if (patch.layout?.splitViewActive !== undefined || patch.layout?.splitSyncZoomPan !== undefined) {
        updateSplitCompareRef.current({
          ...(patch.layout?.splitViewActive !== undefined ? { active: patch.layout.splitViewActive } : {}),
          ...(patch.layout?.splitSyncZoomPan !== undefined ? { linkZoomPan: patch.layout.splitSyncZoomPan } : {}),
        });
      }
    },
    [applyMultiPaneUpdate]
  );

  const handleResetControlsDefaults = useCallback(() => {
    const def = createDefaultControlsModesState();
    controlsModesRef.current = def;
    setControlsModes(def);
    setLeftPanelOpen(true);
    setRightPanelOpen(true);
    const resolveDesc = (docId: string): PaneDocumentDescriptor | undefined => {
      const found = sessionsRef.current.find((s) => s.doc.id === docId)?.doc;
      return found ? toPaneDocDescriptor(found) : undefined;
    };
    const fallbackDesc = toPaneDocDescriptor(activeDocRef.current);
    applyMultiPaneUpdate((prev) => {
      let next = setMultiPaneLayout(prev, '1x1', resolveDesc, fallbackDesc, whiteboardRef.current.active);
      next = updatePaneSyncOptions(next, { linkZoomPan: true }, { whiteboardActive: whiteboardRef.current.active });
      return { ...next, splitRatio: def.layout.splitRatio };
    });
    showToast('Controls & Modes reset to Laptop defaults');
  }, [applyMultiPaneUpdate, showToast]);

  const handleImportControlsModes = useCallback(
    (next: ControlsModesState) => {
      controlsModesRef.current = next;
      setControlsModes(next);
      setLeftPanelOpen(!next.layout.panelsCollapsed);
      setRightPanelOpen(!next.layout.panelsCollapsed);
      updateSplitCompareRef.current({
        active: next.layout.splitViewActive,
        linkZoomPan: next.layout.splitSyncZoomPan,
      });
    },
    []
  );

  // Sync panelsCollapsed when left/right sidebars are closed/opened individually
  useEffect(() => {
    if (mode === 'presenter' || mode === 'smartboard') return;
    const collapsed = !leftPanelOpen && !rightPanelOpen;
    if (collapsed !== controlsModesRef.current.layout.panelsCollapsed) {
      const next = patchControlsModes(controlsModesRef.current, { layout: { panelsCollapsed: collapsed } });
      controlsModesRef.current = next;
      setControlsModes(next);
    }
  }, [leftPanelOpen, rightPanelOpen, mode]);

  const saveCameraBookmark = useCallback(
    (slot: 1 | 2 | 3 | 4) => {
      const vp = liveViewportLatestRef.current;
      const norm = toNormalizedViewport(vp, activeDoc.slideWidth, activeDoc.slideHeight, 32);
      const bm: CameraBookmark = {
        slot,
        label: `Cam ${slot}`,
        viewport: norm,
        filter: { ...radiologyFilterRef.current },
      };
      setCameraBookmarksBySlide((prev) => {
        const list = (prev[activeSlide.id] ?? []).filter((b) => b.slot !== slot);
        return {
          ...prev,
          [activeSlide.id]: [...list, bm].sort((a, b) => a.slot - b.slot),
        };
      });
      showToast(`Saved Camera Bookmark ${slot} (${formatShortcut({ code: `Digit${slot}`, alt: true, shift: true })})`);
    },
    [activeDoc.slideWidth, activeDoc.slideHeight, activeSlide.id, showToast]
  );

  const jumpCameraBookmark = useCallback(
    (slot: 1 | 2 | 3 | 4) => {
      const bm = (cameraBookmarksBySlide[activeSlide.id] ?? []).find((b) => b.slot === slot);
      if (!bm) {
        saveCameraBookmark(slot);
        return;
      }
      if (bm.filter) {
        setRadiologyFilter({ ...bm.filter });
      }
      if (cameraAnimRef.current !== null) {
        cancelAnimationFrame(cameraAnimRef.current);
        cameraAnimRef.current = null;
      }
      const startVp = liveViewportLatestRef.current;
      const targetVp = fromNormalizedViewport(
        bm.viewport,
        startVp.viewportWidth,
        startVp.viewportHeight,
        activeDoc.slideWidth,
        activeDoc.slideHeight,
        32
      );
      const startTime = performance.now();
      const durationMs = 240;
      const tick = (now: number) => {
        const t = Math.min(1, (now - startTime) / durationMs);
        const ease = 1 - Math.pow(1 - t, 3);
        const interp: ViewportState = {
          ...startVp,
          zoom: startVp.zoom + (targetVp.zoom - startVp.zoom) * ease,
          panX: startVp.panX + (targetVp.panX - startVp.panX) * ease,
          panY: startVp.panY + (targetVp.panY - startVp.panY) * ease,
        };
        applyViewportAndMirror(interp);
        if (t < 1) {
          cameraAnimRef.current = requestAnimationFrame(tick);
        } else {
          cameraAnimRef.current = null;
        }
      };
      cameraAnimRef.current = requestAnimationFrame(tick);
      showToast(`Camera Bookmark ${slot}`);
    },
    [
      cameraBookmarksBySlide,
      activeSlide.id,
      saveCameraBookmark,
      activeDoc.slideWidth,
      activeDoc.slideHeight,
      applyViewportAndMirror,
      showToast,
    ]
  );

  const handleTogglePin = useCallback(
    (slideId: string, itemId: string) => {
      if (annotationStore.togglePinRevealed(slideId, itemId)) {
        const toggled = annotationStore.getForSlide(slideId).find((it) => it.id === itemId);
        if (toggled && annotationStore.isLayerVisible(toggled.layerId ?? 'quiz-answers')) {
          queueAnnotationDelta({
            kind: 'pin-toggle',
            slideId,
            itemId,
            revealed: Boolean(toggled.revealed),
            author: 'operator',
          });
        }
        setAnnotationsVersion((v) => v + 1);
      }
    },
    [annotationStore, queueAnnotationDelta]
  );

  const handleRevealAllPins = useCallback(
    (revealed: boolean) => {
      const targetId = activeAnnotationScopeKeyRef.current;
      annotationStore.setAllPinsRevealed(targetId, revealed);
      setAnnotationsVersion((v) => v + 1);
      showToast(revealed ? 'All quiz pins revealed' : 'All quiz pins hidden');
    },
    [annotationStore, showToast]
  );

  const handleCompleteCalibrationLine = useCallback(
    (distPt: number) => {
      if (distPt <= 0 || calibrateTargetMm <= 0) return;
      const nextMmPerPt = calibrateTargetMm / distPt;
      const targetSlideId = activePaneRef.current?.slideId ?? activeSlide.id;
      setCalibrationsBySlide((prev) => ({ ...prev, [targetSlideId]: nextMmPerPt }));
      setAnnotationSettings((prev) => ({ ...prev, mmPerPt: nextMmPerPt, tool: 'ruler' }));
      setCalibratingRuler(false);
      showToast(`Ruler calibrated: ${calibrateTargetMm} mm = ${Math.round(distPt)} pt`);
    },
    [calibrateTargetMm, activeSlide.id, showToast]
  );

  // Cancel smooth camera animation on unmount
  useEffect(() => {
    return () => {
      if (cameraAnimRef.current !== null) {
        cancelAnimationFrame(cameraAnimRef.current);
      }
    };
  }, []);

  const handleToggleZoomOverviewRef = useRef(handleToggleZoomOverview);
  handleToggleZoomOverviewRef.current = handleToggleZoomOverview;
  const handleResetActivePaneZoomRef = useRef(handleResetActivePaneZoom);
  handleResetActivePaneZoomRef.current = handleResetActivePaneZoom;
  const toggleAllPanelsRef = useRef(toggleAllPanels);
  toggleAllPanelsRef.current = toggleAllPanels;

  // Global Mouse4 / Mouse5 / Middle Click prevention & customizable execution
  useEffect(() => {
    const executeAction = (action: MouseButtonAction) => {
      const mp = multiPaneRef.current;
      switch (action) {
        case 'nextSlide':
          if (mp.panes.length > 1) {
            stepPaneSlideRelativeRef.current(mp.activePaneId, 1, false);
          } else {
            stepSlideRelativeRef.current(1);
          }
          break;
        case 'prevSlide':
          if (mp.panes.length > 1) {
            stepPaneSlideRelativeRef.current(mp.activePaneId, -1, false);
          } else {
            stepSlideRelativeRef.current(-1);
          }
          break;
        case 'toggleZoomOverview':
          handleToggleZoomOverviewRef.current();
          break;
        case 'resetZoom':
          handleResetActivePaneZoomRef.current();
          break;
        case 'togglePanels':
          toggleAllPanelsRef.current();
          break;
        case 'toggleSplitView':
          updateSplitCompareRef.current({ active: mp.layout === '1x1' });
          break;
        case 'toggleQuickOverlay': {
          const nextEnabled = !controlsModesRef.current.smartBoard.quickOverlayEnabled;
          const nextCm = patchControlsModes(controlsModesRef.current, {
            smartBoard: { quickOverlayEnabled: nextEnabled },
          });
          controlsModesRef.current = nextCm;
          setControlsModes(nextCm);
          showToast(nextEnabled ? 'Quick Laser / Pen Overlay: ON' : 'Quick Laser / Pen Overlay: OFF');
          break;
        }
        default:
          break;
      }
    };

    const guardExtraButtons = (e: MouseEvent) => {
      const action = resolveMouseButtonAction(e.button, controlsModesRef.current.mouse);
      if (e.button === 3 || e.button === 4) {
        e.preventDefault();
      } else if (e.button === 1 && action !== 'none') {
        e.preventDefault();
      } else {
        return;
      }

      if (e.type !== 'mousedown') return;
      const target = e.target instanceof Element ? e.target : null;
      const paneAttr = target?.closest('[data-pane-id],[data-split-pane]')?.getAttribute('data-pane-id')
        ?? target?.closest('[data-split-pane]')?.getAttribute('data-split-pane');
      if (paneAttr) {
        const mappedId =
          paneAttr === 'primary' ? 'pane-1' : paneAttr === 'compare' ? 'pane-2' : paneAttr;
        applyMultiPaneUpdate((prev) => setActivePane(prev, mappedId));
      }
      if (
        document.querySelector('dialog[open]') ||
        target?.closest('input, textarea, select, [contenteditable="true"], .sf-popover')
      ) {
        return;
      }
      if (action !== 'none') {
        e.stopPropagation();
        executeAction(action);
      }
    };

    window.addEventListener('mousedown', guardExtraButtons, true);
    window.addEventListener('mouseup', guardExtraButtons, true);
    window.addEventListener('auxclick', guardExtraButtons, true);
    return () => {
      window.removeEventListener('mousedown', guardExtraButtons, true);
      window.removeEventListener('mouseup', guardExtraButtons, true);
      window.removeEventListener('auxclick', guardExtraButtons, true);
    };
  }, [applyMultiPaneUpdate, showToast]);

  // Cine stack playback loop (CT/MRI slice stepping)
  useEffect(() => {
    if (!cinePlaying) return;
    if (activeDoc.slides.length <= 1) {
      setCinePlaying(false);
      return;
    }
    const intervalMs = Math.max(55, Math.round(1000 / Math.max(1, cineFps)));
    const id = window.setInterval(() => {
      stepSlideRelativeRef.current(1, true);
      if (!cineLockZoom) {
        applyViewportAndMirror((vp) =>
          fitSlide(vp.viewportWidth, vp.viewportHeight, activeDocRef.current.slideWidth, activeDocRef.current.slideHeight, 32)
        );
      }
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [cinePlaying, cineFps, cineLockZoom, activeDoc.slides.length, applyViewportAndMirror]);

  const handleStartPresentation = useCallback(
    async (fromCurrent: boolean, forcePresenterWorkspace = false) => {
      const startIdx = fromCurrent ? activeSession.activeSlideIndex : 0;
      const strategy = resolvePresentationLaunchStrategy(displays, displayPrefs);

      if (strategy.kind === 'smartboard-standalone' && !forcePresenterWorkspace) {
        handleSelectSlide(startIdx, 'single');
        setMode('smartboard');
        showToast('Smart Board standalone mode active (connect a 2nd display for Dual Presenter View)');
        return;
      }

      const { originalPptxBase64: _omit, ...restDoc } = activeDoc;
      setLiveAudienceDoc(structuredClone(restDoc) as SlideFlowDocument);
      setMode('presenter');
      let audienceConnected = presenterState.audienceConnected;
      if (window.slideflow && strategy.openAudienceWindow) {
        await window.slideflow.openAudienceWindow(displayPrefs.windowedAudience);
        audienceConnected = true;
      }
      setPresenterState((prev) => ({
        ...prev,
        isPresenting: true,
        documentId: activeDoc.id,
        currentSlideIndex: startIdx,
        totalSlides: activeDoc.slides.length,
        outputState: 'normal',
        timerRunning: true,
        audienceConnected,
        hasPendingEdits: false,
      }));
      handleSelectSlide(startIdx, 'single');
    },
    [
      activeSession.activeSlideIndex,
      activeDoc,
      displays,
      displayPrefs,
      presenterState.audienceConnected,
      handleSelectSlide,
      showToast,
    ]
  );

  const handleEndPresentation = useCallback(async () => {
    if (window.slideflow) {
      await window.slideflow.closeAudienceWindow();
    }
    setLiveAudienceDoc(null);
    setPresenterState((prev) => ({
      ...prev,
      isPresenting: false,
      timerRunning: false,
      audienceConnected: false,
      outputState: 'normal',
      hasPendingEdits: false,
    }));
    setMode('reading');
  }, []);

  const handleChangeMode = useCallback(
    (nextMode: AppMode) => {
      if (nextMode === 'presenter') {
        void handleStartPresentation(true, true);
      } else {
        setMode(nextMode);
      }
    },
    [handleStartPresentation]
  );

  // Insert element helpers
  const insertElementOnActiveSlide = useCallback(
    (el: SlideElement, label: string) => {
      commitDocMutation(
        label,
        (doc) => ({
          ...doc,
          slides: doc.slides.map((s, idx) =>
            idx === activeSession.activeSlideIndex ? { ...s, elements: [...s.elements, el], dirty: true } : s
          ),
        }),
        [el.id]
      );
    },
    [commitDocMutation, activeSession.activeSlideIndex]
  );

  const handleInsertMediaFile = useCallback(
    async (file: FileOpenResult) => {
      const info = inferMediaMimeType(file.extension || file.fileName);
      if (!info) {
        showToast(`Unsupported media format: ${file.fileName}`);
        return;
      }
      const assetId = makeId('medasset');
      const w = info.mediaKind === 'video' ? 480 : 340;
      const h = info.mediaKind === 'video' ? 270 : 72;
      commitDocMutation('Insert Media Clip', (doc) => {
        const nextAssets = {
          ...doc.assets,
          [assetId]: {
            id: assetId,
            fileName: file.fileName,
            mimeType: info.mimeType,
            dataBase64: file.base64,
          },
        };
        const mediaEl: MediaElement = {
          id: makeId('med'),
          type: 'media',
          mediaKind: info.mediaKind,
          mediaAssetId: assetId,
          mimeType: info.mimeType,
          loop: info.mediaKind === 'video',
          label: file.fileName,
          name: file.fileName,
          x: Math.round((doc.slideWidth - w) / 2),
          y: Math.round((doc.slideHeight - h) / 2),
          width: w,
          height: h,
          rotation: 0,
          opacity: 1,
        };
        return {
          ...doc,
          assets: nextAssets,
          slides: doc.slides.map((s, idx) =>
            idx === activeSession.activeSlideIndex
              ? { ...s, elements: [...s.elements, mediaEl], dirty: true }
              : s
          ),
        };
      });
      showToast(`Inserted ${info.mediaKind}: ${file.fileName}`);
    },
    [activeSession.activeSlideIndex, commitDocMutation, showToast]
  );

  const handleInsertImageFile = useCallback(
    async (file: FileOpenResult, replaceElementId?: string) => {
      const ext = file.extension.toLowerCase();
      const mimeMap: Record<string, string> = {
        png: 'image/png',
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        svg: 'image/svg+xml',
        webp: 'image/webp',
        gif: 'image/gif',
      };
      const mimeType = mimeMap[ext] ?? 'image/png';
      const assetId = makeId('asset');

      // Measure natural dimensions
      const dims = await new Promise<{ w: number; h: number }>((resolve) => {
        const img = new Image();
        img.onload = () => resolve({ w: img.naturalWidth || 320, h: img.naturalHeight || 200 });
        img.onerror = () => resolve({ w: 320, h: 200 });
        img.src = `data:${mimeType};base64,${file.base64}`;
      });

      const scale = Math.min(1, 360 / Math.max(dims.w, dims.h));
      const w = Math.max(60, Math.round(dims.w * scale));
      const h = Math.max(40, Math.round(dims.h * scale));

      commitDocMutation(
        replaceElementId ? 'Replace Image' : 'Insert Image',
        (doc) => {
          const nextAssets = {
            ...doc.assets,
            [assetId]: {
              id: assetId,
              fileName: file.fileName,
              mimeType,
              dataBase64: file.base64,
              width: dims.w,
              height: dims.h,
            },
          };
          const nextSlides = doc.slides.map((s, idx) => {
            if (idx !== activeSession.activeSlideIndex) return s;
            if (replaceElementId) {
              return {
                ...s,
                elements: s.elements.map((el) =>
                  el.id === replaceElementId && el.type === 'image'
                    ? { ...el, assetId, mimeType, naturalWidth: dims.w, naturalHeight: dims.h }
                    : el
                ),
                dirty: true,
              };
            }
            const imgEl: ImageElement = {
              id: makeId('img'),
              type: 'image',
              name: file.fileName,
              x: Math.round((doc.slideWidth - w) / 2),
              y: Math.round((doc.slideHeight - h) / 2),
              width: w,
              height: h,
              rotation: 0,
              opacity: 1,
              assetId,
              mimeType,
              naturalWidth: dims.w,
              naturalHeight: dims.h,
              crop: { top: 0, right: 0, bottom: 0, left: 0 },
              flipH: false,
              flipV: false,
              lockAspectRatio: true,
            };
            return { ...s, elements: [...s.elements, imgEl], dirty: true };
          });
          return { ...doc, assets: nextAssets, slides: nextSlides };
        }
      );
    },
    [commitDocMutation, activeSession.activeSlideIndex]
  );

  // Layout-independent editable global keyboard shortcuts
  useEffect(() => {
    const isEditableTarget = (target: EventTarget | null) =>
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement ||
      (target instanceof HTMLElement && target.isContentEditable);

    const customMap = settings.customShortcuts;
    const hit = (e: KeyboardEvent, id: Parameters<typeof matchesAction>[1]) =>
      matchesAction(e, id, keymap, customMap);

    const onPointerDownWindow = () => {
      lastUserInteractionAtRef.current = Date.now();
      dicomWorkerPool.notifyUserInteraction(120);
      if (spaceHeldRef.current) {
        spaceUsedForPanRef.current = true;
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      lastUserInteractionAtRef.current = Date.now();
      dicomWorkerPool.notifyUserInteraction(120);
      const anyModalOpen =
        shortcutsOpen ||
        exportOpen ||
        displaysOpen ||
        settingsOpen ||
        warningsOpen ||
        helpOpen ||
        Boolean(activeTourId) ||
        recoveryEntries.length > 0;
      if (e.key === 'F1' && !activeTourId && recoveryEntries.length === 0) {
        e.preventDefault();
        setHelpSection('onboarding');
        setHelpOpen((prev) => !prev);
        return;
      }
      if (hit(e, 'findInPresentation') && !anyModalOpen) {
        e.preventDefault();
        setSearchBarOpen(true);
        setSearchFocusTrigger((v) => v + 1);
        return;
      }
      if (e.defaultPrevented) {
        return;
      }
      if (isEditableTarget(e.target)) {
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === 'Escape' && !mod && slideBrowserOpen && !anyModalOpen) {
        e.preventDefault();
        setSlideBrowserOpen(false);
        return;
      }
      if (e.key === 'Escape' && !mod && searchBarOpen && !anyModalOpen) {
        e.preventDefault();
        setSearchBarOpen(false);
        return;
      }
      if (hit(e, 'openSlideBrowser') && !anyModalOpen) {
        e.preventDefault();
        setSlideBrowserOpen((v) => !v);
        return;
      }

      if ((hit(e, 'openShortcuts') || (!mod && e.key === '?')) && !helpOpen && !activeTourId && recoveryEntries.length === 0) {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
        return;
      }
      if (anyModalOpen) {
        return;
      }

      if (hit(e, 'undo')) {
        e.preventDefault();
        const scopeKey = activeAnnotationScopeKeyRef.current;
        if (mode === 'edit') {
          handleUndo();
        } else if (presenterState.audienceConnected) {
          if (annotationStore.canUndoForOwner('operator', scopeKey)) {
            annotationStore.undoForOwner('operator', scopeKey);
            setAnnotationsVersion((v) => v + 1);
          } else {
            handleUndo();
          }
        } else if (annotationStore.canUndo(scopeKey)) {
          annotationStore.undo(scopeKey);
          setAnnotationsVersion((v) => v + 1);
        } else {
          handleUndo();
        }
        return;
      }
      if (hit(e, 'redo')) {
        e.preventDefault();
        const scopeKey = activeAnnotationScopeKeyRef.current;
        if (mode === 'edit') {
          handleRedo();
        } else if (presenterState.audienceConnected) {
          if (annotationStore.canRedoForOwner('operator', scopeKey)) {
            annotationStore.redoForOwner('operator', scopeKey);
            setAnnotationsVersion((v) => v + 1);
          } else {
            handleRedo();
          }
        } else if (annotationStore.canRedo(scopeKey)) {
          annotationStore.redo(scopeKey);
          setAnnotationsVersion((v) => v + 1);
        } else {
          handleRedo();
        }
        return;
      }
      if (hit(e, 'newDeck')) {
        e.preventDefault();
        handleNewBlankDoc();
        return;
      }
      if (mod && e.shiftKey && e.code === 'KeyS') {
        e.preventDefault();
        void handleSaveAs();
        return;
      }
      if (hit(e, 'saveFile')) {
        e.preventDefault();
        void handleSave();
        return;
      }
      if (hit(e, 'openFile')) {
        e.preventDefault();
        void handleOpenFileDialog();
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && e.code === 'KeyP') {
        e.preventDefault();
        void window.slideflow?.printCurrentWindow();
        return;
      }
      if (hit(e, 'toggleLeftPanel')) {
        e.preventDefault();
        if (mode === 'presenter') setPresenterLeftOpen((v) => !v);
        else if (mode !== 'smartboard') setLeftPanelOpen((v) => !v);
        return;
      }
      if (hit(e, 'toggleRightPanel')) {
        e.preventDefault();
        if (mode === 'presenter') setPresenterRightOpen((v) => !v);
        else if (mode !== 'smartboard') setRightPanelOpen((v) => !v);
        return;
      }
      if (hit(e, 'toggleShortcutHints')) {
        e.preventDefault();
        toggleShortcutHints();
        return;
      }
      if (hit(e, 'toggleMirror')) {
        e.preventDefault();
        toggleMirrorMode();
        return;
      }
      if (hit(e, 'toggleFavoriteSlide')) {
        e.preventDefault();
        toggleFavoriteSlide(activeSlide.id);
        return;
      }
      if (hit(e, 'toggleAudienceBox') && mode === 'presenter') {
        e.preventDefault();
        toggleAudienceBox();
        return;
      }
      if (hit(e, 'startPresenter')) {
        e.preventDefault();
        if (mode !== 'presenter') {
          void handleStartPresentation(e.code === 'F5' ? e.shiftKey : true);
        }
        return;
      }
      if (hit(e, 'toggleAllPanels') && mode !== 'smartboard') {
        if (!(mode === 'edit' && mod)) {
          e.preventDefault();
          toggleAllPanels();
          return;
        }
      }

      // Zoom presets
      if (hit(e, 'zoom100')) {
        e.preventDefault();
        applyActivePaneZoom((vp, sw, sh) => actualSize(vp.viewportWidth, vp.viewportHeight, sw, sh));
        return;
      }
      if (hit(e, 'zoom200')) {
        e.preventDefault();
        applyViewportAndMirror((vp) => zoomAtPoint(vp, 2, vp.viewportWidth / 2, vp.viewportHeight / 2));
        return;
      }
      if (hit(e, 'zoom400')) {
        e.preventDefault();
        applyViewportAndMirror((vp) => zoomAtPoint(vp, 4, vp.viewportWidth / 2, vp.viewportHeight / 2));
        return;
      }

      // Magnifier Zoom & Pointer Size (also before general zoomIn/zoomOut so Shift+= raises loupe zoom cleanly)
      if (mode !== 'edit') {
        if (hit(e, 'magnifierZoomUp')) {
          e.preventDefault();
          adjustMagnifierZoom(0.5);
          return;
        }
        if (hit(e, 'magnifierZoomDown')) {
          e.preventDefault();
          adjustMagnifierZoom(-0.5);
          return;
        }
        if (hit(e, 'pointerSizeUp')) {
          e.preventDefault();
          adjustPointerSize(14);
          return;
        }
        if (hit(e, 'pointerSizeDown')) {
          e.preventDefault();
          adjustPointerSize(-14);
          return;
        }
      }

      if ((mod || mode !== 'edit') && hit(e, 'zoomIn')) {
        e.preventDefault();
        applyViewportAndMirror((vp) => zoomAtPoint(vp, stepZoomPreset(vp.zoom, 'in'), vp.viewportWidth / 2, vp.viewportHeight / 2));
        return;
      }
      if ((mod || mode !== 'edit') && hit(e, 'zoomOut')) {
        e.preventDefault();
        applyViewportAndMirror((vp) => zoomAtPoint(vp, stepZoomPreset(vp.zoom, 'out'), vp.viewportWidth / 2, vp.viewportHeight / 2));
        return;
      }
      if ((mod || mode !== 'edit') && hit(e, 'zoomFit')) {
        e.preventDefault();
        applyActivePaneZoom((vp, sw, sh) => fitSlide(vp.viewportWidth, vp.viewportHeight, sw, sh, 32));
        return;
      }

      if (mode === 'edit') {
        if (!mod && e.code === 'Escape') {
          if (editTool !== 'select') {
            setEditTool('select');
          } else if (activeSession.selectedElementIds.length > 0) {
            updateActiveSession((sess) => ({ ...sess, selectedElementIds: [] }));
          }
          return;
        }
        if (mod && e.code === 'KeyA') {
          e.preventDefault();
          updateActiveSession((sess) => ({ ...sess, selectedElementIds: activeSlide.elements.map((el) => el.id) }));
          return;
        }
        if (mod && e.code === 'KeyC' && selectedElements.length > 0) {
          e.preventDefault();
          setElementClipboard(structuredClone(selectedElements));
          return;
        }
        if (mod && e.code === 'KeyV' && elementClipboard.length > 0) {
          e.preventDefault();
          const pasted = elementClipboard.map((el) => cloneElementWithNewIds(el, 20));
          commitDocMutation(
            'Paste Objects',
            (doc) => ({
              ...doc,
              slides: doc.slides.map((s, idx) =>
                idx === activeSession.activeSlideIndex ? { ...s, elements: [...s.elements, ...pasted], dirty: true } : s
              ),
            }),
            pasted.map((p) => p.id)
          );
          return;
        }
        if (mod && e.code === 'KeyD' && selectedElements.length > 0) {
          e.preventDefault();
          const dups = selectedElements.map((el) => cloneElementWithNewIds(el, 20));
          commitDocMutation(
            'Duplicate Objects',
            (doc) => ({
              ...doc,
              slides: doc.slides.map((s, idx) =>
                idx === activeSession.activeSlideIndex ? { ...s, elements: [...s.elements, ...dups], dirty: true } : s
              ),
            }),
            dups.map((p) => p.id)
          );
          return;
        }
        if (mod && e.code === 'KeyG') {
          e.preventDefault();
          if (e.shiftKey) {
            const res = ungroupSelectedElements(activeSlide.elements, activeSession.selectedElementIds);
            if (res.ungroupedIds.length > 0) {
              commitDocMutation(
                'Ungroup',
                (doc) => ({
                  ...doc,
                  slides: doc.slides.map((s, i) => (i === activeSession.activeSlideIndex ? { ...s, elements: res.elements, dirty: true } : s)),
                }),
                res.ungroupedIds
              );
            }
          } else {
            const res = groupSelectedElements(activeSlide.elements, activeSession.selectedElementIds);
            if (res.groupId) {
              commitDocMutation(
                'Group Objects',
                (doc) => ({
                  ...doc,
                  slides: doc.slides.map((s, i) => (i === activeSession.activeSlideIndex ? { ...s, elements: res.elements, dirty: true } : s)),
                }),
                [res.groupId]
              );
            }
          }
          return;
        }
        if ((e.code === 'Delete' || e.code === 'Backspace') && activeSession.selectedElementIds.length > 0) {
          e.preventDefault();
          const selSet = new Set(activeSession.selectedElementIds);
          commitDocMutation(
            'Delete Objects',
            (doc) => ({
              ...doc,
              slides: doc.slides.map((s, idx) =>
                idx === activeSession.activeSlideIndex
                  ? { ...s, elements: s.elements.filter((el) => !selSet.has(el.id) || el.locked), dirty: true }
                  : s
              ),
            }),
            []
          );
          return;
        }
        if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.code) && activeSession.selectedElementIds.length > 0) {
          e.preventDefault();
          const step = e.shiftKey ? 10 : 1;
          const dx = e.code === 'ArrowLeft' ? -step : e.code === 'ArrowRight' ? step : 0;
          const dy = e.code === 'ArrowUp' ? -step : e.code === 'ArrowDown' ? step : 0;
          commitDocMutation('Nudge Object', (doc) => ({
            ...doc,
            slides: doc.slides.map((s, idx) =>
              idx === activeSession.activeSlideIndex
                ? {
                    ...s,
                    elements: s.elements.map((el) =>
                      activeSession.selectedElementIds.includes(el.id) && !el.locked
                        ? translateElement(el, dx, dy)
                        : el
                    ),
                    dirty: true,
                  }
                : s
            ),
          }));
          return;
        }
      } else {
        // Space tap advances slide (never hijack focused buttons or media transport controls); holding Space+Drag pans
        if (!mod && !e.altKey && (e.code === 'Space' || e.key === ' ')) {
          const tgt = e.target as Element | null;
          if (tgt instanceof HTMLButtonElement || tgt?.closest('[data-media-transport="1"]')) {
            return;
          }
          e.preventDefault();
          if (!e.repeat) {
            spaceHeldRef.current = true;
            spaceUsedForPanRef.current = false;
          }
          return;
        }
        if (hit(e, 'toggleToolbar')) {
          e.preventDefault();
          setToolbarVisible((v) => !v);
          return;
        }

        // Slide navigation (Reading / Presenter / SmartBoard + clickers)
        if (hit(e, 'slideNext')) {
          e.preventDefault();
          if (multiPaneRef.current.panes.length > 1) {
            stepPaneSlideRelative(multiPaneRef.current.activePaneId, 1, false);
          } else {
            stepSlideRelative(1);
          }
          return;
        }
        if (hit(e, 'slidePrev')) {
          e.preventDefault();
          if (multiPaneRef.current.panes.length > 1) {
            stepPaneSlideRelative(multiPaneRef.current.activePaneId, -1, false);
          } else {
            stepSlideRelative(-1);
          }
          return;
        }
        if (hit(e, 'slideFirst')) {
          e.preventDefault();
          if (multiPaneRef.current.panes.length > 1) {
            handlePaneSelectSlide(multiPaneRef.current.activePaneId, 0);
          } else {
            handleSelectSlide(0, 'single');
          }
          return;
        }
        if (hit(e, 'slideLast')) {
          e.preventDefault();
          if (multiPaneRef.current.panes.length > 1) {
            const p = activePaneRef.current;
            const d = resolveDocFromRef(p.documentId);
            handlePaneSelectSlide(p.paneId, d.slides.length - 1);
          } else {
            handleSelectSlide(activeDoc.slides.length - 1, 'single');
          }
          return;
        }

        // Esc cancels active overlay (calibration -> whiteboard -> black/white/frozen screen -> pointer/tool)
        if (!mod && !e.altKey && !e.shiftKey && e.code === 'Escape') {
          if (calibratingRuler) {
            e.preventDefault();
            setCalibratingRuler(false);
            showToast('Cancelled ruler calibration');
            return;
          }
          if (whiteboard.active) {
            e.preventDefault();
            setWhiteboard((w) => ({ ...w, active: false }));
            showToast('Returned to Slide');
            return;
          }
          if (mode === 'presenter' && presenterState.outputState !== 'normal') {
            e.preventDefault();
            setPresenterState((p) => ({ ...p, outputState: 'normal' }));
            showToast('Audience Screen: Normal');
            return;
          }
        }

        // Annotation, Loupe & Illuminated Focus Masks
        if (hit(e, 'toolPan')) {
          e.preventDefault();
          setToolAndClearPointers('pan');
          return;
        }
        if (hit(e, 'toolSelect')) {
          e.preventDefault();
          setToolAndClearPointers('select');
          return;
        }
        if (hit(e, 'toolLaser')) {
          e.preventDefault();
          setToolAndClearPointers('laser');
          return;
        }
        if (hit(e, 'toolSpotlight')) {
          e.preventDefault();
          setToolAndClearPointers('spotlight');
          return;
        }
        if (hit(e, 'toolMagnifier')) {
          e.preventDefault();
          setToolAndClearPointers('magnifier');
          return;
        }
        if (hit(e, 'toolFocusCircle')) {
          e.preventDefault();
          setToolAndClearPointers('focusCircle');
          return;
        }
        if (hit(e, 'toolFocusRect')) {
          e.preventDefault();
          setToolAndClearPointers('focusRect');
          return;
        }
        if (hit(e, 'toolFocusFreehand')) {
          e.preventDefault();
          setToolAndClearPointers('focusFreehand');
          return;
        }
        if (hit(e, 'toolPen')) {
          e.preventDefault();
          setToolAndClearPointers('pen');
          return;
        }
        if (hit(e, 'toolHighlighter')) {
          e.preventDefault();
          setToolAndClearPointers('highlighter');
          return;
        }
        if (hit(e, 'toolArrow')) {
          e.preventDefault();
          setToolAndClearPointers('arrow');
          return;
        }
        if (hit(e, 'toolEraser')) {
          e.preventDefault();
          setToolAndClearPointers('eraser');
          return;
        }
        if (hit(e, 'toolRuler')) {
          e.preventDefault();
          setToolAndClearPointers('ruler');
          return;
        }
        if (hit(e, 'toolAngle')) {
          e.preventDefault();
          setToolAndClearPointers('angle');
          return;
        }
        if (hit(e, 'toolPin')) {
          e.preventDefault();
          setToolAndClearPointers('pin');
          return;
        }
        if (hit(e, 'toggleBeforeAfter')) {
          e.preventDefault();
          toggleAnnotationsVisible();
          return;
        }
        if (hit(e, 'toggleWhiteboard')) {
          e.preventDefault();
          toggleWhiteboard();
          return;
        }
        if (hit(e, 'toggleSplitCompare')) {
          e.preventDefault();
          updateSplitCompare({ active: !splitCompare.active });
          return;
        }
        if (hit(e, 'toggleCinePlay')) {
          e.preventDefault();
          setCinePlaying((p) => !p);
          return;
        }
        if (hit(e, 'saveCameraView1')) {
          e.preventDefault();
          saveCameraBookmark(1);
          return;
        }
        if (hit(e, 'saveCameraView2')) {
          e.preventDefault();
          saveCameraBookmark(2);
          return;
        }
        if (hit(e, 'saveCameraView3')) {
          e.preventDefault();
          saveCameraBookmark(3);
          return;
        }
        if (hit(e, 'saveCameraView4')) {
          e.preventDefault();
          saveCameraBookmark(4);
          return;
        }
        if (hit(e, 'cameraView1')) {
          e.preventDefault();
          jumpCameraBookmark(1);
          return;
        }
        if (hit(e, 'cameraView2')) {
          e.preventDefault();
          jumpCameraBookmark(2);
          return;
        }
        if (hit(e, 'cameraView3')) {
          e.preventDefault();
          jumpCameraBookmark(3);
          return;
        }
        if (hit(e, 'cameraView4')) {
          e.preventDefault();
          jumpCameraBookmark(4);
          return;
        }
        if (hit(e, 'clearAnnotations')) {
          e.preventDefault();
          annotationStore.clearSlide(activeAnnotationScopeKeyRef.current);
          setAnnotationsVersion((v) => v + 1);
          showToast(whiteboard.active ? 'Cleared whiteboard ink' : 'Cleared active pane annotations');
          return;
        }

        // CT/MRI Radiology Window/Level & Presets
        if (hit(e, 'radNormal')) {
          e.preventDefault();
          applyActivePaneRadiologyFilter({ brightness: 1, contrast: 1, invert: false, grayscale: false });
          showToast('CT/MRI: Normal');
          return;
        }
        if (hit(e, 'radLung')) {
          e.preventDefault();
          applyActivePaneRadiologyFilter({ brightness: 1.15, contrast: 1.75, invert: false, grayscale: true });
          showToast('CT/MRI: Lung Window');
          return;
        }
        if (hit(e, 'radBone')) {
          e.preventDefault();
          applyActivePaneRadiologyFilter({ brightness: 0.9, contrast: 2.1, invert: false, grayscale: true });
          showToast('CT/MRI: Bone Window');
          return;
        }
        if (hit(e, 'radBrain')) {
          e.preventDefault();
          applyActivePaneRadiologyFilter({ brightness: 1.05, contrast: 1.45, invert: false, grayscale: true });
          showToast('CT/MRI: Brain Window');
          return;
        }
        if (hit(e, 'radInvert')) {
          e.preventDefault();
          applyActivePaneRadiologyFilter((f) => ({ ...f, invert: !f.invert }));
          return;
        }
        if (hit(e, 'radGrayscale')) {
          e.preventDefault();
          applyActivePaneRadiologyFilter((f) => ({ ...f, grayscale: !f.grayscale }));
          return;
        }
        if (hit(e, 'radContrastDown')) {
          e.preventDefault();
          applyActivePaneRadiologyFilter((f) => ({ ...f, contrast: Math.max(0.3, Math.round((f.contrast - 0.1) * 100) / 100) }));
          return;
        }
        if (hit(e, 'radContrastUp')) {
          e.preventDefault();
          applyActivePaneRadiologyFilter((f) => ({ ...f, contrast: Math.min(3.0, Math.round((f.contrast + 0.1) * 100) / 100) }));
          return;
        }
        if (hit(e, 'radBrightnessDown')) {
          e.preventDefault();
          applyActivePaneRadiologyFilter((f) => ({ ...f, brightness: Math.max(0.3, Math.round((f.brightness - 0.1) * 100) / 100) }));
          return;
        }
        if (hit(e, 'radBrightnessUp')) {
          e.preventDefault();
          applyActivePaneRadiologyFilter((f) => ({ ...f, brightness: Math.min(2.5, Math.round((f.brightness + 0.1) * 100) / 100) }));
          return;
        }
        if (hit(e, 'radReset')) {
          e.preventDefault();
          applyActivePaneRadiologyFilter(DEFAULT_RADIOLOGY_FILTER);
          showToast('CT/MRI Filter Reset');
          return;
        }

        // Presenter output controls
        if (mode === 'presenter') {
          if (hit(e, 'outputBlack')) {
            e.preventDefault();
            setPresenterState((p) => ({ ...p, outputState: p.outputState === 'black' ? 'normal' : 'black' }));
            return;
          }
          if (hit(e, 'outputWhite')) {
            e.preventDefault();
            setPresenterState((p) => ({ ...p, outputState: p.outputState === 'white' ? 'normal' : 'white' }));
            return;
          }
          if (hit(e, 'outputFreeze')) {
            e.preventDefault();
            setPresenterState((p) => ({ ...p, outputState: p.outputState === 'frozen' ? 'normal' : 'frozen' }));
            return;
          }
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.key === ' ') {
        const tgt = e.target as Element | null;
        const blockedByMediaOrButton =
          tgt instanceof HTMLButtonElement || Boolean(tgt?.closest('[data-media-transport="1"]'));
        const shouldAdvance =
          spaceHeldRef.current &&
          !spaceUsedForPanRef.current &&
          !blockedByMediaOrButton &&
          mode !== 'edit' &&
          !e.metaKey &&
          !e.ctrlKey &&
          !shortcutsOpen &&
          !exportOpen &&
          !displaysOpen &&
          !settingsOpen &&
          !warningsOpen &&
          !helpOpen &&
          !activeTourId &&
          recoveryEntries.length === 0 &&
          !isEditableTarget(e.target);
        spaceHeldRef.current = false;
        spaceUsedForPanRef.current = false;
        if (shouldAdvance) {
          if (multiPaneRef.current.panes.length > 1) {
            stepPaneSlideRelative(multiPaneRef.current.activePaneId, 1, false);
          } else {
            stepSlideRelative(1);
          }
        }
      }
    };

    window.addEventListener('pointerdown', onPointerDownWindow, { capture: true });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('pointerdown', onPointerDownWindow, { capture: true });
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [
    mode,
    editTool,
    keymap,
    settings.customShortcuts,
    shortcutsOpen,
    exportOpen,
    displaysOpen,
    settingsOpen,
    warningsOpen,
    helpOpen,
    activeTourId,
    recoveryEntries.length,
    searchBarOpen,
    slideBrowserOpen,
    activeDoc,
    activeSlide,
    activeSession,
    selectedElements,
    elementClipboard,
    annotationStore,
    handleUndo,
    handleRedo,
    handleSave,
    handleSaveAs,
    handleOpenFileDialog,
    handleNewBlankDoc,
    handleStartPresentation,
    handleSelectSlide,
    stepSlideRelative,
    handlePaneSelectSlide,
    stepPaneSlideRelative,
    resolveDocFromRef,
    updateActiveSession,
    commitDocMutation,
    applyViewportAndMirror,
    applyActivePaneZoom,
    applyActivePaneRadiologyFilter,
    toggleAllPanels,
    toggleMirrorMode,
    toggleShortcutHints,
    toggleAudienceBox,
    adjustPointerSize,
    adjustMagnifierZoom,
    setToolAndClearPointers,
    toggleAnnotationsVisible,
    toggleFavoriteSlide,
    toggleWhiteboard,
    updateSplitCompare,
    splitCompare.active,
    whiteboard.active,
    calibratingRuler,
    presenterState.outputState,
    saveCameraBookmark,
    jumpCameraBookmark,
    showToast,
  ]);

  // Drag-and-drop presentations or images directly into SlideFlow Studio
  const handleDropOnApp = useCallback(
    async (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      const files = [...e.dataTransfer.files];
      const dicomDropFiles = new Map<string, File>();
      const dicomManifest: Array<{ fileName: string; sizeBytes: number }> = [];
      for (const f of files) {
        const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
        let isDicomFile = ['dcm', 'dicom', 'ima'].includes(ext);
        if (!isDicomFile) {
          const head = new Uint8Array(await f.slice(0, 132).arrayBuffer());
          isDicomFile = isDicomMagic(head);
        }
        if (isDicomFile) {
          let uniqueName = f.name;
          let dupIdx = 1;
          while (dicomDropFiles.has(uniqueName)) {
            uniqueName = `${dupIdx++}_${f.name}`;
          }
          dicomDropFiles.set(uniqueName, f);
          dicomManifest.push({ fileName: uniqueName, sizeBytes: f.size });
          continue;
        }
        const buf = new Uint8Array(await f.arrayBuffer());
        if (['pptx', 'pptm', 'ppsx', 'ppt', 'pdf'].includes(ext) || Boolean(inferMediaMimeType(ext))) {
          const parsed = await loadDocumentFromBytes(buf, { fileName: f.name, extension: ext });
          setSessions((prev) => [
            ...prev,
            {
              doc: parsed,
              history: new HistoryManager(),
              activeSlideIndex: 0,
              selectedSlideIds: parsed.slides[0] ? [parsed.slides[0].id] : [],
              selectedElementIds: [],
            },
          ]);
          setActiveDocId(parsed.id);
          syncSessionSwitch(parsed, 0);
        } else if (mode === 'edit' && ['png', 'jpg', 'jpeg', 'svg', 'webp', 'gif'].includes(ext)) {
          await handleInsertImageFile({
            filePath: '',
            fileName: f.name,
            extension: ext,
            base64: uint8ArrayToBase64(buf),
            sizeBytes: buf.byteLength,
          });
        }
      }
      if (dicomManifest.length > 0) {
        try {
          const firstName = dicomManifest[0].fileName;
          const parsed = await loadDicomStudyFromSource({
            title: dicomManifest.length === 1 ? firstName : `DICOM Drop (${dicomManifest.length} files)`,
            fileManifest: dicomManifest,
            sourceKind: 'blob-backed',
            readFileBytes: async (fileName) => {
              const fileObj = dicomDropFiles.get(fileName);
              if (!fileObj) return null;
              return new Uint8Array(await fileObj.arrayBuffer());
            },
            onRelease: () => {
              dicomDropFiles.clear();
            },
          });
          setSessions((prev) => [
            ...prev,
            {
              doc: parsed,
              history: new HistoryManager(),
              activeSlideIndex: 0,
              selectedSlideIds: parsed.slides[0] ? [parsed.slides[0].id] : [],
              selectedElementIds: [],
            },
          ]);
          setActiveDocId(parsed.id);
          syncSessionSwitch(parsed, 0);
          showToast(`Loaded DICOM ${parsed.slides.length} slice(s)`);
        } catch (err) {
          dicomDropFiles.clear();
          showToast(`Failed to open dropped DICOM: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    },
    [mode, handleInsertImageFile, syncSessionSwitch, showToast]
  );

  // Export handler
  const handleExecuteExport = useCallback(
    async (opts: {
      format: 'pdf' | 'png' | 'jpeg';
      scope: 'all' | 'current' | 'selected' | 'favorites';
      scaleFactor: number;
      includeAnnotations: boolean;
      layout?: 'standard' | 'handout';
    }) => {
      const indices =
        opts.scope === 'current'
          ? [activeSession.activeSlideIndex]
          : opts.scope === 'selected'
          ? activeDoc.slides
              .map((s, idx) => (activeSession.selectedSlideIds.includes(s.id) ? idx : -1))
              .filter((i) => i >= 0)
          : opts.scope === 'favorites'
          ? activeDoc.slides
              .map((s, idx) => (activeDoc.favorites.includes(s.id) ? idx : -1))
              .filter((i) => i >= 0)
          : activeDoc.slides.map((_, idx) => idx);

      if (indices.length === 0) {
        showToast('No matching slides to export (check Favorites or Selection).');
        return;
      }

      try {
        if (opts.format === 'pdf') {
          const bytes = await exportSlidesToPdfBytes(activeDoc, {
            slideIndices: indices,
            scaleFactor: opts.scaleFactor,
            includeAnnotations: opts.includeAnnotations,
            annotationsBySlide: mergePaneAnnotationsForExport(annotationStore.getVisibleAll(), activeDoc),
            visibleLayerIds,
            layout: opts.layout ?? 'standard',
            radiologyFilter,
            dicomWindowLevel,
          });
          if (window.slideflow) {
            const out = await window.slideflow.saveFileDialog({
              defaultPath: `${activeDoc.title}${opts.layout === 'handout' ? '_handout' : ''}.pdf`,
              base64: uint8ArrayToBase64(bytes),
              filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
            });
            if (out) {
              showToast(
                `Exported ${opts.layout === 'handout' ? 'Study Handout PDF' : 'PDF'} (${indices.length} slide${indices.length === 1 ? '' : 's'})`
              );
            }
          }
        } else {
          const needsBatchPdfLease =
            activeDoc.sourceFormat === 'pdf' &&
            indices.some((idx) => Boolean(activeDoc.slides[idx]?.pdfPageIndex));
          const batchPdfLease = needsBatchPdfLease ? acquirePdfLease(activeDoc.id, 'export-batch') : null;
          if (needsBatchPdfLease && !batchPdfLease) {
            throw new Error('PDF resources are unavailable or have been released for export');
          }
          let exportedCount = 0;
          try {
            for (const idx of indices) {
              const slide = activeDoc.slides[idx];
              const bytes = await exportSlideToImageBytes(
                activeDoc,
                idx,
                opts.format,
                opts.scaleFactor,
                opts.includeAnnotations ? mergePaneAnnotationsForExport(annotationStore.getVisibleAll(), activeDoc)[slide.id] : undefined,
                { pdfBundle: batchPdfLease?.bundle, radiologyFilter, visibleLayerIds, dicomWindowLevel }
              );
              if (window.slideflow) {
                const out = await window.slideflow.saveFileDialog({
                  defaultPath: `${activeDoc.title}_slide_${idx + 1}.${opts.format === 'jpeg' ? 'jpg' : 'png'}`,
                  base64: uint8ArrayToBase64(bytes),
                  filters: [{ name: opts.format.toUpperCase(), extensions: [opts.format === 'jpeg' ? 'jpg' : 'png'] }],
                });
                if (out) exportedCount += 1;
              }
            }
            if (exportedCount > 0) {
              showToast(`Exported ${exportedCount} ${opts.format.toUpperCase()} image(s)`);
            }
          } finally {
            await batchPdfLease?.release();
          }
        }
      } catch (err) {
        showToast(formatFileWriteErrorMessage(err, { action: 'export', fileName: activeDoc.title }), 6500);
      }
    },
    [activeDoc, activeSession, annotationStore, dicomWindowLevel, radiologyFilter, showToast, visibleLayerIds]
  );

  return (
    <div
      className={controlsModes.smartBoard.largeTouchUi ? 'sf-large-touch-ui' : undefined}
      data-studio-doc-id={activeDoc.id}
      data-studio-slide-count={activeDoc.slides.length}
      data-audience-dicom-phase={audienceDicomSyncStatus?.phase ?? 'idle'}
      onDragOver={(e) => e.preventDefault()}
      onDrop={handleDropOnApp}
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '100vw',
        height: '100vh',
        background: 'var(--bg-app)',
        color: 'var(--text-primary)',
        overflow: 'hidden',
      }}
    >
      <TopBar
        openDocs={sessions.map((s) => s.doc)}
        activeDoc={activeDoc}
        mode={mode}
        theme={settings.theme}
        isPresenting={presenterState.isPresenting}
        hasPendingEdits={presenterState.hasPendingEdits}
        canUndo={activeSession.history.canUndo}
        canRedo={activeSession.history.canRedo}
        undoLabel={activeSession.history.undoLabel}
        redoLabel={activeSession.history.redoLabel}
        editTool={editTool}
        gridSettings={settings.grid}
        recentFiles={settings.recentFiles}
        sampleFiles={sampleFiles}
        hasSelectedElements={selectedElements.length > 0}
        canGroup={selectedElements.length >= 2}
        canUngroup={selectedElements.some((el) => el.type === 'group')}
        canDistribute={selectedElements.length >= 3}
        onSelectDocTab={(id) => {
          setActiveDocId(id);
          const found = sessions.find((s) => s.doc.id === id);
          if (found) {
            syncSessionSwitch(found.doc, found.activeSlideIndex);
          }
        }}
        onCloseDocTab={(id) => {
          if (sessions.length <= 1) return;
          const closingSession = sessions.find((s) => s.doc.id === id);
          const remaining = sessions.filter((s) => s.doc.id !== id);
          setSessions(remaining);
          pruneDocumentMediaStates(id);
          if (closingSession) {
            releaseDocRuntimeResources(closingSession.doc);
          } else {
            sharedThumbnailService.invalidateDoc(id);
          }
          if (closingSession?.doc.fileToken) {
            void window.slideflow?.revokeFileCapability(closingSession.doc.fileToken);
          }
          delete dicomStudyTokensRef.current[id];
          lastAutosavedRevRef.current.delete(id);
          void window.slideflow?.clearRecovery(id);

          const closedSlideIds = new Set(closingSession?.doc.slides.map((s) => s.id) ?? []);
          if (annotationStore.pruneDocument(id, closedSlideIds)) {
            setAnnotationsVersion((v) => v + 1);
          }
          const matchesClosedScopeKey = (scopeKey: string): boolean => {
            if (closedSlideIds.has(scopeKey)) return true;
            const parsed = parsePaneAnnotationScopeKey(scopeKey);
            return parsed.isPaneScoped && (parsed.documentId === id || closedSlideIds.has(parsed.slideId));
          };
          setQuickInkBySlide((prev) => {
            const next: typeof prev = {};
            let pruned = false;
            for (const [k, val] of Object.entries(prev)) {
              if (matchesClosedScopeKey(k)) pruned = true;
              else next[k] = val;
            }
            return pruned ? next : prev;
          });
          if (closedSlideIds.size > 0) {
            setCameraBookmarksBySlide((prev) => {
              const next: typeof prev = {};
              let pruned = false;
              for (const [k, val] of Object.entries(prev)) {
                if (closedSlideIds.has(k)) pruned = true;
                else next[k] = val;
              }
              return pruned ? next : prev;
            });
            setCalibrationsBySlide((prev) => {
              const next: typeof prev = {};
              let pruned = false;
              for (const [k, val] of Object.entries(prev)) {
                if (closedSlideIds.has(k)) pruned = true;
                else next[k] = val;
              }
              return pruned ? next : prev;
            });
          }

          const fallbackDoc = remaining[0].doc;
          if (liveAudienceDoc?.id === id) {
            const replacementDoc = remaining.find((s) => s.doc.id === activeDocId)?.doc ?? fallbackDoc;
            if (presenterState.isPresenting && replacementDoc) {
              const { originalPptxBase64: _omit, ...restDoc } = replacementDoc;
              setLiveAudienceDoc(structuredClone(restDoc) as SlideFlowDocument);
            } else {
              setLiveAudienceDoc(null);
            }
          }
          applyMultiPaneUpdate((prev) =>
            pruneClosedDocumentFromPanes(
              prev,
              id,
              toPaneDocDescriptor(fallbackDoc),
              whiteboardRef.current.active
            )
          );
          if (activeDocId === id) {
            const next = remaining[0];
            setActiveDocId(next.doc.id);
            syncSessionSwitch(next.doc, next.activeSlideIndex);
          }
        }}
        onNewDeck={handleNewBlankDoc}
        onOpenFile={() => void handleOpenFileDialog()}
        onOpenDicomFolder={() => void handleOpenDicomFolder()}
        onOpenRecent={async (recentId) => {
          if (!window.slideflow) return;
          try {
            const res = await window.slideflow.openRecentFile(recentId);
            await openFileResult(res);
          } catch (err) {
            showToast(`Could not open recent file: ${err instanceof Error ? err.message : String(err)}`);
          }
        }}
        onOpenSample={async (sampleName) => {
          if (!window.slideflow) return;
          try {
            const res = await window.slideflow.openSampleFile(sampleName);
            await openFileResult(res);
          } catch (err) {
            showToast(`Could not open sample file: ${err instanceof Error ? err.message : String(err)}`);
          }
        }}
        onImportSlides={async () => {
          if (!window.slideflow) return;
          const res = await window.slideflow.openPresentationDialog();
          if (!res) return;
          const imported = await loadDocumentFromBase64(res.base64, {
            fileName: res.fileName,
            extension: res.extension,
          });
          try {
            commitDocMutation('Import Slides', (doc) =>
              insertClonedSlidesFromSource(doc, imported.slides, imported, activeSession.activeSlideIndex + 1).doc
            );
            showToast(`Imported ${imported.slides.length} slide(s) from ${res.fileName}`);
          } finally {
            if (imported.sourceFormat === 'pdf') {
              sharedThumbnailService.invalidateDoc(imported.id);
              void releasePdfBundle(imported.id);
            }
          }
        }}
        onSave={() => void handleSave()}
        onSaveAs={() => void handleSaveAs()}
        onSaveTeachingSession={() => void handleSaveTeachingSession()}
        onLoadTeachingSession={() => void handleLoadTeachingSession()}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onChangeMode={handleChangeMode}
        onToggleTheme={() => {
          commitSettingsPatch((prev) => ({
            ...prev,
            theme: prev.theme === 'dark' ? 'light' : 'dark',
          }));
        }}
        onOpenExport={() => setExportOpen(true)}
        onPrint={() => void window.slideflow?.printCurrentWindow()}
        onOpenDisplays={() => setDisplaysOpen(true)}
        onOpenSettings={() => {
          setSettingsInitialTab('general');
          setSettingsOpen(true);
        }}
        onOpenWarnings={() => setWarningsOpen(true)}
        onSetEditTool={setEditTool}
        onAddSlideLayout={(layout: SlideLayoutKind) => {
          let insertedIdx = activeSession.activeSlideIndex + 1;
          commitDocMutation(
            'Add Slide',
            (doc) => {
              const res = addSlideAt(doc, layout, activeSession.activeSlideIndex + 1);
              insertedIdx = res.newIndex;
              return res.doc;
            },
            [],
            insertedIdx
          );
        }}
        onInsertTextBox={() => {
          const el = createTextElement(120, 140, 320, 84, 'New Text Box');
          insertElementOnActiveSlide(el, 'Insert Text Box');
          setEditTool('select');
        }}
        onInsertImage={async () => {
          if (!window.slideflow) return;
          const res = await window.slideflow.openImageDialog();
          if (res) await handleInsertImageFile(res);
          setEditTool('select');
        }}
        onInsertMedia={async () => {
          if (!window.slideflow) return;
          const res = await window.slideflow.openMediaDialog();
          if (res) await handleInsertMediaFile(res);
          setMode('reading');
        }}
        onInsertShape={(kind: ShapeKind) => {
          const el = createShapeElement(kind, 220, 150, 220, 140, activeDoc.theme.colors.accent1, activeDoc.theme.colors.dk2);
          insertElementOnActiveSlide(el, `Insert ${kind}`);
          setEditTool('select');
        }}
        onInsertLine={(arrow, connector) => {
          const el = createLineConnectorElement(connector ? 'connector' : 'line', 180, 220, 440, 220, {
            connectorKind: connector ? 'elbow' : 'straight',
            endArrow: arrow ? 'arrow' : 'none',
            color: activeDoc.theme.colors.dk1,
          });
          insertElementOnActiveSlide(el, connector ? 'Insert Connector' : 'Insert Line');
          setEditTool('select');
        }}
        onFormatText={(action) => {
          const selSet = new Set(activeSession.selectedElementIds);
          commitDocMutation(`Format ${action}`, (doc) => ({
            ...doc,
            slides: doc.slides.map((s, idx) =>
              idx === activeSession.activeSlideIndex
                ? {
                    ...s,
                    elements: s.elements.map((el) => {
                      if (!selSet.has(el.id)) return el;
                      if (el.type !== 'text' && !(el.type === 'shape' && el.paragraphs)) return el;
                      const paras = (el.paragraphs ?? []).map((p) => {
                        let nextP = { ...p };
                        if (action === 'left' || action === 'center' || action === 'right') {
                          nextP.align = action;
                        } else if (action === 'bullet') {
                          nextP.listType = p.listType === 'bullet' ? 'none' : 'bullet';
                        } else if (action === 'number') {
                          nextP.listType = p.listType === 'number' ? 'none' : 'number';
                        } else {
                          nextP.runs = p.runs.map((r) => {
                            if (action === 'bold') return { ...r, bold: !r.bold };
                            if (action === 'italic') return { ...r, italic: !r.italic };
                            if (action === 'underline') return { ...r, underline: !r.underline };
                            if (action === 'strike') return { ...r, strikethrough: !r.strikethrough };
                            if (action === 'incSize') return { ...r, fontSize: Math.min(200, r.fontSize + 2) };
                            if (action === 'decSize') return { ...r, fontSize: Math.max(6, r.fontSize - 2) };
                            return r;
                          });
                        }
                        return nextP;
                      });
                      return { ...el, paragraphs: paras };
                    }),
                    dirty: true,
                  }
                : s
            ),
          }));
        }}
        onArrange={(action) => {
          if (action === 'group') {
            const res = groupSelectedElements(activeSlide.elements, activeSession.selectedElementIds);
            if (res.groupId) {
              commitDocMutation(
                'Group Objects',
                (doc) => ({
                  ...doc,
                  slides: doc.slides.map((s, i) =>
                    i === activeSession.activeSlideIndex ? { ...s, elements: res.elements, dirty: true } : s
                  ),
                }),
                [res.groupId]
              );
            }
          } else if (action === 'ungroup') {
            const res = ungroupSelectedElements(activeSlide.elements, activeSession.selectedElementIds);
            if (res.ungroupedIds.length > 0) {
              commitDocMutation(
                'Ungroup Objects',
                (doc) => ({
                  ...doc,
                  slides: doc.slides.map((s, i) =>
                    i === activeSession.activeSlideIndex ? { ...s, elements: res.elements, dirty: true } : s
                  ),
                }),
                res.ungroupedIds
              );
            }
          } else if (action === 'forward' || action === 'backward' || action === 'front' || action === 'back') {
            const next = reorderElementZOrder(activeSlide.elements, activeSession.selectedElementIds, action);
            commitDocMutation(`Arrange ${action}`, (doc) => ({
              ...doc,
              slides: doc.slides.map((s, i) =>
                i === activeSession.activeSlideIndex ? { ...s, elements: next, dirty: true } : s
              ),
            }));
          } else if (action === 'lock') {
            const selSet = new Set(activeSession.selectedElementIds);
            const allLocked = selectedElements.every((e) => e.locked);
            commitDocMutation(allLocked ? 'Unlock' : 'Lock', (doc) => ({
              ...doc,
              slides: doc.slides.map((s, i) =>
                i === activeSession.activeSlideIndex
                  ? {
                      ...s,
                      elements: s.elements.map((el) => (selSet.has(el.id) ? { ...el, locked: !allLocked } : el)),
                      dirty: true,
                    }
                  : s
              ),
            }));
          } else if (action === 'distH' || action === 'distV') {
            const next = distributeElements(
              activeSlide.elements,
              activeSession.selectedElementIds,
              action === 'distH' ? 'horizontal' : 'vertical'
            );
            commitDocMutation('Distribute', (doc) => ({
              ...doc,
              slides: doc.slides.map((s, i) =>
                i === activeSession.activeSlideIndex ? { ...s, elements: next, dirty: true } : s
              ),
            }));
          } else {
            const next = alignElements(
              activeSlide.elements,
              activeSession.selectedElementIds,
              action,
              activeDoc.slideWidth,
              activeDoc.slideHeight
            );
            commitDocMutation(`Align ${action}`, (doc) => ({
              ...doc,
              slides: doc.slides.map((s, i) =>
                i === activeSession.activeSlideIndex ? { ...s, elements: next, dirty: true } : s
              ),
            }));
          }
        }}
        onUpdateGridSettings={(patch) => {
          commitSettingsPatch((prev) => ({ ...prev, grid: { ...prev.grid, ...patch } }));
        }}
        onSetZoomPercent={(pct) =>
          applyViewportAndMirror((vp) => zoomAtPoint(vp, percentToZoom(pct), vp.viewportWidth / 2, vp.viewportHeight / 2))
        }
        onFitSlide={() =>
          applyActivePaneZoom((vp, sw, sh) => fitSlide(vp.viewportWidth, vp.viewportHeight, sw, sh, 32))
        }
        onFitWidth={() =>
          applyActivePaneZoom((vp, sw, sh) => fitWidth(vp.viewportWidth, vp.viewportHeight, sw, sh, 32))
        }
        onFitHeight={() =>
          applyActivePaneZoom((vp, sw, sh) => fitHeight(vp.viewportWidth, vp.viewportHeight, sw, sh, 32))
        }
        onPreviewLiveChanges={() => setMode('presenter')}
        onApplyLiveChangesToAudience={() => {
          const { originalPptxBase64: _omit, ...restDoc } = activeDoc;
          setLiveAudienceDoc(structuredClone(restDoc) as SlideFlowDocument);
          setPresenterState((prev) => ({
            ...prev,
            hasPendingEdits: false,
            totalSlides: activeDoc.slides.length,
            currentSlideIndex: Math.min(prev.currentSlideIndex, activeDoc.slides.length - 1),
          }));
          showToast('Live Audience Display updated with your latest edits.');
        }}
        panelsHidden={panelsHidden}
        onTogglePanelsHidden={toggleAllPanels}
        toolbarVisible={toolbarVisible}
        onToggleToolbarVisible={() => setToolbarVisible((v) => !v)}
        mirrorMode={displayPrefs.mirrorMode}
        onToggleMirrorMode={toggleMirrorMode}
        showShortcutHints={settings.showShortcutHints}
        onToggleShortcutHints={toggleShortcutHints}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onOpenSlideBrowser={() => setSlideBrowserOpen(true)}
        teachingCaseOpen={teachingCaseOpen}
        onToggleTeachingCase={() => setTeachingCaseOpen((v) => !v)}
        onOpenSearch={() => {
          setSearchBarOpen(true);
          setSearchFocusTrigger((v) => v + 1);
        }}
        controlsModes={controlsModes}
        onApplyControlsPreset={handleApplyControlsPreset}
        onPatchControlsModes={handlePatchControlsModes}
        onResetControlsDefaults={handleResetControlsDefaults}
        onImportControlsModes={handleImportControlsModes}
        splitViewActive={splitCompare.active}
        onToggleSplitView={() => updateSplitCompare({ active: !splitCompare.active })}
        onSwapSplitPanes={handleSwapSplitPanes}
        onResetActivePaneZoom={() => handleResetActivePaneZoom(false)}
        onToggleZoomOverview={handleToggleZoomOverview}
        onClearQuickOverlay={handleClearQuickOverlay}
        onNotify={showToast}
        onOpenHelp={(sec) => {
          setHelpSection(sec ?? 'onboarding');
          setHelpOpen(true);
        }}
        onStartTour={(tourId) => {
          setHelpOpen(false);
          setActiveTourId(tourId);
        }}
      />

      {/* PRESENTER MODE FULL WORKSPACE */}
      {mode === 'presenter' ? (
        <div style={{ flex: 1, minHeight: 0 }}>
          <PresenterDashboard
            doc={activeDoc}
            renderer={renderer}
            presenterState={presenterState}
            viewport={viewport}
            onViewportChange={handlePrimaryViewportChange}
            onLiveViewportChange={sendLiveViewportToAudience}
            annotationsBySlide={visibleAnnotationsBySlide}
            annotationStore={annotationStore}
            calibrationsBySlide={calibrationsBySlide}
            annotationLayers={annotationLayers}
            onSelectLayer={handleSelectLayer}
            onToggleLayerVisible={handleToggleLayerVisible}
            onToggleLayerLocked={handleToggleLayerLocked}
            onClearActiveLayer={handleClearActiveLayer}
            onBlockedLockedLayer={handleBlockedLockedLayer}
            mediaStates={mediaStates}
            onMediaCommand={handlePaneMediaCommand}
            annotationSettings={annotationSettings}
            onChangeAnnotationSettings={handleChangeAnnotationSettings}
            onAnnotationsChanged={() => setAnnotationsVersion((v) => v + 1)}
            smartBoardSettings={settings.smartBoard}
            gestureSettings={settings.gestures}
            onGestureAction={handleGestureAction}
            toolboxPlacement={toolboxPlacement}
            onChangeToolboxPlacement={handleChangeToolboxPlacement}
            onChangeSmartBoardSettings={(patch) => {
              commitSettingsPatch((prev) => ({
                ...prev,
                smartBoard: { ...prev.smartBoard, ...patch },
              }));
            }}
            radiologyFilter={radiologyFilter}
            onRadiologyFilterChange={setRadiologyFilter}
            dicomWindowLevel={dicomWindowLevel}
            onDicomWindowLevelChange={setDicomWindowLevel}
            dicomPrivacyMask={dicomPrivacyMask}
            onToggleDicomPrivacyMask={() => setDicomPrivacyMask((v) => !v)}
            onExportAnonymizedDicom={() => void handleExportAnonymizedDicom()}
            toolbarVisible={toolbarVisible}
            onToggleToolbarVisible={() => setToolbarVisible((v) => !v)}
            mirrorMode={displayPrefs.mirrorMode}
            onToggleMirrorMode={toggleMirrorMode}
            controlAuthority={displayPrefs.controlAuthority ?? 'shared'}
            onChangeControlAuthority={(nextMode: ControlAuthorityMode) => {
              const next = { ...displayPrefs, controlAuthority: nextMode };
              setDisplayPrefs(next);
              setPresenterState((p) => ({ ...p, controlAuthority: nextMode }));
              void window.slideflow?.setDisplayPreferences({ controlAuthority: nextMode });
            }}
            showAudienceFrame={settings.showAudienceFrame}
            onToggleAudienceFrame={toggleAudienceBox}
            audienceAspectRatio={audienceAspectRatio}
            keymap={keymap}
            showShortcutHints={settings.showShortcutHints}
            onToggleShortcutHints={toggleShortcutHints}
            onOpenShortcuts={() => setShortcutsOpen(true)}
            onOpenSlideBrowser={() => setSlideBrowserOpen(true)}
            searchHighlight={searchHighlightForActiveSlide}
            leftPanelOpen={presenterLeftOpen}
            onSetLeftPanelOpen={setPresenterLeftOpen}
            rightPanelOpen={presenterRightOpen}
            onSetRightPanelOpen={setPresenterRightOpen}
            onAdjustPointerSize={adjustPointerSize}
            onToggleFavorite={toggleFavoriteSlide}
            favoritesOnlyNav={favoritesOnlyNav}
            onToggleFavoritesOnlyNav={() => setFavoritesOnlyNav((v) => !v)}
            annotationsVisible={annotationsVisible}
            onToggleAnnotationsVisible={toggleAnnotationsVisible}
            whiteboard={whiteboard}
            onToggleWhiteboard={toggleWhiteboard}
            onChangeWhiteboardTheme={(theme) => setWhiteboard((w) => ({ ...w, theme }))}
            onToggleWhiteboardGrid={() => setWhiteboard((w) => ({ ...w, showGrid: !w.showGrid }))}
            onClearWhiteboard={clearWhiteboard}
            splitCompare={splitCompare}
            compareViewport={compareViewport}
            onCompareViewportChange={handleCompareViewportChange}
            onUpdateSplitCompare={updateSplitCompare}
            cinePlaying={cinePlaying}
            cineFps={cineFps}
            cineLockZoom={cineLockZoom}
            cineScrollMode={cineScrollMode}
            onToggleCinePlay={() => setCinePlaying((p) => !p)}
            onChangeCineFps={setCineFps}
            onToggleCineLockZoom={() => setCineLockZoom((z) => !z)}
            onToggleCineScrollMode={() => setCineScrollMode((c) => !c)}
            cameraBookmarks={cameraBookmarksBySlide[activeSlide.id] ?? []}
            onSaveCameraBookmark={saveCameraBookmark}
            onJumpCameraBookmark={jumpCameraBookmark}
            onTogglePin={handleTogglePin}
            onRevealAllPins={handleRevealAllPins}
            calibratingRuler={calibratingRuler}
            calibrateTargetMm={calibrateTargetMm}
            onChangeCalibrateTargetMm={setCalibrateTargetMm}
            onStartCalibration={() => {
              setCalibratingRuler(true);
              handleChangeAnnotationSettings({ ...annotationSettings, tool: 'ruler' });
              showToast('Draw a line along a known reference scale');
            }}
            onCancelCalibration={() => setCalibratingRuler(false)}
            onCompleteCalibrationLine={handleCompleteCalibrationLine}
            onJumpToSlide={(idx) => handleSelectSlide(idx, 'single')}
            onPrevSlide={() => stepSlideRelative(-1)}
            onNextSlide={() => stepSlideRelative(1)}
            onStartFromBeginning={() => handleSelectSlide(0, 'single')}
            onStartFromCurrent={() => handleSelectSlide(activeSession.activeSlideIndex, 'single')}
            onToggleOutputState={(state) => setPresenterState((p) => ({ ...p, outputState: state }))}
            onTogglePointerVisible={() => setPresenterState((p) => ({ ...p, showPointer: !p.showPointer }))}
            onToggleTimerRunning={() => setPresenterState((p) => ({ ...p, timerRunning: !p.timerRunning }))}
            onResetTimers={() => setPresenterState((p) => ({ ...p, elapsedSeconds: 0, countdownSeconds: 15 * 60 }))}
            onSetCountdownMinutes={(mins) => setPresenterState((p) => ({ ...p, countdownSeconds: mins * 60 }))}
            onToggleAudienceWindow={async (windowed) => {
              if (!window.slideflow) return;
              await window.slideflow.openAudienceWindow(windowed);
              wasAudienceConnectedRef.current = false;
              setPresenterState((p) => ({ ...p, audienceConnected: true, windowedAudience: windowed }));
              setAudienceSyncNonce((n) => n + 1);
            }}
            onOpenDisplays={() => setDisplaysOpen(true)}
            onEndPresentation={() => void handleEndPresentation()}
            onPointerActivity={handlePointerActivity}
            controlsModes={controlsModes}
            quickOverlayStrokes={quickInkBySlide[whiteboard.active ? '__whiteboard__' : activeSlide.id]}
            compareQuickOverlayStrokes={
              quickInkBySlide[secondaryPane.annotationScopeKey]
            }
            onAddQuickOverlayStroke={handleAddQuickOverlayStroke}
            activeSplitPane={activeSplitPane}
            onPaneFocus={(p) => handleFocusPane(p === 'compare' ? secondaryPane.paneId : primaryPane.paneId)}
            onFocusPaneId={handleFocusPane}
            allDocs={sessions.map((s) => s.doc)}
            multiPane={multiPane}
            getPaneViewport={getViewportForPane}
            onPaneViewportChange={handlePaneViewportChange}
            onPaneLiveViewportChange={handlePaneLiveViewportChange}
            onPaneSelectSlide={handlePaneSelectSlide}
            onPaneSelectDoc={handlePaneSelectDoc}
            onClosePane={handleClosePane}
            onPaneRadiologyChange={handlePaneRadiologyChange}
            quickInkBySlide={quickInkBySlide}
            primaryPaneId={primaryPane.paneId}
            primaryAnnotationScopeKey={primaryPane.annotationScopeKey}
            comparePaneId={secondaryPane.paneId}
            compareAnnotationScopeKey={secondaryPane.annotationScopeKey}
            activeAnnotationScopeKey={activeAnnotationScopeKey}
          />
        </div>
      ) : mode === 'smartboard' ? (
        <React.Suspense fallback={null}>
          <SmartBoardWorkspace
          doc={activeDoc}
          allDocs={sessions.map((s) => s.doc)}
          multiPane={multiPane}
          getPaneViewport={getViewportForPane}
          onFocusPane={handleFocusPane}
          onPaneViewportChange={handlePaneViewportChange}
          onPaneLiveViewportChange={handlePaneLiveViewportChange}
          onSetMultiPaneLayout={handleSetMultiPaneLayout}
          onToggleLinkZoomPan={handleToggleLinkZoomPan}
          onUpdatePaneSyncOptions={handleUpdatePaneSyncOptions}
          onPaneSelectSlide={handlePaneSelectSlide}
          onPaneSelectDoc={handlePaneSelectDoc}
          onClosePane={handleClosePane}
          onResetPaneZoom={handleResetActivePaneZoom}
          onPaneRadiologyChange={handlePaneRadiologyChange}
          slideIndex={activeSession.activeSlideIndex}
          renderer={renderer}
          viewport={viewport}
          onViewportChange={handlePrimaryViewportChange}
          onLiveViewportChange={sendLiveViewportToAudience}
          annotationsBySlide={visibleAnnotationsBySlide}
          annotationStore={annotationStore}
          calibrationsBySlide={calibrationsBySlide}
          annotationLayers={annotationLayers}
          onSelectLayer={handleSelectLayer}
          onToggleLayerVisible={handleToggleLayerVisible}
          onToggleLayerLocked={handleToggleLayerLocked}
          onClearActiveLayer={handleClearActiveLayer}
          onBlockedLockedLayer={handleBlockedLockedLayer}
          mediaStates={mediaStates}
          onMediaCommand={handlePaneMediaCommand}
          annotationSettings={annotationSettings}
          onChangeAnnotationSettings={handleChangeAnnotationSettings}
          onAnnotationsChanged={() => setAnnotationsVersion((v) => v + 1)}
          smartBoardSettings={settings.smartBoard}
          onChangeSmartBoardSettings={(patch) => {
            commitSettingsPatch((prev) => ({
              ...prev,
              smartBoard: { ...prev.smartBoard, ...patch },
            }));
          }}
          gestureSettings={settings.gestures}
          onGestureAction={handleGestureAction}
          radiologyFilter={radiologyFilter}
          onRadiologyFilterChange={(f) => handlePaneRadiologyChange(activePane.paneId, { radiologyFilter: f })}
          dicomWindowLevel={dicomWindowLevel}
          onDicomWindowLevelChange={(wl) => handlePaneRadiologyChange(activePane.paneId, { dicomWindowLevel: wl })}
          dicomPrivacyMask={dicomPrivacyMask}
          onToggleDicomPrivacyMask={() => setDicomPrivacyMask((v) => !v)}
          onExportAnonymizedDicom={() => void handleExportAnonymizedDicom()}
          whiteboard={whiteboard}
          onToggleWhiteboard={toggleWhiteboard}
          onChangeWhiteboardTheme={(theme) => setWhiteboard((w) => ({ ...w, theme }))}
          onToggleWhiteboardGrid={() => setWhiteboard((w) => ({ ...w, showGrid: !w.showGrid }))}
          onClearWhiteboard={clearWhiteboard}
          annotationsVisible={annotationsVisible}
          onToggleAnnotationsVisible={toggleAnnotationsVisible}
          toolboxPlacement={toolboxPlacement}
          onChangeToolboxPlacement={handleChangeToolboxPlacement}
          toolbarVisible={toolbarVisible}
          onToggleToolbarVisible={() => setToolbarVisible((v) => !v)}
          searchHighlight={searchHighlightForActiveSlide}
          keymap={keymap}
          showShortcutHints={settings.showShortcutHints}
          onSelectSlide={(idx) => handleSelectSlide(idx, 'single')}
          onPrevSlide={() => stepSlideRelative(-1)}
          onNextSlide={() => stepSlideRelative(1)}
          onOpenSlideBrowser={() => setSlideBrowserOpen(true)}
          onOpenSearch={() => {
            setSearchBarOpen(true);
            setSearchFocusTrigger((v) => v + 1);
          }}
          onOpenSettings={() => {
            setSettingsInitialTab('general');
            setSettingsOpen(true);
          }}
          onTogglePin={handleTogglePin}
          onToggleFavorite={toggleFavoriteSlide}
          onExitSmartBoard={() => {
            setMode('reading');
          }}
          pointerPaneId={presenterState.pointerPaneId}
          laserPoint={presenterState.showPointer ? presenterState.laserPoint : null}
          spotlightPoint={presenterState.showPointer ? presenterState.spotlightPoint : null}
          magnifierPoint={presenterState.showPointer ? presenterState.magnifierPoint : null}
          onPointerActivity={handlePointerActivity}
          calibratingRuler={calibratingRuler}
          onCompleteCalibrationLine={handleCompleteCalibrationLine}
          onAdjustPointerSize={adjustPointerSize}
          controlsModes={controlsModes}
          onApplyControlsPreset={handleApplyControlsPreset}
          onPatchControlsModes={handlePatchControlsModes}
          onResetControlsDefaults={handleResetControlsDefaults}
          onImportControlsModes={handleImportControlsModes}
          quickInkBySlide={quickInkBySlide}
          quickOverlayStrokes={quickInkBySlide[activeAnnotationScopeKey]}
          onAddQuickOverlayStroke={(stroke) =>
            handleAddQuickOverlayStroke(activeAnnotationScopeKey, stroke)
          }
          onAddQuickOverlayStrokeForScope={handleAddQuickOverlayStroke}
          onClearQuickOverlay={handleClearQuickOverlay}
          onToggleZoomOverview={handleToggleZoomOverview}
          onResetActivePaneZoom={() => handleResetActivePaneZoom(false)}
          onToggleSplitView={() => updateSplitCompare({ active: multiPane.layout === '1x1' })}
          onSwapSplitPanes={handleSwapSplitPanes}
          onNotify={showToast}
          />
        </React.Suspense>
      ) : (
        /* READING OR EDIT MODE WORKSPACE */
        <div style={{ display: 'flex', flex: 1, minHeight: 0, position: 'relative' }}>
          {leftPanelOpen && (
            <>
              <LeftSidebar
              doc={activeDoc}
              otherOpenDocs={otherOpenDocs}
              mode={mode}
              renderer={renderer}
              activeSlideIndex={activeSession.activeSlideIndex}
              selectedSlideIds={activeSession.selectedSlideIds}
              annotationsBySlide={visibleAnnotationsBySlide}
              onSelectSlide={handleSelectSlide}
              onAddSlide={(layout: SlideLayoutKind) => {
                let insertedIdx = activeSession.activeSlideIndex + 1;
                commitDocMutation(
                  'Add Slide',
                  (doc) => {
                    const res = addSlideAt(doc, layout, activeSession.activeSlideIndex + 1);
                    insertedIdx = res.newIndex;
                    return res.doc;
                  },
                  [],
                  insertedIdx
                );
              }}
              onDeleteSlides={(slideIds) => {
                commitDocMutation('Delete Slides', (doc) => deleteSlidesByIds(doc, slideIds).doc, []);
              }}
              onDuplicateSlides={(slideIds) => {
                commitDocMutation('Duplicate Slides', (doc) => duplicateSlidesByIds(doc, slideIds).doc);
              }}
              onReorderSlides={(movingIds, targetIndex) => {
                commitDocMutation('Reorder Slides', (doc) => reorderSlidesByIds(doc, movingIds, targetIndex));
              }}
              onToggleHideSlides={(slideIds, hidden) => {
                commitDocMutation(hidden ? 'Hide Slides' : 'Show Slides', (doc) => setSlideHidden(doc, slideIds, hidden));
              }}
              onCopySlides={(slideIds) => {
                const slides = activeDoc.slides.filter((s) => slideIds.includes(s.id));
                setSlideClipboard({ slides: structuredClone(slides), sourceDoc: activeDoc });
                showToast(`Copied ${slides.length} slide(s).`);
              }}
              onPasteSlides={() => {
                if (!slideClipboard) return;
                commitDocMutation('Paste Slides', (doc) =>
                  insertClonedSlidesFromSource(doc, slideClipboard.slides, slideClipboard.sourceDoc, activeSession.activeSlideIndex + 1).doc
                );
              }}
              canPasteSlides={Boolean(slideClipboard)}
              onMoveSlidesToDoc={(slideIds, targetDocId) => {
                const moving = activeDoc.slides.filter((s) => slideIds.includes(s.id));
                if (moving.length === 0) return;
                setSessions((prev) =>
                  prev.map((sess) => {
                    if (sess.doc.id === targetDocId) {
                      const nextDoc = sess.history.commitTransform(sess.doc, 'Move Slides Here', (d) =>
                        insertClonedSlidesFromSource(d, moving, activeDoc, d.slides.length).doc
                      );
                      return { ...sess, doc: nextDoc };
                    }
                    if (sess.doc.id === activeDoc.id) {
                      const nextDoc = sess.history.commitTransform(sess.doc, 'Move Slides Out', (d) =>
                        deleteSlidesByIds(d, slideIds).doc
                      );
                      return {
                        ...sess,
                        doc: nextDoc,
                        activeSlideIndex: Math.min(sess.activeSlideIndex, nextDoc.slides.length - 1),
                      };
                    }
                    return sess;
                  })
                );
                showToast(`Moved ${moving.length} slide(s) to target presentation.`);
              }}
              onImportSlidesPrompt={async () => {
                if (!window.slideflow) return;
                const res = await window.slideflow.openPresentationDialog();
                if (!res) return;
                const imported = await loadDocumentFromBase64(res.base64, {
                  fileName: res.fileName,
                  extension: res.extension,
                });
                try {
                  commitDocMutation('Import Slides', (doc) =>
                    insertClonedSlidesFromSource(doc, imported.slides, imported, activeSession.activeSlideIndex + 1).doc
                  );
                  showToast(`Imported ${imported.slides.length} slide(s) from ${res.fileName}`);
                } finally {
                  if (imported.sourceFormat === 'pdf') {
                    sharedThumbnailService.invalidateDoc(imported.id);
                    void releasePdfBundle(imported.id);
                  }
                }
              }}
              onCreateSection={(name, slideIds) => {
                commitDocMutation('Create Section', (doc) => createSectionAtSlide(doc, name, slideIds));
              }}
              onRenameSlide={(slideId, title) => {
                commitDocMutation('Rename Slide', (doc) => renameSlide(doc, slideId, title));
              }}
              onToggleBookmark={(slideId) => {
                updateActiveSession((sess) => {
                  const has = sess.doc.bookmarks.includes(slideId);
                  return {
                    ...sess,
                    doc: {
                      ...sess.doc,
                      bookmarks: has
                        ? sess.doc.bookmarks.filter((id) => id !== slideId)
                        : [...sess.doc.bookmarks, slideId],
                    },
                  };
                });
              }}
              onToggleFavorite={toggleFavoriteSlide}
              favoritesOnlyNav={favoritesOnlyNav}
              onToggleFavoritesOnlyNav={() => setFavoritesOnlyNav((v) => !v)}
              onCompareSlide={(idx) => updateSplitCompare({ active: true, compareSlideIndex: idx })}
              onOpenFullScreenBrowser={() => setSlideBrowserOpen(true)}
              width={leftPanelWidth}
              onCollapse={() => setLeftPanelOpen(false)}
            />
              <PanelResizer
                ariaLabel="Resize left slides panel"
                touchExpanded={controlsModes.smartBoard.largeTouchUi}
                onResize={(dx) => setLeftPanelWidth((w) => Math.max(150, Math.min(460, Math.round(w + dx))))}
                onReset={() => setLeftPanelWidth(236)}
              />
            </>
          )}

          {/* CENTER SLIDE CANVAS */}
          <main style={{ flex: 1, minWidth: 0, position: 'relative', display: 'flex', flexDirection: 'column' }}>
            {!leftPanelOpen && (
              <button
                type="button"
                className="sf-btn sf-icon-btn sf-rail-toggle"
                onClick={() => setLeftPanelOpen(true)}
                title={`Expand Slides Panel (${formatMenuShortcut({ mod: true, key: '\\' })})`}
                aria-label="Expand slides panel"
                style={{
                  position: 'absolute',
                  left: 8,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  zIndex: 25,
                }}
              >
                <ChevronRight size={15} aria-hidden="true" />
              </button>
            )}
            {!rightPanelOpen && (
              <button
                type="button"
                className="sf-btn sf-icon-btn sf-rail-toggle"
                onClick={() => setRightPanelOpen(true)}
                title={`Expand Inspector Panel (${formatMenuShortcut({ mod: true, shift: true, key: '\\' })})`}
                aria-label="Expand inspector panel"
                style={{
                  position: 'absolute',
                  right: 8,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  zIndex: 25,
                }}
              >
                <ChevronLeft size={15} aria-hidden="true" />
              </button>
            )}
            {mode !== 'edit' && (whiteboard.active || multiPane.layout !== '1x1') && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  padding: '4px 12px',
                  minHeight: 34,
                  background: 'var(--bg-surface-2)',
                  borderBottom: '1px solid var(--border-hairline)',
                  fontSize: 12,
                  flexWrap: 'wrap',
                  zIndex: 20,
                }}
              >
                {whiteboard.active && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span className="sf-badge sf-badge-primary">Whiteboard</span>
                    <button
                      type="button"
                      className="sf-btn"
                      style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                      onClick={() =>
                        setWhiteboard((w) => ({ ...w, theme: w.theme === 'dark' ? 'light' : 'dark' }))
                      }
                    >
                      Theme: {whiteboard.theme === 'dark' ? 'Dark' : 'Light'}
                    </button>
                    <button
                      type="button"
                      className={`sf-btn ${whiteboard.showGrid ? 'sf-btn-primary' : ''}`}
                      style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                      onClick={() => setWhiteboard((w) => ({ ...w, showGrid: !w.showGrid }))}
                    >
                      Grid
                    </button>
                    <button
                      type="button"
                      className="sf-btn"
                      style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                      onClick={clearWhiteboard}
                    >
                      Clear Ink
                    </button>
                    <button
                      type="button"
                      className="sf-btn sf-btn-danger"
                      style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                      onClick={toggleWhiteboard}
                    >
                      Exit Whiteboard
                    </button>
                  </div>
                )}

                {multiPane.layout !== '1x1' && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginLeft: 'auto', flexWrap: 'wrap', position: 'relative' }}>
                    <span className="sf-badge sf-badge-emerald">
                      {multiPane.layout === '2x2' ? '2×2 Compare' : '1×2 Compare'}
                    </span>
                    <button
                      type="button"
                      className={`sf-btn ${multiPane.layout === '1x2' ? 'sf-btn-primary' : ''}`}
                      aria-pressed={multiPane.layout === '1x2'}
                      style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                      onClick={() => handleSetMultiPaneLayout('1x2')}
                      title="1×2 Side-by-Side Comparison"
                    >
                      <Columns2 size={11} aria-hidden="true" />
                      <span>1×2 Split</span>
                    </button>
                    <button
                      type="button"
                      className={`sf-btn ${multiPane.layout === '2x2' ? 'sf-btn-primary' : ''}`}
                      aria-pressed={multiPane.layout === '2x2'}
                      style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                      onClick={() => handleSetMultiPaneLayout('2x2')}
                      title="2×2 Four-Pane Interactive Grid"
                    >
                      <Grid2x2 size={11} aria-hidden="true" />
                      <span>2×2 Grid</span>
                    </button>
                    <button
                      type="button"
                      className={`sf-btn ${multiPane.sync.linkZoomPan ? 'sf-btn-primary' : ''}`}
                      aria-pressed={multiPane.sync.linkZoomPan}
                      data-testid="multipane-link-toggle"
                      style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                      onClick={handleToggleLinkZoomPan}
                      title="Link Zoom & Pan across visible panes (uncheck for Independent control)"
                    >
                      {multiPane.sync.linkZoomPan ? (
                        <Link2 size={11} aria-hidden="true" />
                      ) : (
                        <Link2Off size={11} aria-hidden="true" />
                      )}
                      <span>
                        {multiPane.sync.linkZoomPan
                          ? multiPane.layout === '2x2'
                            ? 'Link All 4'
                            : 'Link 2 Panes'
                          : 'Independent'}
                      </span>
                    </button>
                    <div style={{ position: 'relative' }}>
                      <button
                        type="button"
                        className={`sf-btn ${syncMenuOpen ? 'sf-btn-primary' : ''}`}
                        aria-expanded={syncMenuOpen}
                        data-testid="multipane-sync-menu-btn"
                        style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                        onClick={() => setSyncMenuOpen((v) => !v)}
                        title="Configure Multi-Pane Link & Sync Options"
                      >
                        <SlidersHorizontal size={11} aria-hidden="true" />
                        <span>Sync Options</span>
                      </button>
                      {syncMenuOpen && (
                        <div
                          className="sf-popover sf-dialog-card"
                          role="dialog"
                          aria-label="Multi-Pane Sync Options"
                          onPointerDown={(e) => e.stopPropagation()}
                          style={{
                            position: 'absolute',
                            top: 28,
                            right: 0,
                            minWidth: 230,
                            padding: '10px 12px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 8,
                            zIndex: 60,
                            boxShadow: 'var(--shadow-lg)',
                          }}
                        >
                          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              checked={multiPane.sync.linkZoomPan}
                              onChange={(e) => handleUpdatePaneSyncOptions({ linkZoomPan: e.target.checked })}
                            />
                            <span>Link Zoom / Pan</span>
                          </label>
                          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              checked={multiPane.sync.linkAnnotations}
                              onChange={(e) => handleUpdatePaneSyncOptions({ linkAnnotations: e.target.checked })}
                            />
                            <span>Link Annotations</span>
                          </label>
                          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              checked={multiPane.sync.linkVideoPlayback}
                              onChange={(e) => handleUpdatePaneSyncOptions({ linkVideoPlayback: e.target.checked })}
                            />
                            <span>Link Video Playback</span>
                          </label>
                          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              checked={multiPane.sync.linkRadiology}
                              onChange={(e) => handleUpdatePaneSyncOptions({ linkRadiology: e.target.checked })}
                            />
                            <span>Link Radiology W/L</span>
                          </label>
                          {sessions.some((s) => s.doc.slides.some((sl) => Boolean(sl.dicomMeta))) && (
                            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                              <input
                                type="checkbox"
                                checked={multiPane.sync.patientSpaceLock}
                                onChange={(e) => handleUpdatePaneSyncOptions({ patientSpaceLock: e.target.checked })}
                              />
                              <span>Z-Lock (Patient Space)</span>
                            </label>
                          )}
                          <button
                            type="button"
                            className="sf-btn"
                            style={{ height: 26, fontSize: 11, justifyContent: 'center', marginTop: 2 }}
                            onClick={() => {
                              handleResetActivePaneZoom(true);
                              setSyncMenuOpen(false);
                            }}
                          >
                            <RotateCcw size={11} aria-hidden="true" />
                            <span>Reset All Panes</span>
                          </button>
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      className="sf-btn"
                      style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                      onClick={handleSwapSplitPanes}
                      title="Swap Primary Pane and Active Compare Pane"
                    >
                      <ArrowLeftRight size={11} aria-hidden="true" />
                      <span>Swap Panes</span>
                    </button>
                    <button
                      type="button"
                      className="sf-btn"
                      style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                      onClick={() => handleResetActivePaneZoom(false)}
                      title="Reset active Pane zoom to 1x fit"
                    >
                      <RotateCcw size={11} aria-hidden="true" />
                      <span>Reset Pane Zoom</span>
                    </button>
                    <button
                      type="button"
                      className="sf-btn"
                      style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                      onClick={handleToggleZoomOverview}
                      title="Toggle Zoom-out Overview / Zoom-in"
                    >
                      <ScanSearch size={11} aria-hidden="true" />
                      <span>Zoom Overview</span>
                    </button>
                    <button
                      type="button"
                      className="sf-btn"
                      style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                      onClick={() => handleSetMultiPaneLayout('1x1')}
                    >
                      <X size={11} aria-hidden="true" />
                      <span>Close Split</span>
                    </button>
                  </div>
                )}
              </div>
            )}
            {activeDoc.sourceFormat === 'dicom' && !whiteboard.active && (
              <DicomToolbarStrip
                doc={activeDoc}
                slideIndex={activeSession.activeSlideIndex}
                windowLevel={dicomWindowLevel}
                onChangeWindowLevel={setDicomWindowLevel}
                privacyMask={dicomPrivacyMask}
                onTogglePrivacyMask={() => setDicomPrivacyMask((v) => !v)}
                onJumpToSlide={(idx) => handleSelectSlide(idx, 'single')}
                onExportAnonymized={() => void handleExportAnonymizedDicom()}
                mprActive={mprOpen}
                onToggleMpr={() => setMprOpen((v) => !v)}
              />
            )}
            {mprOpen && activeDoc.sourceFormat === 'dicom' && mode === 'reading' ? (
              <React.Suspense fallback={null}>
                <MprViewer
                  doc={activeDoc}
                  activeSlideIndex={activeSession.activeSlideIndex}
                  windowLevel={dicomWindowLevel}
                  onChangeWindowLevel={setDicomWindowLevel}
                  onExitMpr={() => setMprOpen(false)}
                />
              </React.Suspense>
            ) : (
            <div
              ref={splitContainerRef}
              style={{
                display:
                  multiPane.panes.length > 1 && mode !== 'edit' && multiPane.layout === '2x2' ? 'grid' : 'flex',
                ...(multiPane.panes.length > 1 && mode !== 'edit' && multiPane.layout === '2x2'
                  ? {
                      gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
                      gridTemplateRows:
                        multiPane.panes.length > 2 ? 'minmax(0, 1fr) minmax(0, 1fr)' : 'minmax(0, 1fr)',
                      gap: 2,
                      background: 'var(--border-subtle)',
                    }
                  : {}),
                flex: 1,
                minHeight: 0,
                position: 'relative',
              }}
            >
              {(mode === 'edit' ? [multiPane.panes[0]] : multiPane.panes).map((pane, idx, list) => {
                const isPrimarySlot = idx === 0;
                const comparisonActive = list.length > 1 && mode !== 'edit';
                const isSplit1x2 = comparisonActive && multiPane.layout === '1x2';
                const paneDoc = sessionsMap.get(pane.documentId)?.doc ?? activeDoc;
                const paneSlideIdx = Math.max(0, Math.min(Math.max(0, paneDoc.slides.length - 1), pane.slideIndex));
                const paneSlide = paneDoc.slides[paneSlideIdx] ?? activeSlide;
                const paneVp = paneViewports[pane.paneId] ?? viewport;
                const isActive = multiPane.activePaneId === pane.paneId;
                const effRad = multiPane.sync.linkRadiology
                  ? radiologyFilter
                  : pane.radiologyFilter ?? radiologyFilter;
                const effWl = multiPane.sync.linkRadiology
                  ? dicomWindowLevel
                  : pane.dicomWindowLevel !== undefined
                  ? pane.dicomWindowLevel
                  : dicomWindowLevel;
                const effMask = multiPane.sync.linkRadiology
                  ? dicomPrivacyMask
                  : pane.dicomPrivacyMask ?? dicomPrivacyMask;

                return (
                  <React.Fragment key={pane.paneId}>
                    {isSplit1x2 && idx === 1 && (
                      <PanelResizer
                        className="sf-split-resizer"
                        touchExpanded={controlsModes.smartBoard.largeTouchUi}
                        showGrip
                        ariaLabel="Resize Split View panes"
                        onResize={(dx) => {
                          const rect = splitContainerRef.current?.getBoundingClientRect();
                          const totalW = rect?.width || 1000;
                          const deltaRatio = dx / Math.max(240, totalW);
                          const nextRatio = Math.max(
                            0.2,
                            Math.min(0.8, multiPaneRef.current.splitRatio + deltaRatio)
                          );
                          handlePatchControlsModes({ layout: { splitRatio: nextRatio } });
                        }}
                        onReset={() => handlePatchControlsModes({ layout: { splitRatio: 0.5 } })}
                      />
                    )}
                    <div
                      data-split-pane={isPrimarySlot ? 'primary' : idx === 1 ? 'compare' : pane.paneId}
                      data-pane-id={pane.paneId}
                      data-pane-active={isActive ? 'true' : 'false'}
                      onPointerDownCapture={() => handleFocusPane(pane.paneId)}
                      className={comparisonActive && isActive ? 'sf-pane-active-ring' : undefined}
                      style={{
                        flex: isSplit1x2 && idx === 0 ? '0 0 auto' : 1,
                        width: isSplit1x2 && idx === 0 ? `${multiPane.splitRatio * 100}%` : undefined,
                        minWidth: 0,
                        minHeight: 0,
                        position: 'relative',
                        display: 'flex',
                        borderLeft:
                          isSplit1x2 && idx > 0 ? '1px solid var(--border-strong)' : undefined,
                      }}
                    >
                      {comparisonActive && (
                        <div
                          onPointerDown={(e) => e.stopPropagation()}
                          style={{
                            position: 'absolute',
                            left: 8,
                            top: 8,
                            right: 8,
                            zIndex: 18,
                            display: 'flex',
                            alignItems: 'center',
                            gap: 4,
                            flexWrap: 'wrap',
                            pointerEvents: 'none',
                          }}
                        >
                          <div
                            className="sf-hud-pill sf-tabular"
                            style={{
                              pointerEvents: 'auto',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              padding: '2px 6px',
                              fontSize: 11,
                              borderColor: isActive ? 'var(--accent-primary)' : undefined,
                            }}
                          >
                            <span>P{idx + 1}</span>
                            {sessions.length > 1 && (
                              <select
                                className="sf-select"
                                aria-label={`Pane ${idx + 1} document`}
                                value={paneDoc.id}
                                onChange={(e) => handlePaneSelectDoc(pane.paneId, e.target.value)}
                                style={{ height: 20, fontSize: 10.5, padding: '0 4px', maxWidth: 115 }}
                              >
                                {sessions.map((s) => (
                                  <option key={s.doc.id} value={s.doc.id}>
                                    {s.doc.title}
                                  </option>
                                ))}
                              </select>
                            )}
                            <select
                              className="sf-select"
                              aria-label={`Pane ${idx + 1} slide`}
                              value={paneSlideIdx}
                              onChange={(e) => handlePaneSelectSlide(pane.paneId, Number(e.target.value))}
                              style={{ height: 20, fontSize: 10.5, padding: '0 4px', maxWidth: 135 }}
                            >
                              {paneDoc.slides.map((s, sIdx) => (
                                <option key={s.id} value={sIdx}>
                                  {sIdx + 1}. {s.title || `Slide ${sIdx + 1}`}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              className="sf-btn"
                              aria-label={`Fit Pane ${idx + 1} zoom`}
                              onClick={() => {
                                handleFocusPane(pane.paneId);
                                const next = applyMultiPaneUpdate((prev) =>
                                  resetPaneViewport(
                                    prev,
                                    pane.paneId,
                                    (docId) => {
                                      const d = resolveDocFromRef(docId);
                                      return { width: d.slideWidth, height: d.slideHeight };
                                    },
                                    false
                                  )
                                );
                                const p0 = next.panes[0];
                                if (p0) sendLiveViewportToAudience(getViewportForPane(p0));
                              }}
                              style={{ height: 20, padding: '0 5px', fontSize: 10 }}
                              title="Fit pane to 1x"
                            >
                              Fit
                            </button>
                            <button
                              type="button"
                              className="sf-btn"
                              aria-label={`Close Pane ${idx + 1}`}
                              onClick={() => handleClosePane(pane.paneId)}
                              style={{ height: 20, padding: '0 4px', fontSize: 10 }}
                              title={`Close Pane ${idx + 1}`}
                            >
                              <X size={10} aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      )}
                      <SlideCanvas
                        doc={paneDoc}
                        slide={paneSlide}
                        mode={isPrimarySlot ? mode : 'reading'}
                        paneId={pane.paneId}
                        annotationScopeKey={pane.annotationScopeKey}
                        renderer={renderer}
                        viewport={paneVp}
                        onViewportChange={(nextVp) => handlePaneViewportChange(pane.paneId, nextVp)}
                        onLiveViewportChange={(nextVp) => handlePaneLiveViewportChange(pane.paneId, nextVp)}
                        annotations={visibleAnnotationsBySlide[pane.annotationScopeKey] ?? []}
                        annotationStore={annotationStore}
                        annotationSettings={{
                          ...annotationSettings,
                          mmPerPt: resolveSlideMmPerPt(paneDoc, paneSlide, calibrationsBySlide),
                        }}
                        onAnnotationsChanged={() => setAnnotationsVersion((v) => v + 1)}
                        onBlockedLockedLayer={handleBlockedLockedLayer}
                        radiologyFilter={effRad}
                        onRadiologyFilterChange={(f) =>
                          handlePaneRadiologyChange(pane.paneId, { radiologyFilter: f })
                        }
                        dicomWindowLevel={effWl}
                        onDicomWindowLevelChange={(wl) =>
                          handlePaneRadiologyChange(pane.paneId, { dicomWindowLevel: wl })
                        }
                        dicomPrivacyMask={effMask}
                        laserPoint={
                          (presenterState.pointerPaneId ?? primaryPane.paneId) === pane.paneId
                            ? presenterState.laserPoint
                            : undefined
                        }
                        spotlightPoint={
                          (presenterState.pointerPaneId ?? primaryPane.paneId) === pane.paneId
                            ? presenterState.spotlightPoint
                            : undefined
                        }
                        magnifierPoint={
                          (presenterState.pointerPaneId ?? primaryPane.paneId) === pane.paneId
                            ? presenterState.magnifierPoint
                            : undefined
                        }
                        onPointerActivity={(kind, pt) => handlePointerActivity(kind, pt, pane.paneId)}
                        onNextSlide={() => stepPaneSlideRelative(pane.paneId, 1)}
                        onPrevSlide={() => stepPaneSlideRelative(pane.paneId, -1)}
                        onJumpToSlide={(sIdx) => handlePaneSelectSlide(pane.paneId, sIdx)}
                        onOpenExternalUrl={(url) => void window.slideflow?.openExternalSafe(url)}
                        editTool={isPrimarySlot ? editTool : undefined}
                        selectedElementIds={isPrimarySlot ? activeSession.selectedElementIds : undefined}
                        onSelectElements={
                          isPrimarySlot
                            ? (ids) => updateActiveSession((s) => ({ ...s, selectedElementIds: ids }))
                            : undefined
                        }
                        onCommitElementsChange={
                          isPrimarySlot
                            ? (nextElements, label) => {
                                commitDocMutation(label, (doc) => ({
                                  ...doc,
                                  slides: doc.slides.map((s, sIdx) =>
                                    sIdx === activeSession.activeSlideIndex
                                      ? { ...s, elements: nextElements, dirty: true }
                                      : s
                                  ),
                                }));
                              }
                            : undefined
                        }
                        onCompleteFreeform={
                          isPrimarySlot
                            ? (points, bounds) => {
                                const freeform = createShapeElement(
                                  'freeform',
                                  bounds.x,
                                  bounds.y,
                                  bounds.width,
                                  bounds.height,
                                  activeDoc.theme.colors.accent1,
                                  activeDoc.theme.colors.dk1
                                );
                                freeform.customPoints = points;
                                freeform.closed = true;
                                insertElementOnActiveSlide(freeform, 'Draw Freeform Shape');
                                setEditTool('select');
                              }
                            : undefined
                        }
                        gridSettings={isPrimarySlot ? settings.grid : undefined}
                        smartBoardSettings={settings.smartBoard}
                        gestureSettings={settings.gestures}
                        onGestureAction={handleGestureAction}
                        hideAnnotations={!annotationsVisible}
                        whiteboard={isPrimarySlot ? whiteboard : undefined}
                        cineScrollMode={cineScrollMode}
                        calibratingRuler={isActive ? calibratingRuler : undefined}
                        onAnnotationAdded={(item) => {
                          if (annotationStore.isLayerVisible(item.layerId ?? 'live-ink')) {
                            queueAnnotationDelta({
                              kind: 'add',
                              slideId: item.slideId,
                              item,
                              author: 'operator',
                            });
                          }
                        }}
                        onTogglePin={handleTogglePin}
                        onCompleteCalibrationLine={
                          isActive ? handleCompleteCalibrationLine : undefined
                        }
                        onAdjustPointerSize={isPrimarySlot ? adjustPointerSize : undefined}
                        onDiagnostics={
                          isPrimarySlot && settings.grid.showDiagnostics ? setDiagnostics : undefined
                        }
                        searchHighlight={
                          isPrimarySlot && paneDoc.id === activeDoc.id
                            ? searchHighlightForActiveSlide
                            : undefined
                        }
                        controlsModes={controlsModes}
                        onPaneFocus={() => handleFocusPane(pane.paneId)}
                        quickOverlayStrokes={quickInkBySlide[pane.annotationScopeKey]}
                        onAddQuickOverlayStroke={(stroke) =>
                          handleAddQuickOverlayStroke(pane.annotationScopeKey, stroke)
                        }
                        canPrevSlide={
                          paneSlideIdx > 0 || (isPrimarySlot && settings.navigation.wrapAround)
                        }
                        canNextSlide={
                          paneSlideIdx < paneDoc.slides.length - 1 ||
                          (isPrimarySlot && settings.navigation.wrapAround)
                        }
                        mediaStates={mediaStates}
                        onMediaCommand={handlePaneMediaCommand}
                      />
                    </div>
                  </React.Fragment>
                );
              })}
            </div>
            )}

            {/* Optional Quick Laser / Annotation Overlay Bar (default OFF) */}
            {mode !== 'edit' && controlsModes.smartBoard.quickOverlayEnabled && (
              <div
                className="sf-dock"
                role="toolbar"
                aria-label="Quick Laser and Pen Overlay"
                onPointerDown={(e) => e.stopPropagation()}
                style={{
                  position: 'absolute',
                  top: splitCompare.active || whiteboard.active ? 44 : 12,
                  left: '50%',
                  transform: 'translateX(-50%)',
                  padding: '4px 8px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  zIndex: 52,
                }}
              >
                <div className="sf-segmented">
                  {(['laser', 'pen', 'highlighter'] as QuickOverlayMode[]).map((m) => (
                    <button
                      key={m}
                      type="button"
                      className="sf-segmented-btn"
                      aria-pressed={controlsModes.smartBoard.quickOverlayMode === m}
                      onClick={() => handlePatchControlsModes({ smartBoard: { quickOverlayMode: m } })}
                      style={{ textTransform: 'capitalize' }}
                    >
                      {m}
                    </button>
                  ))}
                </div>
                {['#EF4444', '#3B82F6', '#10B981', '#F59E0B'].map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    aria-label={`Quick overlay color ${hex}`}
                    onClick={() => handlePatchControlsModes({ smartBoard: { quickOverlayColor: hex } })}
                    style={{
                      width: 16,
                      height: 16,
                      borderRadius: '50%',
                      background: hex,
                      border:
                        controlsModes.smartBoard.quickOverlayColor === hex
                          ? '2px solid var(--text-primary)'
                          : '1px solid var(--border-strong)',
                      cursor: 'pointer',
                    }}
                  />
                ))}
                <button
                  type="button"
                  className="sf-btn sf-btn-outline"
                  onClick={handleClearQuickOverlay}
                  title="Clear Quick Overlay Ink"
                >
                  <Eraser size={13} aria-hidden="true" />
                  <span>Clear</span>
                </button>
                <button
                  type="button"
                  className="sf-btn"
                  onClick={() => handlePatchControlsModes({ smartBoard: { quickOverlayEnabled: false } })}
                  title="Turn off Quick Overlay"
                >
                  <X size={13} aria-hidden="true" />
                  <span>Off</span>
                </button>
              </div>
            )}

            {/* Optional Ergonomic Dockable Quick Dock (default OFF) */}
            {mode !== 'edit' && controlsModes.smartBoard.quickDockEnabled && (() => {
              const dockDoc = sessionsMap.get(activePane.documentId)?.doc ?? activeDoc;
              const targetInkScope = activePane.annotationScopeKey;
              return (
                <QuickSmartBoardDock
                  position={controlsModes.smartBoard.quickDockPosition}
                  freePos={controlsModes.smartBoard.quickDockFreePos}
                  panelsCollapsed={panelsHidden}
                  splitViewActive={multiPane.layout !== '1x1'}
                  quickOverlayEnabled={controlsModes.smartBoard.quickOverlayEnabled}
                  quickOverlayMode={controlsModes.smartBoard.quickOverlayMode}
                  hasQuickInk={(quickInkBySlide[targetInkScope]?.length ?? 0) > 0}
                  canPrevSlide={
                    activePane.slideIndex > 0 ||
                    (activePane.paneId === primaryPane.paneId && settings.navigation.wrapAround)
                  }
                  canNextSlide={
                    activePane.slideIndex < dockDoc.slides.length - 1 ||
                    (activePane.paneId === primaryPane.paneId && settings.navigation.wrapAround)
                  }
                  onPrevSlide={() => stepPaneSlideRelative(activePane.paneId, -1, false)}
                  onNextSlide={() => stepPaneSlideRelative(activePane.paneId, 1, false)}
                  onToggleZoomOverview={handleToggleZoomOverview}
                  onToggleCollapsePanels={toggleAllPanels}
                  onToggleSplitView={() => updateSplitCompare({ active: multiPane.layout === '1x1' })}
                  onCycleQuickOverlayMode={() => {
                    const order: QuickOverlayMode[] = ['laser', 'pen', 'highlighter'];
                    const idx = order.indexOf(controlsModes.smartBoard.quickOverlayMode);
                    handlePatchControlsModes({
                      smartBoard: { quickOverlayMode: order[(idx + 1) % order.length] },
                    });
                  }}
                  onClearQuickOverlay={handleClearQuickOverlay}
                  onChangeDockPosition={(pos) => handlePatchControlsModes({ smartBoard: { quickDockPosition: pos } })}
                  onChangeFreePos={(pos) => handlePatchControlsModes({ smartBoard: { quickDockFreePos: pos } })}
                  bottomOffsetPx={toolbarVisible && toolboxPlacement.snappedEdge === 'bottom' ? 86 : 18}
                />
              );
            })()}

            {/* Movable, Resizable, Toggleable Floating Dock (Integrated Smart Board & CT/MRI Tools) */}
            {mode === 'reading' && (
              <FloatingAnnotationDock
                visible={toolbarVisible}
                onToggleVisible={() => setToolbarVisible((v) => !v)}
                defaultBottomPx={14}
                placement={toolboxPlacement}
                onChangePlacement={handleChangeToolboxPlacement}
                settings={annotationSettings}
                onChange={handleChangeAnnotationSettings}
                canUndo={
                  presenterState.audienceConnected
                    ? annotationStore.canUndoForOwner('operator', activeAnnotationScopeKey)
                    : annotationStore.canUndo(activeAnnotationScopeKey)
                }
                canRedo={
                  presenterState.audienceConnected
                    ? annotationStore.canRedoForOwner('operator', activeAnnotationScopeKey)
                    : annotationStore.canRedo(activeAnnotationScopeKey)
                }
                onUndo={() => {
                  if (presenterState.audienceConnected) {
                    annotationStore.undoForOwner('operator', activeAnnotationScopeKey);
                  } else {
                    annotationStore.undo(activeAnnotationScopeKey);
                  }
                  setAnnotationsVersion((v) => v + 1);
                }}
                onRedo={() => {
                  if (presenterState.audienceConnected) {
                    annotationStore.redoForOwner('operator', activeAnnotationScopeKey);
                  } else {
                    annotationStore.redo(activeAnnotationScopeKey);
                  }
                  setAnnotationsVersion((v) => v + 1);
                }}
                onClearSlide={() => {
                  annotationStore.clearSlide(activeAnnotationScopeKey);
                  setAnnotationsVersion((v) => v + 1);
                }}
                smartBoardSettings={settings.smartBoard}
                onChangeSmartBoardSettings={(patch) => {
                  commitSettingsPatch((prev) => ({
                    ...prev,
                    smartBoard: { ...prev.smartBoard, ...patch },
                  }));
                }}
                radiologyFilter={
                  multiPane.sync.linkRadiology
                    ? radiologyFilter
                    : activePane.radiologyFilter ?? radiologyFilter
                }
                onRadiologyFilterChange={(f) =>
                  handlePaneRadiologyChange(activePane.paneId, { radiologyFilter: f })
                }
                annotationsVisible={annotationsVisible}
                onToggleAnnotationsVisible={toggleAnnotationsVisible}
                calibratingRuler={calibratingRuler}
                calibrateTargetMm={calibrateTargetMm}
                onChangeCalibrateTargetMm={setCalibrateTargetMm}
                onStartCalibration={() => {
                  setCalibratingRuler(true);
                  handleChangeAnnotationSettings({ ...annotationSettings, tool: 'ruler' });
                  showToast('Draw a line along a known reference scale');
                }}
                onCancelCalibration={() => setCalibratingRuler(false)}
                onRevealAllPins={handleRevealAllPins}
                whiteboard={whiteboard}
                onToggleWhiteboard={toggleWhiteboard}
                splitActive={splitCompare.active}
                onToggleSplitCompare={() => updateSplitCompare({ active: !splitCompare.active })}
                cinePlaying={cinePlaying}
                cineFps={cineFps}
                cineLockZoom={cineLockZoom}
                cineScrollMode={cineScrollMode}
                onToggleCinePlay={() => setCinePlaying((p) => !p)}
                onChangeCineFps={setCineFps}
                onToggleCineLockZoom={() => setCineLockZoom((z) => !z)}
                onToggleCineScrollMode={() => setCineScrollMode((c) => !c)}
                cameraBookmarks={cameraBookmarksBySlide[activeSlide.id] ?? []}
                onSaveCameraBookmark={saveCameraBookmark}
                onJumpCameraBookmark={jumpCameraBookmark}
                layers={annotationLayers}
                activeLayerId={annotationSettings.activeLayerId}
                onSelectLayer={handleSelectLayer}
                onToggleLayerVisible={handleToggleLayerVisible}
                onToggleLayerLocked={handleToggleLayerLocked}
                onClearActiveLayer={handleClearActiveLayer}
                keymap={keymap}
                showShortcutHints={settings.showShortcutHints}
              />
            )}
          </main>

          {teachingCaseOpen && (
            <React.Suspense fallback={null}>
              <TeachingCasePanel
              teachingCase={teachingCase}
              currentSlideIndex={activeSession.activeSlideIndex}
              onChange={setTeachingCase}
              onCaptureSnapshot={(label) => {
                const snapId = makeId('snap');
                setTeachingCase((prev) => ({
                  ...prev,
                  snapshots: [
                    ...prev.snapshots,
                    {
                      id: snapId,
                      label,
                      slideIndex: activeSession.activeSlideIndex,
                      windowLevel: dicomWindowLevel ? { ...dicomWindowLevel } : null,
                      createdAt: Date.now(),
                    },
                  ],
                }));
                showToast(`Saved case snapshot "${label}"`);
              }}
              onJumpToSnapshot={(snapId) => {
                const snap = teachingCase.snapshots.find((s) => s.id === snapId);
                if (!snap) return;
                handleSelectSlide(snap.slideIndex, 'single');
                if (snap.windowLevel) {
                  setDicomWindowLevel({ ...snap.windowLevel });
                }
              }}
              onClose={() => setTeachingCaseOpen(false)}
              />
            </React.Suspense>
          )}

          {rightPanelOpen && (
            <>
              <PanelResizer
                ariaLabel="Resize right inspector panel"
                touchExpanded={controlsModes.smartBoard.largeTouchUi}
                onResize={(dx) => setRightPanelWidth((w) => Math.max(190, Math.min(480, Math.round(w - dx))))}
                onReset={() => setRightPanelWidth(290)}
              />
              <RightInspector
              doc={activeDoc}
              slide={activeSlide}
              mode={mode}
              selectedElements={selectedElements}
              onStartPresentation={(fromCurrent) => void handleStartPresentation(fromCurrent)}
              onUpdateSlideMeta={(patch, label) => {
                commitDocMutation(label, (doc) => ({
                  ...doc,
                  slides: doc.slides.map((s, idx) =>
                    idx === activeSession.activeSlideIndex ? { ...s, ...patch, dirty: true } : s
                  ),
                }));
              }}
              onUpdateSlideLayout={(layout) => {
                commitDocMutation('Change Slide Layout', (doc) => changeSlideLayout(doc, activeSlide.id, layout));
              }}
              onUpdateSlideBackground={(bg: SlideBackground) => {
                commitDocMutation('Change Background', (doc) =>
                  changeSlideBackground(doc, activeSession.selectedSlideIds, bg)
                );
              }}
              onChangeDimensions={(w, h) => {
                commitDocMutation('Change Slide Dimensions', (doc) => changeSlideDimensions(doc, w, h, true));
              }}
              onUpdateSelectedElements={(updater, label) => {
                const selSet = new Set(activeSession.selectedElementIds);
                commitDocMutation(label, (doc) => ({
                  ...doc,
                  slides: doc.slides.map((s, idx) =>
                    idx === activeSession.activeSlideIndex
                      ? { ...s, elements: s.elements.map((el) => (selSet.has(el.id) ? updater(el) : el)), dirty: true }
                      : s
                  ),
                }));
              }}
              onDeleteSelectedElements={() => {
                const selSet = new Set(activeSession.selectedElementIds);
                commitDocMutation(
                  'Delete Objects',
                  (doc) => ({
                    ...doc,
                    slides: doc.slides.map((s, idx) =>
                      idx === activeSession.activeSlideIndex
                        ? { ...s, elements: s.elements.filter((el) => !selSet.has(el.id) || el.locked), dirty: true }
                        : s
                    ),
                  }),
                  []
                );
              }}
              onDuplicateSelectedElements={() => {
                const dups = selectedElements.map((el) => cloneElementWithNewIds(el, 20));
                commitDocMutation(
                  'Duplicate Objects',
                  (doc) => ({
                    ...doc,
                    slides: doc.slides.map((s, idx) =>
                      idx === activeSession.activeSlideIndex ? { ...s, elements: [...s.elements, ...dups], dirty: true } : s
                    ),
                  }),
                  dups.map((d) => d.id)
                );
              }}
              onGroup={() => {
                const res = groupSelectedElements(activeSlide.elements, activeSession.selectedElementIds);
                if (res.groupId) {
                  commitDocMutation(
                    'Group Objects',
                    (doc) => ({
                      ...doc,
                      slides: doc.slides.map((s, i) =>
                        i === activeSession.activeSlideIndex ? { ...s, elements: res.elements, dirty: true } : s
                      ),
                    }),
                    [res.groupId]
                  );
                }
              }}
              onUngroup={() => {
                const res = ungroupSelectedElements(activeSlide.elements, activeSession.selectedElementIds);
                if (res.ungroupedIds.length > 0) {
                  commitDocMutation(
                    'Ungroup',
                    (doc) => ({
                      ...doc,
                      slides: doc.slides.map((s, i) =>
                        i === activeSession.activeSlideIndex ? { ...s, elements: res.elements, dirty: true } : s
                      ),
                    }),
                    res.ungroupedIds
                  );
                }
              }}
              onAlign={(alignMode: AlignMode) => {
                const next = alignElements(
                  activeSlide.elements,
                  activeSession.selectedElementIds,
                  alignMode,
                  activeDoc.slideWidth,
                  activeDoc.slideHeight
                );
                commitDocMutation(`Align ${alignMode}`, (doc) => ({
                  ...doc,
                  slides: doc.slides.map((s, i) =>
                    i === activeSession.activeSlideIndex ? { ...s, elements: next, dirty: true } : s
                  ),
                }));
              }}
              onDistribute={(axis) => {
                const next = distributeElements(activeSlide.elements, activeSession.selectedElementIds, axis);
                commitDocMutation(`Distribute ${axis}`, (doc) => ({
                  ...doc,
                  slides: doc.slides.map((s, i) =>
                    i === activeSession.activeSlideIndex ? { ...s, elements: next, dirty: true } : s
                  ),
                }));
              }}
              onReorderZ={(action) => {
                const next = reorderElementZOrder(activeSlide.elements, activeSession.selectedElementIds, action);
                commitDocMutation(`Arrange ${action}`, (doc) => ({
                  ...doc,
                  slides: doc.slides.map((s, i) =>
                    i === activeSession.activeSlideIndex ? { ...s, elements: next, dirty: true } : s
                  ),
                }));
              }}
              onReplaceImage={async (elementId) => {
                if (!window.slideflow) return;
                const res = await window.slideflow.openImageDialog();
                if (res) await handleInsertImageFile(res, elementId);
              }}
              onToggleCropMode={() => setEditTool((t) => (t === 'crop' ? 'select' : 'crop'))}
              isCropMode={editTool === 'crop'}
              onOpenWarnings={() => setWarningsOpen(true)}
              width={rightPanelWidth}
              onCollapse={() => setRightPanelOpen(false)}
            />
            </>
          )}
        </div>
      )}

      {mode !== 'presenter' && mode !== 'smartboard' && (
        <BottomBar
          currentSlideIndex={activeSession.activeSlideIndex}
          totalSlides={activeDoc.slides.length}
          viewport={viewport}
          diagnostics={diagnostics}
          showDiagnostics={settings.grid.showDiagnostics}
          onPrevSlide={() => stepSlideRelative(-1)}
          onNextSlide={() => stepSlideRelative(1)}
          onJumpToSlide={(idx) => handleSelectSlide(idx, 'single')}
          onSetZoomPercent={(pct) =>
            applyViewportAndMirror((vp) => zoomAtPoint(vp, percentToZoom(pct), vp.viewportWidth / 2, vp.viewportHeight / 2))
          }
          onFitSlide={() =>
            applyActivePaneZoom((vp, sw, sh) => fitSlide(vp.viewportWidth, vp.viewportHeight, sw, sh, 32))
          }
          onFitWidth={() =>
            applyActivePaneZoom((vp, sw, sh) => fitWidth(vp.viewportWidth, vp.viewportHeight, sw, sh, 32))
          }
          onFitHeight={() =>
            applyActivePaneZoom((vp, sw, sh) => fitHeight(vp.viewportWidth, vp.viewportHeight, sw, sh, 32))
          }
          onActualSize={() =>
            applyActivePaneZoom((vp, sw, sh) => actualSize(vp.viewportWidth, vp.viewportHeight, sw, sh))
          }
          onResetZoom={() =>
            applyActivePaneZoom((vp, sw, sh) => fitSlide(vp.viewportWidth, vp.viewportHeight, sw, sh, 32))
          }
          onOpenSlideBrowser={() => setSlideBrowserOpen(true)}
        />
      )}

      {/* Status Toast */}
      {statusToast && (
        <div role="status" className="sf-toast">
          {statusToast}
        </div>
      )}

      {shouldShowUpdateBanner(
        updateState,
        settings.updates.dismissedVersion,
        isPresentationSessionActive
      ) &&
        updateState && (
          <div
            role="status"
            aria-label="Application update notification"
            className="sf-dialog-card"
            style={{
              position: 'fixed',
              right: 16,
              bottom: 40,
              zIndex: 45,
              maxWidth: 360,
              boxShadow: 'var(--shadow-lg)',
              borderColor: 'var(--accent-primary-border)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)' }}>
                {updateState.deliveryMode === 'manual-dmg'
                  ? `SlideFlow Studio v${updateState.availableVersion} Available`
                  : `Update v${updateState.availableVersion} Ready to Install`}
              </span>
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
              {updateState.deliveryMode === 'manual-dmg'
                ? 'A newer DMG release is available on GitHub Releases.'
                : 'Verified in background. Restart when convenient to finish updating.'}
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {updateState.canAutoInstall ? (
                <button
                  type="button"
                  className="sf-btn sf-btn-primary"
                  onClick={() => void window.slideflow?.installUpdateAndRestart?.(false)}
                >
                  Install &amp; Restart
                </button>
              ) : (
                <button
                  type="button"
                  className="sf-btn sf-btn-primary"
                  onClick={() => void window.slideflow?.openUpdateReleasePage?.()}
                >
                  Download DMG
                </button>
              )}
              <button
                type="button"
                className="sf-btn sf-btn-outline"
                onClick={() => {
                  setSettingsInitialTab('updates');
                  setSettingsOpen(true);
                }}
              >
                Details
              </button>
              <button
                type="button"
                className="sf-btn sf-btn-outline"
                onClick={() => {
                  const ver = updateState.availableVersion!;
                  void window.slideflow?.dismissUpdate?.(ver);
                }}
              >
                Later
              </button>
            </div>
          </div>
        )}

      <GlobalSearchBar
        isOpen={searchBarOpen}
        focusTrigger={searchFocusTrigger}
        doc={activeDoc}
        activeSlideIndex={activeSession.activeSlideIndex}
        annotationsBySlide={visibleAnnotationsBySlide}
        annotationVersion={annotationsVersion}
        shortcutHint={formatShortcut(keymap.findInPresentation)}
        onClose={() => {
          setSearchBarOpen(false);
          setSearchMatches([]);
          setActiveSearchMatchIdx(-1);
        }}
        onJumpToHit={(match) => {
          handleSelectSlide(match.slideIndex, 'single');
        }}
        onMatchesChanged={(matches, activeIdx) => {
          setSearchMatches(matches);
          setActiveSearchMatchIdx(activeIdx);
        }}
      />

      <FullScreenSlideBrowser
        isOpen={slideBrowserOpen}
        doc={activeDoc}
        renderer={renderer}
        activeSlideIndex={activeSession.activeSlideIndex}
        annotationsBySlide={visibleAnnotationsBySlide}
        onClose={() => setSlideBrowserOpen(false)}
        onSelectLiveSlide={(idx) => handleSelectSlide(idx, 'single')}
        onToggleFavorite={toggleFavoriteSlide}
        onDuplicateSlides={(slideIds) => {
          commitDocMutation('Duplicate Slides', (doc) => duplicateSlidesByIds(doc, slideIds).doc);
        }}
        onReorderSlides={(movingIds, targetIndex) => {
          commitDocMutation('Reorder Slides', (doc) => reorderSlidesByIds(doc, movingIds, targetIndex));
        }}
        onToggleHideSlides={(slideIds, hidden) => {
          commitDocMutation(hidden ? 'Hide Slides' : 'Show Slides', (doc) => setSlideHidden(doc, slideIds, hidden));
        }}
      />

      {/* Dialogs */}
      <ExportDialog
        open={exportOpen}
        doc={activeDoc}
        activeSlideIndex={activeSession.activeSlideIndex}
        selectedSlideIndices={activeDoc.slides
          .map((s, idx) => (activeSession.selectedSlideIds.includes(s.id) ? idx : -1))
          .filter((i) => i >= 0)}
        onClose={() => setExportOpen(false)}
        onExecuteExport={handleExecuteExport}
      />

      <DisplayManagerDialog
        open={displaysOpen}
        displays={displays}
        prefs={displayPrefs}
        onClose={() => setDisplaysOpen(false)}
        onUpdatePrefs={async (patch) => {
          const next = { ...displayPrefs, ...patch };
          setDisplayPrefs(next);
          if (
            patch.mirrorMode !== undefined ||
            patch.interactiveDisplayIds !== undefined ||
            patch.controlAuthority !== undefined
          ) {
            setPresenterState((p) => ({
              ...p,
              mirrorMode: patch.mirrorMode ?? p.mirrorMode,
              interactiveDisplayIds: patch.interactiveDisplayIds ?? p.interactiveDisplayIds,
              controlAuthority: patch.controlAuthority ?? p.controlAuthority,
            }));
          }
          if (window.slideflow) {
            await window.slideflow.setDisplayPreferences(next);
          }
        }}
      />

      <SettingsDialog
        open={settingsOpen}
        initialTab={settingsInitialTab}
        settings={settings}
        diagnosticsEnabled={diagnosticsEnabled}
        updateState={updateState}
        onCheckForUpdates={() => {
          void window.slideflow?.checkForUpdates?.();
        }}
        onDownloadUpdate={() => {
          void window.slideflow?.downloadUpdate?.();
        }}
        onInstallAndRestart={async (confirmEndPresentation) => {
          const res = await window.slideflow?.installUpdateAndRestart?.(confirmEndPresentation);
          if (res && !res.started) {
            showToast(res.message, 4500);
          }
        }}
        onDismissUpdate={(ver) => {
          void window.slideflow?.dismissUpdate?.(ver);
        }}
        onOpenUpdateReleasePage={() => {
          void window.slideflow?.openUpdateReleasePage?.();
        }}
        onMarkFreezeIncident={async () => {
          const inc = await window.slideflow?.markDiagnosticIncident?.('Marked manually from Settings');
          if (inc) {
            showToast(`Marked freeze incident (${inc.incidentId}) locally.`, 4000);
          }
        }}
        onExportDiagnostics={async () => {
          const res = await window.slideflow?.exportDiagnosticsBundle?.();
          if (res?.ok) {
            showToast(`Exported redacted diagnostics (${res.incidentCount} incidents).`, 5000);
          } else {
            showToast(res?.message || 'Diagnostics export unavailable.', 4000);
          }
        }}
        onClose={() => setSettingsOpen(false)}
        onUpdateSettings={(next) => {
          persistSettings(next);
        }}
      />

      <WarningsDialog open={warningsOpen} warnings={activeDoc.warnings} onClose={() => setWarningsOpen(false)} />

      <ShortcutsDialog
        open={shortcutsOpen}
        customShortcuts={settings.customShortcuts}
        showShortcutHints={settings.showShortcutHints}
        gestures={settings.gestures}
        onToggleShortcutHints={toggleShortcutHints}
        onUpdateCustomShortcuts={(nextCustom) => {
          commitSettingsPatch((prev) => ({ ...prev, customShortcuts: nextCustom }));
        }}
        onClose={() => setShortcutsOpen(false)}
      />

      {helpOpen && (
        <React.Suspense fallback={null}>
          <HelpOnboardingDialog
            open={helpOpen}
            initialSection={helpSection}
            onClose={() => setHelpOpen(false)}
            onOpenShortcuts={() => setShortcutsOpen(true)}
            onStartTour={(tourId) => {
              setHelpOpen(false);
              setActiveTourId(tourId);
            }}
          />
        </React.Suspense>
      )}

      {activeTourId && (
        <React.Suspense fallback={null}>
          <SpotlightTourOverlay
            tourId={activeTourId}
            currentMode={mode}
            onSwitchMode={handleChangeMode}
            onClose={() => setActiveTourId(null)}
          />
        </React.Suspense>
      )}

      <RecoveryDialog
        entries={recoveryEntries}
        onRestore={(entry) => {
          void (async () => {
            try {
              const recoveredDoc = JSON.parse(entry.documentJson) as SlideFlowDocument;
              let finalDoc: SlideFlowDocument = recoveredDoc;
              let sourceWarning: string | null = null;

              const needsSourceRehydrate =
                recoveredDoc.sourceFormat === 'pdf' ||
                recoveredDoc.sourceFormat === 'dicom' ||
                recoveredDoc.sourceFormat === 'media' ||
                (recoveredDoc.sourceFormat === 'pptx' && !recoveredDoc.originalPptxBase64);

              if (needsSourceRehydrate && window.slideflow?.reopenRecoverySource) {
                try {
                  const reopened = await window.slideflow.reopenRecoverySource(entry.docId);
                  if (reopened.ok && reopened.kind === 'file') {
                    const f = reopened.file;
                    if (recoveredDoc.sourceFormat === 'pptx') {
                      finalDoc = {
                        ...recoveredDoc,
                        originalPptxBase64: f.base64,
                        fileToken: f.fileToken,
                        readOnlySource: f.canWrite === false,
                      };
                    } else {
                      const studyToken = f.dicomStudyToken;
                      const freshDoc = await loadDocumentFromBase64(f.base64, {
                        filePath: f.filePath,
                        fileName: f.fileName,
                        extension: f.extension,
                        ...(studyToken && typeof window.slideflow?.readDicomStudyFile === 'function'
                          ? {
                              dicomStudySource: {
                                sourceKind: 'disk-backed' as const,
                                studyToken,
                                readFileBytes: async (fileName: string) => {
                                  const res = await window.slideflow!.readDicomStudyFile({
                                    studyToken,
                                    fileName,
                                  });
                                  return res.ok && res.bytes ? res.bytes : null;
                                },
                                onRelease: () => {
                                  void window.slideflow?.releaseDicomStudy?.(studyToken);
                                },
                              },
                            }
                          : {}),
                      });
                      freshDoc.fileToken = f.fileToken;
                      if (studyToken) {
                        dicomStudyTokensRef.current[freshDoc.id] = studyToken;
                      }
                      if (f.canWrite === false) freshDoc.readOnlySource = true;
                      finalDoc = {
                        ...freshDoc,
                        title: recoveredDoc.title || freshDoc.title,
                        dirty: recoveredDoc.dirty,
                        bookmarks: recoveredDoc.bookmarks,
                        slides: freshDoc.slides.map((sl, sIdx) => {
                          const recSlide = recoveredDoc.slides[sIdx];
                          return recSlide
                            ? {
                                ...sl,
                                notes: recSlide.notes,
                                hidden: recSlide.hidden,
                                title: recSlide.title || sl.title,
                              }
                            : sl;
                        }),
                      };
                    }
                  } else if (reopened.ok && reopened.kind === 'dicom-dir') {
                    const folder = reopened.dicomFolder;
                    if (
                      folder.studyToken &&
                      folder.fileManifest &&
                      folder.fileManifest.length > 0 &&
                      typeof window.slideflow?.readDicomStudyFile === 'function'
                    ) {
                      const studyToken = folder.studyToken;
                      const freshDoc = await loadDicomStudyFromSource({
                        title: recoveredDoc.title || folder.folderName,
                        filePath: folder.folderName,
                        fileManifest: folder.fileManifest,
                        studyToken,
                        sourceKind: 'disk-backed',
                        readFileBytes: async (fileName) => {
                          const res = await window.slideflow!.readDicomStudyFile({ studyToken, fileName });
                          return res.ok && res.bytes ? res.bytes : null;
                        },
                        onRelease: () => {
                          void window.slideflow?.releaseDicomStudy?.(studyToken);
                        },
                      });
                      dicomStudyTokensRef.current[freshDoc.id] = studyToken;
                      finalDoc = {
                        ...freshDoc,
                        bookmarks: recoveredDoc.bookmarks,
                        dirty: recoveredDoc.dirty,
                      };
                    }
                  } else if (!reopened.ok) {
                    sourceWarning = reopened.message;
                  }
                } catch (err) {
                  sourceWarning = err instanceof Error ? err.message : String(err);
                }
              }

              setSessions((prev) => [
                ...prev,
                {
                  doc: finalDoc,
                  history: new HistoryManager(),
                  activeSlideIndex: 0,
                  selectedSlideIds: finalDoc.slides[0] ? [finalDoc.slides[0].id] : [],
                  selectedElementIds: [],
                },
              ]);
              setActiveDocId(finalDoc.id);

              let restoredSlideIdx = 0;
              if (entry.sessionJson) {
                try {
                  const parsed = parseTeachingSessionJson(entry.sessionJson);
                  const remapped = applyTeachingSession(parsed.session, finalDoc);
                  restoredSlideIdx = remapped.activeSlideIndex;
                } catch {
                  // Ignore corrupt session payload while still restoring document
                }
              }
              syncSessionSwitch(finalDoc, restoredSlideIdx);
              setRecoveryEntries((prev) => prev.filter((e) => e.docId !== entry.docId));
              void window.slideflow?.clearRecovery(entry.docId);
              if (sourceWarning) {
                showToast(`Recovered "${finalDoc.title}" with warning: ${sourceWarning}`, 6500);
              } else {
                showToast(`Recovered "${finalDoc.title}"`);
              }
            } catch {
              setRecoveryEntries([]);
            }
          })();
        }}
        onDiscardAll={() => {
          setRecoveryEntries([]);
          void window.slideflow?.clearAllRecoveries();
        }}
      />
    </div>
  );
};
