import React, { useEffect, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Clock,
  Columns2,
  FileText,
  Grid2x2,
  LayoutGrid,
  Link2,
  Link2Off,
  LogOut,
  Maximize2,
  Minimize2,
  PanelLeft,
  Presentation,
  Search,
  Settings,
  Square,
  X,
} from 'lucide-react';
import type { AnnotationItem, AnnotationLayerId, AnnotationLayerState, SlideFlowDocument } from '@shared/documentModel';
import type {
  MultiPaneLayoutMode,
  MultiPaneWorkspaceState,
  PaneState,
  PaneSyncOptions,
} from '@shared/multiPane';
import type {
  ControlsModesPatch,
  ControlsModesState,
  EditableControlModePresetId,
  QuickInkStroke,
} from '@shared/controlsModes';
import type { RadiologyFilter, WhiteboardState } from '@shared/ipc';
import type { DicomWindowLevel } from '@shared/dicomModel';
import type { MediaControlCommand, MediaPlaybackState } from '@shared/mediaPlayback';
import { DicomToolbarStrip } from './DicomToolbarStrip';
import type { GestureActionId, GestureSettings, SmartBoardSettings } from '@shared/settings';
import {
  computeReachDockPlacement,
  type MedicalTouchMode,
  type PalmStylusPolicy,
  type ReachDockPreset,
} from '@shared/smartBoardTouch';
import type { ResolvedShortcutMap } from '@shared/shortcuts';
import { AnnotationStore, type AnnotationToolSettings } from '@engine/annotations/annotationEngine';
import { resolveSlideMmPerPt } from '@shared/clinicalTools';
import type { SlideRenderer } from '@engine/renderer/slideRenderer';
import type { ToolboxPlacementState } from '@engine/ui/toolboxLayout';
import type { ViewportState } from '@engine/zoom/zoomEngine';
import { FloatingAnnotationDock } from './AnnotationToolbar';
import { ControlsModesPopover } from './ControlsModesPopover';
import { QuickSmartBoardDock } from './QuickSmartBoardDock';
import { SlideBrowser } from './SlideBrowser';
import { SlideCanvas } from './SlideCanvas';
import { SlideThumbnail } from './SlideThumbnail';

export interface SmartBoardWorkspaceProps {
  doc: SlideFlowDocument;
  slideIndex: number;
  renderer: SlideRenderer;
  viewport: ViewportState;
  onViewportChange: (next: ViewportState) => void;
  onLiveViewportChange?: (next: ViewportState) => void;
  annotationsBySlide: Record<string, AnnotationItem[]>;
  annotationStore: AnnotationStore;
  annotationSettings: AnnotationToolSettings;
  onChangeAnnotationSettings: (next: AnnotationToolSettings) => void;
  onAnnotationsChanged: () => void;
  smartBoardSettings: SmartBoardSettings;
  onChangeSmartBoardSettings: (patch: Partial<SmartBoardSettings>) => void;
  gestureSettings: GestureSettings;
  onGestureAction: (actionId: GestureActionId, direction: 'up' | 'down' | 'left' | 'right') => void;
  radiologyFilter: RadiologyFilter;
  onRadiologyFilterChange: (next: RadiologyFilter) => void;
  dicomWindowLevel?: DicomWindowLevel | null;
  onDicomWindowLevelChange?: (next: DicomWindowLevel) => void;
  dicomPrivacyMask?: boolean;
  onToggleDicomPrivacyMask?: () => void;
  onExportAnonymizedDicom?: () => void;
  whiteboard: WhiteboardState;
  onToggleWhiteboard: () => void;
  onChangeWhiteboardTheme: (theme: 'dark' | 'light') => void;
  onToggleWhiteboardGrid: () => void;
  onClearWhiteboard: () => void;
  annotationsVisible: boolean;
  onToggleAnnotationsVisible: () => void;
  toolboxPlacement: ToolboxPlacementState;
  onChangeToolboxPlacement: (next: ToolboxPlacementState) => void;
  toolbarVisible: boolean;
  onToggleToolbarVisible: () => void;
  searchHighlight?: { elementIds: string[]; activeElementId?: string | null } | null;
  keymap?: ResolvedShortcutMap;
  showShortcutHints?: boolean;
  onSelectSlide: (idx: number) => void;
  onPrevSlide: () => void;
  onNextSlide: () => void;
  onOpenSlideBrowser: () => void;
  onOpenSearch: () => void;
  onOpenSettings: () => void;
  onTogglePin: (slideId: string, itemId: string) => void;
  onToggleFavorite?: (slideId: string) => void;
  onExitSmartBoard: () => void;
  controlsModes?: ControlsModesState;
  onApplyControlsPreset?: (preset: EditableControlModePresetId) => void;
  onPatchControlsModes?: (patch: ControlsModesPatch) => void;
  onResetControlsDefaults?: () => void;
  onImportControlsModes?: (next: ControlsModesState) => void;
  quickOverlayStrokes?: QuickInkStroke[];
  onAddQuickOverlayStroke?: (stroke: QuickInkStroke) => void;
  onClearQuickOverlay?: () => void;
  onToggleZoomOverview?: () => void;
  onResetActivePaneZoom?: () => void;
  onToggleSplitView?: () => void;
  onSwapSplitPanes?: () => void;
  onNotify?: (msg: string) => void;
  annotationLayers?: AnnotationLayerState[];
  onSelectLayer?: (id: AnnotationLayerId) => void;
  onToggleLayerVisible?: (id: AnnotationLayerId) => void;
  onToggleLayerLocked?: (id: AnnotationLayerId) => void;
  onClearActiveLayer?: () => void;
  onBlockedLockedLayer?: (id: AnnotationLayerId) => void;
  mediaStates?: Record<string, MediaPlaybackState>;
  onMediaCommand?: (cmd: MediaControlCommand) => void;
  allDocs?: SlideFlowDocument[];
  multiPane?: MultiPaneWorkspaceState;
  getPaneViewport?: (pane: PaneState) => ViewportState;
  onFocusPane?: (paneId: string) => void;
  onPaneViewportChange?: (paneId: string, next: ViewportState) => void;
  onPaneLiveViewportChange?: (paneId: string, next: ViewportState) => void;
  onSetMultiPaneLayout?: (layout: MultiPaneLayoutMode) => void;
  onToggleLinkZoomPan?: () => void;
  onUpdatePaneSyncOptions?: (patch: Partial<PaneSyncOptions>) => void;
  onPaneSelectSlide?: (paneId: string, slideIndex: number) => void;
  onPaneSelectDoc?: (paneId: string, docId: string) => void;
  onClosePane?: (paneId: string) => void;
  onResetPaneZoom?: (resetAll?: boolean) => void;
  onPaneRadiologyChange?: (
    paneId: string,
    patch: {
      radiologyFilter?: RadiologyFilter | null;
      dicomWindowLevel?: DicomWindowLevel | null;
      dicomPrivacyMask?: boolean;
    }
  ) => void;
  quickInkBySlide?: Record<string, QuickInkStroke[]>;
  onAddQuickOverlayStrokeForScope?: (scopeKey: string, stroke: QuickInkStroke) => void;
  calibrationsBySlide?: Record<string, number>;
  pointerPaneId?: string | null;
  laserPoint?: { x: number; y: number; active: boolean } | null;
  spotlightPoint?: { x: number; y: number; radius: number; dimOpacity?: number; active: boolean } | null;
  magnifierPoint?: { x: number; y: number; scale: number; radius: number; active: boolean } | null;
  onPointerActivity?: (
    kind: 'laser' | 'spotlight' | 'magnifier',
    pt: { x: number; y: number; active: boolean } | null,
    paneId?: string
  ) => void;
  calibratingRuler?: boolean;
  onCompleteCalibrationLine?: (distPt: number) => void;
  onAdjustPointerSize?: (delta: number) => void;
}

