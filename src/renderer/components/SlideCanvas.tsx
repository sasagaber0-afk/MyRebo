import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  resolveAnnotationLayerId,
  type AnnotationItem,
  type AnnotationLayerId,
  type AnnotationPoint,
  type ImageElement,
  type MediaElement,
  type ShapeElement,
  type SlideElement,
  type SlideFlowDocument,
  type SlideModel,
  type TextElement,
} from '@shared/documentModel';
import {
  resolveMediaStateForPane,
  type MediaControlCommand,
  type MediaPlaybackState,
} from '@shared/mediaPlayback';
import {
  findPrimaryVideoElement,
  resolvePaneContentKind,
} from '@shared/multiPane';
import {
  formatDicomOverlayText,
  resolveDicomBurnInWarning,
  type DicomWindowLevel,
} from '@shared/dicomModel';
import {
  computeAutoWindowLevel,
  dicomRuntimeStore,
  extractDicomPixelsFromRgba,
  renderDicomSliceToRgba,
} from '@engine/dicom/dicomPixelPipeline';
import type { DicomSliceMeta } from '@shared/dicomModel';
import {
  MediaOverlayPlayerSurface,
  MediaOverlayTransport,
  computeMediaSurfaceTransform,
} from './MediaOverlayPlayer';
import type {
  GestureActionId,
  GestureSettings,
  SmartBoardSettings,
  EditorGridSettings,
} from '@shared/settings';
import { DEFAULT_APP_SETTINGS } from '@shared/settings';
import {
  resolveMouseButtonAction,
  resolveWheelIntent,
  type ControlsModesState,
  type QuickInkStroke,
} from '@shared/controlsModes';
import { TouchGestureRecognizer } from '@engine/input/gestureEngine';
import {
  DEFAULT_RADIOLOGY_FILTER,
  buildRadiologyCssFilter,
  type AudienceOutputState,
  type RadiologyFilter,
  type WhiteboardState,
} from '@shared/ipc';
import { computeWheelZoomFactor } from '@shared/platform';
import { computeSliceScrubSteps, resolveSmartBoardPointerBehavior } from '@shared/smartBoardTouch';
import { computeDicomRoiStats, resolveSlideMmPerPt } from '@shared/clinicalTools';
import { AnnotationStore, computeDistancePt, createAnnotationItem, type AnnotationToolSettings } from '@engine/annotations/annotationEngine';
import {
  applyHandleResizeToBBox,
  computeMultiAnnotationBounds,
  drawAnnotationSelectionOverlay,
  findAnnotationsInMarquee,
  hitTestAnnotationItems,
  hitTestSelectionHandle,
  resizeAnnotationItem,
  translateAnnotationItem,
  type AnnotationBBox,
  type SelectionHandleId,
} from '@engine/annotations/annotationSelection';
import {
  computeSnapAdjustment,
  drawSelectionOverlay,
  findElementsInMarquee,
  getSelectionBounds,
  hitTestSelectionHandles,
  resizeElementWithHandle,
  translateElement,
  type HandleKind,
  type SnapGuide,
} from '@engine/editor/selectionEngine';
import { getPdfBundle } from '@engine/parser/pdfParser';
import { SlideRenderer, type RenderDiagnostics } from '@engine/renderer/slideRenderer';
import {
  clampPanToSlide,
  fitSlide,
  fromNormalizedViewport,
  panBy,
  screenToSlide,
  slideToScreen,
  toNormalizedViewport,
  zoomAtPoint,
  zoomByFactor,
  type ViewportState,
} from '@engine/zoom/zoomEngine';
import { makeId } from '@engine/document/documentFactory';

export type EditCanvasTool = 'select' | 'pan' | 'freeform' | 'crop';

function safeSetPointerCapture(el: Element, pointerId: number): void {
  try {
    el.setPointerCapture(pointerId);
  } catch {
    // Ignore NotFoundError / InvalidStateError on cancelled or synthetic pointers
  }
}

interface SlideCanvasProps {
  doc: SlideFlowDocument;
  slide: SlideModel;
  mode: 'reading' | 'presenter' | 'smartboard' | 'edit' | 'audience';
  renderer: SlideRenderer;
  viewport: ViewportState;
  onViewportChange: (next: ViewportState) => void;
  onLiveViewportChange?: (next: ViewportState) => void;
  annotations: AnnotationItem[];
  annotationStore?: AnnotationStore;
  annotationSettings?: AnnotationToolSettings;
  onAnnotationsChanged?: () => void;
  // CT/MRI Radiology adjustments
  radiologyFilter?: RadiologyFilter;
  onRadiologyFilterChange?: (next: RadiologyFilter) => void;
  dicomWindowLevel?: DicomWindowLevel | null;
  onDicomWindowLevelChange?: (next: DicomWindowLevel) => void;
  dicomPrivacyMask?: boolean;
  // Presenter pointer overlays
  laserPoint?: { x: number; y: number; active: boolean } | null;
  spotlightPoint?: { x: number; y: number; radius?: number; dimOpacity?: number; active: boolean } | null;
  magnifierPoint?: { x: number; y: number; scale?: number; radius?: number; active: boolean } | null;
  onPointerActivity?: (
    kind: 'laser' | 'spotlight' | 'magnifier',
    pt: { x: number; y: number; active: boolean } | null
  ) => void;
  // Navigation & links
  onNextSlide?: () => void;
  onPrevSlide?: () => void;
  onJumpToSlide?: (index: number) => void;
  onOpenExternalUrl?: (url: string) => void;
  // Edit mode controls
  editTool?: EditCanvasTool;
  selectedElementIds?: string[];
  onSelectElements?: (ids: string[]) => void;
  onPreviewElementsChange?: (elements: SlideElement[]) => void;
  onCommitElementsChange?: (elements: SlideElement[], label: string) => void;
  onCompleteFreeform?: (points: Array<{ x: number; y: number }>, bounds: { x: number; y: number; width: number; height: number }) => void;
  gridSettings?: EditorGridSettings;
  smartBoardSettings?: SmartBoardSettings;
  gestureSettings?: GestureSettings;
  onGestureAction?: (actionId: GestureActionId, direction: 'up' | 'down' | 'left' | 'right') => void;
  hideAnnotations?: boolean;
  whiteboard?: WhiteboardState | null;
  cineScrollMode?: boolean;
  calibratingRuler?: boolean;
  audienceFrame?: {
    visible: boolean;
    aspectRatio: number;
    mirrorMode: boolean;
    outputState: AudienceOutputState;
  } | null;
  onAdjustPointerSize?: (delta: number) => void;
  onAnnotationAdded?: (item: AnnotationItem) => void;
  onAnnotationErased?: (slideId: string, pt: AnnotationPoint, radiusPt: number) => void;
  onBlockedLockedLayer?: (layerId: AnnotationLayerId) => void;
  onTogglePin?: (slideId: string, itemId: string) => void;
  onCompleteCalibrationLine?: (distPt: number) => void;
  onDiagnostics?: (diag: RenderDiagnostics) => void;
  searchHighlight?: { elementIds: string[]; activeElementId?: string | null } | null;
  readOnly?: boolean;
  controlsModes?: ControlsModesState;
  onPaneFocus?: () => void;
  paneId?: string;
  annotationScopeKey?: string;
  quickOverlayStrokes?: QuickInkStroke[];
  onAddQuickOverlayStroke?: (stroke: QuickInkStroke) => void;
  canPrevSlide?: boolean;
  canNextSlide?: boolean;
  mediaStates?: Record<string, MediaPlaybackState>;
  onMediaCommand?: (cmd: MediaControlCommand) => void;
}

function drawQuickOverlayOnContext(
  octx: CanvasRenderingContext2D,
  dpr: number,
  vp: ViewportState,
  strokes: QuickInkStroke[],
  liveStroke: QuickInkStroke | null,
  laserTrail: Array<{ x: number; y: number; t: number }>,
  laserColor: string,
  nowMs: number
): void {
  const allStrokes = liveStroke ? [...strokes, liveStroke] : strokes;
  const activeTrail = laserTrail.filter((p) => nowMs - p.t <= 650);
  if (allStrokes.length === 0 && activeTrail.length === 0) return;

  octx.save();
  octx.setTransform(dpr * vp.zoom, 0, 0, dpr * vp.zoom, dpr * vp.panX, dpr * vp.panY);
  octx.lineCap = 'round';
  octx.lineJoin = 'round';

  for (const stroke of allStrokes) {
    if (stroke.points.length === 0) continue;
    octx.save();
    octx.globalAlpha = stroke.mode === 'highlighter' ? 0.36 : 0.92;
    octx.strokeStyle = stroke.color;
    octx.lineWidth = stroke.widthPt;
    octx.beginPath();
    if (stroke.points.length === 1) {
      const p = stroke.points[0];
      octx.moveTo(p.x, p.y);
      octx.lineTo(p.x + 0.25, p.y + 0.25);
    } else {
      octx.moveTo(stroke.points[0].x, stroke.points[0].y);
      for (let i = 1; i < stroke.points.length; i++) {
        octx.lineTo(stroke.points[i].x, stroke.points[i].y);
      }
    }
    octx.stroke();
    octx.restore();
  }

  if (activeTrail.length > 0) {
    for (let i = 1; i < activeTrail.length; i++) {
      const prev = activeTrail[i - 1];
      const cur = activeTrail[i];
      const age = nowMs - cur.t;
      const life = Math.max(0, 1 - age / 650);
      octx.save();
      octx.strokeStyle = laserColor;
      octx.globalAlpha = life * 0.85;
      octx.lineWidth = (5.5 * life + 1.2) / Math.max(0.5, vp.zoom);
      octx.beginPath();
      octx.moveTo(prev.x, prev.y);
      octx.lineTo(cur.x, cur.y);
      octx.stroke();
      octx.restore();
    }
    const head = activeTrail[activeTrail.length - 1];
    const headLife = Math.max(0, 1 - (nowMs - head.t) / 650);
    if (headLife > 0.04) {
      const r = 7 / Math.max(0.5, vp.zoom);
      octx.save();
      octx.globalAlpha = Math.min(1, headLife * 1.15);
      octx.fillStyle = laserColor;
      octx.beginPath();
      octx.arc(head.x, head.y, r * 1.45, 0, Math.PI * 2);
      octx.fill();
      octx.fillStyle = '#FFFFFF';
      octx.beginPath();
      octx.arc(head.x, head.y, r * 0.55, 0, Math.PI * 2);
      octx.fill();
      octx.restore();
    }
  }

  octx.restore();
}

type DragMode =
  | { kind: 'none' }
  | { kind: 'pan'; lastX: number; lastY: number }
  | {
      kind: 'windowLevel';
      startX: number;
      startY: number;
      initBrightness: number;
      initContrast: number;
      isDicom?: boolean;
      initDicomWw?: number;
      initDicomWc?: number;
    }
  | { kind: 'sliceScrub'; lastY: number; accDy: number }
  | { kind: 'videoScrub'; elementId: string; lastX: number; accDx: number }
  | { kind: 'marquee'; startX: number; startY: number; curX: number; curY: number }
  | {
      kind: 'move';
      startSlideX: number;
      startSlideY: number;
      initialElements: SlideElement[];
      moved: boolean;
    }
  | {
      kind: 'handle';
      handle: HandleKind;
      startSlideX: number;
      startSlideY: number;
      initialElements: SlideElement[];
      centerX: number;
      centerY: number;
      startAngleDeg: number;
    }
  | { kind: 'annotate'; kindName: AnnotationItem['kind']; points: AnnotationPoint[] }
  | { kind: 'eraseDrag'; lastSlidePt: AnnotationPoint; radiusPt: number }
  | {
      kind: 'annMove';
      startSlidePt: AnnotationPoint;
      origItems: AnnotationItem[];
      selectedIds: string[];
      moved: boolean;
    }
  | {
      kind: 'annResize';
      handle: SelectionHandleId;
      origBounds: AnnotationBBox;
      startSlidePt: AnnotationPoint;
      origItems: AnnotationItem[];
      selectedIds: string[];
    }
  | { kind: 'annMarquee'; startX: number; startY: number; curX: number; curY: number }
  | { kind: 'freeformDraw'; points: Array<{ x: number; y: number }> }
  | { kind: 'touchSwipe'; startX: number; startY: number; pointerId: number }
  | { kind: 'quickInk'; stroke: QuickInkStroke };