const SmartBoardClock: React.FC = React.memo(() => {
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    const id = window.setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, []);

  const mins = Math.floor(elapsedSec / 60);
  const secs = elapsedSec % 60;
  const clockLabel = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 13 }}>
        <Clock size={15} aria-hidden="true" />
        <span className="sf-tabular">{clockLabel}</span>
      </span>
      <button
        type="button"
        className="sf-btn"
        style={{ fontSize: 11, padding: '2px 8px' }}
        onClick={() => setElapsedSec(0)}
      >
        Reset Timer
      </button>
    </div>
  );
});

export const SmartBoardWorkspace: React.FC<SmartBoardWorkspaceProps> = ({
  doc,
  slideIndex,
  renderer,
  viewport,
  onViewportChange,
  onLiveViewportChange,
  annotationsBySlide,
  annotationStore,
  annotationSettings,
  onChangeAnnotationSettings,
  onAnnotationsChanged,
  smartBoardSettings,
  onChangeSmartBoardSettings,
  gestureSettings,
  onGestureAction,
  radiologyFilter,
  onRadiologyFilterChange,
  dicomWindowLevel,
  onDicomWindowLevelChange,
  dicomPrivacyMask = true,
  onToggleDicomPrivacyMask,
  onExportAnonymizedDicom,
  whiteboard,
  onToggleWhiteboard,
  onChangeWhiteboardTheme,
  onToggleWhiteboardGrid,
  onClearWhiteboard,
  annotationsVisible,
  onToggleAnnotationsVisible,
  toolboxPlacement,
  onChangeToolboxPlacement,
  toolbarVisible,
  onToggleToolbarVisible,
  searchHighlight = null,
  keymap,
  showShortcutHints = false,
  onSelectSlide,
  onPrevSlide,
  onNextSlide,
  onOpenSlideBrowser,
  onOpenSearch,
  onOpenSettings,
  onTogglePin,
  onToggleFavorite,
  onExitSmartBoard,
  controlsModes,
  onApplyControlsPreset,
  onPatchControlsModes,
  onResetControlsDefaults,
  onImportControlsModes,
  quickOverlayStrokes,
  onAddQuickOverlayStroke,
  onClearQuickOverlay,
  onToggleZoomOverview,
  onResetActivePaneZoom,
  onToggleSplitView,
  onSwapSplitPanes,
  onNotify,
  annotationLayers,
  onSelectLayer,
  onToggleLayerVisible,
  onToggleLayerLocked,
  onClearActiveLayer,
  onBlockedLockedLayer,
  mediaStates,
  onMediaCommand,
  allDocs,
  multiPane,
  getPaneViewport,
  onFocusPane,
  onPaneViewportChange,
  onPaneLiveViewportChange,
  onSetMultiPaneLayout,
  onToggleLinkZoomPan,
  onUpdatePaneSyncOptions,
  onPaneSelectSlide,
  onPaneSelectDoc,
  onClosePane,
  onResetPaneZoom,
  onPaneRadiologyChange,
  quickInkBySlide,
  onAddQuickOverlayStrokeForScope,
  calibrationsBySlide,
  pointerPaneId,
  laserPoint,
  spotlightPoint,
  magnifierPoint,
  onPointerActivity,
  calibratingRuler,
  onCompleteCalibrationLine,
  onAdjustPointerSize,
}) => {
  const [slidesDrawerOpen, setSlidesDrawerOpen] = useState(false);
  const [notesDrawerOpen, setNotesDrawerOpen] = useState(false);
  const [screenCover, setScreenCover] = useState<'none' | 'black' | 'white'>('none');
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    void window.slideflow?.getWindowFullscreen?.().then(setIsFullscreen);
  }, []);

  const scaleClass =
    smartBoardSettings.toolbarScale === 'xl' ? 'sf-smartboard-xl' : 'sf-smartboard-large';

  const curSlide = doc.slides[slideIndex] ?? doc.slides[0];
  const nextSlide = slideIndex + 1 < doc.slides.length ? doc.slides[slideIndex + 1] : null;
  const activeSlideId = whiteboard.active ? '__whiteboard__' : curSlide.id;
  const effectivePanes = multiPane?.panes;
  const activePane =
    effectivePanes?.find((p) => p.paneId === multiPane?.activePaneId) ?? effectivePanes?.[0];
  const activeScopeKey = activePane?.annotationScopeKey ?? activeSlideId;
  const resolveBoardDoc = (docId: string) =>
    allDocs?.find((d) => d.id === docId) ?? doc;
  const comparisonActive = (effectivePanes?.length ?? 1) > 1;

  return (
    <section
      aria-label="Standalone Smart Board Classroom Workspace"
      style={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        position: 'relative',
        background: '#050811',
      }}
    >
      {/* Large-Target Classroom Control Bar */}
      <header
        className={scaleClass}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 8,
          padding: '6px 12px',
          background: 'var(--bg-surface)',
          borderBottom: '1px solid var(--border-strong)',
          zIndex: 60,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className={`sf-btn ${slidesDrawerOpen ? 'sf-btn-primary' : 'sf-btn-outline'}`}
            onClick={() => setSlidesDrawerOpen((v) => !v)}
            aria-pressed={slidesDrawerOpen}
            title="Toggle Slides Drawer"
          >
            <PanelLeft size={16} aria-hidden="true" />
            <span>Slides</span>
          </button>
          <button
            type="button"
            className="sf-btn sf-btn-outline"
            onClick={onOpenSlideBrowser}
            title="Open Full-Screen Slide Grid (Shift+G)"
          >
            <LayoutGrid size={16} aria-hidden="true" />
            <span>Grid</span>
          </button>
          <button
            type="button"
            className="sf-btn sf-btn-outline"
            onClick={onOpenSearch}
            title="Search Presentation (Ctrl/Cmd+F)"
          >
            <Search size={16} aria-hidden="true" />
            <span>Find</span>
          </button>
        </div>

        {/* Center Touch Navigation */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="sf-btn sf-btn-outline"
            disabled={slideIndex <= 0}
            onClick={onPrevSlide}
            aria-label="Previous slide"
          >
            <ChevronLeft size={18} aria-hidden="true" />
            <span>Prev</span>
          </button>
          <span
            className="sf-tabular sf-hud-pill"
            style={{
              padding: '6px 14px',
              fontSize: 13.5,
              fontWeight: 700,
              cursor: 'pointer',
            }}
            onClick={onOpenSlideBrowser}
            title="Tap to browse all slides"
          >
            {slideIndex + 1} / {doc.slides.length}
          </span>
          <button
            type="button"
            className="sf-btn sf-btn-primary"
            disabled={slideIndex >= doc.slides.length - 1}
            onClick={onNextSlide}
            aria-label="Next slide"
          >
            <span>Next</span>
            <ChevronRight size={18} aria-hidden="true" />
          </button>
        </div>

        {/* Right Teaching Controls */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className={`sf-btn ${whiteboard.active ? 'sf-btn-primary' : 'sf-btn-outline'}`}
            onClick={onToggleWhiteboard}
            aria-pressed={whiteboard.active}
            title="Instant Teaching Whiteboard"
          >
            <Presentation size={16} aria-hidden="true" />
            <span>Board</span>
          </button>
          <button
            type="button"
            className={`sf-btn ${screenCover === 'black' ? 'sf-btn-primary' : 'sf-btn-outline'}`}
            onClick={() => setScreenCover((c) => (c === 'black' ? 'none' : 'black'))}
            aria-pressed={screenCover === 'black'}
            title="Black Screen"
          >
            <Square size={15} fill="#000000" aria-hidden="true" />
            <span>Black</span>
          </button>
          <button
            type="button"
            className={`sf-btn ${screenCover === 'white' ? 'sf-btn-primary' : 'sf-btn-outline'}`}
            onClick={() => setScreenCover((c) => (c === 'white' ? 'none' : 'white'))}
            aria-pressed={screenCover === 'white'}
            title="White Screen"
          >
            <Square size={15} fill="#ffffff" aria-hidden="true" />
            <span>White</span>
          </button>
          <button
            type="button"
            className={`sf-btn ${notesDrawerOpen ? 'sf-btn-primary' : 'sf-btn-outline'}`}
            onClick={() => setNotesDrawerOpen((v) => !v)}
            aria-pressed={notesDrawerOpen}
            title="Collapsible Speaker Notes & Timer Drawer"
          >
            <FileText size={16} aria-hidden="true" />
            <span>Notes</span>
          </button>
          {multiPane && onSetMultiPaneLayout && (
            <>
              <button
                type="button"
                className={`sf-btn ${multiPane.layout === '1x2' ? 'sf-btn-primary' : 'sf-btn-outline'}`}
                onClick={() => onSetMultiPaneLayout(multiPane.layout === '1x2' ? '1x1' : '1x2')}
                aria-pressed={multiPane.layout === '1x2'}
                title="Toggle 1×2 Smart Board Split Comparison"
              >
                <Columns2 size={16} aria-hidden="true" />
                <span>1×2</span>
              </button>
              <button
                type="button"
                className={`sf-btn ${multiPane.layout === '2x2' ? 'sf-btn-primary' : 'sf-btn-outline'}`}
                onClick={() => onSetMultiPaneLayout(multiPane.layout === '2x2' ? '1x1' : '2x2')}
                aria-pressed={multiPane.layout === '2x2'}
                title="Toggle 2×2 Smart Board Multi-Pane Grid"
              >
                <Grid2x2 size={16} aria-hidden="true" />
                <span>2×2</span>
              </button>
              {multiPane.layout !== '1x1' && onToggleLinkZoomPan && (
                <button
                  type="button"
                  className={`sf-btn ${multiPane.sync.linkZoomPan ? 'sf-btn-primary' : 'sf-btn-outline'}`}
                  onClick={onToggleLinkZoomPan}
                  aria-pressed={multiPane.sync.linkZoomPan}
                  title="Toggle Linked Zoom/Pan vs Independent Panes"
                >
                  {multiPane.sync.linkZoomPan ? <Link2 size={16} aria-hidden="true" /> : <Link2Off size={16} aria-hidden="true" />}
                  <span>{multiPane.sync.linkZoomPan ? 'Linked' : 'Indep.'}</span>
                </button>
              )}
              {multiPane.layout !== '1x1' && onUpdatePaneSyncOptions && (
                <button
                  type="button"
                  className={`sf-btn ${multiPane.sync.linkVideoPlayback ? 'sf-btn-primary' : 'sf-btn-outline'}`}
                  onClick={() =>
                    onUpdatePaneSyncOptions({ linkVideoPlayback: !multiPane.sync.linkVideoPlayback })
                  }
                  aria-pressed={multiPane.sync.linkVideoPlayback}
                  title="Link Medical Video Playback Across Panes"
                >
                  <span>Sync Video</span>
                </button>
              )}
            </>
          )}
          <button
            type="button"
            className={`sf-btn ${isFullscreen ? 'sf-btn-primary' : 'sf-btn-outline'}`}
            onClick={async () => {
              const next = await window.slideflow?.toggleWindowFullscreen?.();
              if (typeof next === 'boolean') setIsFullscreen(next);
            }}
            aria-pressed={isFullscreen}
            title={isFullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen Board Mode'}
          >
            {isFullscreen ? <Minimize2 size={16} aria-hidden="true" /> : <Maximize2 size={16} aria-hidden="true" />}
          </button>
          {controlsModes &&
            onApplyControlsPreset &&
            onPatchControlsModes &&
            onResetControlsDefaults &&
            onImportControlsModes &&
            onToggleZoomOverview &&
            onResetActivePaneZoom &&
            onToggleSplitView &&
            onSwapSplitPanes &&
            onClearQuickOverlay &&
            onNotify && (
              <ControlsModesPopover
                state={controlsModes}
                onApplyPreset={onApplyControlsPreset}
                onPatchState={onPatchControlsModes}
                onResetDefaults={onResetControlsDefaults}
                onImportState={onImportControlsModes}
                onToggleCollapsePanels={() => setSlidesDrawerOpen((v) => !v)}
                onToggleSplitView={onToggleSplitView}
                onSwapSplitPanes={onSwapSplitPanes}
                onResetActivePaneZoom={onResetActivePaneZoom}
                onToggleZoomOverview={onToggleZoomOverview}
                onClearQuickOverlay={onClearQuickOverlay}
                onNotify={onNotify}
              />
            )}
          <button
            type="button"
            className="sf-btn sf-icon-btn"
            onClick={onOpenSettings}
            title="Settings"
            aria-label="Open Settings"
          >
            <Settings size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="sf-btn sf-btn-outline"
            onClick={onExitSmartBoard}
            title="Exit Smart Board Mode"
          >
            <LogOut size={16} aria-hidden="true" />
            <span>Exit</span>
          </button>
        </div>
      </header>

      {/* Main Content Stage */}
      <div style={{ flex: 1, minHeight: 0, display: 'flex', position: 'relative' }}>
        {slidesDrawerOpen && (
          <aside
            aria-label="Smart Board slide drawer"
            style={{
              width: 248,
              flexShrink: 0,
              background: 'var(--bg-surface)',
              borderRight: '1px solid var(--border-strong)',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <SlideBrowser
              doc={doc}
              renderer={renderer}
              activeSlideIndex={slideIndex}
              annotationsBySlide={annotationsBySlide}
              allowOrganize={false}
              onSelectLiveSlide={onSelectSlide}
              onOpenFullScreenBrowser={onOpenSlideBrowser}
              onToggleFavorite={onToggleFavorite}
            />
          </aside>
        )}

        <div style={{ flex: 1, minWidth: 0, minHeight: 0, position: 'relative', display: 'flex', flexDirection: 'column' }}>
          {doc.sourceFormat === 'dicom' && !whiteboard.active && screenCover === 'none' && onDicomWindowLevelChange && onToggleDicomPrivacyMask && (
            <DicomToolbarStrip
              doc={doc}
              slideIndex={slideIndex}
              windowLevel={dicomWindowLevel ?? null}
              onChangeWindowLevel={onDicomWindowLevelChange}
              privacyMask={dicomPrivacyMask}
              onTogglePrivacyMask={onToggleDicomPrivacyMask}
              onJumpToSlide={onSelectSlide}
              onExportAnonymized={onExportAnonymizedDicom}
            />
          )}
          {whiteboard.active && screenCover === 'none' && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '6px 12px',
                background: 'var(--bg-surface-2)',
                borderBottom: '1px solid var(--border-hairline)',
                fontSize: 12,
              }}
            >
              <span style={{ fontWeight: 600, color: 'var(--accent-primary)' }}>Whiteboard Surface</span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="sf-btn sf-btn-outline"
                  onClick={() => onChangeWhiteboardTheme(whiteboard.theme === 'dark' ? 'light' : 'dark')}
                >
                  {whiteboard.theme === 'dark' ? 'Light Surface' : 'Dark Surface'}
                </button>
                <button type="button" className="sf-btn sf-btn-outline" onClick={onToggleWhiteboardGrid}>
                  Grid {whiteboard.showGrid ? 'On' : 'Off'}
                </button>
                <button type="button" className="sf-btn sf-btn-outline" onClick={onClearWhiteboard}>
                  Clear Ink
                </button>
              </div>
            </div>
          )}

          {screenCover !== 'none' ? (
            <div
              onClick={() => setScreenCover('none')}
              style={{
                flex: 1,
                background: screenCover === 'black' ? '#000000' : '#ffffff',
                color: screenCover === 'black' ? '#94a3b8' : '#475569',
                display: 'grid',
                placeItems: 'center',
                cursor: 'pointer',
              }}
            >
              <button type="button" className="sf-btn sf-btn-outline" style={{ fontSize: 13 }}>
                Tap anywhere to resume Smart Board stage
              </button>
            </div>
          ) : (
            <div
              style={{
                flex: 1,
                minHeight: 0,
                position: 'relative',
                display: comparisonActive && multiPane?.layout === '2x2' ? 'grid' : 'flex',
                ...(comparisonActive && multiPane?.layout === '2x2'
                  ? {
                      gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
                      gridTemplateRows:
                        (effectivePanes?.length ?? 0) > 2 ? 'minmax(0, 1fr) minmax(0, 1fr)' : 'minmax(0, 1fr)',
                      gap: 2,
                      background: 'var(--border-subtle)',
                    }
                  : {}),
              }}
            >
              {effectivePanes && multiPane ? (
                effectivePanes.map((pane, idx, list) => {
                  const isPrimary = idx === 0;
                  const paneDoc = resolveBoardDoc(pane.documentId);
                  const paneSlideIdx = Math.max(0, Math.min(Math.max(0, paneDoc.slides.length - 1), pane.slideIndex));
                  const paneSlide = paneDoc.slides[paneSlideIdx] ?? curSlide;
                  const paneVp = getPaneViewport ? getPaneViewport(pane) : viewport;
                  const isActive = multiPane.activePaneId === pane.paneId;
                  const isSplit1x2 = list.length > 1 && multiPane.layout === '1x2';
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
                    <div
                      key={pane.paneId}
                      data-split-pane={isPrimary ? 'primary' : idx === 1 ? 'compare' : pane.paneId}
                      data-pane-id={pane.paneId}
                      data-pane-active={isActive ? 'true' : 'false'}
                      onPointerDownCapture={() => onFocusPane?.(pane.paneId)}
                      className={list.length > 1 && isActive ? 'sf-pane-active-ring' : undefined}
                      style={{
                        flex: isSplit1x2 && idx === 0 ? `0 0 ${multiPane.splitRatio * 100}%` : 1,
                        minWidth: 0,
                        minHeight: 0,
                        position: 'relative',
                        display: 'flex',
                        borderLeft: isSplit1x2 && idx > 0 ? '1px solid var(--border-strong)' : undefined,
                      }}
                    >
                      {list.length > 1 && (
                        <div
                          onPointerDown={(e) => e.stopPropagation()}
                          style={{
                            position: 'absolute',
                            left: 8,
                            top: 8,
                            zIndex: 18,
                            display: 'flex',
                            alignItems: 'center',
                            gap: 4,
                            flexWrap: 'wrap',
                          }}
                        >
                          <div className="sf-hud-pill sf-tabular" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                            <span>P{idx + 1}</span>
                            {allDocs && allDocs.length > 1 && onPaneSelectDoc && (
                              <select
                                className="sf-select"
                                aria-label={`Board pane ${idx + 1} document`}
                                value={paneDoc.id}
                                onChange={(e) => onPaneSelectDoc(pane.paneId, e.target.value)}
                                style={{ height: 22, fontSize: 11, padding: '0 4px', maxWidth: 115 }}
                              >
                                {allDocs.map((d) => (
                                  <option key={d.id} value={d.id}>
                                    {d.title}
                                  </option>
                                ))}
                              </select>
                            )}
                            {onPaneSelectSlide && (
                              <select
                                className="sf-select"
                                aria-label={`Board pane ${idx + 1} slide`}
                                value={paneSlideIdx}
                                onChange={(e) => onPaneSelectSlide(pane.paneId, Number(e.target.value))}
                                style={{ height: 22, fontSize: 11, padding: '0 4px', maxWidth: 135 }}
                              >
                                {paneDoc.slides.map((s, sIdx) => (
                                  <option key={s.id} value={sIdx}>
                                    {sIdx + 1}. {s.title || `Slide ${sIdx + 1}`}
                                  </option>
                                ))}
                              </select>
                            )}
                            {onResetPaneZoom && (
                              <button
                                type="button"
                                className="sf-btn"
                                onClick={() => {
                                  onFocusPane?.(pane.paneId);
                                  onResetPaneZoom(false);
                                }}
                                style={{ height: 22, padding: '0 6px', fontSize: 10.5 }}
                              >
                                Fit
                              </button>
                            )}
                            {onClosePane && (
                              <button
                                type="button"
                                className="sf-btn"
                                onClick={() => onClosePane(pane.paneId)}
                                style={{ height: 22, padding: '0 5px', fontSize: 10.5 }}
                                aria-label={`Close Smart Board pane ${idx + 1}`}
                              >
                                <X size={11} aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                      <SlideCanvas
                        doc={paneDoc}
                        slide={paneSlide}
                        mode="smartboard"
                        paneId={pane.paneId}
                        annotationScopeKey={pane.annotationScopeKey}
                        renderer={renderer}
                        viewport={paneVp}
                        onViewportChange={(nextVp) =>
                          onPaneViewportChange ? onPaneViewportChange(pane.paneId, nextVp) : onViewportChange(nextVp)
                        }
                        onLiveViewportChange={(nextVp) =>
                          onPaneLiveViewportChange
                            ? onPaneLiveViewportChange(pane.paneId, nextVp)
                            : onLiveViewportChange?.(nextVp)
                        }
                        annotations={annotationsBySlide[pane.annotationScopeKey] ?? []}
                        annotationStore={annotationStore}
                        annotationSettings={{
                          ...annotationSettings,
                          mmPerPt: resolveSlideMmPerPt(paneDoc, paneSlide, calibrationsBySlide),
                        }}
                        onAnnotationsChanged={onAnnotationsChanged}
                        radiologyFilter={effRad}
                        onRadiologyFilterChange={(f) =>
                          onPaneRadiologyChange ? onPaneRadiologyChange(pane.paneId, { radiologyFilter: f }) : onRadiologyFilterChange(f)
                        }
                        dicomWindowLevel={effWl}
                        onDicomWindowLevelChange={(wl) =>
                          onPaneRadiologyChange ? onPaneRadiologyChange(pane.paneId, { dicomWindowLevel: wl }) : onDicomWindowLevelChange?.(wl)
                        }
                        dicomPrivacyMask={effMask}
                        laserPoint={(pointerPaneId ?? list[0]?.paneId ?? 'pane-1') === pane.paneId ? laserPoint : undefined}
                        spotlightPoint={(pointerPaneId ?? list[0]?.paneId ?? 'pane-1') === pane.paneId ? spotlightPoint : undefined}
                        magnifierPoint={(pointerPaneId ?? list[0]?.paneId ?? 'pane-1') === pane.paneId ? magnifierPoint : undefined}
                        onPointerActivity={
                          onPointerActivity
                            ? (kind, pt) => onPointerActivity(kind, pt, pane.paneId)
                            : undefined
                        }
                        onAdjustPointerSize={onAdjustPointerSize}
                        calibratingRuler={Boolean(calibratingRuler && isActive)}
                        onCompleteCalibrationLine={onCompleteCalibrationLine}
                        smartBoardSettings={smartBoardSettings}
                        gestureSettings={gestureSettings}
                        onGestureAction={onGestureAction}
                        hideAnnotations={!annotationsVisible}
                        onBlockedLockedLayer={onBlockedLockedLayer}
                        whiteboard={isPrimary ? whiteboard : undefined}
                        onTogglePin={onTogglePin}
                        onNextSlide={() =>
                          onPaneSelectSlide && paneDoc.slides.length > 0
                            ? onPaneSelectSlide(pane.paneId, Math.min(paneDoc.slides.length - 1, paneSlideIdx + 1))
                            : onNextSlide()
                        }
                        onPrevSlide={() =>
                          onPaneSelectSlide && paneDoc.slides.length > 0
                            ? onPaneSelectSlide(pane.paneId, Math.max(0, paneSlideIdx - 1))
                            : onPrevSlide()
                        }
                        onJumpToSlide={(sIdx) => (onPaneSelectSlide ? onPaneSelectSlide(pane.paneId, sIdx) : onSelectSlide(sIdx))}
                        searchHighlight={isPrimary ? searchHighlight : undefined}
                        controlsModes={controlsModes}
                        onPaneFocus={() => onFocusPane?.(pane.paneId)}
                        quickOverlayStrokes={
                          quickInkBySlide?.[pane.annotationScopeKey] ??
                          (isPrimary ? quickOverlayStrokes : undefined)
                        }
                        onAddQuickOverlayStroke={(stroke) =>
                          onAddQuickOverlayStrokeForScope
                            ? onAddQuickOverlayStrokeForScope(pane.annotationScopeKey, stroke)
                            : onAddQuickOverlayStroke?.(stroke)
                        }
                        canPrevSlide={paneSlideIdx > 0}
                        canNextSlide={paneSlideIdx < paneDoc.slides.length - 1}
                        mediaStates={mediaStates}
                        onMediaCommand={onMediaCommand}
                      />
                    </div>
                  );
                })
              ) : (
                <SlideCanvas
                  doc={doc}
                  slide={curSlide}
                  mode="smartboard"
                  renderer={renderer}
                  viewport={viewport}
                  onViewportChange={onViewportChange}
                  onLiveViewportChange={onLiveViewportChange}
                  annotations={annotationsBySlide[activeSlideId] ?? []}
                  annotationStore={annotationStore}
                  annotationSettings={{
                    ...annotationSettings,
                    mmPerPt: resolveSlideMmPerPt(doc, curSlide, calibrationsBySlide),
                  }}
                  onAnnotationsChanged={onAnnotationsChanged}
                  radiologyFilter={radiologyFilter}
                  onRadiologyFilterChange={onRadiologyFilterChange}
                  dicomWindowLevel={dicomWindowLevel}
                  onDicomWindowLevelChange={onDicomWindowLevelChange}
                  dicomPrivacyMask={dicomPrivacyMask}
                  laserPoint={laserPoint}
                  spotlightPoint={spotlightPoint}
                  magnifierPoint={magnifierPoint}
                  onPointerActivity={
                    onPointerActivity
                      ? (kind, pt) => onPointerActivity(kind, pt, activePane?.paneId ?? 'pane-1')
                      : undefined
                  }
                  onAdjustPointerSize={onAdjustPointerSize}
                  calibratingRuler={calibratingRuler}
                  onCompleteCalibrationLine={onCompleteCalibrationLine}
                  smartBoardSettings={smartBoardSettings}
                  gestureSettings={gestureSettings}
                  onGestureAction={onGestureAction}
                  hideAnnotations={!annotationsVisible}
                  onBlockedLockedLayer={onBlockedLockedLayer}
                  whiteboard={whiteboard}
                  onTogglePin={onTogglePin}
                  onNextSlide={onNextSlide}
                  onPrevSlide={onPrevSlide}
                  onJumpToSlide={onSelectSlide}
                  searchHighlight={searchHighlight}
                  controlsModes={controlsModes}
                  quickOverlayStrokes={quickOverlayStrokes}
                  onAddQuickOverlayStroke={onAddQuickOverlayStroke}
                  canPrevSlide={slideIndex > 0}
                  canNextSlide={slideIndex < doc.slides.length - 1}
                  mediaStates={mediaStates}
                  onMediaCommand={onMediaCommand}
                />
              )}
              {controlsModes?.smartBoard.quickDockEnabled && onPatchControlsModes && onToggleZoomOverview && (() => {
                const dockDoc = activePane ? resolveBoardDoc(activePane.documentId) : doc;
                const dockIdx = activePane ? activePane.slideIndex : slideIndex;
                const dockInk = quickInkBySlide?.[activeScopeKey] ?? quickOverlayStrokes;
                return (
                <QuickSmartBoardDock
                  position={controlsModes.smartBoard.quickDockPosition}
                  freePos={controlsModes.smartBoard.quickDockFreePos}
                  panelsCollapsed={!slidesDrawerOpen && !notesDrawerOpen}
                  splitViewActive={multiPane ? multiPane.layout !== '1x1' : controlsModes.layout.splitViewActive}
                  quickOverlayEnabled={controlsModes.smartBoard.quickOverlayEnabled}
                  quickOverlayMode={controlsModes.smartBoard.quickOverlayMode}
                  hasQuickInk={(dockInk?.length ?? 0) > 0}
                  canPrevSlide={dockIdx > 0}
                  canNextSlide={dockIdx < dockDoc.slides.length - 1}
                  onPrevSlide={() => {
                    if (activePane && onPaneSelectSlide) {
                      onPaneSelectSlide(activePane.paneId, Math.max(0, dockIdx - 1));
                    } else {
                      onPrevSlide();
                    }
                  }}
                  onNextSlide={() => {
                    if (activePane && onPaneSelectSlide) {
                      onPaneSelectSlide(activePane.paneId, Math.min(dockDoc.slides.length - 1, dockIdx + 1));
                    } else {
                      onNextSlide();
                    }
                  }}
                  onToggleZoomOverview={onToggleZoomOverview}
                  onToggleCollapsePanels={() => {
                    const anyOpen = slidesDrawerOpen || notesDrawerOpen;
                    setSlidesDrawerOpen(!anyOpen);
                    setNotesDrawerOpen(!anyOpen);
                  }}
                  onToggleSplitView={() => onToggleSplitView?.()}
                  onCycleQuickOverlayMode={() => {
                    const order = ['laser', 'pen', 'highlighter'] as const;
                    const idx = order.indexOf(controlsModes.smartBoard.quickOverlayMode);
                    onPatchControlsModes({
                      smartBoard: { quickOverlayMode: order[(idx + 1) % order.length] },
                    });
                  }}
                  onClearQuickOverlay={() => onClearQuickOverlay?.()}
                  onChangeDockPosition={(pos) => onPatchControlsModes({ smartBoard: { quickDockPosition: pos } })}
                  onChangeFreePos={(pos) => onPatchControlsModes({ smartBoard: { quickDockFreePos: pos } })}
                  bottomOffsetPx={toolbarVisible && toolboxPlacement.snappedEdge === 'bottom' ? 92 : 18}
                />
                );
              })()}

              {/* Lower-Reach Medical Touch & Dock Placement Bar */}
              <div
                onPointerDown={(e) => e.stopPropagation()}
                className="sf-dock"
                style={{
                  position: 'absolute',
                  ...(smartBoardSettings.reachDockPreset === 'left' ? { right: 14 } : { left: 14 }),
                  bottom: toolbarVisible && toolboxPlacement.snappedEdge === 'bottom' ? 84 : 16,
                  zIndex: 42,
                  padding: '4px 8px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 5,
                  flexWrap: 'wrap',
                  maxWidth: 'calc(100% - 28px)',
                }}
              >
                {(
                  [
                    ['navigate', 'Nav'],
                    ['ink', 'Ink'],
                    ['wl-drag', 'W/L'],
                    ['slice-scrub', 'Scrub'],
                    ['touch-lock', 'Lock'],
                  ] as Array<[MedicalTouchMode, string]>
                ).map(([m, label]) => {
                  const active = (smartBoardSettings.medicalTouchMode ?? 'navigate') === m;
                  return (
                    <button
                      key={m}
                      type="button"
                      className="sf-btn"
                      aria-pressed={active}
                      onClick={() =>
                        onChangeSmartBoardSettings({
                          medicalTouchMode: m,
                          touchLock: m === 'touch-lock',
                        })
                      }
                      style={{ fontSize: 11, padding: '3px 7px' }}
                      title={`Medical Touch Mode: ${m}`}
                    >
                      {label}
                    </button>
                  );
                })}

                <span className="sf-divider-v" />

                <select
                  aria-label="Reach dock position"
                  className="sf-btn"
                  value={smartBoardSettings.reachDockPreset ?? 'bottom'}
                  onChange={(e) => {
                    const nextPreset = e.target.value as ReachDockPreset;
                    onChangeSmartBoardSettings({ reachMode: true, reachDockPreset: nextPreset });
                    onChangeToolboxPlacement(
                      computeReachDockPlacement(nextPreset, {
                        width: window.innerWidth || 1280,
                        height: window.innerHeight || 720,
                      })
                    );
                  }}
                  style={{ fontSize: 11, padding: '2px 6px', height: 26 }}
                  title="Reach Mode dock position"
                >
                  <option value="bottom">Dock: Bottom</option>
                  <option value="left">Dock: Left</option>
                  <option value="right">Dock: Right</option>
                  <option value="floating">Dock: Float</option>
                </select>

                <select
                  aria-label="Palm and stylus handling"
                  className="sf-btn"
                  value={smartBoardSettings.palmStylusPolicy ?? 'auto'}
                  onChange={(e) => {
                    const nextPolicy = e.target.value as PalmStylusPolicy;
                    onChangeSmartBoardSettings({
                      palmStylusPolicy: nextPolicy,
                      stylusOnlyInk:
                        nextPolicy === 'stylus-ink-finger-pan' || nextPolicy === 'strict-stylus-only',
                    });
                  }}
                  style={{ fontSize: 11, padding: '2px 6px', height: 26 }}
                  title="Configure how finger touch vs stylus behaves"
                >
                  <option value="auto">Auto Palm/Stylus</option>
                  <option value="stylus-ink-finger-pan">Stylus Ink · Finger Pan</option>
                  <option value="touch-and-stylus">Touch &amp; Stylus Ink</option>
                  <option value="strict-stylus-only">Strict Stylus Only</option>
                </select>
              </div>
            </div>
          )}
        </div>

        {notesDrawerOpen && (
          <aside
            aria-label="Smart Board presenter notes and timer"
            style={{
              width: 300,
              flexShrink: 0,
              background: 'var(--bg-surface)',
              borderLeft: '1px solid var(--border-strong)',
              padding: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <SmartBoardClock />

            {nextSlide && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span className="sf-section-title">Next Slide (#{nextSlide.index + 1})</span>
                <div
                  style={{
                    borderRadius: 8,
                    padding: 6,
                    background: 'var(--bg-canvas)',
                    border: '1px solid var(--border-subtle)',
                    display: 'flex',
                    justifyContent: 'center',
                    cursor: 'pointer',
                  }}
                  onClick={onNextSlide}
                >
                  <SlideThumbnail
                    doc={doc}
                    slide={nextSlide}
                    renderer={renderer}
                    width={252}
                    annotations={annotationsBySlide[nextSlide.id]}
                  />
                </div>
              </div>
            )}

            <div style={{ flex: 1, minHeight: 80, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span className="sf-section-title">Speaker Notes</span>
              <div
                dir="auto"
                className="sf-scroll"
                style={{
                  flex: 1,
                  padding: 10,
                  borderRadius: 8,
                  background: 'var(--bg-elevated)',
                  fontSize: 15.5,
                  lineHeight: 1.55,
                  color: 'var(--text-primary)',
                  whiteSpace: 'pre-wrap',
                }}
              >
                {curSlide.notes?.trim() || 'No speaker notes for this slide.'}
              </div>
            </div>
          </aside>
        )}
      </div>

      <FloatingAnnotationDock
        visible={toolbarVisible}
        onToggleVisible={onToggleToolbarVisible}
        defaultBottomPx={20}
        placement={toolboxPlacement}
        onChangePlacement={onChangeToolboxPlacement}
        smartBoardMode
        smartBoardSettings={smartBoardSettings}
        onChangeSmartBoardSettings={onChangeSmartBoardSettings}
        settings={annotationSettings}
        onChange={onChangeAnnotationSettings}
        canUndo={annotationStore.canUndo(activeScopeKey)}
        canRedo={annotationStore.canRedo(activeScopeKey)}
        onUndo={() => {
          annotationStore.undo(activeScopeKey);
          onAnnotationsChanged();
        }}
        onRedo={() => {
          annotationStore.redo(activeScopeKey);
          onAnnotationsChanged();
        }}
        onClearSlide={() => {
          annotationStore.clearSlide(activeScopeKey);
          onAnnotationsChanged();
        }}
        radiologyFilter={radiologyFilter}
        onRadiologyFilterChange={onRadiologyFilterChange}
        annotationsVisible={annotationsVisible}
        onToggleAnnotationsVisible={onToggleAnnotationsVisible}
        whiteboard={whiteboard}
        onToggleWhiteboard={onToggleWhiteboard}
        keymap={keymap}
        showShortcutHints={showShortcutHints}
        layers={annotationLayers}
        activeLayerId={annotationSettings.activeLayerId}
        onSelectLayer={onSelectLayer}
        onToggleLayerVisible={onToggleLayerVisible}
        onToggleLayerLocked={onToggleLayerLocked}
        onClearActiveLayer={onClearActiveLayer}
      />
    </section>
  );
};