export const SlideCanvas: React.FC<SlideCanvasProps> = ({
  doc,
  slide,
  mode,
  renderer,
  viewport,
  onViewportChange,
  onLiveViewportChange,
  annotations,
  annotationStore,
  annotationSettings,
  onAnnotationsChanged,
  radiologyFilter,
  onRadiologyFilterChange,
  dicomWindowLevel,
  onDicomWindowLevelChange,
  dicomPrivacyMask,
  laserPoint,
  spotlightPoint,
  magnifierPoint,
  onPointerActivity,
  onNextSlide,
  onPrevSlide,
  onJumpToSlide,
  onOpenExternalUrl,
  editTool = 'select',
  selectedElementIds = [],
  onSelectElements,
  onPreviewElementsChange,
  onCommitElementsChange,
  onCompleteFreeform,
  gridSettings,
  smartBoardSettings,
  gestureSettings,
  onGestureAction,
  hideAnnotations = false,
  whiteboard = null,
  cineScrollMode = false,
  calibratingRuler = false,
  audienceFrame,
  onAdjustPointerSize,
  onAnnotationAdded,
  onAnnotationErased,
  onBlockedLockedLayer,
  onTogglePin,
  onCompleteCalibrationLine,
  onDiagnostics,
  searchHighlight = null,
  readOnly = false,
  controlsModes,
  onPaneFocus,
  paneId,
  annotationScopeKey,
  quickOverlayStrokes,
  onAddQuickOverlayStroke,
  canPrevSlide,
  canNextSlide,
  mediaStates,
  onMediaCommand,
}) => {
  const effectiveSlideId = annotationScopeKey ?? (whiteboard?.active ? '__whiteboard__' : slide.id);
  const gestureScopeKeyRef = useRef<string>(effectiveSlideId);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pdfCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const mainCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [spacePressed, setSpacePressed] = useState(false);
  const [isPanningUi, setIsPanningUi] = useState(false);
  const [wlHud, setWlHud] = useState<{ brightness: number; contrast: number } | null>(null);
  const [dicomWlHud, setDicomWlHud] = useState<{ windowWidth: number; windowCenter: number } | null>(null);
  const [sliceScrubHud, setSliceScrubHud] = useState(false);
  const [videoScrubMode, setVideoScrubMode] = useState(false);
  const [videoScrubHud, setVideoScrubHud] = useState<string | null>(null);
  const [mediaDurations, setMediaDurations] = useState<Record<string, number>>({});
  const [mediaLocalTimes, setMediaLocalTimes] = useState<Record<string, number>>({});
  const [detectedVideoFps, setDetectedVideoFps] = useState<Record<string, { fps: number; vfr: boolean }>>({});
  const [guides, setGuides] = useState<SnapGuide[]>([]);
  const [livePreviewElements, setLivePreviewElements] = useState<SlideElement[] | null>(null);
  const [liveAnnotation, setLiveAnnotation] = useState<AnnotationItem | null>(null);
  const [selectedAnnIds, setSelectedAnnIds] = useState<string[]>([]);
  const [annMarqueeBox, setAnnMarqueeBox] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const [eraserHoverPt, setEraserHoverPt] = useState<AnnotationPoint | null>(null);
  const [marqueeBox, setMarqueeBox] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const [freeformPts, setFreeformPts] = useState<Array<{ x: number; y: number }>>([]);
  const [editingTextId, setEditingTextId] = useState<string | null>(null);
  const [editingTextValue, setEditingTextValue] = useState('');
  const [textAnnotationPrompt, setTextAnnotationPrompt] = useState<{
    slidePt: AnnotationPoint;
    screenPt: { x: number; y: number };
    value: string;
    kind: 'text' | 'pin';
  } | null>(null);
  const [assetTick, setAssetTick] = useState(0);

  const dragRef = useRef<DragMode>({ kind: 'none' });
  const angleDraftRef = useRef<AnnotationPoint[] | null>(null);
  const cobbDraftRef = useRef<AnnotationPoint[] | null>(null);
  const polyDraftRef = useRef<AnnotationPoint[] | null>(null);
  const lastCineStepAtRef = useRef(0);
  const activeTouchesRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStartRef = useRef<{ dist: number; midX: number; midY: number } | null>(null);
  const threeFingerPanRef = useRef<{ midX: number; midY: number } | null>(null);
  const gestureRecognizerRef = useRef<TouchGestureRecognizer>(new TouchGestureRecognizer());

  // Imperative viewport state for zero-lag 60-120fps pan/zoom without per-frame React re-renders
  const liveViewportRef = useRef<ViewportState>(viewport);
  const lastEmittedViewportRef = useRef<ViewportState | null>(null);
  if (
    lastEmittedViewportRef.current !== viewport &&
    (viewport.zoom !== liveViewportRef.current.zoom ||
      viewport.panX !== liveViewportRef.current.panX ||
      viewport.panY !== liveViewportRef.current.panY ||
      viewport.viewportWidth !== liveViewportRef.current.viewportWidth ||
      viewport.viewportHeight !== liveViewportRef.current.viewportHeight)
  ) {
    liveViewportRef.current = viewport;
  }

  const onViewportChangeRef = useRef(onViewportChange);
  onViewportChangeRef.current = onViewportChange;
  const onLiveViewportChangeRef = useRef(onLiveViewportChange);
  onLiveViewportChangeRef.current = onLiveViewportChange;
  const onAdjustPointerSizeRef = useRef(onAdjustPointerSize);
  onAdjustPointerSizeRef.current = onAdjustPointerSize;
  const onNextSlideRef = useRef(onNextSlide);
  onNextSlideRef.current = onNextSlide;
  const onPrevSlideRef = useRef(onPrevSlide);
  onPrevSlideRef.current = onPrevSlide;
  const onPaneFocusRef = useRef(onPaneFocus);
  onPaneFocusRef.current = onPaneFocus;
  const onCompleteCalibrationLineRef = useRef(onCompleteCalibrationLine);
  onCompleteCalibrationLineRef.current = onCompleteCalibrationLine;
  const onMediaCommandRef = useRef(onMediaCommand);
  onMediaCommandRef.current = onMediaCommand;
  const mediaStatesRef = useRef(mediaStates);
  mediaStatesRef.current = mediaStates;
  const paneIdRef = useRef(paneId);
  paneIdRef.current = paneId;
  const gestureSettingsRef = useRef(gestureSettings);
  gestureSettingsRef.current = gestureSettings;
  const mediaWrapperNodesRef = useRef<Map<string, { el: HTMLDivElement; element: MediaElement }>>(new Map());
  const videoWheelAccRef = useRef<{ acc: number; lastAt: number }>({ acc: 0, lastAt: 0 });
  const marqueeRef = useRef<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const lastDiagAtRef = useRef(0);
  const rafHandleRef = useRef<number | null>(null);
  const interactiveFrameRef = useRef(false);
  const settleTimerRef = useRef<number | null>(null);
  const viewportSyncTimerRef = useRef<number | null>(null);
  const wheelRafRef = useRef<number | null>(null);
  const pendingWheelRef = useRef({
    zoomFactor: 1,
    focalX: 0,
    focalY: 0,
    hasZoom: false,
    panDx: 0,
    panDy: 0,
    hasPan: false,
  });
  const slideWheelAccRef = useRef({ delta: 0, lastAt: 0 });
  const laserTrailRef = useRef<Array<{ x: number; y: number; t: number }>>([]);
  const laserRafRef = useRef<number | null>(null);
  const liveQuickStrokeRef = useRef<QuickInkStroke | null>(null);
  const lastPdfCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastPdfMetaRef = useRef<{
    docId: string;
    pageIndex: number;
    zoom: number;
    panX: number;
    panY: number;
    dpr: number;
  } | null>(null);
  const pdfRenderSerialRef = useRef(0);
  const dicomOffscreenRef = useRef<HTMLCanvasElement | null>(null);
  const dicomBitmapCacheRef = useRef<Map<string, ImageBitmap>>(new Map());
  const dicomJpegPixelsCacheRef = useRef<Map<string, { meta: DicomSliceMeta; pixels: Uint8Array }>>(new Map());
  const dicomBitmapPendingRef = useRef<Set<string>>(new Set());
  const [dicomBitmapTick, setDicomBitmapTick] = useState(0);
  const pointerMoveUiRafRef = useRef<number | null>(null);
  const pendingLiveAnnRef = useRef<AnnotationItem | null | undefined>(undefined);
  const pendingEraserHoverRef = useRef<AnnotationPoint | null | undefined>(undefined);
  const pendingPointerActRef = useRef<
    { kind: 'laser' | 'spotlight' | 'magnifier'; pt: { x: number; y: number; active: boolean } | null } | undefined
  >(undefined);

  const schedulePointerUiFlush = useCallback(() => {
    if (pointerMoveUiRafRef.current !== null) return;
    pointerMoveUiRafRef.current = window.requestAnimationFrame(() => {
      pointerMoveUiRafRef.current = null;
      if (pendingLiveAnnRef.current !== undefined) {
        const nextAnn = pendingLiveAnnRef.current;
        pendingLiveAnnRef.current = undefined;
        setLiveAnnotation(nextAnn);
      }
      if (pendingEraserHoverRef.current !== undefined) {
        const nextHover = pendingEraserHoverRef.current;
        pendingEraserHoverRef.current = undefined;
        setEraserHoverPt((prev) => (prev === null && nextHover === null ? null : nextHover));
      }
      if (pendingPointerActRef.current !== undefined) {
        const nextAct = pendingPointerActRef.current;
        pendingPointerActRef.current = undefined;
        onPointerActivity?.(nextAct.kind, nextAct.pt);
      }
    });
  }, [onPointerActivity]);

  const cancelPendingPointerUiFlush = useCallback(() => {
    if (pointerMoveUiRafRef.current !== null) {
      window.cancelAnimationFrame(pointerMoveUiRafRef.current);
      pointerMoveUiRafRef.current = null;
    }
    pendingLiveAnnRef.current = undefined;
    pendingEraserHoverRef.current = undefined;
    pendingPointerActRef.current = undefined;
  }, []);

  const activeElements = livePreviewElements ?? slide.elements;
  const selectedElements = useMemo(
    () => activeElements.filter((e) => selectedElementIds.includes(e.id)),
    [activeElements, selectedElementIds]
  );
  const selectionBounds = useMemo(() => getSelectionBounds(selectedElements), [selectedElements]);

  const renderInputsRef = useRef({
    doc,
    slide,
    renderer,
    mode,
    readOnly,
    annotations,
    liveAnnotation,
    livePreviewElements,
    selectedElements,
    selectedAnnIds,
    annMarqueeBox,
    eraserHoverPt,
    guides,
    marqueeBox,
    freeformPts,
    laserPoint,
    spotlightPoint,
    magnifierPoint,
    annotationSettings,
    gridSettings,
    smartBoardSettings,
    hideAnnotations,
    whiteboard,
    cineScrollMode,
    calibratingRuler,
    audienceFrame,
    editingTextId,
    onDiagnostics,
    searchHighlight,
    controlsModes,
    quickOverlayStrokes,
    dicomWindowLevel,
  });
  renderInputsRef.current = {
    doc,
    slide,
    renderer,
    mode,
    readOnly,
    annotations,
    liveAnnotation,
    livePreviewElements,
    selectedElements,
    selectedAnnIds,
    annMarqueeBox,
    eraserHoverPt,
    guides,
    marqueeBox,
    freeformPts,
    laserPoint,
    spotlightPoint,
    magnifierPoint,
    annotationSettings,
    gridSettings,
    smartBoardSettings,
    hideAnnotations,
    whiteboard,
    cineScrollMode,
    calibratingRuler,
    audienceFrame,
    editingTextId,
    onDiagnostics,
    searchHighlight,
    controlsModes,
    quickOverlayStrokes,
    dicomWindowLevel,
  };

  const drawOverlayOnly = useCallback(() => {
    const overlayCanvas = overlayCanvasRef.current;
    if (!overlayCanvas) return;

    const inp = renderInputsRef.current;
    const vp = liveViewportRef.current;
    if (mediaWrapperNodesRef.current.size > 0) {
      for (const entry of mediaWrapperNodesRef.current.values()) {
        entry.el.style.transform = computeMediaSurfaceTransform(vp, entry.element);
      }
    }
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const w = Math.max(1, vp.viewportWidth);
    const h = Math.max(1, vp.viewportHeight);
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);

    if (overlayCanvas.width !== targetW || overlayCanvas.height !== targetH) {
      overlayCanvas.width = targetW;
      overlayCanvas.height = targetH;
    }

    const octx = overlayCanvas.getContext('2d');
    if (!octx) return;

    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.clearRect(0, 0, targetW, targetH);

    if (inp.mode === 'presenter' && inp.audienceFrame?.visible) {
      const af = inp.audienceFrame;
      const aspect = Math.max(0.4, Math.min(4.0, af.aspectRatio || 16 / 9));
      const audW = 1000;
      const audH = Math.max(220, Math.round(1000 / aspect));
      const audVp = af.mirrorMode
        ? fromNormalizedViewport(
            toNormalizedViewport(vp, inp.doc.slideWidth, inp.doc.slideHeight, 32),
            audW,
            audH,
            inp.doc.slideWidth,
            inp.doc.slideHeight,
            0
          )
        : fitSlide(audW, audH, inp.doc.slideWidth, inp.doc.slideHeight, 0);

      const tlSlide = screenToSlide(audVp, 0, 0);
      const brSlide = screenToSlide(audVp, audW, audH);
      const minX = Math.max(0, Math.min(inp.doc.slideWidth, tlSlide.x));
      const minY = Math.max(0, Math.min(inp.doc.slideHeight, tlSlide.y));
      const maxX = Math.max(0, Math.min(inp.doc.slideWidth, brSlide.x));
      const maxY = Math.max(0, Math.min(inp.doc.slideHeight, brSlide.y));

      if (maxX - minX > 2 && maxY - minY > 2) {
        const tl = slideToScreen(vp, minX, minY);
        const br = slideToScreen(vp, maxX, maxY);
        const pad = 2;
        const bx = Math.max(pad, Math.min(w - pad, tl.x));
        const by = Math.max(pad, Math.min(h - pad, tl.y));
        const bx2 = Math.max(pad, Math.min(w - pad, br.x));
        const by2 = Math.max(pad, Math.min(h - pad, br.y));
        const bw = Math.max(8, bx2 - bx);
        const bh = Math.max(8, by2 - by);

        const isHalted = af.outputState === 'black' || af.outputState === 'white' || af.outputState === 'frozen';
        const accent =
          af.outputState === 'frozen'
            ? '#F59E0B'
            : af.outputState === 'black' || af.outputState === 'white'
            ? '#EF4444'
            : af.mirrorMode
            ? '#38BDF8'
            : '#10B981';
        const tagLabel =
          af.outputState === 'frozen'
            ? 'AUDIENCE FROZEN'
            : af.outputState === 'black'
            ? 'AUDIENCE BLACK'
            : af.outputState === 'white'
            ? 'AUDIENCE WHITE'
            : af.mirrorMode
            ? 'AUDIENCE VIEW'
            : 'AUDIENCE FULL SLIDE';

        octx.save();
        octx.setTransform(dpr, 0, 0, dpr, 0, 0);

        octx.strokeStyle = 'rgba(2, 6, 23, 0.78)';
        octx.lineWidth = 4;
        octx.setLineDash([8, 5]);
        octx.strokeRect(bx, by, bw, bh);

        octx.strokeStyle = accent;
        octx.lineWidth = 1.8;
        octx.strokeRect(bx, by, bw, bh);

        octx.setLineDash([]);
        const cs = Math.min(14, bw * 0.2, bh * 0.2);
        octx.lineWidth = 2.6;
        octx.beginPath();
        octx.moveTo(bx, by + cs);
        octx.lineTo(bx, by);
        octx.lineTo(bx + cs, by);
        octx.moveTo(bx + bw - cs, by);
        octx.lineTo(bx + bw, by);
        octx.lineTo(bx + bw, by + cs);
        octx.moveTo(bx + bw, by + bh - cs);
        octx.lineTo(bx + bw, by + bh);
        octx.lineTo(bx + bw - cs, by + bh);
        octx.moveTo(bx + cs, by + bh);
        octx.lineTo(bx, by + bh);
        octx.lineTo(bx, by + bh - cs);
        octx.stroke();

        octx.font = '700 10px Inter, sans-serif';
        const tw = octx.measureText(tagLabel).width;
        const pw = tw + 14;
        const ph = 18;
        const px = Math.min(w - pw - 6, Math.max(6, bx + 6));
        const py = by + 6 + ph < h ? by + 6 : Math.max(6, by - ph - 4);
        octx.fillStyle = isHalted ? 'rgba(127, 29, 29, 0.9)' : 'rgba(2, 6, 23, 0.86)';
        octx.strokeStyle = accent;
        octx.lineWidth = 1;
        octx.beginPath();
        octx.roundRect(px, py, pw, ph, 5);
        octx.fill();
        octx.stroke();
        octx.fillStyle = '#F8FAFC';
        octx.textAlign = 'left';
        octx.textBaseline = 'middle';
        octx.fillText(tagLabel, px + 7, py + ph / 2);
        octx.restore();
      }
    }

    if (inp.mode === 'edit' && !inp.readOnly) {
      drawSelectionOverlay(octx, inp.selectedElements, vp, dpr, inp.guides, inp.marqueeBox);

      if (inp.freeformPts.length > 0) {
        octx.save();
        octx.setTransform(dpr, 0, 0, dpr, 0, 0);
        octx.strokeStyle = '#3B82F6';
        octx.lineWidth = 2;
        octx.beginPath();
        inp.freeformPts.forEach((p, idx) => {
          const sp = slideToScreen(vp, p.x, p.y);
          if (idx === 0) octx.moveTo(sp.x, sp.y);
          else octx.lineTo(sp.x, sp.y);
        });
        octx.stroke();
        octx.restore();
      }
    } else {
      const selectedAnns =
        inp.selectedAnnIds.length > 0
          ? (inp.annotations ?? []).filter((it) => inp.selectedAnnIds.includes(it.id))
          : [];
      if (selectedAnns.length > 0 || inp.annMarqueeBox) {
        octx.save();
        octx.setTransform(dpr * vp.zoom, 0, 0, dpr * vp.zoom, dpr * vp.panX, dpr * vp.panY);
        drawAnnotationSelectionOverlay(octx, selectedAnns, inp.annMarqueeBox, vp.zoom);
        octx.restore();
      }
      if (inp.eraserHoverPt && inp.annotationSettings?.tool === 'eraser') {
        const sp = slideToScreen(vp, inp.eraserHoverPt.x, inp.eraserHoverPt.y);
        const radiusSlide = Math.max(4, (inp.annotationSettings.eraserSizePt ?? 16) / Math.max(0.4, vp.zoom));
        const rPx = Math.max(4, radiusSlide * vp.zoom);
        octx.save();
        octx.setTransform(dpr, 0, 0, dpr, 0, 0);
        octx.beginPath();
        octx.arc(sp.x, sp.y, rPx, 0, Math.PI * 2);
        octx.strokeStyle = 'rgba(15, 23, 42, 0.72)';
        octx.lineWidth = 2.5;
        octx.stroke();
        octx.beginPath();
        octx.arc(sp.x, sp.y, rPx, 0, Math.PI * 2);
        octx.strokeStyle = '#ffffff';
        octx.lineWidth = 1.2;
        octx.stroke();
        octx.restore();
      }
    }

    if (inp.mode !== 'edit' && !inp.readOnly && inp.controlsModes?.smartBoard.quickOverlayEnabled) {
      drawQuickOverlayOnContext(
        octx,
        dpr,
        vp,
        inp.quickOverlayStrokes ?? [],
        liveQuickStrokeRef.current,
        laserTrailRef.current,
        inp.controlsModes.smartBoard.quickOverlayColor,
        performance.now()
      );
    }
  }, []);

  const drawFrame = useCallback((interactive: boolean) => {
    const canvas = mainCanvasRef.current;
    const overlayCanvas = overlayCanvasRef.current;
    const pdfCanvas = pdfCanvasRef.current;
    if (!canvas || !overlayCanvas) return;

    const inp = renderInputsRef.current;
    const vp = liveViewportRef.current;
    if (mediaWrapperNodesRef.current.size > 0) {
      for (const entry of mediaWrapperNodesRef.current.values()) {
        entry.el.style.transform = computeMediaSurfaceTransform(vp, entry.element);
      }
    }
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const w = Math.max(1, vp.viewportWidth);
    const h = Math.max(1, vp.viewportHeight);
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);

    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const pdfBundle = inp.doc.sourceFormat === 'pdf' ? getPdfBundle(inp.doc.id) : undefined;
    const hasPdfBackdrop = Boolean(pdfBundle && inp.slide.pdfPageIndex && !inp.whiteboard?.active);
    const hasDicomBackdrop = Boolean(
      inp.doc.sourceFormat === 'dicom' && inp.slide.dicomMeta && !inp.whiteboard?.active
    );

    if (pdfCanvas) {
      if (pdfCanvas.width !== targetW || pdfCanvas.height !== targetH) {
        pdfCanvas.width = targetW;
        pdfCanvas.height = targetH;
      }
      const pctx = pdfCanvas.getContext('2d');
      if (pctx) {
        if (hasDicomBackdrop && inp.slide.dicomMeta) {
          pctx.setTransform(1, 0, 0, 1, 0, 0);
          pctx.clearRect(0, 0, targetW, targetH);
          const tl = slideToScreen(vp, 0, 0);
          const dx = tl.x * dpr;
          const dy = tl.y * dpr;
          const dw = Math.max(1, inp.doc.slideWidth * vp.zoom * dpr);
          const dh = Math.max(1, inp.doc.slideHeight * vp.zoom * dpr);
          pctx.fillStyle = '#020617';
          pctx.fillRect(dx, dy, dw, dh);

          const sliceEntry = dicomRuntimeStore.getSlice(inp.doc.id, inp.slide.dicomMeta.sliceKey);
          const bKey = sliceEntry ? `${inp.doc.id}::${sliceEntry.sliceKey}` : '';
          const jpegRaster = !sliceEntry?.pixels && bKey ? dicomJpegPixelsCacheRef.current.get(bKey) : undefined;
          const renderPixels = sliceEntry?.pixels ?? jpegRaster?.pixels;
          const renderMeta = jpegRaster?.meta ?? sliceEntry?.meta;
          if (renderPixels && renderMeta) {
            const cols = Math.max(1, renderMeta.columns);
            const rows = Math.max(1, renderMeta.rows);
            const effWl =
              !inp.dicomWindowLevel || inp.dicomWindowLevel.windowWidth <= 0
                ? {
                    ...computeAutoWindowLevel(renderPixels, renderMeta),
                    invert: Boolean(inp.dicomWindowLevel?.invert),
                  }
                : inp.dicomWindowLevel;
            const rgba = renderDicomSliceToRgba({ meta: renderMeta, pixels: renderPixels }, effWl);
            const off = dicomOffscreenRef.current ?? document.createElement('canvas');
            dicomOffscreenRef.current = off;
            if (off.width !== cols || off.height !== rows) {
              off.width = cols;
              off.height = rows;
            }
            const octx = off.getContext('2d');
            if (octx) {
              const imgData = new ImageData(new Uint8ClampedArray(rgba), cols, rows);
              octx.putImageData(imgData, 0, 0);
              pctx.imageSmoothingEnabled = true;
              pctx.imageSmoothingQuality = interactive ? 'low' : 'high';
              pctx.drawImage(off, dx, dy, dw, dh);
            }
          } else if (sliceEntry?.encodedFrameBytes && sliceEntry.encodedFrameBytes.byteLength > 0) {
            const cachedBmp = dicomBitmapCacheRef.current.get(bKey);
            if (cachedBmp) {
              pctx.imageSmoothingEnabled = true;
              pctx.drawImage(cachedBmp, dx, dy, dw, dh);
            } else if (!dicomBitmapPendingRef.current.has(bKey) && typeof createImageBitmap === 'function') {
              dicomBitmapPendingRef.current.add(bKey);
              const targetMeta = sliceEntry.meta;
              const blob = new Blob([sliceEntry.encodedFrameBytes as unknown as BlobPart], {
                type: sliceEntry.encodedMimeType || 'image/jpeg',
              });
              void createImageBitmap(blob)
                .then((bmp) => {
                  // Rasterize JPEG Baseline frame into pixel array so Window/Level, Presets & Invert apply uniformly
                  let extracted: { pixels: Uint8Array; samplesPerPixel: 1 | 3 } | null = null;
                  const scratch = document.createElement('canvas');
                  scratch.width = Math.max(1, targetMeta.columns || bmp.width);
                  scratch.height = Math.max(1, targetMeta.rows || bmp.height);
                  try {
                    const sctx = scratch.getContext('2d');
                    if (sctx) {
                      sctx.drawImage(bmp, 0, 0, scratch.width, scratch.height);
                      const imgData = sctx.getImageData(0, 0, scratch.width, scratch.height);
                      extracted = extractDicomPixelsFromRgba(
                        imgData.data,
                        scratch.width * scratch.height,
                        targetMeta.samplesPerPixel
                      );
                    }
                  } catch {
                    extracted = null;
                  } finally {
                    scratch.width = 0;
                    scratch.height = 0;
                  }

                  if (extracted) {
                    const updatedMeta: DicomSliceMeta = {
                      ...targetMeta,
                      columns: Math.max(1, targetMeta.columns || bmp.width),
                      rows: Math.max(1, targetMeta.rows || bmp.height),
                      samplesPerPixel: extracted.samplesPerPixel,
                      photometricInterpretation:
                        extracted.samplesPerPixel === 1
                          ? targetMeta.photometricInterpretation || 'MONOCHROME2'
                          : 'RGB',
                    };
                    dicomJpegPixelsCacheRef.current.set(bKey, {
                      meta: updatedMeta,
                      pixels: extracted.pixels,
                    });
                    const MAX_JPEG_RASTER_CACHE = 32;
                    while (dicomJpegPixelsCacheRef.current.size > MAX_JPEG_RASTER_CACHE) {
                      const oldest = dicomJpegPixelsCacheRef.current.keys().next().value;
                      if (!oldest) break;
                      dicomJpegPixelsCacheRef.current.delete(oldest);
                    }
                    bmp.close?.();
                  } else {
                    dicomBitmapCacheRef.current.set(bKey, bmp);
                    const MAX_DICOM_BITMAP_CACHE = 32;
                    while (dicomBitmapCacheRef.current.size > MAX_DICOM_BITMAP_CACHE) {
                      const oldestKey = dicomBitmapCacheRef.current.keys().next().value;
                      if (!oldestKey) break;
                      const evicted = dicomBitmapCacheRef.current.get(oldestKey);
                      dicomBitmapCacheRef.current.delete(oldestKey);
                      evicted?.close?.();
                    }
                  }
                  dicomBitmapPendingRef.current.delete(bKey);
                  setDicomBitmapTick((t) => t + 1);
                })
                .catch(() => {
                  dicomBitmapPendingRef.current.delete(bKey);
                });
            }
          } else {
            pctx.fillStyle = '#94A3B8';
            pctx.font = `600 ${Math.max(12, Math.round(14 * dpr))}px Inter, sans-serif`;
            pctx.textAlign = 'center';
            pctx.textBaseline = 'middle';
            const msg =
              inp.slide.dicomMeta.unsupportedCodecReason ||
              (dicomRuntimeStore.hasSliceSource(inp.doc.id, inp.slide.dicomMeta.sliceKey)
                ? 'Loading DICOM slice…'
                : 'DICOM pixel buffer unloaded or awaiting sync hydration.');
            pctx.fillText(msg, dx + dw / 2, dy + dh / 2, Math.max(120, dw - 48));
          }
        } else if (!hasPdfBackdrop || !pdfBundle || !inp.slide.pdfPageIndex) {
          pctx.setTransform(1, 0, 0, 1, 0, 0);
          pctx.clearRect(0, 0, targetW, targetH);
          pdfRenderSerialRef.current += 1;
          lastPdfMetaRef.current = null;
          if (lastPdfCanvasRef.current) {
            lastPdfCanvasRef.current.width = 0;
            lastPdfCanvasRef.current.height = 0;
            lastPdfCanvasRef.current = null;
          }
        } else {
          const pageIdx = inp.slide.pdfPageIndex - 1;
          const meta = lastPdfMetaRef.current;
          const snapshot = lastPdfCanvasRef.current;
          const canBlitSnapshot =
            Boolean(meta && snapshot && meta.docId === inp.doc.id && meta.pageIndex === pageIdx && snapshot.width > 0);

          if (canBlitSnapshot && meta && snapshot) {
            const zoomRatio = vp.zoom / Math.max(0.01, meta.zoom);
            const scaleFactor = (vp.zoom * dpr) / Math.max(0.01, meta.zoom * meta.dpr);
            const tx = (vp.panX - meta.panX * zoomRatio) * dpr;
            const ty = (vp.panY - meta.panY * zoomRatio) * dpr;
            pctx.setTransform(1, 0, 0, 1, 0, 0);
            pctx.clearRect(0, 0, targetW, targetH);
            pctx.save();
            pctx.setTransform(scaleFactor, 0, 0, scaleFactor, tx, ty);
            pctx.imageSmoothingEnabled = true;
            pctx.imageSmoothingQuality = interactive ? 'low' : 'high';
            pctx.drawImage(snapshot, 0, 0);
            pctx.restore();
          } else {
            pctx.setTransform(1, 0, 0, 1, 0, 0);
            pctx.clearRect(0, 0, targetW, targetH);
          }

          const needsCrispRender =
            !interactive &&
            (!meta ||
              meta.docId !== inp.doc.id ||
              meta.pageIndex !== pageIdx ||
              Math.abs(meta.zoom - vp.zoom) > 0.0005 ||
              Math.abs(meta.panX - vp.panX) > 0.4 ||
              Math.abs(meta.panY - vp.panY) > 0.4 ||
              meta.dpr !== dpr ||
              snapshot?.width !== targetW ||
              snapshot?.height !== targetH);

          if (needsCrispRender) {
            const serial = ++pdfRenderSerialRef.current;
            const offscreen = lastPdfCanvasRef.current ?? document.createElement('canvas');
            lastPdfCanvasRef.current = offscreen;
            if (offscreen.width !== targetW || offscreen.height !== targetH) {
              offscreen.width = targetW;
              offscreen.height = targetH;
            }
            const octx = offscreen.getContext('2d');
            if (octx) {
              octx.setTransform(1, 0, 0, 1, 0, 0);
              octx.clearRect(0, 0, targetW, targetH);
              const snapVp = { ...vp };
              void pdfBundle
                .renderPageViewport(pageIdx, octx, snapVp.zoom, snapVp.panX, snapVp.panY, dpr)
                .then(() => {
                  if (pdfRenderSerialRef.current !== serial || pdfBundle.isReleased()) return;
                  lastPdfMetaRef.current = {
                    docId: inp.doc.id,
                    pageIndex: pageIdx,
                    zoom: snapVp.zoom,
                    panX: snapVp.panX,
                    panY: snapVp.panY,
                    dpr,
                  };
                  const livePdfCanvas = pdfCanvasRef.current;
                  const livePctx = livePdfCanvas?.getContext('2d');
                  if (livePdfCanvas && livePctx && livePdfCanvas.width === targetW && livePdfCanvas.height === targetH) {
                    livePctx.setTransform(1, 0, 0, 1, 0, 0);
                    livePctx.clearRect(0, 0, targetW, targetH);
                    livePctx.drawImage(offscreen, 0, 0);
                  }
                })
                .catch(() => {
                  // Ignore cancelled or released PDF render tasks
                });
            }
          }
        }
      }
    }

    const ctx = canvas.getContext('2d');
    if (ctx) {
      const renderSlide: SlideModel = inp.livePreviewElements
        ? { ...inp.slide, elements: inp.livePreviewElements }
        : inp.slide;
      const allAnnotations = inp.liveAnnotation ? [...inp.annotations, inp.liveAnnotation] : inp.annotations;

      const diag = inp.renderer.renderSlideToCanvas(
        ctx,
        inp.doc,
        renderSlide,
        vp,
        dpr,
        {
          laserPoint: inp.laserPoint,
          spotlightPoint: inp.spotlightPoint
            ? {
                ...inp.spotlightPoint,
                radius: inp.spotlightPoint.radius ?? inp.annotationSettings?.spotlightRadius ?? 64,
                dimOpacity: inp.spotlightPoint.dimOpacity ?? inp.annotationSettings?.focusDimOpacity ?? 0.56,
              }
            : null,
          magnifierPoint: inp.magnifierPoint
            ? {
                ...inp.magnifierPoint,
                scale: inp.magnifierPoint.scale ?? inp.annotationSettings?.magnifierScale ?? 2.5,
                radius: inp.magnifierPoint.radius ?? inp.annotationSettings?.magnifierRadius ?? 68,
              }
            : null,
          showGrid: inp.mode === 'edit' && inp.gridSettings?.showGrid,
          gridSizePt: inp.gridSettings?.gridSizePt ?? 12,
          editingElementId: inp.editingTextId,
          skipBaseBackdrop: hasPdfBackdrop || hasDicomBackdrop,
          pdfBackdropCanvas: hasPdfBackdrop || hasDicomBackdrop ? pdfCanvas : null,
          hideAnnotations: inp.hideAnnotations,
          whiteboard: inp.whiteboard,
          interactive,
          searchHighlight: inp.searchHighlight ?? null,
        },
        allAnnotations
      );
      if (inp.onDiagnostics) {
        const now = performance.now();
        if (now - lastDiagAtRef.current >= 180) {
          lastDiagAtRef.current = now;
          inp.onDiagnostics(diag);
        }
      }
    }

    drawOverlayOnly();
  }, [drawOverlayOnly]);

  const scheduleFrame = useCallback(
    (interactive: boolean) => {
      if (interactive) interactiveFrameRef.current = true;
      if (rafHandleRef.current !== null) return;
      rafHandleRef.current = window.requestAnimationFrame(() => {
        rafHandleRef.current = null;
        const isInter = interactiveFrameRef.current;
        interactiveFrameRef.current = false;
        drawFrame(isInter);
        if (isInter) {
          onLiveViewportChangeRef.current?.(liveViewportRef.current);
        }
      });
    },
    [drawFrame]
  );

  const kickLaserLoop = useCallback(() => {
    if (laserRafRef.current !== null) return;
    const step = () => {
      const now = performance.now();
      laserTrailRef.current = laserTrailRef.current.filter((p) => now - p.t <= 650);
      drawOverlayOnly();
      if (laserTrailRef.current.length > 0 && renderInputsRef.current.controlsModes?.smartBoard.quickOverlayEnabled) {
        laserRafRef.current = window.requestAnimationFrame(step);
      } else {
        laserRafRef.current = null;
      }
    };
    laserRafRef.current = window.requestAnimationFrame(step);
  }, [drawOverlayOnly]);

  useEffect(() => {
    if (!controlsModes?.smartBoard.quickOverlayEnabled) {
      laserTrailRef.current = [];
      liveQuickStrokeRef.current = null;
      if (laserRafRef.current !== null) {
        window.cancelAnimationFrame(laserRafRef.current);
        laserRafRef.current = null;
      }
    }
    drawOverlayOnly();
  }, [
    controlsModes?.smartBoard.quickOverlayEnabled,
    controlsModes?.smartBoard.quickOverlayColor,
    quickOverlayStrokes,
    drawOverlayOnly,
  ]);

  const pushInteractiveViewport = useCallback(
    (next: ViewportState) => {
      liveViewportRef.current = next;
      scheduleFrame(true);

      if (viewportSyncTimerRef.current === null) {
        viewportSyncTimerRef.current = window.setTimeout(() => {
          viewportSyncTimerRef.current = null;
          lastEmittedViewportRef.current = liveViewportRef.current;
          onViewportChangeRef.current(liveViewportRef.current);
        }, 80);
      }

      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
      }
      settleTimerRef.current = window.setTimeout(() => {
        settleTimerRef.current = null;
        if (viewportSyncTimerRef.current !== null) {
          window.clearTimeout(viewportSyncTimerRef.current);
          viewportSyncTimerRef.current = null;
        }
        lastEmittedViewportRef.current = liveViewportRef.current;
        onViewportChangeRef.current(liveViewportRef.current);
        onLiveViewportChangeRef.current?.(liveViewportRef.current);
        scheduleFrame(false);
      }, 120);
    },
    [scheduleFrame]
  );

  useEffect(() => {
    return () => {
      cancelPendingPointerUiFlush();
      if (rafHandleRef.current !== null) window.cancelAnimationFrame(rafHandleRef.current);
      if (wheelRafRef.current !== null) window.cancelAnimationFrame(wheelRafRef.current);
      if (laserRafRef.current !== null) window.cancelAnimationFrame(laserRafRef.current);
      if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current);
      if (viewportSyncTimerRef.current !== null) window.clearTimeout(viewportSyncTimerRef.current);
      for (const bmp of dicomBitmapCacheRef.current.values()) {
        bmp?.close?.();
      }
      dicomBitmapCacheRef.current.clear();
      dicomJpegPixelsCacheRef.current.clear();
      dicomBitmapPendingRef.current.clear();
    };
  }, []);

  // Release cached JPEG ImageBitmaps belonging to switched/closed documents
  useEffect(() => {
    const prefix = `${doc.id}::`;
    for (const [k, bmp] of [...dicomBitmapCacheRef.current.entries()]) {
      if (!k.startsWith(prefix)) {
        dicomBitmapCacheRef.current.delete(k);
        bmp?.close?.();
      }
    }
    for (const k of [...dicomJpegPixelsCacheRef.current.keys()]) {
      if (!k.startsWith(prefix)) {
        dicomJpegPixelsCacheRef.current.delete(k);
      }
    }
  }, [doc.id]);

  useEffect(() => {
    angleDraftRef.current = null;
    cobbDraftRef.current = null;
    polyDraftRef.current = null;
    setSelectedAnnIds([]);
    setTextAnnotationPrompt(null);
    setVideoScrubMode(false);
    setVideoScrubHud(null);
  }, [effectiveSlideId]);

  // Subscribe to async DICOM slice restoration / Audience sync readiness & trigger on-demand reload on cache miss
  useEffect(() => {
    if (doc.sourceFormat !== 'dicom' || !slide.dicomMeta || whiteboard?.active) return;
    const targetSliceKey = slide.dicomMeta.sliceKey;
    const unsubReady = dicomRuntimeStore.subscribeSliceReady((readyDocId, readySliceKey) => {
      if (readyDocId === doc.id && readySliceKey === targetSliceKey) {
        setDicomBitmapTick((t) => t + 1);
      }
    });

    const ac = new AbortController();
    const curCached = dicomRuntimeStore.getSlice(doc.id, targetSliceKey);
    if (!curCached && !slide.dicomMeta.unsupportedCodecReason && dicomRuntimeStore.hasSliceSource(doc.id, targetSliceKey)) {
      void dicomRuntimeStore
        .ensureSlice(doc.id, targetSliceKey, { priority: 'high', signal: ac.signal })
        .then((restored) => {
          if (!ac.signal.aborted && restored) {
            setDicomBitmapTick((t) => t + 1);
          }
        })
        .catch(() => {});
    }

    const curIdx = doc.slides.findIndex((s) => s.id === slide.id);
    if (curIdx >= 0) {
      for (const offset of dicomRuntimeStore.getPrefetchOffsets()) {
        const adj = doc.slides[curIdx + offset];
        const am = adj?.dicomMeta;
        if (
          am &&
          !am.unsupportedCodecReason &&
          !dicomRuntimeStore.getSlice(doc.id, am.sliceKey) &&
          dicomRuntimeStore.hasSliceSource(doc.id, am.sliceKey)
        ) {
          void dicomRuntimeStore
            .ensureSlice(doc.id, am.sliceKey, { priority: 'low', signal: ac.signal })
            .catch(() => {});
        }
      }
    }

    return () => {
      ac.abort();
      unsubReady();
    };
  }, [doc.id, doc.sourceFormat, doc.slides, slide.id, slide.dicomMeta?.sliceKey, slide.dicomMeta?.unsupportedCodecReason, whiteboard?.active]);

  // Subscribe to progressive image decoding readiness
  useEffect(() => {
    return renderer.imageCache.subscribeReady(() => {
      setAssetTick((t) => t + 1);
    });
  }, [renderer]);

  // Track viewport container resizing smoothly without re-subscribing on every pan/zoom
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(100, Math.round(entry.contentRect.width));
        const h = Math.max(100, Math.round(entry.contentRect.height));
        const vp = liveViewportRef.current;
        if (w !== vp.viewportWidth || h !== vp.viewportHeight) {
          if (mode === 'audience') {
            return;
          }
          const norm = toNormalizedViewport(vp, doc.slideWidth, doc.slideHeight, 32);
          const next = clampPanToSlide(
            fromNormalizedViewport(norm, w, h, doc.slideWidth, doc.slideHeight, 32),
            doc.slideWidth,
            doc.slideHeight
          );
          liveViewportRef.current = next;
          lastEmittedViewportRef.current = next;
          onViewportChangeRef.current(next);
          scheduleFrame(false);
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [doc.slideWidth, doc.slideHeight, mode, readOnly, scheduleFrame]);

  const abortActiveGesture = useCallback(() => {
    cancelPendingPointerUiFlush();
    const d = dragRef.current;
    dragRef.current = { kind: 'none' };
    setIsPanningUi(false);
    setWlHud(null);
    setDicomWlHud(null);
    setSliceScrubHud(false);
    setVideoScrubHud(null);
    setEraserHoverPt(null);
    setGuides([]);

    if (d.kind === 'eraseDrag' || d.kind === 'annMove' || d.kind === 'annResize') {
      annotationStore?.cancelTransaction();
      onAnnotationsChanged?.();
      return;
    }
    if (d.kind === 'quickInk') {
      liveQuickStrokeRef.current = null;
      drawOverlayOnly();
      return;
    }
    if (d.kind === 'annotate') {
      setLiveAnnotation(null);
      return;
    }
    if (d.kind === 'annMarquee') {
      marqueeRef.current = null;
      setAnnMarqueeBox(null);
      return;
    }
    if (d.kind === 'marquee') {
      marqueeRef.current = null;
      setMarqueeBox(null);
      return;
    }
    if (d.kind === 'freeformDraw') {
      setFreeformPts([]);
      return;
    }
    if (d.kind === 'move' || d.kind === 'handle') {
      setLivePreviewElements(null);
      onPreviewElementsChange?.(d.initialElements);
    }
  }, [annotationStore, cancelPendingPointerUiFlush, drawOverlayOnly, onAnnotationsChanged, onPreviewElementsChange]);

  // Spacebar panning & focus-loss interaction reset (prevents stuck Smart Board drags after Alt+Tab/dialog blur)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
        setSpacePressed(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpacePressed(false);
    };
    const onWindowBlur = () => {
      gestureRecognizerRef.current.resetAll();
      activeTouchesRef.current.clear();
      threeFingerPanRef.current = null;
      pinchStartRef.current = null;
      setSpacePressed(false);
      abortActiveGesture();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [abortActiveGesture]);

  // Reclaim temporary PDF offscreen snapshot buffer and invalidate pending async draws on unmount
  useEffect(() => {
    return () => {
      pdfRenderSerialRef.current += 1;
      lastPdfMetaRef.current = null;
      if (lastPdfCanvasRef.current) {
        lastPdfCanvasRef.current.width = 0;
        lastPdfCanvasRef.current.height = 0;
        lastPdfCanvasRef.current = null;
      }
      if (dicomOffscreenRef.current) {
        dicomOffscreenRef.current.width = 0;
        dicomOffscreenRef.current.height = 0;
        dicomOffscreenRef.current = null;
      }
      for (const bmp of dicomBitmapCacheRef.current.values()) {
        bmp.close?.();
      }
      dicomBitmapCacheRef.current.clear();
      dicomJpegPixelsCacheRef.current.clear();
      dicomBitmapPendingRef.current.clear();
    };
  }, []);

  // Reset inline editing and angle draft when switching slides or tools
  useEffect(() => {
    setEditingTextId(null);
    setLivePreviewElements(null);
    setGuides([]);
    setMarqueeBox(null);
    setSelectedAnnIds([]);
    setAnnMarqueeBox(null);
    setEraserHoverPt(null);
    angleDraftRef.current = null;
    cobbDraftRef.current = null;
    polyDraftRef.current = null;
    setLiveAnnotation(null);
  }, [effectiveSlideId, annotationSettings?.tool]);

  useEffect(() => {
    if (selectedAnnIds.length === 0 || mode === 'edit') return;
    const onDeleteKey = (e: KeyboardEvent) => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable)
      ) {
        return;
      }
      if (annotationStore?.deleteItemsById(effectiveSlideId, selectedAnnIds)) {
        e.preventDefault();
        setSelectedAnnIds([]);
        onAnnotationsChanged?.();
      }
    };
    window.addEventListener('keydown', onDeleteKey);
    return () => window.removeEventListener('keydown', onDeleteKey);
  }, [selectedAnnIds, mode, annotationStore, effectiveSlideId, onAnnotationsChanged]);

  const lastScheduledVpRef = useRef<ViewportState>(viewport);

  // Main vector + PDF + selection rendering loop (driven by scheduleFrame)
  useEffect(() => {
    const vpOnlyChanged = lastScheduledVpRef.current !== viewport;
    lastScheduledVpRef.current = viewport;
    if (!vpOnlyChanged || (viewportSyncTimerRef.current === null && settleTimerRef.current === null)) {
      scheduleFrame(false);
    }
  }, [
    doc,
    slide,
    viewport,
    renderer,
    mode,
    readOnly,
    annotations,
    liveAnnotation,
    livePreviewElements,
    selectedElements,
    selectedAnnIds,
    annMarqueeBox,
    eraserHoverPt,
    guides,
    marqueeBox,
    freeformPts,
    laserPoint,
    spotlightPoint,
    magnifierPoint,
    annotationSettings,
    gridSettings,
    smartBoardSettings,
    hideAnnotations,
    whiteboard,
    cineScrollMode,
    calibratingRuler,
    audienceFrame,
    editingTextId,
    assetTick,
    dicomBitmapTick,
    dicomWindowLevel,
    onDiagnostics,
    searchHighlight,
    scheduleFrame,
  ]);

  const getLocalScreenCoords = useCallback((clientX: number, clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return { x: clientX, y: clientY };
    return { x: clientX - rect.left, y: clientY - rect.top };
  }, []);

  // Native non-passive wheel listener:
  // - Trackpad pinch / Cmd+Wheel / 2-finger Up-Down = Zoom at cursor
  // - Option+Wheel with Spotlight/Magnifier active = Adjust circle radius
  // - Shift+Wheel / Pure horizontal 2-finger = Pan
  useEffect(() => {
    const el = containerRef.current;
    if (!el || (mode === 'audience' && readOnly)) return;

    const flushWheelRaf = () => {
      if (wheelRafRef.current !== null) return;
      wheelRafRef.current = window.requestAnimationFrame(() => {
        wheelRafRef.current = null;
        const acc = pendingWheelRef.current;
        if (!acc.hasZoom && !acc.hasPan) return;

        let next = liveViewportRef.current;
        if (acc.hasZoom) {
          next = zoomByFactor(next, acc.zoomFactor, acc.focalX, acc.focalY);
        }
        if (acc.hasPan) {
          next = panBy(next, acc.panDx, acc.panDy);
        }
        acc.zoomFactor = 1;
        acc.panDx = 0;
        acc.panDy = 0;
        acc.hasZoom = false;
        acc.hasPan = false;
        pushInteractiveViewport(clampPanToSlide(next, doc.slideWidth, doc.slideHeight));
      });
    };

    const handleNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      onPaneFocusRef.current?.();
      const inp = renderInputsRef.current;
      const activeTool = inp.annotationSettings?.tool ?? 'none';

      if (e.altKey && mode !== 'edit' && (activeTool === 'spotlight' || activeTool === 'magnifier')) {
        const curR =
          activeTool === 'magnifier'
            ? inp.annotationSettings?.magnifierRadius ?? 68
            : inp.annotationSettings?.spotlightRadius ?? 64;
        const mag = curR <= 42 ? 4 : 8;
        onAdjustPointerSizeRef.current?.(e.deltaY < 0 ? mag : -mag);
        return;
      }

      const primaryVideo =
        mode !== 'edit' && resolvePaneContentKind(inp.doc, inp.slide, inp.whiteboard) === 'video'
          ? findPrimaryVideoElement(inp.doc, inp.slide)
          : null;
      const emitVideoWheelStep = (deltaFrames: number) => {
        if (!primaryVideo || !onMediaCommandRef.current || deltaFrames === 0) return;
        const curPaneId = paneIdRef.current;
        const pState = resolveMediaStateForPane(mediaStatesRef.current, {
          paneId: curPaneId,
          documentId: inp.doc.id,
          slideId: inp.slide.id,
          elementId: primaryVideo.id,
        });
        onMediaCommandRef.current({
          kind: 'step-frame',
          slideId: inp.slide.id,
          elementId: primaryVideo.id,
          paneId: curPaneId,
          documentId: inp.doc.id,
          deltaFrames,
          fps: pState?.fps ?? 30,
        });
      };

      // Cine Stack / Video Frame Scroll (Option+Scroll outside loupe, OR when Cine Scroll Mode is toggled on)
      if (mode !== 'edit' && (inp.cineScrollMode || e.altKey) && Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
        const now = performance.now();
        const cooldownMs = primaryVideo ? 70 : 90;
        if (now - lastCineStepAtRef.current >= cooldownMs && Math.abs(e.deltaY) > 4) {
          lastCineStepAtRef.current = now;
          if (primaryVideo && onMediaCommandRef.current) {
            emitVideoWheelStep(e.deltaY > 0 ? 1 : -1);
          } else if (e.deltaY > 0) {
            onNextSlideRef.current?.();
          } else {
            onPrevSlideRef.current?.();
          }
        }
        return;
      }

      const pt = getLocalScreenCoords(e.clientX, e.clientY);
      const cur = liveViewportRef.current;

      // Trackpad 2-finger horizontal swipe -> step video frames when pane is at fit zoom
      if (
        primaryVideo &&
        onMediaCommandRef.current &&
        (gestureSettingsRef.current?.videoScrubEnabled ?? true) &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey &&
        !e.altKey
      ) {
        const fitZoom = fitSlide(cur.viewportWidth, cur.viewportHeight, doc.slideWidth, doc.slideHeight, 32).zoom;
        const isZoomedIn = cur.zoom > fitZoom * 1.05;
        if (!isZoomedIn && Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.35 && Math.abs(e.deltaX) >= 3) {
          const now = performance.now();
          const sens = Math.max(0.25, gestureSettingsRef.current?.videoScrubSensitivity ?? 1.0);
          const acc = videoWheelAccRef.current;
          if (now - acc.lastAt > 350 || (acc.acc !== 0 && Math.sign(acc.acc) !== Math.sign(e.deltaX))) {
            acc.acc = 0;
          }
          acc.lastAt = now;
          acc.acc += e.deltaX * sens;
          const stepPx = 24;
          const frames = Math.trunc(acc.acc / stepPx);
          if (frames !== 0) {
            acc.acc -= frames * stepPx;
            emitVideoWheelStep(frames);
          }
          return;
        }
      }

      if (inp.controlsModes) {
        const fitZoom = fitSlide(cur.viewportWidth, cur.viewportHeight, doc.slideWidth, doc.slideHeight, 32).zoom;
        const isZoomedIn = cur.zoom > fitZoom * 1.05;
        const intent = resolveWheelIntent({
          deltaX: e.deltaX,
          deltaY: e.deltaY,
          deltaMode: e.deltaMode,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          shiftKey: e.shiftKey,
          isZoomedIn,
          mouse: inp.controlsModes.mouse,
        });

        if (intent.kind === 'zoom') {
          pendingWheelRef.current.zoomFactor *= intent.factor;
          pendingWheelRef.current.focalX = pt.x;
          pendingWheelRef.current.focalY = pt.y;
          pendingWheelRef.current.hasZoom = true;
          flushWheelRaf();
        } else if (intent.kind === 'pan') {
          pendingWheelRef.current.panDx += intent.dx;
          pendingWheelRef.current.panDy += intent.dy;
          pendingWheelRef.current.hasPan = true;
          flushWheelRaf();
        } else if (intent.kind === 'slide') {
          const now = performance.now();
          const acc = slideWheelAccRef.current;
          if (Math.sign(acc.delta) !== 0 && Math.sign(acc.delta) !== intent.delta) {
            acc.delta = 0;
          }
          acc.delta += intent.delta * Math.max(1, intent.magnitude);
          if (now - acc.lastAt >= 180 && Math.abs(acc.delta) >= 20) {
            acc.lastAt = now;
            acc.delta = 0;
            if (intent.delta > 0) onNextSlideRef.current?.();
            else onPrevSlideRef.current?.();
          }
        }
        return;
      }

      const speed = Math.max(0.4, Math.min(2.2, inp.smartBoardSettings?.wheelZoomSpeed ?? 1.0));
      const invDir = inp.smartBoardSettings?.invertWheelZoom ? -1 : 1;

      if (e.ctrlKey || e.metaKey) {
        const factor = computeWheelZoomFactor({
          deltaY: e.deltaY,
          deltaMode: e.deltaMode,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          speed,
          invertWheelZoom: Boolean(inp.smartBoardSettings?.invertWheelZoom),
        });
        pendingWheelRef.current.zoomFactor *= factor;
        pendingWheelRef.current.focalX = pt.x;
        pendingWheelRef.current.focalY = pt.y;
        pendingWheelRef.current.hasZoom = true;
        flushWheelRaf();
        return;
      }

      if (e.shiftKey) {
        pendingWheelRef.current.panDx += -e.deltaX - e.deltaY;
        pendingWheelRef.current.hasPan = true;
        flushWheelRaf();
        return;
      }

      if (Math.abs(e.deltaY) >= Math.abs(e.deltaX) * 0.85) {
        const clampedDy = Math.max(-55, Math.min(55, e.deltaY));
        const baseIntensity = e.deltaMode !== 0 ? 0.065 : 0.0042;
        const factor = Math.exp(-clampedDy * baseIntensity * speed * invDir);
        pendingWheelRef.current.zoomFactor *= factor;
        pendingWheelRef.current.focalX = pt.x;
        pendingWheelRef.current.focalY = pt.y;
        pendingWheelRef.current.hasZoom = true;
        flushWheelRaf();
      } else {
        pendingWheelRef.current.panDx += -e.deltaX;
        pendingWheelRef.current.hasPan = true;
        flushWheelRaf();
      }
    };

    el.addEventListener('wheel', handleNativeWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleNativeWheel);
  }, [mode, readOnly, getLocalScreenCoords, pushInteractiveViewport, doc.slideWidth, doc.slideHeight]);

  const commitInlineTextEdit = useCallback(() => {
    if (!editingTextId) return;
    const target = slide.elements.find((e) => e.id === editingTextId);
    if (target && (target.type === 'text' || target.type === 'shape')) {
      const lines = editingTextValue.split('\n');
      const templatePara =
        target.type === 'text'
          ? target.paragraphs[0]
          : target.paragraphs?.[0] ?? {
              id: makeId('p'),
              align: 'center' as const,
              listType: 'none' as const,
              level: 0,
              lineSpacing: 1.2,
              spaceBefore: 0,
              spaceAfter: 4,
              runs: [
                {
                  id: makeId('r'),
                  text: '',
                  fontFamily: 'Inter',
                  fontSize: 18,
                  color: '#0F172A',
                },
              ],
            };
      const baseRun = templatePara.runs[0] ?? {
        id: makeId('r'),
        text: '',
        fontFamily: 'Inter',
        fontSize: 18,
        color: '#0F172A',
      };
      const nextParagraphs = lines.map((ln, idx) => {
        const existingP =
          target.type === 'text' ? target.paragraphs[idx] : target.paragraphs?.[idx];
        return {
          ...(existingP ?? templatePara),
          id: existingP?.id ?? makeId('p'),
          runs: [
            {
              ...(existingP?.runs[0] ?? baseRun),
              id: existingP?.runs[0]?.id ?? makeId('r'),
              text: ln,
            },
          ],
        };
      });

      const nextElements = slide.elements.map((el) =>
        el.id === editingTextId ? { ...el, paragraphs: nextParagraphs } : el
      );
      onCommitElementsChange?.(nextElements, 'Edit Text');
    }
    setEditingTextId(null);
  }, [editingTextId, editingTextValue, slide.elements, onCommitElementsChange]);

  const handleDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (mode === 'audience' && readOnly) return;
      if (mode !== 'edit' && controlsModes?.smartBoard.quickOverlayEnabled) return;
      const curVp = liveViewportRef.current;
      const screen = getLocalScreenCoords(e.clientX, e.clientY);
      const slidePt = screenToSlide(curVp, screen.x, screen.y);

      if (mode !== 'edit' && !readOnly && annotationSettings?.tool === 'roiPolygon' && polyDraftRef.current && polyDraftRef.current.length >= 2) {
        const finalPts = [...polyDraftRef.current, slidePt];
        polyDraftRef.current = null;
        setLiveAnnotation(null);
        if (finalPts.length >= 3) {
          const slice = slide.dicomMeta ? dicomRuntimeStore.getSlice(doc.id, slide.dicomMeta.sliceKey) : null;
          const effMmPerPt =
            annotationSettings.mmPerPt ??
            (doc.sourceFormat === 'dicom' && slide.dicomMeta ? resolveSlideMmPerPt(doc, slide) : null);
          const effSettings =
            annotationSettings.mmPerPt === effMmPerPt
              ? annotationSettings
              : { ...annotationSettings, mmPerPt: effMmPerPt };
          const roiStats = computeDicomRoiStats({
            kind: 'roiPolygon',
            points: finalPts,
            slideWidth: doc.slideWidth,
            slideHeight: doc.slideHeight,
            mmPerPt: effMmPerPt,
            slice,
          });
          const item = createAnnotationItem(effectiveSlideId, 'roiPolygon', effSettings, finalPts, undefined, {
            roiStats,
          });
          let committed = true;
          if (annotationStore) {
            committed = annotationStore.addItem(item);
            if (committed) onAnnotationsChanged?.();
            else onBlockedLockedLayer?.(resolveAnnotationLayerId(item));
          }
          if (committed) onAnnotationAdded?.(item);
        }
        return;
      }

      if (mode === 'edit' && !readOnly) {
        const hit = renderer.hitTestElementAtPoint(slide, slidePt.x, slidePt.y);
        if (hit && !hit.locked && (hit.type === 'text' || hit.type === 'shape')) {
          const textVal =
            hit.type === 'text'
              ? hit.paragraphs.map((p) => p.runs.map((r) => r.text).join('')).join('\n')
              : (hit.paragraphs ?? []).map((p) => p.runs.map((r) => r.text).join('')).join('\n');
          setEditingTextId(hit.id);
          setEditingTextValue(textVal);
          onSelectElements?.([hit.id]);
          return;
        }
      }

      // Double-click zoom toggle between fitSlide and 250% cursor-centered
      const fitVp = fitSlide(curVp.viewportWidth, curVp.viewportHeight, doc.slideWidth, doc.slideHeight, 32);
      const nextVp =
        curVp.zoom > fitVp.zoom * 1.35
          ? fitVp
          : clampPanToSlide(zoomAtPoint(curVp, 2.5, screen.x, screen.y), doc.slideWidth, doc.slideHeight);
      liveViewportRef.current = nextVp;
      lastEmittedViewportRef.current = nextVp;
      onViewportChange(nextVp);
      onLiveViewportChangeRef.current?.(nextVp);
      scheduleFrame(false);
    },
    [
      mode,
      readOnly,
      controlsModes?.smartBoard.quickOverlayEnabled,
      getLocalScreenCoords,
      renderer,
      slide,
      doc,
      effectiveSlideId,
      annotationSettings,
      annotationStore,
      onAnnotationsChanged,
      onBlockedLockedLayer,
      onAnnotationAdded,
      onSelectElements,
      onViewportChange,
      scheduleFrame,
    ]
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (mode === 'audience' && readOnly) return;
      onPaneFocusRef.current?.();
      if (dragRef.current.kind === 'none') {
        gestureScopeKeyRef.current = effectiveSlideId;
      }

      const cm = controlsModes;
      if (cm) {
        const mappedBtn = resolveMouseButtonAction(e.button, cm.mouse);
        if (e.button === 3 || e.button === 4) {
          e.preventDefault();
          return;
        }
        if (e.button === 1 && mappedBtn !== 'none') {
          e.preventDefault();
          return;
        }
      }

      const curVp = liveViewportRef.current;
      const screen = getLocalScreenCoords(e.clientX, e.clientY);
      const slidePt = screenToSlide(curVp, screen.x, screen.y);

      const baseGestureSettings = gestureSettings ?? DEFAULT_APP_SETTINGS.gestures;
      const touchGesturesEnabled = cm ? cm.smartBoard.touchGesturesEnabled : baseGestureSettings.enabled;
      const effGestureSettings = cm
        ? { ...baseGestureSettings, enabled: touchGesturesEnabled, pinchZoomEnabled: touchGesturesEnabled }
        : baseGestureSettings;

      if (e.pointerType === 'pen') {
        gestureRecognizerRef.current.notifyStylusEvent(true, e.timeStamp || Date.now());
      }

      const rawTool = annotationSettings?.tool ?? 'none';
      const pointerBehavior =
        mode !== 'edit'
          ? resolveSmartBoardPointerBehavior({
              pointerType: e.pointerType,
              buttons: e.buttons,
              button: e.button,
              rawTool,
              medicalTouchMode: smartBoardSettings?.medicalTouchMode,
              palmStylusPolicy: smartBoardSettings?.palmStylusPolicy,
              touchLock: smartBoardSettings?.touchLock,
              penAutoInk: smartBoardSettings?.penAutoInk ?? true,
              stylusOnlyInk: smartBoardSettings?.stylusOnlyInk ?? false,
            })
          : null;

      if (pointerBehavior?.action === 'ignore') {
        return;
      }

      // Track multi-touch pinch, 3-finger pan & customizable 2-finger swipes + palm rejection
      if (e.pointerType === 'touch' && touchGesturesEnabled) {
        const gestRes = gestureRecognizerRef.current.onPointerDown(
          {
            pointerId: e.pointerId,
            x: screen.x,
            y: screen.y,
            pointerType: 'touch',
            width: e.width,
            height: e.height,
            pressure: e.pressure,
            timestampMs: e.timeStamp || Date.now(),
          },
          effGestureSettings
        );
        if (gestRes?.kind === 'rejected-palm') {
          return;
        }
        if (gestureRecognizerRef.current.isStylusLocked(effGestureSettings, e.timeStamp || Date.now())) {
          return;
        }
        activeTouchesRef.current.set(e.pointerId, screen);
        safeSetPointerCapture(e.currentTarget, e.pointerId);
        if (gestureRecognizerRef.current.getActiveTouchCount() >= 2) {
          dragRef.current = { kind: 'none' };
          liveQuickStrokeRef.current = null;
          setLiveAnnotation(null);
          setWlHud(null);
          setSliceScrubHud(false);
          setIsPanningUi(gestureRecognizerRef.current.getActiveTouchCount() >= 3);
          return;
        }
      }

      if (editingTextId) {
        commitInlineTextEdit();
      }

      // Optional Quick Laser / Pen / Highlighter Overlay (default OFF)
      if (mode !== 'edit' && !readOnly && cm?.smartBoard.quickOverlayEnabled && e.button === 0) {
        const shouldQuickOverlay =
          e.pointerType === 'pen' ||
          e.pointerType === 'mouse' ||
          (e.pointerType === 'touch' && !cm.smartBoard.stylusDrawsWhileFingerPans);

        if (shouldQuickOverlay) {
          if (cm.smartBoard.quickOverlayMode === 'laser') {
            laserTrailRef.current.push({ x: slidePt.x, y: slidePt.y, t: performance.now() });
            kickLaserLoop();
            return;
          }
          safeSetPointerCapture(e.currentTarget, e.pointerId);
          const stroke: QuickInkStroke = {
            id: makeId('qink'),
            mode: cm.smartBoard.quickOverlayMode,
            color: cm.smartBoard.quickOverlayColor,
            widthPt: cm.smartBoard.quickOverlayMode === 'highlighter' ? 16 : 3.2,
            points: [{ x: slidePt.x, y: slidePt.y }],
          };
          liveQuickStrokeRef.current = stroke;
          dragRef.current = { kind: 'quickInk', stroke };
          drawOverlayOnly();
          return;
        }
      }

      // Right-click drag for CT/MRI Window/Level (16-bit LUT on DICOM, CSS filter on PPTX/PDF)
      if (e.button === 2 && mode !== 'edit') {
        e.preventDefault();
        safeSetPointerCapture(e.currentTarget, e.pointerId);
        if (slide.dicomMeta && onDicomWindowLevelChange) {
          const entry = dicomRuntimeStore.getSlice(doc.id, slide.dicomMeta.sliceKey);
          const baseWl =
            dicomWindowLevel && dicomWindowLevel.windowWidth > 0
              ? dicomWindowLevel
              : computeAutoWindowLevel(entry?.pixels, slide.dicomMeta);
          dragRef.current = {
            kind: 'windowLevel',
            startX: screen.x,
            startY: screen.y,
            initBrightness: 1,
            initContrast: 1,
            isDicom: true,
            initDicomWw: baseWl.windowWidth,
            initDicomWc: baseWl.windowCenter,
          };
          setDicomWlHud({ windowWidth: baseWl.windowWidth, windowCenter: baseWl.windowCenter });
          return;
        }
        const curFilter = radiologyFilter ?? DEFAULT_RADIOLOGY_FILTER;
        dragRef.current = {
          kind: 'windowLevel',
          startX: screen.x,
          startY: screen.y,
          initBrightness: curFilter.brightness,
          initContrast: curFilter.contrast,
        };
        setWlHud({ brightness: curFilter.brightness, contrast: curFilter.contrast });
        return;
      }

      // Middle click or Space+Left click or explicit Pan tool
      if (e.button === 1 || (e.button === 0 && (spacePressed || (mode === 'edit' && editTool === 'pan')))) {
        safeSetPointerCapture(e.currentTarget, e.pointerId);
        dragRef.current = { kind: 'pan', lastX: screen.x, lastY: screen.y };
        setIsPanningUi(true);
        return;
      }

      // Touch Window/Level Drag & Slice Scrub modes
      if (mode !== 'edit' && !readOnly && pointerBehavior?.action === 'windowLevel') {
        safeSetPointerCapture(e.currentTarget, e.pointerId);
        if (slide.dicomMeta && onDicomWindowLevelChange) {
          const entry = dicomRuntimeStore.getSlice(doc.id, slide.dicomMeta.sliceKey);
          const baseWl =
            dicomWindowLevel && dicomWindowLevel.windowWidth > 0
              ? dicomWindowLevel
              : computeAutoWindowLevel(entry?.pixels, slide.dicomMeta);
          dragRef.current = {
            kind: 'windowLevel',
            startX: screen.x,
            startY: screen.y,
            initBrightness: 1,
            initContrast: 1,
            isDicom: true,
            initDicomWw: baseWl.windowWidth,
            initDicomWc: baseWl.windowCenter,
          };
          setDicomWlHud({ windowWidth: baseWl.windowWidth, windowCenter: baseWl.windowCenter });
          return;
        }
        const curFilter = radiologyFilter ?? DEFAULT_RADIOLOGY_FILTER;
        dragRef.current = {
          kind: 'windowLevel',
          startX: screen.x,
          startY: screen.y,
          initBrightness: curFilter.brightness,
          initContrast: curFilter.contrast,
        };
        setWlHud({ brightness: curFilter.brightness, contrast: curFilter.contrast });
        return;
      }
      if (mode !== 'edit' && !readOnly && videoScrubMode && e.button === 0) {
        const contentKind = resolvePaneContentKind(doc, slide, whiteboard);
        const primaryVideo = contentKind === 'video' ? findPrimaryVideoElement(doc, slide) : null;
        if (primaryVideo && onMediaCommandRef.current) {
          safeSetPointerCapture(e.currentTarget, e.pointerId);
          dragRef.current = { kind: 'videoScrub', elementId: primaryVideo.id, lastX: screen.x, accDx: 0 };
          setVideoScrubHud('Scrubbing video frames · Drag left / right');
          return;
        }
      }
      if (mode !== 'edit' && !readOnly && pointerBehavior?.action === 'sliceScrub') {
        safeSetPointerCapture(e.currentTarget, e.pointerId);
        const contentKind = resolvePaneContentKind(doc, slide, whiteboard);
        const primaryVideo = contentKind === 'video' ? findPrimaryVideoElement(doc, slide) : null;
        if (primaryVideo && onMediaCommandRef.current && (effGestureSettings.videoContinuousScrubEnabled ?? true)) {
          dragRef.current = { kind: 'videoScrub', elementId: primaryVideo.id, lastX: screen.x, accDx: 0 };
          setVideoScrubHud('Scrubbing video frames · Drag left / right');
        } else {
          dragRef.current = { kind: 'sliceScrub', lastY: screen.y, accDy: 0 };
          setSliceScrubHud(true);
        }
        return;
      }

      // Smart Board Stylus (pen) automatic eraser-tail, pen-auto-ink & configurable palm/stylus routing
      const stylusOnlyFingerOverride = pointerBehavior?.reason === 'stylus-ink-finger-pan';
      const effectiveTool =
        mode !== 'edit' ? pointerBehavior?.effectiveTool ?? rawTool : 'none';

      // Quiz Pin click-to-reveal (works in Pan or Pin tool, locally and on Smart Board)
      if (mode !== 'edit' && (rawTool === 'none' || rawTool === 'pan' || rawTool === 'pin') && e.button === 0) {
        const pinHitRadius = 15 / curVp.zoom;
        for (let i = annotations.length - 1; i >= 0; i--) {
          const it = annotations[i];
          if (it.kind === 'pin' && it.points.length > 0) {
            if (Math.hypot(it.points[0].x - slidePt.x, it.points[0].y - slidePt.y) <= pinHitRadius) {
              onTogglePin?.(gestureScopeKeyRef.current, it.id);
              return;
            }
          }
        }
      }

      // Active Annotation / Pointer / Focus-Shape / Select Tools
      if (mode !== 'edit' && effectiveTool !== 'none' && effectiveTool !== 'pan') {
        const activeScope = gestureScopeKeyRef.current;
        safeSetPointerCapture(e.currentTarget, e.pointerId);
        if (effectiveTool === 'select' && e.button === 0) {
          const curSelected = annotations.filter((it) => selectedAnnIds.includes(it.id));
          const curUnion = computeMultiAnnotationBounds(curSelected);
          const tol = 10 / Math.max(0.4, curVp.zoom);
          const hitHandle = curUnion ? hitTestSelectionHandle(slidePt, curUnion, tol) : null;
          if (hitHandle && curUnion) {
            annotationStore?.beginTransaction(activeScope);
            dragRef.current = {
              kind: 'annResize',
              handle: hitHandle,
              origBounds: curUnion,
              startSlidePt: slidePt,
              origItems: structuredClone(curSelected),
              selectedIds: curSelected.map((it) => it.id),
            };
            return;
          }

          const hitAnn = hitTestAnnotationItems(annotations, slidePt, tol);
          if (hitAnn) {
            let nextIds: string[];
            if (e.shiftKey) {
              nextIds = selectedAnnIds.includes(hitAnn.id)
                ? selectedAnnIds.filter((id) => id !== hitAnn.id)
                : [...selectedAnnIds, hitAnn.id];
            } else if (selectedAnnIds.includes(hitAnn.id)) {
              nextIds = selectedAnnIds;
            } else {
              nextIds = [hitAnn.id];
            }
            setSelectedAnnIds(nextIds);
            const movingItems = annotations.filter((it) => nextIds.includes(it.id));
            annotationStore?.beginTransaction(activeScope);
            dragRef.current = {
              kind: 'annMove',
              startSlidePt: slidePt,
              origItems: structuredClone(movingItems),
              selectedIds: nextIds,
              moved: false,
            };
            return;
          }

          if (!e.shiftKey) setSelectedAnnIds([]);
          const box = { x1: slidePt.x, y1: slidePt.y, x2: slidePt.x, y2: slidePt.y };
          marqueeRef.current = box;
          setAnnMarqueeBox(box);
          dragRef.current = { kind: 'annMarquee', startX: slidePt.x, startY: slidePt.y, curX: slidePt.x, curY: slidePt.y };
          return;
        }
        if (effectiveTool === 'laser' || effectiveTool === 'spotlight' || effectiveTool === 'magnifier') {
          onPointerActivity?.(effectiveTool, { x: slidePt.x, y: slidePt.y, active: true });
          return;
        }
        if (effectiveTool === 'eraser') {
          const eraseRadius = Math.max(4, (annotationSettings?.eraserSizePt ?? 16) / Math.max(0.4, curVp.zoom));
          const eraseMode = annotationSettings?.eraserMode ?? 'partial';
          setEraserHoverPt(slidePt);
          annotationStore?.beginTransaction(activeScope);
          if (annotationStore?.eraseAlongSegment(activeScope, slidePt, slidePt, eraseRadius, eraseMode)) {
            onAnnotationsChanged?.();
          }
          onAnnotationErased?.(activeScope, slidePt, eraseRadius);
          dragRef.current = { kind: 'eraseDrag', lastSlidePt: slidePt, radiusPt: eraseRadius };
          return;
        }
        const isDrawStartTool =
          effectiveTool === 'text' ||
          effectiveTool === 'pin' ||
          effectiveTool === 'angle' ||
          effectiveTool === 'cobbAngle' ||
          effectiveTool === 'pen' ||
          effectiveTool === 'highlighter' ||
          effectiveTool === 'line' ||
          effectiveTool === 'arrow' ||
          effectiveTool === 'rect' ||
          effectiveTool === 'circle' ||
          effectiveTool === 'focusCircle' ||
          effectiveTool === 'focusRect' ||
          effectiveTool === 'focusFreehand' ||
          effectiveTool === 'roiEllipse' ||
          effectiveTool === 'roiPolygon' ||
          effectiveTool === 'ruler';
        if (
          isDrawStartTool &&
          annotationStore &&
          annotationSettings &&
          annotationStore.isLayerLocked(annotationSettings.activeLayerId)
        ) {
          onBlockedLockedLayer?.(annotationSettings.activeLayerId);
          return;
        }
        if (effectiveTool === 'text' || effectiveTool === 'pin') {
          setTextAnnotationPrompt({ slidePt, screenPt: screen, value: '', kind: effectiveTool });
          return;
        }
        if (effectiveTool === 'angle') {
          const draft = angleDraftRef.current;
          if (!draft) {
            const pts: AnnotationPoint[] = [{ x: slidePt.x, y: slidePt.y }];
            angleDraftRef.current = pts;
            dragRef.current = { kind: 'annotate', kindName: 'angle', points: pts };
            if (annotationSettings) {
              setLiveAnnotation(createAnnotationItem(effectiveSlideId, 'angle', annotationSettings, [pts[0], pts[0]]));
            }
          } else if (draft.length === 1) {
            const pts: AnnotationPoint[] = [draft[0], { x: slidePt.x, y: slidePt.y }];
            angleDraftRef.current = pts;
            if (annotationSettings) {
              setLiveAnnotation(createAnnotationItem(effectiveSlideId, 'angle', annotationSettings, [pts[0], pts[1], pts[1]]));
            }
          } else {
            const finalPts: AnnotationPoint[] = [draft[0], draft[1], { x: slidePt.x, y: slidePt.y }];
            angleDraftRef.current = null;
            setLiveAnnotation(null);
            if (annotationSettings) {
              const item = createAnnotationItem(effectiveSlideId, 'angle', annotationSettings, finalPts);
              let committed = true;
              if (annotationStore) {
                committed = annotationStore.addItem(item);
                if (committed) {
                  onAnnotationsChanged?.();
                } else {
                  onBlockedLockedLayer?.(resolveAnnotationLayerId(item));
                }
              }
              if (committed) {
                onAnnotationAdded?.(item);
              }
            }
          }
          return;
        }
        if (effectiveTool === 'cobbAngle') {
          const draft = cobbDraftRef.current;
          const pt: AnnotationPoint = { x: slidePt.x, y: slidePt.y };
          if (!draft) {
            cobbDraftRef.current = [pt];
            dragRef.current = { kind: 'annotate', kindName: 'cobbAngle', points: [pt] };
            if (annotationSettings) {
              setLiveAnnotation(createAnnotationItem(effectiveSlideId, 'cobbAngle', annotationSettings, [pt, pt]));
            }
          } else if (draft.length < 3) {
            const nextPts = [...draft, pt];
            cobbDraftRef.current = nextPts;
            if (annotationSettings) {
              setLiveAnnotation(createAnnotationItem(effectiveSlideId, 'cobbAngle', annotationSettings, [...nextPts, pt]));
            }
          } else {
            const finalPts = [draft[0], draft[1], draft[2], pt];
            cobbDraftRef.current = null;
            setLiveAnnotation(null);
            if (annotationSettings) {
              const item = createAnnotationItem(effectiveSlideId, 'cobbAngle', annotationSettings, finalPts);
              let committed = true;
              if (annotationStore) {
                committed = annotationStore.addItem(item);
                if (committed) onAnnotationsChanged?.();
                else onBlockedLockedLayer?.(resolveAnnotationLayerId(item));
              }
              if (committed) onAnnotationAdded?.(item);
            }
          }
          return;
        }
        if (effectiveTool === 'roiPolygon') {
          const draft = polyDraftRef.current ?? [];
          const pt: AnnotationPoint = { x: slidePt.x, y: slidePt.y };
          const closeDist = 10 / Math.max(0.3, curVp.zoom);
          if (draft.length >= 3 && Math.hypot(pt.x - draft[0].x, pt.y - draft[0].y) <= closeDist) {
            polyDraftRef.current = null;
            setLiveAnnotation(null);
            if (annotationSettings) {
              const slice = slide.dicomMeta ? dicomRuntimeStore.getSlice(doc.id, slide.dicomMeta.sliceKey) : null;
              const effMmPerPt =
                annotationSettings.mmPerPt ??
                (doc.sourceFormat === 'dicom' && slide.dicomMeta ? resolveSlideMmPerPt(doc, slide) : null);
              const effSettings =
                annotationSettings.mmPerPt === effMmPerPt
                  ? annotationSettings
                  : { ...annotationSettings, mmPerPt: effMmPerPt };
              const roiStats = computeDicomRoiStats({
                kind: 'roiPolygon',
                points: draft,
                slideWidth: doc.slideWidth,
                slideHeight: doc.slideHeight,
                mmPerPt: effMmPerPt,
                slice,
              });
              const item = createAnnotationItem(effectiveSlideId, 'roiPolygon', effSettings, draft, undefined, {
                roiStats,
              });
              let committed = true;
              if (annotationStore) {
                committed = annotationStore.addItem(item);
                if (committed) onAnnotationsChanged?.();
                else onBlockedLockedLayer?.(resolveAnnotationLayerId(item));
              }
              if (committed) onAnnotationAdded?.(item);
            }
            return;
          }
          const nextPts = [...draft, pt];
          polyDraftRef.current = nextPts;
          if (annotationSettings && nextPts.length >= 2) {
            setLiveAnnotation(createAnnotationItem(effectiveSlideId, 'roiPolygon', annotationSettings, nextPts));
          }
          return;
        }
        const pressure = smartBoardSettings?.stylusPressureEnabled ? e.pressure || 0.5 : 0.5;
        const annKind = effectiveTool as AnnotationItem['kind'];
        const pts: AnnotationPoint[] = [{ x: slidePt.x, y: slidePt.y, pressure }];
        dragRef.current = { kind: 'annotate', kindName: annKind, points: pts };
        if (annotationSettings) {
          setLiveAnnotation(createAnnotationItem(effectiveSlideId, annKind, annotationSettings, pts));
        }
        return;
      }

      // Integrated single-finger touch gestures when no drawing/selection tool is active (or stylus-only ink pan override)
      if (
        mode !== 'edit' &&
        e.pointerType === 'touch' &&
        touchGesturesEnabled &&
        (effectiveTool === 'none' || effectiveTool === 'pan')
      ) {
        safeSetPointerCapture(e.currentTarget, e.pointerId);
        const fitZoom = fitSlide(curVp.viewportWidth, curVp.viewportHeight, doc.slideWidth, doc.slideHeight, 32).zoom;
        if (curVp.zoom > fitZoom * 1.05) {
          dragRef.current = { kind: 'pan', lastX: screen.x, lastY: screen.y };
          setIsPanningUi(true);
        } else {
          dragRef.current = { kind: 'touchSwipe', startX: screen.x, startY: screen.y, pointerId: e.pointerId };
        }
        return;
      }

      // Reading/Presenter hyperlink click or one-hand mouse drag pan
      if (mode !== 'edit' && e.button === 0) {
        const linkHit = renderer.hitTestHyperlink(slide, slidePt.x, slidePt.y);
        if (linkHit) {
          if (linkHit.hyperlink.type === 'slide') {
            const m = linkHit.hyperlink.target.match(/slide(\d+)\.xml/i);
            const idx = m ? Math.max(0, parseInt(m[1], 10) - 1) : 0;
            onJumpToSlide?.(idx);
          } else {
            onOpenExternalUrl?.(linkHit.hyperlink.target);
          }
          return;
        }
        // Only start left-drag pan for touch if Touch Gestures are enabled
        if (e.pointerType !== 'touch' || touchGesturesEnabled) {
          safeSetPointerCapture(e.currentTarget, e.pointerId);
          dragRef.current = { kind: 'pan', lastX: screen.x, lastY: screen.y };
          setIsPanningUi(true);
        }
        return;
      }

      // Edit Mode Interactions
      if (mode === 'edit' && !readOnly && e.button === 0) {
        if (editTool === 'freeform') {
          safeSetPointerCapture(e.currentTarget, e.pointerId);
          dragRef.current = { kind: 'freeformDraw', points: [{ x: slidePt.x, y: slidePt.y }] };
          setFreeformPts([{ x: slidePt.x, y: slidePt.y }]);
          return;
        }

        // 1. Check selection handles first (zoom-invariant!)
        const isTouch = e.pointerType === 'touch' || e.pointerType === 'pen';
        const hitHandle = hitTestSelectionHandles(selectedElements, slidePt.x, slidePt.y, curVp, isTouch);
        if (hitHandle && selectionBounds && !selectedElements.some((el) => el.locked)) {
          safeSetPointerCapture(e.currentTarget, e.pointerId);
          const cx = selectionBounds.x + selectionBounds.width / 2;
          const cy = selectionBounds.y + selectionBounds.height / 2;
          const startAngleDeg = (Math.atan2(slidePt.y - cy, slidePt.x - cx) * 180) / Math.PI;
          dragRef.current = {
            kind: 'handle',
            handle: hitHandle,
            startSlideX: slidePt.x,
            startSlideY: slidePt.y,
            initialElements: structuredClone(slide.elements),
            centerX: cx,
            centerY: cy,
            startAngleDeg,
          };
          return;
        }

        // 2. Check element hit
        const hitEl = renderer.hitTestElementAtPoint(slide, slidePt.x, slidePt.y);
        if (hitEl) {
          safeSetPointerCapture(e.currentTarget, e.pointerId);
          let nextSel = selectedElementIds;
          if (e.shiftKey) {
            nextSel = selectedElementIds.includes(hitEl.id)
              ? selectedElementIds.filter((id) => id !== hitEl.id)
              : [...selectedElementIds, hitEl.id];
            onSelectElements?.(nextSel);
          } else if (!selectedElementIds.includes(hitEl.id)) {
            nextSel = [hitEl.id];
            onSelectElements?.(nextSel);
          }

          if (!hitEl.locked) {
            dragRef.current = {
              kind: 'move',
              startSlideX: slidePt.x,
              startSlideY: slidePt.y,
              initialElements: structuredClone(slide.elements),
              moved: false,
            };
          }
          return;
        }

        // 3. Empty canvas click -> Marquee box selection
        safeSetPointerCapture(e.currentTarget, e.pointerId);
        if (!e.shiftKey) onSelectElements?.([]);
        dragRef.current = {
          kind: 'marquee',
          startX: slidePt.x,
          startY: slidePt.y,
          curX: slidePt.x,
          curY: slidePt.y,
        };
        const initialBox = { x1: slidePt.x, y1: slidePt.y, x2: slidePt.x, y2: slidePt.y };
        marqueeRef.current = initialBox;
        setMarqueeBox(initialBox);
      }
    },
    [
      mode,
      readOnly,
      getLocalScreenCoords,
      doc.slideWidth,
      doc.slideHeight,
      smartBoardSettings,
      annotationSettings,
      radiologyFilter,
      editingTextId,
      commitInlineTextEdit,
      spacePressed,
      editTool,
      onPointerActivity,
      annotationStore,
      slide,
      effectiveSlideId,
      onAnnotationsChanged,
      renderer,
      annotations,
      onJumpToSlide,
      onOpenExternalUrl,
      onAnnotationErased,
      selectedAnnIds,
      onAnnotationAdded,
      onTogglePin,
      selectedElements,
      selectionBounds,
      selectedElementIds,
      onSelectElements,
      controlsModes,
      gestureSettings,
      kickLaserLoop,
      drawOverlayOnly,
      videoScrubMode,
      doc.id,
      whiteboard,
      paneId,
      dicomWindowLevel,
      onDicomWindowLevelChange,
    ]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (mode === 'audience' && readOnly) return;
      const curVp = liveViewportRef.current;
      const screen = getLocalScreenCoords(e.clientX, e.clientY);
      const slidePt = screenToSlide(curVp, screen.x, screen.y);

      // Multi-touch gesture recognizer (pinch-to-zoom, 3-finger pan, configurable 2-finger swipes)
      const cm = controlsModes;
      const baseGestureSettings = gestureSettings ?? DEFAULT_APP_SETTINGS.gestures;
      const touchGesturesEnabled = cm ? cm.smartBoard.touchGesturesEnabled : baseGestureSettings.enabled;
      const effGestureSettings = cm
        ? { ...baseGestureSettings, enabled: touchGesturesEnabled, pinchZoomEnabled: touchGesturesEnabled }
        : baseGestureSettings;

      if (e.pointerType === 'touch' && touchGesturesEnabled && gestureRecognizerRef.current.getActiveTouchCount() > 0) {
        activeTouchesRef.current.set(e.pointerId, screen);
        const gestRes = gestureRecognizerRef.current.onPointerMove(
          {
            pointerId: e.pointerId,
            x: screen.x,
            y: screen.y,
            pointerType: 'touch',
            width: e.width,
            height: e.height,
            pressure: e.pressure,
            timestampMs: e.timeStamp || Date.now(),
          },
          effGestureSettings,
          smartBoardSettings?.touchSensitivity ?? 1.0
        );
        if (gestRes?.kind === 'three-finger-pan') {
          pushInteractiveViewport(clampPanToSlide(panBy(curVp, gestRes.dx, gestRes.dy), doc.slideWidth, doc.slideHeight));
          return;
        }
        if (gestRes?.kind === 'pinch') {
          const panned = panBy(curVp, gestRes.panDx, gestRes.panDy);
          const next = clampPanToSlide(zoomByFactor(panned, gestRes.scaleRatio, gestRes.centerX, gestRes.centerY), doc.slideWidth, doc.slideHeight);
          pushInteractiveViewport(next);
          return;
        }
        if (gestRes?.kind === 'swipe-action') {
          const contentKind = resolvePaneContentKind(doc, slide, whiteboard);
          const primaryVideo = contentKind === 'video' ? findPrimaryVideoElement(doc, slide) : null;
          if (
            primaryVideo &&
            onMediaCommandRef.current &&
            (effGestureSettings.videoScrubEnabled ?? true) &&
            (gestRes.direction === 'left' || gestRes.direction === 'right')
          ) {
            const videoAct =
              gestRes.direction === 'left'
                ? effGestureSettings.videoSwipeLeftAction ?? 'nextFrame'
                : effGestureSettings.videoSwipeRightAction ?? 'prevFrame';
            if (videoAct !== 'none') {
              const pState = resolveMediaStateForPane(mediaStatesRef.current, {
                paneId,
                documentId: doc.id,
                slideId: slide.id,
                elementId: primaryVideo.id,
              });
              const frames = Math.max(1, Math.round(effGestureSettings.videoFramesPerGesture ?? 1));
              const deltaFrames = videoAct === 'nextFrame' ? frames : -frames;
              onMediaCommandRef.current({
                kind: 'step-frame',
                slideId: slide.id,
                elementId: primaryVideo.id,
                paneId,
                documentId: doc.id,
                deltaFrames,
                fps: pState?.fps ?? 30,
              });
            }
            return;
          }
          if (onGestureAction) {
            onGestureAction(gestRes.actionId, gestRes.direction);
          } else if (gestRes.actionId === 'prevSlide') {
            onPrevSlideRef.current?.();
          } else if (gestRes.actionId === 'nextSlide') {
            onNextSlideRef.current?.();
          } else if (gestRes.actionId === 'zoomReset') {
            const fitVp = fitSlide(curVp.viewportWidth, curVp.viewportHeight, doc.slideWidth, doc.slideHeight, 32);
            pushInteractiveViewport(fitVp);
          }
          return;
        }
        if (gestureRecognizerRef.current.getActiveTouchCount() >= 2) {
          return;
        }
      }

      const tool = annotationSettings?.tool ?? 'none';
      const isStylusEraserMove = e.pointerType === 'pen' && ((e.buttons & 32) !== 0 || e.button === 5);
      if (mode !== 'edit' && (tool === 'eraser' || isStylusEraserMove)) {
        pendingEraserHoverRef.current = slidePt;
        schedulePointerUiFlush();
      } else if (eraserHoverPt !== null || pendingEraserHoverRef.current) {
        pendingEraserHoverRef.current = null;
        schedulePointerUiFlush();
      }

      if (mode !== 'edit' && (tool === 'laser' || tool === 'spotlight' || tool === 'magnifier')) {
        pendingPointerActRef.current = {
          kind: tool,
          pt: {
            x: slidePt.x,
            y: slidePt.y,
            active: e.pointerType === 'mouse' ? true : e.buttons > 0 || tool === 'laser',
          },
        };
        schedulePointerUiFlush();
        if (e.buttons === 0) return;
      }

      if (mode !== 'edit' && tool === 'angle' && angleDraftRef.current && e.buttons === 0 && annotationSettings) {
        pendingLiveAnnRef.current = createAnnotationItem(
          effectiveSlideId,
          'angle',
          annotationSettings,
          [...angleDraftRef.current, slidePt]
        );
        schedulePointerUiFlush();
        return;
      }
      if (mode !== 'edit' && tool === 'cobbAngle' && cobbDraftRef.current && e.buttons === 0 && annotationSettings) {
        const previewPts =
          cobbDraftRef.current.length === 2
            ? [...cobbDraftRef.current, slidePt, slidePt]
            : [...cobbDraftRef.current, slidePt];
        pendingLiveAnnRef.current = createAnnotationItem(effectiveSlideId, 'cobbAngle', annotationSettings, previewPts);
        schedulePointerUiFlush();
        return;
      }
      if (mode !== 'edit' && tool === 'roiPolygon' && polyDraftRef.current && e.buttons === 0 && annotationSettings) {
        pendingLiveAnnRef.current = createAnnotationItem(
          effectiveSlideId,
          'roiPolygon',
          annotationSettings,
          [...polyDraftRef.current, slidePt]
        );
        schedulePointerUiFlush();
        return;
      }

      if (
        mode !== 'edit' &&
        !readOnly &&
        cm?.smartBoard.quickOverlayEnabled &&
        cm.smartBoard.quickOverlayMode === 'laser'
      ) {
        const allowLaser =
          e.pointerType === 'mouse' ||
          e.pointerType === 'pen' ||
          (e.pointerType === 'touch' && !cm.smartBoard.stylusDrawsWhileFingerPans && e.buttons > 0);
        if (allowLaser) {
          laserTrailRef.current.push({ x: slidePt.x, y: slidePt.y, t: performance.now() });
          kickLaserLoop();
          if (dragRef.current.kind === 'none') return;
        }
      }

      const d = dragRef.current;
      if (d.kind === 'none') return;

      if (d.kind === 'quickInk') {
        const lastPt = d.stroke.points[d.stroke.points.length - 1];
        const minStep = 1.2 / Math.max(0.5, curVp.zoom);
        if (!lastPt || Math.hypot(slidePt.x - lastPt.x, slidePt.y - lastPt.y) >= minStep) {
          d.stroke.points.push({ x: slidePt.x, y: slidePt.y });
          liveQuickStrokeRef.current = d.stroke;
          drawOverlayOnly();
        }
        return;
      }

      if (d.kind === 'pan') {
        const dx = screen.x - d.lastX;
        const dy = screen.y - d.lastY;
        d.lastX = screen.x;
        d.lastY = screen.y;
        pushInteractiveViewport(clampPanToSlide(panBy(curVp, dx, dy), doc.slideWidth, doc.slideHeight));
        return;
      }

      if (d.kind === 'windowLevel') {
        const dx = screen.x - d.startX;
        const dy = screen.y - d.startY;
        if (d.isDicom && d.initDicomWw !== undefined && d.initDicomWc !== undefined) {
          const isNarrow = d.initDicomWw < 20;
          const stepScale = isNarrow
            ? Math.max(1e-5, Math.abs(d.initDicomWw) / 240)
            : Math.max(0.5, d.initDicomWw / 240);
          const rawWw = Math.max(1e-6, d.initDicomWw + dx * stepScale * 2);
          const rawWc = d.initDicomWc - dy * stepScale * 2;
          const windowWidth = isNarrow ? Math.round(rawWw * 1e4) / 1e4 : Math.max(1, Math.round(rawWw));
          const windowCenter = isNarrow ? Math.round(rawWc * 1e4) / 1e4 : Math.round(rawWc);
          setDicomWlHud({ windowWidth, windowCenter });
          onDicomWindowLevelChange?.({
            windowWidth,
            windowCenter,
            invert: Boolean(dicomWindowLevel?.invert),
            presetId: 'custom',
          });
          return;
        }
        const contrast = Math.round(Math.min(3.0, Math.max(0.3, d.initContrast + dx * 0.006)) * 100) / 100;
        const brightness = Math.round(Math.min(2.5, Math.max(0.3, d.initBrightness - dy * 0.005)) * 100) / 100;
        const base = radiologyFilter ?? DEFAULT_RADIOLOGY_FILTER;
        setWlHud({ brightness, contrast });
        onRadiologyFilterChange?.({ ...base, brightness, contrast });
        return;
      }

      if (d.kind === 'sliceScrub') {
        const dy = screen.y - d.lastY;
        d.lastY = screen.y;
        d.accDy += dy;
        const { deltaSlides, remainingDyPx } = computeSliceScrubSteps(d.accDy, 28);
        d.accDy = remainingDyPx;
        if (deltaSlides > 0) {
          for (let i = 0; i < deltaSlides; i++) onNextSlide?.();
        } else if (deltaSlides < 0) {
          for (let i = 0; i < -deltaSlides; i++) onPrevSlide?.();
        }
        return;
      }

      if (d.kind === 'videoScrub') {
        const sens = effGestureSettings.videoScrubSensitivity ?? 1.0;
        const dx = (screen.x - d.lastX) * sens;
        d.lastX = screen.x;
        d.accDx += dx;
        const stepPx = 14;
        const deltaFrames = Math.trunc(d.accDx / stepPx);
        if (deltaFrames !== 0) {
          d.accDx -= deltaFrames * stepPx;
          const pState = resolveMediaStateForPane(mediaStatesRef.current, {
            paneId,
            documentId: doc.id,
            slideId: slide.id,
            elementId: d.elementId,
          });
          onMediaCommandRef.current?.({
            kind: 'step-frame',
            slideId: slide.id,
            elementId: d.elementId,
            paneId,
            documentId: doc.id,
            deltaFrames,
            fps: pState?.fps ?? 30,
          });
        }
        return;
      }

      const activeScope = gestureScopeKeyRef.current;

      if (d.kind === 'eraseDrag') {
        const eraseMode = annotationSettings?.eraserMode ?? 'partial';
        if (annotationStore?.eraseAlongSegment(activeScope, d.lastSlidePt, slidePt, d.radiusPt, eraseMode)) {
          onAnnotationsChanged?.();
        }
        onAnnotationErased?.(activeScope, slidePt, d.radiusPt);
        d.lastSlidePt = slidePt;
        return;
      }

      if (d.kind === 'annMove') {
        const dx = slidePt.x - d.startSlidePt.x;
        const dy = slidePt.y - d.startSlidePt.y;
        if (Math.hypot(dx, dy) > 0.5) d.moved = true;
        const mapById = new Map<string, AnnotationItem>();
        for (const orig of d.origItems) {
          mapById.set(orig.id, translateAnnotationItem(orig, dx, dy));
        }
        if (annotationStore?.updateItemsById(activeScope, (it) => mapById.get(it.id) ?? it, d.selectedIds, true)) {
          onAnnotationsChanged?.();
        }
        return;
      }

      if (d.kind === 'annResize') {
        const dx = slidePt.x - d.startSlidePt.x;
        const dy = slidePt.y - d.startSlidePt.y;
        const nextBox = applyHandleResizeToBBox(d.origBounds, d.handle, dx, dy, 8);
        const mapById = new Map<string, AnnotationItem>();
        for (const orig of d.origItems) {
          mapById.set(orig.id, resizeAnnotationItem(orig, d.origBounds, nextBox));
        }
        if (annotationStore?.updateItemsById(activeScope, (it) => mapById.get(it.id) ?? it, d.selectedIds, true)) {
          onAnnotationsChanged?.();
        }
        return;
      }

      if (d.kind === 'annMarquee') {
        d.curX = slidePt.x;
        d.curY = slidePt.y;
        const box = { x1: d.startX, y1: d.startY, x2: slidePt.x, y2: slidePt.y };
        marqueeRef.current = box;
        setAnnMarqueeBox(box);
        return;
      }

      if (d.kind === 'annotate') {
        const isStylusEraser = e.pointerType === 'pen' && ((e.buttons & 32) !== 0 || e.button === 5);
        if (tool === 'eraser' || isStylusEraser) {
          const eraseRadius = Math.max(4, (annotationSettings?.eraserSizePt ?? 16) / Math.max(0.4, curVp.zoom));
          const eraseMode = annotationSettings?.eraserMode ?? 'partial';
          if (annotationStore?.eraseAlongSegment(activeScope, slidePt, slidePt, eraseRadius, eraseMode)) {
            onAnnotationsChanged?.();
          }
          onAnnotationErased?.(activeScope, slidePt, eraseRadius);
          return;
        }
        const pressure = smartBoardSettings?.stylusPressureEnabled ? e.pressure || 0.5 : 0.5;
        if (d.kindName === 'pen' || d.kindName === 'highlighter' || d.kindName === 'focusFreehand') {
          const lastPt = d.points[d.points.length - 1];
          const minStep = 1.2 / Math.max(0.5, curVp.zoom);
          if (!lastPt || Math.hypot(slidePt.x - lastPt.x, slidePt.y - lastPt.y) >= minStep) {
            d.points.push({ x: slidePt.x, y: slidePt.y, pressure });
          } else {
            return;
          }
        } else {
          d.points = [d.points[0], { x: slidePt.x, y: slidePt.y, pressure }];
        }
        if (annotationSettings) {
          pendingLiveAnnRef.current = createAnnotationItem(
            activeScope,
            d.kindName,
            annotationSettings,
            [...d.points]
          );
          schedulePointerUiFlush();
        }
        return;
      }

      if (d.kind === 'freeformDraw') {
        const last = d.points[d.points.length - 1];
        if (!last || Math.hypot(slidePt.x - last.x, slidePt.y - last.y) > 4 / curVp.zoom) {
          d.points.push({ x: slidePt.x, y: slidePt.y });
          setFreeformPts([...d.points]);
        }
        return;
      }

      if (d.kind === 'marquee') {
        d.curX = slidePt.x;
        d.curY = slidePt.y;
        const nextBox = { x1: d.startX, y1: d.startY, x2: slidePt.x, y2: slidePt.y };
        marqueeRef.current = nextBox;
        setMarqueeBox(nextBox);
        return;
      }

      if (d.kind === 'move') {
        const rawDx = slidePt.x - d.startSlideX;
        const rawDy = slidePt.y - d.startSlideY;
        if (Math.hypot(rawDx, rawDy) > 0.5) d.moved = true;

        const initSelected = d.initialElements.filter((el) => selectedElementIds.includes(el.id));
        const initSiblings = d.initialElements.filter((el) => !selectedElementIds.includes(el.id));
        const initBounds = getSelectionBounds(initSelected);

        let snapDx = rawDx;
        let snapDy = rawDy;
        let nextGuides: SnapGuide[] = [];

        if (initBounds) {
          const movedBounds = {
            x: initBounds.x + rawDx,
            y: initBounds.y + rawDy,
            width: initBounds.width,
            height: initBounds.height,
          };
          const snap = computeSnapAdjustment(movedBounds, initSiblings, {
            snapToGrid: gridSettings?.snapToGrid ?? true,
            snapToObjects: gridSettings?.snapToObjects ?? true,
            showSmartGuides: gridSettings?.showSmartGuides ?? true,
            gridSizePt: gridSettings?.gridSizePt ?? 12,
            slideWidth: doc.slideWidth,
            slideHeight: doc.slideHeight,
            zoom: curVp.zoom,
          });
          snapDx += snap.dx;
          snapDy += snap.dy;
          nextGuides = snap.guides;
        }

        setGuides(nextGuides);
        const nextElements = d.initialElements.map((el) =>
          selectedElementIds.includes(el.id) && !el.locked ? translateElement(el, snapDx, snapDy) : el
        );
        setLivePreviewElements(nextElements);
        onPreviewElementsChange?.(nextElements);
        return;
      }

      if (d.kind === 'handle') {
        const dx = slidePt.x - d.startSlideX;
        const dy = slidePt.y - d.startSlideY;

        if (d.handle === 'rotate') {
          const curAngle = (Math.atan2(slidePt.y - d.centerY, slidePt.x - d.centerX) * 180) / Math.PI;
          let deltaRot = curAngle - d.startAngleDeg;
          const nextElements = d.initialElements.map((el) => {
            if (!selectedElementIds.includes(el.id) || el.locked) return el;
            let rot = (((el.rotation ?? 0) + deltaRot) % 360 + 360) % 360;
            if (e.shiftKey) rot = Math.round(rot / 15) * 15;
            return { ...el, rotation: Math.round(rot * 10) / 10 };
          });
          setLivePreviewElements(nextElements);
          onPreviewElementsChange?.(nextElements);
          return;
        }

        const nextElements = d.initialElements.map((el) => {
          if (!selectedElementIds.includes(el.id) || el.locked) return el;
          return resizeElementWithHandle(el, d.handle, dx, dy, e.shiftKey);
        });
        setLivePreviewElements(nextElements);
        onPreviewElementsChange?.(nextElements);
      }
    },
    [
      mode,
      getLocalScreenCoords,
      pushInteractiveViewport,
      annotationSettings,
      onPointerActivity,
      radiologyFilter,
      onRadiologyFilterChange,
      dicomWindowLevel,
      onDicomWindowLevelChange,
      annotationStore,
      effectiveSlideId,
      onAnnotationsChanged,
      smartBoardSettings,
      selectedElementIds,
      gridSettings,
      doc.slideWidth,
      doc.slideHeight,
      onPreviewElementsChange,
      onAnnotationErased,
      readOnly,
      controlsModes,
      gestureSettings,
      kickLaserLoop,
      drawOverlayOnly,
      eraserHoverPt,
      schedulePointerUiFlush,
      doc.id,
      slide,
      paneId,
      whiteboard,
    ]
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      cancelPendingPointerUiFlush();
      gestureRecognizerRef.current.onPointerUpOrCancel({
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        timestampMs: e.timeStamp || Date.now(),
      });
      activeTouchesRef.current.delete(e.pointerId);
      if (activeTouchesRef.current.size < 3) threeFingerPanRef.current = null;
      if (activeTouchesRef.current.size < 2) pinchStartRef.current = null;

      const d = dragRef.current;
      dragRef.current = { kind: 'none' };
      setIsPanningUi(false);

      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      }

      if (d.kind === 'windowLevel') {
        setWlHud(null);
        setDicomWlHud(null);
        return;
      }
      if (d.kind === 'sliceScrub') {
        setSliceScrubHud(false);
        return;
      }
      if (d.kind === 'videoScrub') {
        setVideoScrubHud(null);
        return;
      }

      if (d.kind === 'eraseDrag' || d.kind === 'annMove' || d.kind === 'annResize') {
        if (annotationStore?.commitTransaction()) {
          onAnnotationsChanged?.();
        }
        return;
      }

      if (d.kind === 'quickInk') {
        liveQuickStrokeRef.current = null;
        if (e.type !== 'pointercancel') {
          const pts =
            d.stroke.points.length === 1
              ? [d.stroke.points[0], { x: d.stroke.points[0].x + 0.5, y: d.stroke.points[0].y + 0.5 }]
              : d.stroke.points;
          onAddQuickOverlayStroke?.({ ...d.stroke, points: pts });
        }
        drawOverlayOnly();
        return;
      }

      if (d.kind === 'annMarquee') {
        const box = marqueeRef.current;
        marqueeRef.current = null;
        setAnnMarqueeBox(null);
        if (box && Math.hypot(box.x2 - box.x1, box.y2 - box.y1) > 3) {
          const hits = findAnnotationsInMarquee(annotations, box).map((it) => it.id);
          setSelectedAnnIds(hits);
        }
        return;
      }

      if (d.kind === 'annotate') {
        if (d.kindName === 'angle') {
          // Wait for vertex / leg click unless dragged > 8pt on first leg
          if (d.points.length >= 2 && computeDistancePt(d.points[0], d.points[d.points.length - 1]) > 8) {
            angleDraftRef.current = [d.points[0], d.points[d.points.length - 1]];
          }
          return;
        }
        if (d.kindName === 'cobbAngle') {
          if (d.points.length >= 2 && computeDistancePt(d.points[0], d.points[d.points.length - 1]) > 8) {
            cobbDraftRef.current = [d.points[0], d.points[d.points.length - 1]];
          }
          return;
        }
        if (d.points.length > 0 && annotationSettings) {
          if (d.kindName === 'ruler' && calibratingRuler) {
            const distPt = d.points.length >= 2 ? computeDistancePt(d.points[0], d.points[d.points.length - 1]) : 0;
            setLiveAnnotation(null);
            if (distPt > 4) {
              onCompleteCalibrationLineRef.current?.(distPt);
            }
            return;
          }
          const isFocus =
            d.kindName === 'focusCircle' || d.kindName === 'focusRect' || d.kindName === 'focusFreehand';
          let shouldCommit = true;
          if (isFocus || d.kindName === 'ruler' || d.kindName === 'roiEllipse') {
            let minX = Infinity;
            let minY = Infinity;
            let maxX = -Infinity;
            let maxY = -Infinity;
            for (const p of d.points) {
              minX = Math.min(minX, p.x);
              minY = Math.min(minY, p.y);
              maxX = Math.max(maxX, p.x);
              maxY = Math.max(maxY, p.y);
            }
            shouldCommit = d.points.length >= 2 && (maxX - minX > 6 || maxY - minY > 6);
          }
          if (shouldCommit) {
            const effMmPerPt =
              annotationSettings.mmPerPt ??
              (doc.sourceFormat === 'dicom' && slide.dicomMeta ? resolveSlideMmPerPt(doc, slide) : null);
            const effSettings =
              annotationSettings.mmPerPt === effMmPerPt
                ? annotationSettings
                : { ...annotationSettings, mmPerPt: effMmPerPt };
            const roiStats =
              d.kindName === 'roiEllipse'
                ? computeDicomRoiStats({
                    kind: 'roiEllipse',
                    points: d.points,
                    slideWidth: doc.slideWidth,
                    slideHeight: doc.slideHeight,
                    mmPerPt: effMmPerPt,
                    slice: slide.dicomMeta ? dicomRuntimeStore.getSlice(doc.id, slide.dicomMeta.sliceKey) : null,
                  })
                : undefined;
            const item = createAnnotationItem(
              gestureScopeKeyRef.current,
              d.kindName,
              effSettings,
              d.points,
              undefined,
              roiStats ? { roiStats } : undefined
            );
            let committed = true;
            if (annotationStore) {
              committed = annotationStore.addItem(item);
              if (committed) {
                onAnnotationsChanged?.();
              } else {
                onBlockedLockedLayer?.(resolveAnnotationLayerId(item));
              }
            }
            if (committed) {
              onAnnotationAdded?.(item);
            }
          }
        }
        setLiveAnnotation(null);
        return;
      }

      if (d.kind === 'touchSwipe') {
        const screen = getLocalScreenCoords(e.clientX, e.clientY);
        const dx = screen.x - d.startX;
        const dy = screen.y - d.startY;
        const sens = smartBoardSettings?.touchSensitivity ?? 1.0;
        const threshold = 52 / sens;
        const allowSwipe = controlsModes
          ? controlsModes.smartBoard.touchGesturesEnabled && controlsModes.smartBoard.swipeToSwitchAt1x
          : Boolean(smartBoardSettings?.swipeNavigation);
        const allowTapAdvance = controlsModes
          ? mode === 'smartboard' && !controlsModes.smartBoard.edgeTapZones && Boolean(smartBoardSettings?.tapToAdvance)
          : Boolean(smartBoardSettings?.tapToAdvance);
        if (allowSwipe && Math.abs(dx) > threshold && Math.abs(dx) > Math.abs(dy) * 1.4) {
          if (dx < 0) onNextSlide?.();
          else onPrevSlide?.();
        } else if (allowTapAdvance && Math.hypot(dx, dy) < 14) {
          onNextSlide?.();
        }
        return;
      }

      if (d.kind === 'freeformDraw') {
        const pts = d.points;
        setFreeformPts([]);
        if (pts.length >= 2) {
          let minX = Infinity;
          let minY = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          for (const p of pts) {
            minX = Math.min(minX, p.x);
            minY = Math.min(minY, p.y);
            maxX = Math.max(maxX, p.x);
            maxY = Math.max(maxY, p.y);
          }
          const w = Math.max(12, maxX - minX);
          const h = Math.max(12, maxY - minY);
          const normalized = pts.map((p) => ({ x: (p.x - minX) / w, y: (p.y - minY) / h }));
          onCompleteFreeform?.(normalized, { x: minX, y: minY, width: w, height: h });
        }
        return;
      }

      if (d.kind === 'marquee') {
        const box = marqueeRef.current;
        marqueeRef.current = null;
        setMarqueeBox(null);
        if (box && Math.hypot(box.x2 - box.x1, box.y2 - box.y1) > 4) {
          const matched = findElementsInMarquee(slide, box.x1, box.y1, box.x2, box.y2).map((el) => el.id);
          onSelectElements?.(matched);
        }
        return;
      }

      if (d.kind === 'move' || d.kind === 'handle') {
        setGuides([]);
        if (livePreviewElements) {
          const finalElements = livePreviewElements;
          setLivePreviewElements(null);
          if (d.kind === 'handle' || (d.kind === 'move' && d.moved)) {
            const label =
              d.kind === 'move'
                ? 'Move Object'
                : d.handle === 'rotate'
                ? 'Rotate Object'
                : 'Resize Object';
            onCommitElementsChange?.(finalElements, label);
          }
        }
      }
    },
    [
      annotationStore,
      annotationSettings,
      slide,
      effectiveSlideId,
      onAnnotationsChanged,
      getLocalScreenCoords,
      smartBoardSettings,
      onNextSlide,
      onPrevSlide,
      onCompleteFreeform,
      onSelectElements,
      livePreviewElements,
      onCommitElementsChange,
      onAnnotationAdded,
      calibratingRuler,
      controlsModes,
      onAddQuickOverlayStroke,
      drawOverlayOnly,
    ]
  );

  const handlePointerCancelOrLostCapture = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      cancelPendingPointerUiFlush();
      gestureRecognizerRef.current.onPointerUpOrCancel({
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        timestampMs: e.timeStamp || Date.now(),
      });
      activeTouchesRef.current.delete(e.pointerId);
      if (activeTouchesRef.current.size < 3) threeFingerPanRef.current = null;
      if (activeTouchesRef.current.size < 2) pinchStartRef.current = null;

      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      }

      if (dragRef.current.kind !== 'none') {
        abortActiveGesture();
      }
    },
    [abortActiveGesture, cancelPendingPointerUiFlush]
  );

  // Inline text box screen geometry for double-click editing
  const editingElement = useMemo(
    () => (editingTextId ? slide.elements.find((e) => e.id === editingTextId) : undefined),
    [editingTextId, slide.elements]
  );
  const editingScreenPos = useMemo(() => {
    if (!editingElement) return null;
    return slideToScreen(viewport, editingElement.x, editingElement.y);
  }, [editingElement, viewport]);

  const activeImageForCrop =
    mode === 'edit' &&
    editTool === 'crop' &&
    selectedElements.length === 1 &&
    selectedElements[0].type === 'image'
      ? (selectedElements[0] as ImageElement)
      : null;

  const cssFilter = useMemo(
    () =>
      slide.dicomMeta && !whiteboard?.active
        ? undefined
        : buildRadiologyCssFilter(radiologyFilter),
    [radiologyFilter, slide.dicomMeta, whiteboard?.active]
  );

  const dicomCornerOverlay = useMemo(() => {
    void dicomBitmapTick;
    if (mode === 'edit' || whiteboard?.active || !slide.dicomMeta) return null;
    const entry = dicomRuntimeStore.getSlice(doc.id, slide.dicomMeta.sliceKey);
    const effWl =
      dicomWindowLevel && dicomWindowLevel.windowWidth > 0
        ? dicomWindowLevel
        : computeAutoWindowLevel(entry?.pixels, slide.dicomMeta);
    const idx = Math.max(0, doc.slides.findIndex((s) => s.id === slide.id));
    return {
      text: formatDicomOverlayText(slide.dicomMeta, effWl, dicomPrivacyMask !== false, {
        index: idx,
        total: doc.slides.length,
      }),
      burnInWarning: resolveDicomBurnInWarning(slide.dicomMeta),
    };
  }, [doc.id, doc.slides, slide.id, slide.dicomMeta, mode, whiteboard?.active, dicomWindowLevel, dicomPrivacyMask, dicomBitmapTick]);

  const activeTool = annotationSettings?.tool ?? 'none';
  const fitVpEdge = fitSlide(viewport.viewportWidth, viewport.viewportHeight, doc.slideWidth, doc.slideHeight, 32);
  const showEdgeTapZones = Boolean(
    controlsModes?.smartBoard.edgeTapZones &&
      mode !== 'edit' &&
      !readOnly &&
      viewport.zoom <= fitVpEdge.zoom * 1.08
  );
  const cursorStyle = wlHud || dicomWlHud
    ? 'move'
    : isPanningUi
    ? 'grabbing'
    : mode !== 'edit' && !readOnly && controlsModes?.smartBoard.quickOverlayEnabled
    ? 'crosshair'
    : spacePressed ||
      (mode === 'edit' && editTool === 'pan') ||
      (mode !== 'edit' && (!readOnly || mode !== 'audience') && (activeTool === 'none' || activeTool === 'pan'))
    ? 'grab'
    : activeTool === 'eraser'
    ? 'none'
    : editTool === 'freeform' ||
      activeTool === 'focusCircle' ||
      activeTool === 'focusRect' ||
      activeTool === 'focusFreehand' ||
      activeTool === 'ruler' ||
      activeTool === 'angle' ||
      activeTool === 'cobbAngle' ||
      activeTool === 'roiEllipse' ||
      activeTool === 'roiPolygon' ||
      activeTool === 'pin' ||
      calibratingRuler
    ? 'crosshair'
    : 'default';

  return (
    <div
      ref={containerRef}
      className="sf-canvas-surface"
      data-pane-id={paneId ?? 'pane-1'}
      data-annotation-scope={effectiveSlideId}
      onContextMenu={(e) => {
        if (mode !== 'edit') e.preventDefault();
      }}
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse' && e.buttons === 0 && dragRef.current.kind === 'none') {
          onPaneFocus?.();
        }
      }}
      onDoubleClick={handleDoubleClick}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancelOrLostCapture}
      onLostPointerCapture={handlePointerCancelOrLostCapture}
      onPointerLeave={(e) => {
        cancelPendingPointerUiFlush();
        setEraserHoverPt(null);
        if (e.pointerType !== 'touch' && activeTouchesRef.current.size === 0) {
          gestureRecognizerRef.current.resetAll();
        }
        if (annotationSettings?.tool === 'laser' || annotationSettings?.tool === 'spotlight' || annotationSettings?.tool === 'magnifier') {
          onPointerActivity?.(annotationSettings.tool, null);
        }
      }}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        background: mode === 'audience' ? '#000000' : 'var(--bg-canvas)',
        cursor: cursorStyle,
        touchAction: 'none',
      }}
    >
      <div
        style={{
          position: 'absolute',
          inset: 0,
          pointerEvents: 'none',
          filter: cssFilter,
          willChange: cssFilter ? 'filter' : undefined,
        }}
      >
        <canvas
          ref={pdfCanvasRef}
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            pointerEvents: 'none',
          }}
        />
        <canvas
          ref={mainCanvasRef}
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            pointerEvents: 'none',
          }}
        />
        {mode !== 'edit' &&
          !whiteboard?.active &&
          slide.elements
            .filter(
              (el): el is MediaElement =>
                el.type === 'media' && Boolean(el.mediaAssetId && doc.assets[el.mediaAssetId])
            )
            .map((med) => (
              <MediaOverlayPlayerSurface
                key={`${paneId ?? 'pane-1'}::${doc.id}::${med.id}`}
                element={med}
                slideId={slide.id}
                paneId={paneId}
                asset={doc.assets[med.mediaAssetId!]}
                viewport={viewport}
                surfaceRef={(node) => {
                  const key = `${paneId ?? 'pane-1'}::${doc.id}::${med.id}`;
                  if (node) {
                    mediaWrapperNodesRef.current.set(key, { el: node, element: med });
                  } else {
                    mediaWrapperNodesRef.current.delete(key);
                  }
                }}
                playbackState={resolveMediaStateForPane(mediaStates, {
                  paneId,
                  documentId: doc.id,
                  slideId: slide.id,
                  elementId: med.id,
                })}
                onReportDuration={(dur) =>
                  setMediaDurations((prev) =>
                    prev[med.id] === dur ? prev : { ...prev, [med.id]: dur }
                  )
                }
                onLocalTimeUpdate={(t) =>
                  setMediaLocalTimes((prev) => ({ ...prev, [med.id]: t }))
                }
                onDetectedFps={(fps, vfr) => {
                  setDetectedVideoFps((prev) => ({ ...prev, [med.id]: { fps, vfr } }));
                  const existing = resolveMediaStateForPane(mediaStates, {
                    paneId,
                    documentId: doc.id,
                    slideId: slide.id,
                    elementId: med.id,
                  });
                  if (onMediaCommand && existing?.fpsSource !== 'manual') {
                    onMediaCommand({
                      kind: 'set-fps',
                      slideId: slide.id,
                      elementId: med.id,
                      paneId,
                      documentId: doc.id,
                      fps,
                      fpsSource: 'detected',
                      isVfrSuspected: vfr,
                    });
                  }
                }}
              />
            ))}
      </div>
      <canvas
        ref={overlayCanvasRef}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          pointerEvents: 'none',
        }}
      />
      {mode !== 'edit' &&
        !whiteboard?.active &&
        !readOnly &&
        onMediaCommand &&
        slide.elements
          .filter(
            (el): el is MediaElement =>
              el.type === 'media' && Boolean(el.mediaAssetId && doc.assets[el.mediaAssetId])
          )
          .map((med) => (
            <MediaOverlayTransport
              key={`${paneId ?? 'pane-1'}::${doc.id}::${med.id}-transport`}
              element={med}
              slideId={slide.id}
              paneId={paneId}
              documentId={doc.id}
              viewport={viewport}
              playbackState={resolveMediaStateForPane(mediaStates, {
                paneId,
                documentId: doc.id,
                slideId: slide.id,
                elementId: med.id,
              })}
              liveTimeSec={mediaLocalTimes[med.id] ?? 0}
              durationSec={mediaDurations[med.id] ?? 0}
              detectedFps={detectedVideoFps[med.id]?.fps}
              isVfrSuspected={detectedVideoFps[med.id]?.vfr}
              videoScrubMode={videoScrubMode}
              onToggleVideoScrubMode={() => setVideoScrubMode((v) => !v)}
              onCommand={(cmd) =>
                onMediaCommand({
                  ...cmd,
                  ...(paneId ? { paneId } : {}),
                  documentId: doc.id,
                })
              }
            />
          ))}

      {/* Edge Tap Zones (Smart Board 1x Navigation) */}
      {showEdgeTapZones && (
        <>
          <button
            type="button"
            className="sf-edge-tap-zone"
            style={{ left: 0 }}
            disabled={canPrevSlide === false}
            onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onPrevSlide?.();
            }}
            aria-label="Previous slide edge tap"
            title="Tap left edge for previous slide"
          >
            <span className="sf-edge-tap-pill">
              <ChevronLeft size={24} aria-hidden="true" />
            </span>
          </button>
          <button
            type="button"
            className="sf-edge-tap-zone"
            style={{ right: 0 }}
            disabled={canNextSlide === false}
            onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onNextSlide?.();
            }}
            aria-label="Next slide edge tap"
            title="Tap right edge for next slide"
          >
            <span className="sf-edge-tap-pill">
              <ChevronRight size={24} aria-hidden="true" />
            </span>
          </button>
        </>
      )}

      {/* Inline Selected Annotations Style & Delete Pill */}
      {mode !== 'edit' && activeTool === 'select' && selectedAnnIds.length > 0 && (
        <div
          className="sf-dock"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            top: 12,
            left: '50%',
            transform: 'translateX(-50%)',
            padding: '5px 10px',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            zIndex: 40,
          }}
        >
          <span className="sf-tabular" style={{ fontSize: 11.5, fontWeight: 600 }}>
            {selectedAnnIds.length} selected
          </span>
          {['#EF4444', '#3B82F6', '#10B981', '#F59E0B', '#A855F7', '#0F172A', '#FFFFFF'].map((c) => (
            <button
              key={c}
              type="button"
              aria-label={`Change selected color to ${c}`}
              onClick={() => {
                if (annotationStore?.updateItemsById(effectiveSlideId, (it) => ({ ...it, color: c }), selectedAnnIds, true)) {
                  onAnnotationsChanged?.();
                }
              }}
              style={{
                width: 15,
                height: 15,
                borderRadius: '50%',
                background: c,
                border: '1.5px solid var(--border-strong)',
                cursor: 'pointer',
              }}
            />
          ))}
          <button
            type="button"
            className="sf-btn"
            style={{ fontSize: 11, padding: '2px 7px' }}
            onClick={() => {
              if (annotationStore?.updateItemsById(effectiveSlideId, (it) => ({ ...it, thickness: Math.max(1, it.thickness - 1) }), selectedAnnIds, true)) {
                onAnnotationsChanged?.();
              }
            }}
            title="Thinner stroke"
          >
            -Size
          </button>
          <button
            type="button"
            className="sf-btn"
            style={{ fontSize: 11, padding: '2px 7px' }}
            onClick={() => {
              if (annotationStore?.updateItemsById(effectiveSlideId, (it) => ({ ...it, thickness: Math.min(20, it.thickness + 1) }), selectedAnnIds, true)) {
                onAnnotationsChanged?.();
              }
            }}
            title="Thicker stroke"
          >
            +Size
          </button>
          <button
            type="button"
            className="sf-btn"
            style={{ fontSize: 11, padding: '2px 8px', color: '#ef4444' }}
            onClick={() => {
              if (annotationStore?.deleteItemsById(effectiveSlideId, selectedAnnIds)) {
                setSelectedAnnIds([]);
                onAnnotationsChanged?.();
              }
            }}
          >
            Delete
          </button>
        </div>
      )}

      {/* CT/MRI Window/Level Live HUD */}
      {dicomWlHud && (
        <div
          className="sf-hud-pill sf-tabular"
          style={{
            position: 'absolute',
            top: 14,
            left: '50%',
            transform: 'translateX(-50%)',
            fontSize: 12,
            pointerEvents: 'none',
            zIndex: 35,
          }}
        >
          16-bit W/L · W: {dicomWlHud.windowWidth} · L: {dicomWlHud.windowCenter}
        </div>
      )}
      {wlHud && (
        <div
          className="sf-hud-pill sf-tabular"
          style={{
            position: 'absolute',
            top: 14,
            left: '50%',
            transform: 'translateX(-50%)',
            fontSize: 12,
            pointerEvents: 'none',
            zIndex: 35,
          }}
        >
          W/L · Brightness {Math.round(wlHud.brightness * 100)}% · Contrast {Math.round(wlHud.contrast * 100)}%
        </div>
      )}

      {dicomCornerOverlay && (
        <>
          <div
            className="sf-tabular"
            style={{
              position: 'absolute',
              top: 10,
              left: 12,
              pointerEvents: 'none',
              zIndex: 18,
              color: '#E2E8F0',
              fontSize: 11,
              lineHeight: 1.35,
              textShadow: '0 1px 2px rgba(0,0,0,0.9)',
            }}
          >
            {dicomCornerOverlay.text.topLeft.map((line, i) => (
              <div key={i}>{line}</div>
            ))}
            {dicomCornerOverlay.burnInWarning && (
              <div
                style={{
                  marginTop: 4,
                  display: 'inline-block',
                  padding: '1px 6px',
                  borderRadius: 4,
                  background: 'rgba(180, 83, 9, 0.88)',
                  color: '#FEF3C7',
                  fontWeight: 600,
                  fontSize: 10,
                }}
              >
                Burned-in PHI Warning
              </div>
            )}
          </div>
          <div
            className="sf-tabular"
            style={{
              position: 'absolute',
              top: 10,
              right: 12,
              textAlign: 'right',
              pointerEvents: 'none',
              zIndex: 18,
              color: '#E2E8F0',
              fontSize: 11,
              lineHeight: 1.35,
              textShadow: '0 1px 2px rgba(0,0,0,0.9)',
            }}
          >
            {dicomCornerOverlay.text.topRight.map((line, i) => (
              <div key={i}>{line}</div>
            ))}
          </div>
          <div
            className="sf-tabular"
            style={{
              position: 'absolute',
              bottom: 10,
              left: 12,
              pointerEvents: 'none',
              zIndex: 18,
              color: '#CBD5E1',
              fontSize: 11,
              lineHeight: 1.35,
              textShadow: '0 1px 2px rgba(0,0,0,0.9)',
            }}
          >
            {dicomCornerOverlay.text.bottomLeft.map((line, i) => (
              <div key={i}>{line}</div>
            ))}
          </div>
          <div
            className="sf-tabular"
            style={{
              position: 'absolute',
              bottom: 10,
              right: 12,
              textAlign: 'right',
              pointerEvents: 'none',
              zIndex: 18,
              color: '#CBD5E1',
              fontSize: 11,
              lineHeight: 1.35,
              textShadow: '0 1px 2px rgba(0,0,0,0.9)',
            }}
          >
            {dicomCornerOverlay.text.bottomRight.map((line, i) => (
              <div key={i}>{line}</div>
            ))}
          </div>
        </>
      )}

      {sliceScrubHud && (
        <div
          className="sf-hud-pill sf-tabular"
          style={{
            position: 'absolute',
            top: 14,
            left: '50%',
            transform: 'translateX(-50%)',
            fontSize: 12,
            pointerEvents: 'none',
            zIndex: 35,
          }}
        >
          Slice Scrub · Drag vertically to step frames
        </div>
      )}

      {mode !== 'edit' &&
        !readOnly &&
        (videoScrubHud || videoScrubMode) &&
        resolvePaneContentKind(doc, slide, whiteboard) === 'video' && (
          <div
            className="sf-hud-pill sf-tabular"
            style={{
              position: 'absolute',
              top: sliceScrubHud ? 46 : 14,
              left: '50%',
              transform: 'translateX(-50%)',
              fontSize: 11.5,
              pointerEvents: 'none',
              zIndex: 35,
            }}
          >
            {videoScrubHud ?? 'Video Gesture Scrub ON · Drag left / right on video, 2-finger swipe, or Alt+Scroll'}
          </div>
        )}

      {/* Coordinate & Dimension Live HUD in Edit Mode */}
      {mode === 'edit' && selectionBounds && !readOnly && (
        <div
          className="sf-hud-pill sf-tabular"
          style={{
            position: 'absolute',
            left: Math.max(8, Math.min(viewport.viewportWidth - 260, slideToScreen(viewport, selectionBounds.x, selectionBounds.y).x)),
            top: Math.max(8, slideToScreen(viewport, selectionBounds.x, selectionBounds.y).y - 34),
            pointerEvents: 'none',
            display: 'flex',
            gap: 10,
            zIndex: 35,
          }}
        >
          <span>X:{Math.round(selectionBounds.x)}</span>
          <span>Y:{Math.round(selectionBounds.y)}</span>
          <span>W:{Math.round(selectionBounds.width)}</span>
          <span>H:{Math.round(selectionBounds.height)}</span>
          {selectionBounds.rotation !== 0 && <span>{Math.round(selectionBounds.rotation)}°</span>}
        </div>
      )}

      {/* Interactive Crop Helper Bar when Crop Tool is active */}
      {activeImageForCrop && !readOnly && (
        <div
          className="sf-dock"
          style={{
            position: 'absolute',
            bottom: 14,
            left: '50%',
            transform: 'translateX(-50%)',
            padding: '6px 12px',
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            zIndex: 20,
          }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span style={{ fontSize: 12, fontWeight: 600 }}>Crop Image:</span>
          {(['top', 'right', 'bottom', 'left'] as const).map((side) => (
            <label key={side} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
              <span style={{ textTransform: 'capitalize', color: 'var(--text-muted)' }}>{side[0].toUpperCase()}</span>
              <input
                type="range"
                min={0}
                max={40}
                value={Math.round((activeImageForCrop.crop?.[side] ?? 0) * 100)}
                onChange={(e) => {
                  const val = Number(e.target.value) / 100;
                  const next = activeElements.map((el) =>
                    el.id === activeImageForCrop.id && el.type === 'image'
                      ? { ...el, crop: { ...el.crop, [side]: val } }
                      : el
                  );
                  setLivePreviewElements(next);
                  onPreviewElementsChange?.(next);
                }}
                onPointerUp={() => {
                  if (livePreviewElements) {
                    const finalElements = livePreviewElements;
                    setLivePreviewElements(null);
                    onCommitElementsChange?.(finalElements, 'Crop Image');
                  }
                }}
                onKeyUp={() => {
                  if (livePreviewElements) {
                    const finalElements = livePreviewElements;
                    setLivePreviewElements(null);
                    onCommitElementsChange?.(finalElements, 'Crop Image');
                  }
                }}
                style={{ width: 64 }}
              />
            </label>
          ))}
        </div>
      )}

      {/* Inline Rich Text Editor Overlay (Zoom-synced without large DOM scaling) */}
      {editingElement && editingScreenPos && (
        <textarea
          autoFocus
          value={editingTextValue}
          onChange={(e) => setEditingTextValue(e.target.value)}
          onBlur={commitInlineTextEdit}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              commitInlineTextEdit();
            }
          }}
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            left: editingScreenPos.x,
            top: editingScreenPos.y,
            width: Math.max(80, editingElement.width * viewport.zoom),
            height: Math.max(36, editingElement.height * viewport.zoom),
            padding: `${6 * viewport.zoom}px ${8 * viewport.zoom}px`,
            fontSize: `${
              ((editingElement.type === 'text'
                ? editingElement.paragraphs[0]?.runs[0]?.fontSize
                : (editingElement as ShapeElement).paragraphs?.[0]?.runs[0]?.fontSize) ?? 18) *
              viewport.zoom
            }px`,
            lineHeight: 1.2,
            color:
              (editingElement.type === 'text'
                ? editingElement.paragraphs[0]?.runs[0]?.color
                : '#0F172A') ?? '#0F172A',
            background: 'rgba(255, 255, 255, 0.94)',
            border: '2px solid var(--accent-primary)',
            borderRadius: 4,
            resize: 'none',
            outline: 'none',
            zIndex: 30,
          }}
        />
      )}

      {/* Text / Quiz Pin Annotation Popover */}
      {textAnnotationPrompt && (
        <div
          className="sf-popover"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            left: Math.min(viewport.viewportWidth - 230, textAnnotationPrompt.screenPt.x),
            top: Math.min(viewport.viewportHeight - 90, textAnnotationPrompt.screenPt.y),
            padding: 6,
            display: 'flex',
            gap: 6,
            zIndex: 40,
          }}
        >
          <input
            autoFocus
            className="sf-input"
            placeholder={textAnnotationPrompt.kind === 'pin' ? 'Pin structure name…' : 'Annotation text…'}
            value={textAnnotationPrompt.value}
            onChange={(e) =>
              setTextAnnotationPrompt({ ...textAnnotationPrompt, value: e.target.value })
            }
            onKeyDown={(e) => {
              if (e.key === 'Enter' && textAnnotationPrompt.value.trim() && annotationSettings) {
                const pinNumber = textAnnotationPrompt.kind === 'pin'
                  ? annotationStore?.nextPinNumber(effectiveSlideId) ??
                    annotations.filter((a) => a.kind === 'pin').length + 1
                  : undefined;
                const item = createAnnotationItem(
                  effectiveSlideId,
                  textAnnotationPrompt.kind,
                  annotationSettings,
                  [textAnnotationPrompt.slidePt],
                  textAnnotationPrompt.value.trim(),
                  textAnnotationPrompt.kind === 'pin'
                    ? { pinNumber, revealed: !annotationSettings.pinQuizHiddenByDefault }
                    : undefined
                );
                let committed = true;
                if (annotationStore) {
                  committed = annotationStore.addItem(item);
                  if (committed) {
                    onAnnotationsChanged?.();
                  } else {
                    onBlockedLockedLayer?.(resolveAnnotationLayerId(item));
                  }
                }
                if (committed) {
                  onAnnotationAdded?.(item);
                }
                setTextAnnotationPrompt(null);
              } else if (e.key === 'Escape') {
                setTextAnnotationPrompt(null);
              }
            }}
          />
          <button
            type="button"
            className="sf-btn sf-btn-primary"
            onClick={() => {
              if (textAnnotationPrompt.value.trim() && annotationSettings) {
                const pinNumber = textAnnotationPrompt.kind === 'pin'
                  ? annotationStore?.nextPinNumber(effectiveSlideId) ??
                    annotations.filter((a) => a.kind === 'pin').length + 1
                  : undefined;
                const item = createAnnotationItem(
                  effectiveSlideId,
                  textAnnotationPrompt.kind,
                  annotationSettings,
                  [textAnnotationPrompt.slidePt],
                  textAnnotationPrompt.value.trim(),
                  textAnnotationPrompt.kind === 'pin'
                    ? { pinNumber, revealed: !annotationSettings.pinQuizHiddenByDefault }
                    : undefined
                );
                let committed = true;
                if (annotationStore) {
                  committed = annotationStore.addItem(item);
                  if (committed) {
                    onAnnotationsChanged?.();
                  } else {
                    onBlockedLockedLayer?.(resolveAnnotationLayerId(item));
                  }
                }
                if (committed) {
                  onAnnotationAdded?.(item);
                }
              }
              setTextAnnotationPrompt(null);
            }}
          >
            Add
          </button>
        </div>
      )}
    </div>
  );
};
