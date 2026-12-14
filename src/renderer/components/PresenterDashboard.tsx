import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Columns2,
  Eye,
  EyeOff,
  Film,
  Frame,
  Keyboard,
  Link2,
  Maximize2,
  Monitor,
  PanelLeft,
  PanelLeftClose,
  PanelRight,
  PanelRightClose,
  Pause,
  Play,
  Presentation,
  SlidersHorizontal,
  Snowflake,
  Square,
  Star,
  Tv,
  X,
  XCircle,
} from 'lucide-react';
import type { AnnotationItem, AnnotationLayerId, AnnotationLayerState, SlideFlowDocument } from '@shared/documentModel';
import type { ControlsModesState, QuickInkStroke } from '@shared/controlsModes';
import type {
  CameraBookmark,
  ControlAuthorityMode,
  LivePresenterState,
  RadiologyFilter,
  SplitCompareState,
  WhiteboardState,
} from '@shared/ipc';
import type { MediaControlCommand, MediaPlaybackState } from '@shared/mediaPlayback';
import type { GestureActionId, GestureSettings, SmartBoardSettings } from '@shared/settings';
import type { ToolboxPlacementState } from '@engine/ui/toolboxLayout';
import { formatMenuShortcut } from '@shared/platform';
import { formatShortcut, type ResolvedShortcutMap } from '@shared/shortcuts';
import { resolveSlideMmPerPt } from '@shared/clinicalTools';
import { AnnotationStore, type AnnotationToolSettings } from '@engine/annotations/annotationEngine';
import type { MultiPaneWorkspaceState, PaneState } from '@shared/multiPane';
import { SlideRenderer } from '@engine/renderer/slideRenderer';
import type { ViewportState } from '@engine/zoom/zoomEngine';
import type { DicomWindowLevel } from '@shared/dicomModel';
import { DicomToolbarStrip } from './DicomToolbarStrip';
import { FloatingAnnotationDock } from './AnnotationToolbar';
import { DropdownMenu, type MenuEntry } from './DropdownMenu';
import { PanelResizer } from './PanelResizer';
import { SlideCanvas } from './SlideCanvas';
import { SlideThumbnail } from './SlideThumbnail';
import { SlideBrowser } from './SlideBrowser';

interface PresenterDashboardProps {
  doc: SlideFlowDocument;
  renderer: SlideRenderer;
  presenterState: LivePresenterState;
  viewport: ViewportState;
  onViewportChange: (vp: ViewportState) => void;
  onLiveViewportChange?: (vp: ViewportState) => void;
  annotationsBySlide: Record<string, AnnotationItem[]>;
  annotationStore: AnnotationStore;
  annotationSettings: AnnotationToolSettings;
  onChangeAnnotationSettings: (next: AnnotationToolSettings) => void;
  onAnnotationsChanged: () => void;
  smartBoardSettings: SmartBoardSettings;
  onChangeSmartBoardSettings?: (patch: Partial<SmartBoardSettings>) => void;
  gestureSettings?: GestureSettings;
  onGestureAction?: (actionId: GestureActionId, direction: 'up' | 'down' | 'left' | 'right') => void;
  toolboxPlacement?: ToolboxPlacementState;
  onChangeToolboxPlacement?: (next: ToolboxPlacementState) => void;
  radiologyFilter?: RadiologyFilter;
  onRadiologyFilterChange?: (next: RadiologyFilter) => void;
  dicomWindowLevel?: DicomWindowLevel | null;
  onDicomWindowLevelChange?: (next: DicomWindowLevel) => void;
  dicomPrivacyMask?: boolean;
  onToggleDicomPrivacyMask?: () => void;
  onExportAnonymizedDicom?: () => void;
  toolbarVisible?: boolean;
  onToggleToolbarVisible?: () => void;
  mirrorMode?: boolean;
  onToggleMirrorMode?: () => void;
  controlAuthority?: ControlAuthorityMode;
  onChangeControlAuthority?: (mode: ControlAuthorityMode) => void;
  showAudienceFrame?: boolean;
  onToggleAudienceFrame?: () => void;
  audienceAspectRatio?: number;
  keymap?: ResolvedShortcutMap;
  showShortcutHints?: boolean;
  onToggleShortcutHints?: () => void;
  onOpenShortcuts?: () => void;
  onOpenSlideBrowser?: () => void;
  searchHighlight?: { elementIds: string[]; activeElementId?: string | null } | null;
  leftPanelOpen?: boolean;
  onSetLeftPanelOpen?: (open: boolean) => void;
  rightPanelOpen?: boolean;
  onSetRightPanelOpen?: (open: boolean) => void;
  onAdjustPointerSize?: (delta: number) => void;
  onToggleFavorite?: (slideId: string) => void;
  favoritesOnlyNav?: boolean;
  onToggleFavoritesOnlyNav?: () => void;
  annotationsVisible?: boolean;
  onToggleAnnotationsVisible?: () => void;
  whiteboard?: WhiteboardState;
  onToggleWhiteboard?: () => void;
  onChangeWhiteboardTheme?: (theme: 'dark' | 'light') => void;
  onToggleWhiteboardGrid?: () => void;
  onClearWhiteboard?: () => void;
  splitCompare?: SplitCompareState;
  compareViewport?: ViewportState;
  onCompareViewportChange?: (vp: ViewportState) => void;
  onUpdateSplitCompare?: (patch: Partial<SplitCompareState>) => void;
  cinePlaying?: boolean;
  cineFps?: number;
  cineLockZoom?: boolean;
  cineScrollMode?: boolean;
  onToggleCinePlay?: () => void;
  onChangeCineFps?: (fps: number) => void;
  onToggleCineLockZoom?: () => void;
  onToggleCineScrollMode?: () => void;
  cameraBookmarks?: CameraBookmark[];
  onSaveCameraBookmark?: (slot: 1 | 2 | 3 | 4) => void;
  onJumpCameraBookmark?: (slot: 1 | 2 | 3 | 4) => void;
  onTogglePin?: (slideId: string, itemId: string) => void;
  onRevealAllPins?: (revealed: boolean) => void;
  calibratingRuler?: boolean;
  calibrateTargetMm?: number;
  onChangeCalibrateTargetMm?: (mm: number) => void;
  onStartCalibration?: () => void;
  onCancelCalibration?: () => void;
  onCompleteCalibrationLine?: (distPt: number) => void;
  onJumpToSlide: (idx: number) => void;
  onPrevSlide: () => void;
  onNextSlide: () => void;
  onStartFromBeginning: () => void;
  onStartFromCurrent: () => void;
  onToggleOutputState: (state: LivePresenterState['outputState']) => void;
  onTogglePointerVisible: () => void;
  onToggleTimerRunning: () => void;
  onResetTimers: () => void;
  onSetCountdownMinutes: (mins: number) => void;
  onPointerActivity: (
    kind: 'laser' | 'spotlight' | 'magnifier',
    pt: { x: number; y: number; active: boolean } | null,
    paneId?: string
  ) => void;
  onToggleAudienceWindow: (windowed: boolean) => void;
  onOpenDisplays: () => void;
  onEndPresentation: () => void;
  controlsModes?: ControlsModesState;
  quickOverlayStrokes?: QuickInkStroke[];
  compareQuickOverlayStrokes?: QuickInkStroke[];
  onAddQuickOverlayStroke?: (slideId: string, stroke: QuickInkStroke) => void;
  activeSplitPane?: 'primary' | 'compare';
  onPaneFocus?: (pane: 'primary' | 'compare') => void;
  onFocusPaneId?: (paneId: string) => void;
  primaryPaneId?: string;
  primaryAnnotationScopeKey?: string;
  comparePaneId?: string;
  compareAnnotationScopeKey?: string;
  activeAnnotationScopeKey?: string;
  allDocs?: SlideFlowDocument[];
  multiPane?: MultiPaneWorkspaceState;
  getPaneViewport?: (pane: PaneState) => ViewportState;
  onPaneViewportChange?: (paneId: string, next: ViewportState) => void;
  onPaneLiveViewportChange?: (paneId: string, next: ViewportState) => void;
  onPaneSelectSlide?: (paneId: string, slideIndex: number) => void;
  onPaneSelectDoc?: (paneId: string, docId: string) => void;
  onClosePane?: (paneId: string) => void;
  onPaneRadiologyChange?: (
    paneId: string,
    patch: {
      radiologyFilter?: RadiologyFilter | null;
      dicomWindowLevel?: DicomWindowLevel | null;
      dicomPrivacyMask?: boolean;
    }
  ) => void;
  quickInkBySlide?: Record<string, QuickInkStroke[]>;
  annotationLayers?: AnnotationLayerState[];
  onSelectLayer?: (id: AnnotationLayerId) => void;
  onToggleLayerVisible?: (id: AnnotationLayerId) => void;
  onToggleLayerLocked?: (id: AnnotationLayerId) => void;
  onClearActiveLayer?: () => void;
  onBlockedLockedLayer?: (id: AnnotationLayerId) => void;
  mediaStates?: Record<string, MediaPlaybackState>;
  onMediaCommand?: (cmd: MediaControlCommand) => void;
  calibrationsBySlide?: Record<string, number>;
}

function formatClock(totalSeconds: number): string {
  const abs = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(abs / 3600);
  const mins = Math.floor((abs % 3600) / 60);
  const secs = abs % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const PresenterDashboard: React.FC<PresenterDashboardProps> = ({
  doc,
  renderer,
  presenterState,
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
  toolboxPlacement,
  onChangeToolboxPlacement,
  radiologyFilter,
  onRadiologyFilterChange,
  dicomWindowLevel,
  onDicomWindowLevelChange,
  dicomPrivacyMask = true,
  onToggleDicomPrivacyMask,
  onExportAnonymizedDicom,
  toolbarVisible = true,
  onToggleToolbarVisible,
  mirrorMode = true,
  onToggleMirrorMode,
  controlAuthority = 'shared',
  onChangeControlAuthority,
  showAudienceFrame = true,
  onToggleAudienceFrame,
  audienceAspectRatio = 16 / 9,
  keymap,
  showShortcutHints = false,
  onToggleShortcutHints,
  onOpenShortcuts,
  onOpenSlideBrowser,
  searchHighlight = null,
  leftPanelOpen: leftPanelOpenProp,
  onSetLeftPanelOpen,
  rightPanelOpen: rightPanelOpenProp,
  onSetRightPanelOpen,
  onAdjustPointerSize,
  onToggleFavorite,
  favoritesOnlyNav = false,
  onToggleFavoritesOnlyNav,
  annotationsVisible = true,
  onToggleAnnotationsVisible,
  whiteboard = { active: false, theme: 'dark', showGrid: true },
  onToggleWhiteboard,
  onChangeWhiteboardTheme,
  onToggleWhiteboardGrid,
  onClearWhiteboard,
  splitCompare = { active: false, compareSlideIndex: 0, linkZoomPan: true },
  compareViewport,
  onCompareViewportChange,
  onUpdateSplitCompare,
  cinePlaying = false,
  cineFps = 4,
  cineLockZoom = true,
  cineScrollMode = false,
  onToggleCinePlay,
  onChangeCineFps,
  onToggleCineLockZoom,
  onToggleCineScrollMode,
  cameraBookmarks = [],
  onSaveCameraBookmark,
  onJumpCameraBookmark,
  onTogglePin,
  onRevealAllPins,
  calibratingRuler = false,
  calibrateTargetMm = 50,
  onChangeCalibrateTargetMm,
  onStartCalibration,
  onCancelCalibration,
  onCompleteCalibrationLine,
  onJumpToSlide,
  onPrevSlide,
  onNextSlide,
  onStartFromBeginning,
  onStartFromCurrent,
  onToggleOutputState,
  onTogglePointerVisible,
  onToggleTimerRunning,
  onResetTimers,
  onSetCountdownMinutes,
  onPointerActivity,
  onToggleAudienceWindow,
  onOpenDisplays,
  onEndPresentation,
  controlsModes,
  quickOverlayStrokes,
  compareQuickOverlayStrokes,
  onAddQuickOverlayStroke,
  onPaneFocus,
  onFocusPaneId,
  primaryPaneId,
  primaryAnnotationScopeKey,
  comparePaneId,
  compareAnnotationScopeKey,
  activeAnnotationScopeKey,
  allDocs,
  multiPane,
  getPaneViewport,
  onPaneViewportChange,
  onPaneLiveViewportChange,
  onPaneSelectSlide,
  onPaneSelectDoc,
  onClosePane,
  onPaneRadiologyChange,
  quickInkBySlide,
  annotationLayers,
  onSelectLayer,
  onToggleLayerVisible,
  onToggleLayerLocked,
  onClearActiveLayer,
  onBlockedLockedLayer,
  mediaStates,
  onMediaCommand,
  calibrationsBySlide,
}) => {
  const [notesFontSize, setNotesFontSize] = useState(15);
  const [localLeftOpen, setLocalLeftOpen] = useState(true);
  const [localRightOpen, setLocalRightOpen] = useState(true);
  const [leftPanelWidth, setLeftPanelWidth] = useState(208);
  const [rightPanelWidth, setRightPanelWidth] = useState(296);
  const [headerCollapsed, setHeaderCollapsed] = useState(false);
  const [footerCollapsed, setFooterCollapsed] = useState(false);
  const [nextPreviewOpen, setNextPreviewOpen] = useState(true);
  const [notesOpen, setNotesOpen] = useState(true);
  const [slideFilter, setSlideFilter] = useState('');
  const [leftTab, setLeftTab] = useState<'all' | 'favs'>('all');
  const [previewSlideIdx, setPreviewSlideIdx] = useState<number | null>(null);
  const [wallClock, setWallClock] = useState(() =>
    new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  );

  const endDialogRef = useRef<HTMLDialogElement | null>(null);
  const activeThumbRef = useRef<HTMLButtonElement | null>(null);

  const isLeftOpen = leftPanelOpenProp ?? localLeftOpen;
  const setLeftOpen = (next: boolean) => {
    onSetLeftPanelOpen?.(next);
    if (leftPanelOpenProp === undefined) setLocalLeftOpen(next);
  };

  const isRightOpen = rightPanelOpenProp ?? localRightOpen;
  const setRightOpen = (next: boolean) => {
    onSetRightPanelOpen?.(next);
    if (rightPanelOpenProp === undefined) setLocalRightOpen(next);
  };

  const curSlide = doc.slides[presenterState.currentSlideIndex] ?? doc.slides[0];
  const nextSlide = doc.slides[presenterState.currentSlideIndex + 1];

  useEffect(() => {
    const id = window.setInterval(() => {
      setWallClock(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    }, 10000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!slideFilter.trim() && isLeftOpen) {
      activeThumbRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [presenterState.currentSlideIndex, isLeftOpen, slideFilter]);

  const filteredSlides = useMemo(() => {
    const q = slideFilter.trim().toLowerCase();
    return doc.slides
      .map((s, idx) => ({ slide: s, idx }))
      .filter(({ slide, idx }) => {
        if (leftTab === 'favs' && !doc.favorites.includes(slide.id)) return false;
        if (!q) return true;
        const num = String(idx + 1);
        return num.includes(q) || slide.title.toLowerCase().includes(q) || (slide.notes ?? '').toLowerCase().includes(q);
      });
  }, [doc.slides, doc.favorites, leftTab, slideFilter]);

  const progressPct =
    doc.slides.length > 0 ? Math.round(((presenterState.currentSlideIndex + 1) / doc.slides.length) * 100) : 0;

  const hint = (id: Parameters<typeof formatShortcut>[0] extends never ? never : any) => {
    if (!showShortcutHints || !keymap) return '';
    return formatShortcut((keymap as any)[id]);
  };

  const moreMenuItems: MenuEntry[] = [
    {
      id: 'audience-full',
      label: presenterState.audienceConnected ? 'Refocus Fullscreen Audience' : 'Launch Fullscreen Audience',
      onSelect: () => onToggleAudienceWindow(false),
    },
    {
      id: 'audience-win',
      label: 'Windowed Audience Output',
      checked: presenterState.windowedAudience,
      onSelect: () => onToggleAudienceWindow(true),
    },
    {
      id: 'displays',
      label: 'Displays (Laptop + Smart Board + Projector)…',
      onSelect: onOpenDisplays,
    },
    { id: 'd1', label: '', divider: true },
    {
      id: 'pointer-vis',
      label: presenterState.showPointer ? 'Hide Pointer on Audience' : 'Show Pointer on Audience',
      checked: presenterState.showPointer,
      onSelect: onTogglePointerVisible,
    },
    {
      id: 'tools-dock',
      label: 'Floating Annotation & CT/MRI Dock',
      shortcut: formatShortcut(keymap?.toggleToolbar),
      checked: toolbarVisible,
      onSelect: onToggleToolbarVisible,
    },
    {
      id: 'footer-bar',
      label: 'Bottom Slide Controls Bar',
      checked: !footerCollapsed,
      onSelect: () => setFooterCollapsed((v) => !v),
    },
    {
      id: 'shortcuts-dlg',
      label: 'Customize Shortcuts & Gestures…',
      shortcut: formatShortcut(keymap?.openShortcuts),
      onSelect: onOpenShortcuts,
    },
    {
      id: 'before-after',
      label: annotationsVisible ? 'Before / After: Show Original Scan' : 'Before / After: Show Annotations',
      shortcut: formatShortcut(keymap?.toggleBeforeAfter),
      checked: !annotationsVisible,
      onSelect: onToggleAnnotationsVisible,
    },
    {
      id: 'split-compare',
      label: '1x2 Side-by-Side Split Compare',
      shortcut: formatShortcut(keymap?.toggleSplitCompare),
      checked: splitCompare.active,
      onSelect: () => onUpdateSplitCompare?.({ active: !splitCompare.active }),
    },
    {
      id: 'whiteboard-mode',
      label: 'Instant Blank Teaching Whiteboard',
      shortcut: formatShortcut(keymap?.toggleWhiteboard),
      checked: whiteboard.active,
      onSelect: onToggleWhiteboard,
    },
    {
      id: 'cine-play',
      label: cinePlaying ? 'Pause Cine Stack Loop' : 'Play Cine Stack Loop',
      shortcut: formatShortcut(keymap?.toggleCinePlay),
      checked: cinePlaying,
      onSelect: onToggleCinePlay,
    },
    { id: 'd2', label: '', divider: true },
    { id: 'start-1', label: 'Restart from Slide 1', onSelect: onStartFromBeginning },
    { id: 'cur-sync', label: 'Resync Current Slide', onSelect: onStartFromCurrent },
    { id: 'd3', label: '', divider: true },
    {
      id: 'clock-info',
      label: `Time ${wallClock} · Countdown ${formatClock(presenterState.countdownSeconds)}`,
      disabled: true,
    },
    { id: 'cd-5', label: 'Countdown: 5 min', onSelect: () => onSetCountdownMinutes(5) },
    { id: 'cd-15', label: 'Countdown: 15 min', onSelect: () => onSetCountdownMinutes(15) },
    { id: 'cd-30', label: 'Countdown: 30 min', onSelect: () => onSetCountdownMinutes(30) },
    { id: 'cd-45', label: 'Countdown: 45 min', onSelect: () => onSetCountdownMinutes(45) },
    { id: 'timer-reset', label: 'Reset Elapsed & Countdown Timers', onSelect: onResetTimers },
  ];

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        background: 'var(--bg-app)',
        color: 'var(--text-primary)',
        padding: 0,
        gap: 0,
        position: 'relative',
      }}
    >
      {/* SLIM, COLLAPSIBLE PRESENTER TOP STRIP */}
      {!headerCollapsed ? (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: '5px 12px',
            minHeight: 40,
            background: 'var(--bg-surface)',
            borderBottom: '1px solid var(--border-hairline)',
            flexWrap: 'wrap',
          }}
        >
          {/* Left: Slides Toggle + Slide Counter + Clickable Live Status */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              className="sf-btn sf-icon-btn"
              aria-pressed={isLeftOpen}
              onClick={(e) => {
                e.currentTarget.blur();
                setLeftOpen(!isLeftOpen);
              }}
              title={`Toggle Slides Panel (${formatShortcut(keymap?.toggleLeftPanel) || formatMenuShortcut({ mod: true, key: '\\' })})`}
            >
              <PanelLeft size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>

            <span className="sf-tabular" style={{ fontWeight: 600, fontSize: 12, color: 'var(--text-primary)' }}>
              {presenterState.currentSlideIndex + 1} / {doc.slides.length}
            </span>
            <div
              style={{
                width: 60,
                height: 3,
                background: 'var(--border-subtle)',
                borderRadius: 99,
                overflow: 'hidden',
              }}
              title={`${progressPct}% complete`}
            >
              <div style={{ width: `${progressPct}%`, height: '100%', background: 'var(--accent-primary)' }} />
            </div>

            <button
              type="button"
              className="sf-btn"
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleAudienceWindow(false);
              }}
              title={
                presenterState.audienceConnected
                  ? 'Audience Display is Live (Click to Refocus)'
                  : 'Launch Audience Display Fullscreen'
              }
              style={{
                minHeight: 24,
                padding: '2px 9px',
                borderRadius: 99,
                fontSize: 11,
                fontWeight: 600,
                gap: 5,
                background: presenterState.audienceConnected
                  ? 'var(--accent-emerald-bg)'
                  : 'var(--accent-primary-bg)',
                borderColor: presenterState.audienceConnected
                  ? 'var(--accent-emerald-border)'
                  : 'var(--accent-primary-border)',
                color: presenterState.audienceConnected ? 'var(--accent-emerald)' : 'var(--accent-primary-text)',
              }}
            >
              <span
                aria-hidden="true"
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: presenterState.audienceConnected ? 'var(--accent-emerald)' : 'var(--accent-primary)',
                }}
              />
              <Tv size={12} strokeWidth={1.75} aria-hidden="true" />
              <span>{presenterState.audienceConnected ? 'Live' : 'Go Live'}</span>
            </button>
          </div>

          {/* Center Essentials: Screen Blank/Freeze + Mirror + Audience Framing Box */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="sf-btn"
              aria-pressed={presenterState.outputState === 'black'}
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleOutputState(presenterState.outputState === 'black' ? 'normal' : 'black');
              }}
              title={`Black Screen (${formatShortcut(keymap?.outputBlack) || 'B'})`}
            >
              <Square size={11} fill="#000000" aria-hidden="true" />
              <span>Black</span>
              {hint('outputBlack') && <kbd className="sf-kbd-hint">{hint('outputBlack')}</kbd>}
            </button>

            <button
              type="button"
              className="sf-btn"
              aria-pressed={presenterState.outputState === 'white'}
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleOutputState(presenterState.outputState === 'white' ? 'normal' : 'white');
              }}
              title={`White Screen (${formatShortcut(keymap?.outputWhite) || 'W'})`}
            >
              <Square size={11} fill="#FFFFFF" aria-hidden="true" />
              <span>White</span>
              {hint('outputWhite') && <kbd className="sf-kbd-hint">{hint('outputWhite')}</kbd>}
            </button>

            <button
              type="button"
              className="sf-btn"
              aria-pressed={presenterState.outputState === 'frozen'}
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleOutputState(presenterState.outputState === 'frozen' ? 'normal' : 'frozen');
              }}
              title={`Freeze Audience Screen (${formatShortcut(keymap?.outputFreeze) || 'K'})`}
            >
              <Snowflake size={12} aria-hidden="true" />
              <span>Freeze</span>
              {hint('outputFreeze') && <kbd className="sf-kbd-hint">{hint('outputFreeze')}</kbd>}
            </button>

            {onToggleMirrorMode && (
              <button
                type="button"
                className="sf-btn"
                aria-pressed={mirrorMode}
                onClick={(e) => {
                  e.currentTarget.blur();
                  onToggleMirrorMode();
                }}
                title={`Mirror Presenter Zoom/Pan to Audience (${formatShortcut(keymap?.toggleMirror) || 'Shift+M'})`}
              >
                <Monitor size={12} aria-hidden="true" />
                <span>Mirror</span>
                {hint('toggleMirror') && <kbd className="sf-kbd-hint">{hint('toggleMirror')}</kbd>}
              </button>
            )}

            {onChangeControlAuthority && (
              <select
                aria-label="Multi-display control authority"
                className="sf-btn"
                value={controlAuthority}
                onChange={(e) => {
                  e.currentTarget.blur();
                  onChangeControlAuthority(e.target.value as ControlAuthorityMode);
                }}
                title="Shared Control vs Operator Priority vs Board Priority"
                style={{ fontSize: 11.5, padding: '2px 6px', height: 26 }}
              >
                <option value="shared">Shared Control</option>
                <option value="operator-priority">Operator Priority</option>
                <option value="board-priority">Board Priority</option>
              </select>
            )}

            {onToggleAudienceFrame && (
              <button
                type="button"
                className="sf-btn"
                aria-pressed={showAudienceFrame}
                onClick={(e) => {
                  e.currentTarget.blur();
                  onToggleAudienceFrame();
                }}
                title={`Show Dashed Box of Exact Audience View (${formatShortcut(keymap?.toggleAudienceBox) || 'Shift+B'})`}
              >
                <Frame size={12} aria-hidden="true" />
                <span>Box</span>
                {hint('toggleAudienceBox') && <kbd className="sf-kbd-hint">{hint('toggleAudienceBox')}</kbd>}
              </button>
            )}

            {onToggleAnnotationsVisible && (
              <button
                type="button"
                className="sf-btn"
                aria-pressed={!annotationsVisible}
                onClick={(e) => {
                  e.currentTarget.blur();
                  onToggleAnnotationsVisible();
                }}
                title={`Before / After Toggle (${formatShortcut(keymap?.toggleBeforeAfter) || '`'})`}
              >
                {annotationsVisible ? <Eye size={12} aria-hidden="true" /> : <EyeOff size={12} aria-hidden="true" />}
                <span>{annotationsVisible ? 'After' : 'Before'}</span>
                {hint('toggleBeforeAfter') && <kbd className="sf-kbd-hint">{hint('toggleBeforeAfter')}</kbd>}
              </button>
            )}
          </div>

          {/* Right: Timer + Quick Controls + Right Panel + Collapse + End */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <button
              type="button"
              className="sf-btn sf-btn-outline sf-tabular"
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleTimerRunning();
              }}
              title={`Click to ${presenterState.timerRunning ? 'Pause' : 'Resume'} Timer · Clock ${wallClock}`}
              style={{ fontFamily: 'var(--font-mono)', minHeight: 26, padding: '2px 8px', gap: 5 }}
            >
              {presenterState.timerRunning ? <Pause size={11} aria-hidden="true" /> : <Play size={11} aria-hidden="true" />}
              <span>{formatClock(presenterState.elapsedSeconds)}</span>
            </button>

            <DropdownMenu label="More" items={moreMenuItems} />

            {onToggleShortcutHints && (
              <button
                type="button"
                className="sf-btn sf-icon-btn"
                aria-pressed={showShortcutHints}
                onClick={(e) => {
                  e.currentTarget.blur();
                  onToggleShortcutHints();
                }}
                title="Show / Hide Shortcut Badges (Shift+H)"
              >
                <Keyboard size={14} aria-hidden="true" />
              </button>
            )}

            <button
              type="button"
              className="sf-btn sf-icon-btn"
              aria-pressed={isRightOpen}
              onClick={(e) => {
                e.currentTarget.blur();
                setRightOpen(!isRightOpen);
              }}
              title={`Toggle Right Preview & Notes (${formatShortcut(keymap?.toggleRightPanel) || formatMenuShortcut({ mod: true, shift: true, key: '\\' })})`}
            >
              <PanelRight size={14} aria-hidden="true" />
            </button>

            <button
              type="button"
              className="sf-btn sf-icon-btn"
              onClick={(e) => {
                e.currentTarget.blur();
                setHeaderCollapsed(true);
              }}
              title="Collapse Top Presenter Bar"
              aria-label="Collapse presenter header bar"
            >
              <ChevronUp size={14} aria-hidden="true" />
            </button>

            <button
              type="button"
              className="sf-btn sf-btn-danger"
              style={{ minHeight: 26, padding: '2px 9px' }}
              onClick={() => endDialogRef.current?.showModal()}
              title="End Presentation"
            >
              <XCircle size={13} aria-hidden="true" />
              <span>End</span>
            </button>
          </div>
        </div>
      ) : (
        <div
          style={{
            display: 'flex',
            justifyContent: 'center',
            padding: '4px 0',
            background: 'var(--bg-surface)',
            borderBottom: '1px solid var(--border-hairline)',
          }}
        >
          <button
            type="button"
            className="sf-btn sf-btn-outline sf-tabular"
            style={{ minHeight: 22, padding: '1px 12px', fontSize: 11, borderRadius: 99 }}
            onClick={() => setHeaderCollapsed(false)}
          >
            <ChevronDown size={12} strokeWidth={1.75} aria-hidden="true" />
            <span>
              Slide {presenterState.currentSlideIndex + 1} / {doc.slides.length} — Expand Presenter Bar
            </span>
          </button>
        </div>
      )}

      {/* MAIN WORKSPACE: RESIZABLE SLIDES RAIL + LIVE STAGE + COLLAPSIBLE NOTES */}
      <div style={{ display: 'flex', flex: 1, minHeight: 0, position: 'relative' }}>
        {/* Left: Resizable & Collapsible All-Slides Panel */}
        {isLeftOpen ? (
          <>
            <aside
              aria-label="Presenter slides list"
              style={{
                width: leftPanelWidth,
                minWidth: 140,
                maxWidth: 420,
                flexShrink: 0,
                background: 'var(--bg-surface)',
                borderRight: '1px solid var(--border-hairline)',
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '6px 8px',
                  borderBottom: '1px solid var(--border-hairline)',
                  gap: 6,
                }}
              >
                <div className="sf-panel-tabs" style={{ flex: 1, minWidth: 0, padding: 0 }}>
                  <button
                    type="button"
                    className={`sf-panel-tab ${leftTab === 'all' ? 'active' : ''}`}
                    onClick={() => setLeftTab('all')}
                  >
                    All ({doc.slides.length})
                  </button>
                  <button
                    type="button"
                    className={`sf-panel-tab ${leftTab === 'favs' ? 'active' : ''}`}
                    style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}
                    onClick={() => setLeftTab('favs')}
                    title="Shortlisted Favorite Slides"
                  >
                    <Star
                      size={11}
                      fill={doc.favorites.length > 0 ? 'var(--accent-amber)' : 'none'}
                      color={doc.favorites.length > 0 ? 'var(--accent-amber)' : 'currentColor'}
                      aria-hidden="true"
                    />
                    <span>{doc.favorites.length}</span>
                  </button>
                </div>
                {onOpenSlideBrowser && (
                  <button
                    type="button"
                    className="sf-btn sf-icon-btn"
                    style={{ minWidth: 22, minHeight: 22, padding: 2 }}
                    onClick={onOpenSlideBrowser}
                    title="Full-Screen Slide Browser (Shift+G)"
                    aria-label="Open Full-Screen Slide Browser"
                  >
                    <Maximize2 size={12.5} aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  className="sf-btn sf-icon-btn"
                  style={{ minWidth: 22, minHeight: 22, padding: 2 }}
                  onClick={() => setLeftOpen(false)}
                  title="Collapse Slides Panel"
                  aria-label="Collapse presenter slides panel"
                >
                  <PanelLeftClose size={13} aria-hidden="true" />
                </button>
              </div>

              <div style={{ padding: '6px 8px', borderBottom: '1px solid var(--border-hairline)', display: 'flex', flexDirection: 'column', gap: 5 }}>
                <input
                  type="search"
                  className="sf-input"
                  placeholder="Jump / filter slides…"
                  value={slideFilter}
                  onChange={(e) => setSlideFilter(e.target.value)}
                  style={{ width: '100%', minHeight: 24, fontSize: 11 }}
                />
                {leftTab === 'favs' && onToggleFavoritesOnlyNav && doc.favorites.length > 0 && (
                  <button
                    type="button"
                    className="sf-btn sf-btn-outline"
                    aria-pressed={favoritesOnlyNav}
                    onClick={onToggleFavoritesOnlyNav}
                    style={{ width: '100%', minHeight: 22, fontSize: 10.5 }}
                    title="When ON, Next/Prev/Cine step only through Favorite slides"
                  >
                    <Star
                      size={11}
                      fill={favoritesOnlyNav ? 'var(--accent-amber)' : 'none'}
                      color={favoritesOnlyNav ? 'var(--accent-amber)' : 'currentColor'}
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <span>{favoritesOnlyNav ? 'Stepping Favorites' : 'Step Favorites Only'}</span>
                    {favoritesOnlyNav && <Check size={11} strokeWidth={2} aria-hidden="true" />}
                  </button>
                )}
              </div>

              <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
                {filteredSlides.length === 0 ? (
                  <div style={{ padding: 10, fontSize: 11, color: 'var(--text-muted)', textAlign: 'center', lineHeight: 1.45 }}>
                    {leftTab === 'favs'
                      ? 'Click the Star icon on any slide in All (or press Shift+S) to shortlist key slides here.'
                      : 'No matching slides.'}
                  </div>
                ) : (
                  <SlideBrowser
                    doc={doc}
                    renderer={renderer}
                    activeSlideIndex={presenterState.currentSlideIndex}
                    previewSlideIndex={previewSlideIdx}
                    annotationsBySlide={annotationsBySlide}
                    direction="vertical"
                    allowOrganize={false}
                    indices={filteredSlides.map((f) => f.idx)}
                    onSelectLiveSlide={(idx) => {
                      setPreviewSlideIdx(null);
                      onJumpToSlide(idx);
                    }}
                    onPreviewSlide={(idx) => setPreviewSlideIdx(idx)}
                    onSendPreviewLive={(idx) => {
                      setPreviewSlideIdx(null);
                      onJumpToSlide(idx);
                    }}
                    onOpenFullScreenBrowser={onOpenSlideBrowser}
                    onToggleFavorite={onToggleFavorite}
                  />
                )}
              </div>
            </aside>
            <PanelResizer
              ariaLabel="Resize presenter slides panel"
              onResize={(dx) => setLeftPanelWidth((w) => Math.max(140, Math.min(420, Math.round(w + dx))))}
              onReset={() => setLeftPanelWidth(208)}
            />
          </>
        ) : (
          <button
            type="button"
            className="sf-btn sf-btn-outline"
            onClick={() => setLeftOpen(true)}
            title={`Show Slides Panel (${formatShortcut(keymap?.toggleLeftPanel) || formatMenuShortcut({ mod: true, key: '\\' })})`}
            aria-label="Expand presenter slides panel"
            style={{
              position: 'absolute',
              left: 0,
              top: '50%',
              transform: 'translateY(-50%)',
              minWidth: 24,
              padding: '12px 4px',
              borderTopLeftRadius: 0,
              borderBottomLeftRadius: 0,
              zIndex: 25,
            }}
          >
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        )}

        {/* Center: Live Interactive Canvas + Slim Collapsible Nav */}
        <div
          style={{
            flex: 1,
            minWidth: 260,
            display: 'flex',
            flexDirection: 'column',
            background: 'var(--bg-canvas)',
            overflow: 'hidden',
            position: 'relative',
          }}
        >
          {/* Whiteboard / Split Comparison Sub-Bars */}
          {whiteboard.active && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '4px 10px',
                background: 'var(--bg-surface-2)',
                borderBottom: '1px solid var(--border-hairline)',
                fontSize: 11,
                gap: 8,
              }}
            >
              <span className="sf-badge sf-badge-primary">
                <Presentation size={12} /> Teaching Whiteboard Live
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <button
                  type="button"
                  className="sf-btn sf-btn-outline"
                  style={{ minHeight: 22, padding: '1px 7px', fontSize: 11 }}
                  onClick={() => onChangeWhiteboardTheme?.(whiteboard.theme === 'dark' ? 'light' : 'dark')}
                >
                  {whiteboard.theme === 'dark' ? 'Switch White' : 'Switch Dark'}
                </button>
                <button
                  type="button"
                  className="sf-btn sf-btn-outline"
                  aria-pressed={whiteboard.showGrid}
                  style={{ minHeight: 22, padding: '1px 7px', fontSize: 11 }}
                  onClick={() => onToggleWhiteboardGrid?.()}
                >
                  Grid
                </button>
                <button
                  type="button"
                  className="sf-btn sf-btn-outline"
                  style={{ minHeight: 22, padding: '1px 7px', fontSize: 11 }}
                  onClick={() => onClearWhiteboard?.()}
                >
                  Clear Board
                </button>
                <button
                  type="button"
                  className="sf-btn sf-btn-primary"
                  style={{ minHeight: 22, padding: '1px 8px', fontSize: 11 }}
                  onClick={() => onToggleWhiteboard?.()}
                >
                  Return to Slide
                </button>
              </div>
            </div>
          )}

          {splitCompare.active && !whiteboard.active && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '4px 10px',
                background: 'var(--bg-surface-2)',
                borderBottom: '1px solid var(--border-hairline)',
                fontSize: 11,
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <span className="sf-badge sf-badge-emerald">1×2 Side-by-Side Comparison</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <span>Compare Slide:</span>
                <select
                  className="sf-select"
                  value={splitCompare.compareSlideIndex}
                  onChange={(e) => onUpdateSplitCompare?.({ compareSlideIndex: Number(e.target.value) })}
                  style={{ minHeight: 22, fontSize: 11, maxWidth: 160 }}
                >
                  {doc.slides.map((s, idx) => (
                    <option key={s.id} value={idx}>
                      {idx + 1}. {s.title}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="sf-btn sf-btn-outline"
                  aria-pressed={splitCompare.linkZoomPan}
                  style={{ minHeight: 22, padding: '1px 7px', fontSize: 11 }}
                  onClick={() => onUpdateSplitCompare?.({ linkZoomPan: !splitCompare.linkZoomPan })}
                >
                  <Link2 size={11} strokeWidth={1.75} aria-hidden="true" />
                  <span>{splitCompare.linkZoomPan ? 'Zoom Linked' : 'Link Zoom'}</span>
                </button>
                <button
                  type="button"
                  className="sf-btn sf-btn-outline"
                  style={{ minHeight: 22, padding: '1px 7px', fontSize: 11 }}
                  onClick={() => {
                    const prevCompare = splitCompare.compareSlideIndex;
                    onUpdateSplitCompare?.({ compareSlideIndex: presenterState.currentSlideIndex });
                    onJumpToSlide(prevCompare);
                  }}
                >
                  <ArrowLeftRight size={11} aria-hidden="true" />
                  <span>Swap</span>
                </button>
                <button
                  type="button"
                  className="sf-btn sf-icon-btn"
                  style={{ minWidth: 22, minHeight: 22 }}
                  onClick={() => onUpdateSplitCompare?.({ active: false })}
                  title={`Close Split Compare (${formatShortcut(keymap?.toggleSplitCompare) || formatShortcut({ code: 'KeyD', shift: true })})`}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </div>
            </div>
          )}

          {doc.sourceFormat === 'dicom' && !whiteboard.active && onDicomWindowLevelChange && onToggleDicomPrivacyMask && (
            <DicomToolbarStrip
              doc={doc}
              slideIndex={presenterState.currentSlideIndex}
              windowLevel={dicomWindowLevel ?? null}
              onChangeWindowLevel={onDicomWindowLevelChange}
              privacyMask={dicomPrivacyMask}
              onTogglePrivacyMask={onToggleDicomPrivacyMask}
              onJumpToSlide={onJumpToSlide}
              onExportAnonymized={onExportAnonymizedDicom}
            />
          )}

          <div style={{ flex: 1, minHeight: 0, position: 'relative', display: 'flex' }}>
            {multiPane && multiPane.layout !== '1x1' && multiPane.panes.length > 1 && !whiteboard.active ? (
              <div
                data-presenter-layout={multiPane.layout}
                style={{
                  flex: 1,
                  minWidth: 0,
                  minHeight: 0,
                  display: multiPane.layout === '2x2' ? 'grid' : 'flex',
                  ...(multiPane.layout === '2x2'
                    ? {
                        gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
                        gridTemplateRows:
                          multiPane.panes.length > 2 ? 'minmax(0, 1fr) minmax(0, 1fr)' : 'minmax(0, 1fr)',
                        gap: 4,
                        background: 'var(--border-subtle)',
                      }
                    : {}),
                }}
              >
                {multiPane.panes.map((pane, idx, list) => {
                  const isPrimarySlot = idx === 0;
                  const paneDoc =
                    allDocs?.find((d) => d.id === pane.documentId) ?? doc;
                  const paneSlideIdx = Math.max(
                    0,
                    Math.min(Math.max(0, paneDoc.slides.length - 1), pane.slideIndex)
                  );
                  const paneSlide = paneDoc.slides[paneSlideIdx] ?? curSlide;
                  const paneVp = getPaneViewport
                    ? getPaneViewport(pane)
                    : idx === 1 && compareViewport
                    ? compareViewport
                    : viewport;
                  const isPaneActive = multiPane.activePaneId === pane.paneId;
                  const isSplit1x2 = multiPane.layout === '1x2';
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
                  const pointerTargetPaneId =
                    presenterState.pointerPaneId ?? list[0]?.paneId ?? 'pane-1';
                  const showPointerHere =
                    presenterState.showPointer && pointerTargetPaneId === pane.paneId;
                  return (
                    <div
                      key={pane.paneId}
                      data-split-pane={isPrimarySlot ? 'primary' : idx === 1 ? 'compare' : pane.paneId}
                      data-pane-id={pane.paneId}
                      data-pane-active={isPaneActive ? 'true' : 'false'}
                      onPointerDownCapture={() => {
                        if (onFocusPaneId) onFocusPaneId(pane.paneId);
                        else onPaneFocus?.(idx === 1 ? 'compare' : 'primary');
                      }}
                      className={isPaneActive ? 'sf-pane-active-ring' : undefined}
                      style={{
                        flex: isSplit1x2 && idx === 0 ? `0 0 ${multiPane.splitRatio * 100}%` : 1,
                        minWidth: 0,
                        minHeight: 0,
                        position: 'relative',
                        display: 'flex',
                        borderLeft: isSplit1x2 && idx > 0 ? '1px solid var(--border-subtle)' : undefined,
                      }}
                    >
                      <div
                        onPointerDown={(e) => e.stopPropagation()}
                        style={{
                          position: 'absolute',
                          top: 8,
                          left: 8,
                          zIndex: 18,
                          display: 'flex',
                          alignItems: 'center',
                          gap: 4,
                          flexWrap: 'wrap',
                        }}
                      >
                        <div className="sf-hud-pill sf-tabular" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10.5 }}>
                          <span>P{idx + 1}</span>
                          {allDocs && allDocs.length > 1 && onPaneSelectDoc && (
                            <select
                              className="sf-select"
                              aria-label={`Presenter pane ${idx + 1} document`}
                              value={paneDoc.id}
                              onChange={(e) => onPaneSelectDoc(pane.paneId, e.target.value)}
                              style={{ height: 20, fontSize: 10.5, padding: '0 4px', maxWidth: 110 }}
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
                              aria-label={`Presenter pane ${idx + 1} slide`}
                              value={paneSlideIdx}
                              onChange={(e) => onPaneSelectSlide(pane.paneId, Number(e.target.value))}
                              style={{ height: 20, fontSize: 10.5, padding: '0 4px', maxWidth: 120 }}
                            >
                              {paneDoc.slides.map((s, sIdx) => (
                                <option key={s.id} value={sIdx}>
                                  {sIdx + 1}. {s.title || `Slide ${sIdx + 1}`}
                                </option>
                              ))}
                            </select>
                          )}
                          {onClosePane && (
                            <button
                              type="button"
                              className="sf-btn"
                              aria-label={`Close Presenter pane ${idx + 1}`}
                              onClick={() => onClosePane(pane.paneId)}
                              style={{ height: 20, padding: '0 4px', fontSize: 10 }}
                            >
                              <X size={10} aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </div>
                      <SlideCanvas
                        doc={paneDoc}
                        slide={paneSlide}
                        mode="presenter"
                        paneId={pane.paneId}
                        annotationScopeKey={pane.annotationScopeKey}
                        renderer={renderer}
                        viewport={paneVp}
                        onViewportChange={(nvp) =>
                          onPaneViewportChange ? onPaneViewportChange(pane.paneId, nvp) : onViewportChange(nvp)
                        }
                        onLiveViewportChange={(nvp) =>
                          onPaneLiveViewportChange
                            ? onPaneLiveViewportChange(pane.paneId, nvp)
                            : isPrimarySlot
                            ? onLiveViewportChange?.(nvp)
                            : undefined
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
                          onPaneRadiologyChange
                            ? onPaneRadiologyChange(pane.paneId, { radiologyFilter: f })
                            : onRadiologyFilterChange?.(f)
                        }
                        dicomWindowLevel={effWl}
                        onDicomWindowLevelChange={(wl) =>
                          onPaneRadiologyChange
                            ? onPaneRadiologyChange(pane.paneId, { dicomWindowLevel: wl })
                            : onDicomWindowLevelChange?.(wl)
                        }
                        dicomPrivacyMask={effMask}
                        laserPoint={showPointerHere ? presenterState.laserPoint : null}
                        spotlightPoint={showPointerHere ? presenterState.spotlightPoint : null}
                        magnifierPoint={showPointerHere ? presenterState.magnifierPoint : null}
                        onPointerActivity={(kind, pt) => onPointerActivity(kind, pt, pane.paneId)}
                        onAdjustPointerSize={onAdjustPointerSize}
                        onBlockedLockedLayer={onBlockedLockedLayer}
                        onTogglePin={onTogglePin}
                        calibratingRuler={Boolean(calibratingRuler && isPaneActive)}
                        onCompleteCalibrationLine={onCompleteCalibrationLine}
                        hideAnnotations={!annotationsVisible}
                        cineScrollMode={cineScrollMode}
                        onNextSlide={() =>
                          onPaneSelectSlide && paneDoc.slides.length > 0
                            ? onPaneSelectSlide(
                                pane.paneId,
                                Math.min(paneDoc.slides.length - 1, paneSlideIdx + 1)
                              )
                            : isPrimarySlot
                            ? onNextSlide()
                            : undefined
                        }
                        onPrevSlide={() =>
                          onPaneSelectSlide && paneDoc.slides.length > 0
                            ? onPaneSelectSlide(pane.paneId, Math.max(0, paneSlideIdx - 1))
                            : isPrimarySlot
                            ? onPrevSlide()
                            : undefined
                        }
                        onJumpToSlide={(sIdx) =>
                          onPaneSelectSlide ? onPaneSelectSlide(pane.paneId, sIdx) : onJumpToSlide(sIdx)
                        }
                        smartBoardSettings={smartBoardSettings}
                        gestureSettings={gestureSettings}
                        onGestureAction={onGestureAction}
                        searchHighlight={isPrimarySlot ? searchHighlight : undefined}
                        audienceFrame={
                          isPrimarySlot
                            ? {
                                visible: showAudienceFrame,
                                aspectRatio: audienceAspectRatio,
                                mirrorMode,
                                outputState: presenterState.outputState,
                              }
                            : undefined
                        }
                        controlsModes={controlsModes}
                        onPaneFocus={() => {
                          if (onFocusPaneId) onFocusPaneId(pane.paneId);
                          else onPaneFocus?.(idx === 1 ? 'compare' : 'primary');
                        }}
                        quickOverlayStrokes={
                          quickInkBySlide?.[pane.annotationScopeKey] ??
                          (isPrimarySlot
                            ? quickOverlayStrokes
                            : idx === 1
                            ? compareQuickOverlayStrokes
                            : undefined)
                        }
                        onAddQuickOverlayStroke={
                          onAddQuickOverlayStroke
                            ? (stroke) => onAddQuickOverlayStroke(pane.annotationScopeKey, stroke)
                            : undefined
                        }
                        canPrevSlide={paneSlideIdx > 0}
                        canNextSlide={paneSlideIdx < paneDoc.slides.length - 1}
                        mediaStates={mediaStates ?? presenterState.mediaStates}
                        onMediaCommand={onMediaCommand}
                      />
                    </div>
                  );
                })}
              </div>
            ) : (
            <>
            {(() => {
              const primaryScope = primaryAnnotationScopeKey ?? (whiteboard.active ? '__whiteboard__' : curSlide.id);
              const effPrimaryPaneId = primaryPaneId ?? 'pane-1';
              const pointerTargetPaneId = presenterState.pointerPaneId ?? effPrimaryPaneId;
              const showPrimaryPointer =
                presenterState.showPointer && pointerTargetPaneId === effPrimaryPaneId;
              return (
            <div
              data-split-pane="primary"
              data-pane-id={effPrimaryPaneId}
              style={{ flex: 1, minWidth: 0, minHeight: 0, position: 'relative', display: 'flex' }}
            >
              <SlideCanvas
                doc={doc}
                slide={curSlide}
                mode="presenter"
                paneId={effPrimaryPaneId}
                annotationScopeKey={primaryScope}
                renderer={renderer}
                viewport={viewport}
                onViewportChange={onViewportChange}
                onLiveViewportChange={onLiveViewportChange}
                annotations={annotationsBySlide[primaryScope] ?? []}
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
                laserPoint={showPrimaryPointer ? presenterState.laserPoint : null}
                spotlightPoint={showPrimaryPointer ? presenterState.spotlightPoint : null}
                magnifierPoint={showPrimaryPointer ? presenterState.magnifierPoint : null}
                onPointerActivity={(kind, pt) => onPointerActivity(kind, pt, effPrimaryPaneId)}
                onAdjustPointerSize={onAdjustPointerSize}
                onBlockedLockedLayer={onBlockedLockedLayer}
                onTogglePin={onTogglePin}
                calibratingRuler={calibratingRuler}
                onCompleteCalibrationLine={onCompleteCalibrationLine}
                hideAnnotations={!annotationsVisible}
                whiteboard={whiteboard}
                cineScrollMode={cineScrollMode}
                onNextSlide={onNextSlide}
                onPrevSlide={onPrevSlide}
                onJumpToSlide={onJumpToSlide}
                smartBoardSettings={smartBoardSettings}
                gestureSettings={gestureSettings}
                onGestureAction={onGestureAction}
                searchHighlight={searchHighlight}
                audienceFrame={{
                  visible: showAudienceFrame,
                  aspectRatio: audienceAspectRatio,
                  mirrorMode,
                  outputState: presenterState.outputState,
                }}
                controlsModes={controlsModes}
                onPaneFocus={() => onPaneFocus?.('primary')}
                quickOverlayStrokes={quickInkBySlide?.[primaryScope] ?? quickOverlayStrokes}
                onAddQuickOverlayStroke={
                  onAddQuickOverlayStroke
                    ? (stroke) => onAddQuickOverlayStroke(primaryScope, stroke)
                    : undefined
                }
                canPrevSlide={presenterState.currentSlideIndex > 0}
                canNextSlide={presenterState.currentSlideIndex < doc.slides.length - 1}
                mediaStates={mediaStates ?? presenterState.mediaStates}
                onMediaCommand={onMediaCommand}
              />
            </div>
              );
            })()}

            {splitCompare.active && !whiteboard.active && (() => {
              const cmpSlide = doc.slides[splitCompare.compareSlideIndex] ?? curSlide;
              const cmpVp = compareViewport ?? viewport;
              const cmpScope = compareAnnotationScopeKey ?? cmpSlide.id;
              const effComparePaneId = comparePaneId ?? 'pane-2';
              const pointerTargetPaneId = presenterState.pointerPaneId ?? (primaryPaneId ?? 'pane-1');
              const showCmpPointer =
                presenterState.showPointer && pointerTargetPaneId === effComparePaneId;
              return (
                <div
                  data-split-pane="compare"
                  data-pane-id={effComparePaneId}
                  style={{ flex: 1, minWidth: 0, minHeight: 0, position: 'relative', display: 'flex', borderLeft: '1px solid var(--border-subtle)' }}
                >
                  <SlideCanvas
                    doc={doc}
                    slide={cmpSlide}
                    mode="presenter"
                    paneId={effComparePaneId}
                    annotationScopeKey={cmpScope}
                    renderer={renderer}
                    viewport={cmpVp}
                    onViewportChange={(nvp) => (onCompareViewportChange ?? onViewportChange)(nvp)}
                    onLiveViewportChange={onLiveViewportChange}
                    annotations={annotationsBySlide[cmpScope] ?? []}
                    annotationStore={annotationStore}
                    annotationSettings={{
                      ...annotationSettings,
                      mmPerPt: resolveSlideMmPerPt(doc, cmpSlide, calibrationsBySlide),
                    }}
                    onAnnotationsChanged={onAnnotationsChanged}
                    radiologyFilter={radiologyFilter}
                    onRadiologyFilterChange={onRadiologyFilterChange}
                    dicomWindowLevel={dicomWindowLevel}
                    onDicomWindowLevelChange={onDicomWindowLevelChange}
                    dicomPrivacyMask={dicomPrivacyMask}
                    laserPoint={showCmpPointer ? presenterState.laserPoint : null}
                    spotlightPoint={showCmpPointer ? presenterState.spotlightPoint : null}
                    magnifierPoint={showCmpPointer ? presenterState.magnifierPoint : null}
                    onPointerActivity={(kind, pt) => onPointerActivity(kind, pt, effComparePaneId)}
                    onAdjustPointerSize={onAdjustPointerSize}
                    hideAnnotations={!annotationsVisible}
                    onBlockedLockedLayer={onBlockedLockedLayer}
                    cineScrollMode={cineScrollMode}
                    onTogglePin={onTogglePin}
                    onNextSlide={() =>
                      onUpdateSplitCompare?.({
                        compareSlideIndex: Math.min(doc.slides.length - 1, splitCompare.compareSlideIndex + 1),
                      })
                    }
                    onPrevSlide={() =>
                      onUpdateSplitCompare?.({
                        compareSlideIndex: Math.max(0, splitCompare.compareSlideIndex - 1),
                      })
                    }
                    smartBoardSettings={smartBoardSettings}
                    gestureSettings={gestureSettings}
                    onGestureAction={onGestureAction}
                    controlsModes={controlsModes}
                    mediaStates={mediaStates ?? presenterState.mediaStates}
                    onMediaCommand={onMediaCommand}
                    onPaneFocus={() => onPaneFocus?.('compare')}
                    quickOverlayStrokes={quickInkBySlide?.[cmpScope] ?? compareQuickOverlayStrokes}
                    onAddQuickOverlayStroke={
                      onAddQuickOverlayStroke ? (stroke) => onAddQuickOverlayStroke(cmpScope, stroke) : undefined
                    }
                    canPrevSlide={splitCompare.compareSlideIndex > 0}
                    canNextSlide={splitCompare.compareSlideIndex < doc.slides.length - 1}
                  />
                </div>
              );
            })()}
            </>
            )}

            {/* Movable, Resizable (Width, Height & Both), Toggleable Floating Toolbar */}
            <FloatingAnnotationDock
              visible={toolbarVisible}
              onToggleVisible={() => onToggleToolbarVisible?.()}
              defaultBottomPx={12}
              placement={toolboxPlacement}
              onChangePlacement={onChangeToolboxPlacement}
              settings={annotationSettings}
              onChange={onChangeAnnotationSettings}
              canUndo={
                presenterState.audienceConnected
                  ? annotationStore.canUndoForOwner(
                      'operator',
                      activeAnnotationScopeKey ?? primaryAnnotationScopeKey ?? (whiteboard.active ? '__whiteboard__' : curSlide.id)
                    )
                  : annotationStore.canUndo(
                      activeAnnotationScopeKey ?? primaryAnnotationScopeKey ?? (whiteboard.active ? '__whiteboard__' : curSlide.id)
                    )
              }
              canRedo={
                presenterState.audienceConnected
                  ? annotationStore.canRedoForOwner(
                      'operator',
                      activeAnnotationScopeKey ?? primaryAnnotationScopeKey ?? (whiteboard.active ? '__whiteboard__' : curSlide.id)
                    )
                  : annotationStore.canRedo(
                      activeAnnotationScopeKey ?? primaryAnnotationScopeKey ?? (whiteboard.active ? '__whiteboard__' : curSlide.id)
                    )
              }
              onUndo={() => {
                const scope =
                  activeAnnotationScopeKey ?? primaryAnnotationScopeKey ?? (whiteboard.active ? '__whiteboard__' : curSlide.id);
                if (presenterState.audienceConnected) {
                  annotationStore.undoForOwner('operator', scope);
                } else {
                  annotationStore.undo(scope);
                }
                onAnnotationsChanged();
              }}
              onRedo={() => {
                const scope =
                  activeAnnotationScopeKey ?? primaryAnnotationScopeKey ?? (whiteboard.active ? '__whiteboard__' : curSlide.id);
                if (presenterState.audienceConnected) {
                  annotationStore.redoForOwner('operator', scope);
                } else {
                  annotationStore.redo(scope);
                }
                onAnnotationsChanged();
              }}
              onClearSlide={() => {
                const scope =
                  activeAnnotationScopeKey ?? primaryAnnotationScopeKey ?? (whiteboard.active ? '__whiteboard__' : curSlide.id);
                annotationStore.clearSlide(scope);
                onAnnotationsChanged();
              }}
              smartBoardSettings={smartBoardSettings}
              onChangeSmartBoardSettings={onChangeSmartBoardSettings}
              radiologyFilter={radiologyFilter}
              onRadiologyFilterChange={onRadiologyFilterChange}
              keymap={keymap}
              showShortcutHints={showShortcutHints}
              annotationsVisible={annotationsVisible}
              onToggleAnnotationsVisible={onToggleAnnotationsVisible}
              calibratingRuler={calibratingRuler}
              calibrateTargetMm={calibrateTargetMm}
              onChangeCalibrateTargetMm={onChangeCalibrateTargetMm}
              onStartCalibration={onStartCalibration}
              onCancelCalibration={onCancelCalibration}
              onRevealAllPins={onRevealAllPins}
              whiteboard={whiteboard}
              onToggleWhiteboard={onToggleWhiteboard}
              splitActive={splitCompare.active}
              onToggleSplitCompare={() => onUpdateSplitCompare?.({ active: !splitCompare.active })}
              cinePlaying={cinePlaying}
              cineFps={cineFps}
              cineLockZoom={cineLockZoom}
              cineScrollMode={cineScrollMode}
              onToggleCinePlay={onToggleCinePlay}
              onChangeCineFps={onChangeCineFps}
              onToggleCineLockZoom={onToggleCineLockZoom}
              onToggleCineScrollMode={onToggleCineScrollMode}
              cameraBookmarks={cameraBookmarks}
              onSaveCameraBookmark={onSaveCameraBookmark}
              onJumpCameraBookmark={onJumpCameraBookmark}
              layers={annotationLayers}
              activeLayerId={annotationSettings.activeLayerId}
              onSelectLayer={onSelectLayer}
              onToggleLayerVisible={onToggleLayerVisible}
              onToggleLayerLocked={onToggleLayerLocked}
              onClearActiveLayer={onClearActiveLayer}
            />
          </div>

          {/* Slim, Collapsible Bottom Slide Stepper */}
          {!footerCollapsed ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '5px 10px',
                borderTop: '1px solid var(--border-hairline)',
                background: 'var(--bg-surface)',
                gap: 8,
              }}
            >
              <button
                type="button"
                className="sf-btn sf-btn-outline"
                style={{ minHeight: 30, padding: '4px 12px', fontSize: 12 }}
                disabled={presenterState.currentSlideIndex <= 0}
                onClick={(e) => {
                  e.currentTarget.blur();
                  onPrevSlide();
                }}
              >
                <ChevronLeft size={15} aria-hidden="true" />
                <span>Prev</span>
                {hint('slidePrev') && <kbd className="sf-kbd-hint">{hint('slidePrev')}</kbd>}
              </button>

              <select
                className="sf-select"
                aria-label="Jump to slide"
                value={presenterState.currentSlideIndex}
                onChange={(e) => {
                  e.currentTarget.blur();
                  onJumpToSlide(Number(e.target.value));
                }}
                style={{ minWidth: 160, minHeight: 28, fontSize: 12 }}
              >
                {doc.slides.map((s, idx) => (
                  <option key={s.id} value={idx}>
                    {idx + 1}. {s.title}
                  </option>
                ))}
              </select>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <button
                  type="button"
                  className="sf-btn sf-btn-primary"
                  style={{ minHeight: 30, padding: '4px 14px', fontSize: 12 }}
                  disabled={presenterState.currentSlideIndex >= doc.slides.length - 1}
                  onClick={(e) => {
                    e.currentTarget.blur();
                    onNextSlide();
                  }}
                >
                  <span>Next</span>
                  {hint('slideNext') && <kbd className="sf-kbd-hint">{hint('slideNext')}</kbd>}
                  <ChevronRight size={15} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="sf-btn sf-icon-btn"
                  style={{ minWidth: 24, minHeight: 24 }}
                  onClick={() => setFooterCollapsed(true)}
                  title="Collapse Bottom Navigation"
                  aria-label="Collapse bottom slide controls"
                >
                  <ChevronDown size={13} aria-hidden="true" />
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="sf-btn sf-btn-outline"
              onClick={() => setFooterCollapsed(false)}
              title="Show Slide Navigation Controls"
              style={{
                position: 'absolute',
                left: 12,
                bottom: 12,
                minHeight: 24,
                padding: '2px 9px',
                fontSize: 11,
                borderRadius: 99,
                zIndex: 25,
              }}
            >
              <SlidersHorizontal size={11} aria-hidden="true" />
              <span>Nav</span>
            </button>
          )}
        </div>

        {/* Right: Resizable & Accordion-Collapsible Next Slide Preview + Speaker Notes */}
        {isRightOpen ? (
          <>
            <PanelResizer
              ariaLabel="Resize presenter notes panel"
              onResize={(dx) => setRightPanelWidth((w) => Math.max(200, Math.min(520, Math.round(w - dx))))}
              onReset={() => setRightPanelWidth(296)}
            />
            <aside
              aria-label="Next slide and speaker notes"
              style={{
                width: rightPanelWidth,
                flexShrink: 0,
                background: 'var(--bg-surface)',
                borderLeft: '1px solid var(--border-hairline)',
                display: 'flex',
                flexDirection: 'column',
                minHeight: 0,
              }}
            >
              {/* Next Slide Accordion */}
              <div className="sf-section" style={{ gap: 8 }}>
                <div style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: 'var(--text-muted)' }}>
                  <button
                    type="button"
                    className="sf-section-title"
                    onClick={() => setNextPreviewOpen((v) => !v)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      background: 'transparent',
                      border: 'none',
                      padding: 0,
                      cursor: 'pointer',
                    }}
                  >
                    {nextPreviewOpen ? <ChevronDown size={13} strokeWidth={1.75} /> : <ChevronRight size={13} strokeWidth={1.75} />}
                    <span>Next Slide</span>
                  </button>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span className="sf-tabular" style={{ fontSize: 11 }}>{nextSlide ? `#${nextSlide.index + 1}` : 'End'}</span>
                    <button
                      type="button"
                      className="sf-btn sf-icon-btn"
                      style={{ minWidth: 22, minHeight: 22, padding: 2 }}
                      onClick={() => setRightOpen(false)}
                      title={`Collapse Right Panel (${formatShortcut(keymap?.toggleRightPanel) || formatMenuShortcut({ mod: true, shift: true, key: '\\' })})`}
                      aria-label="Collapse presenter right panel"
                    >
                      <PanelRightClose size={13} strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  </div>
                </div>
                {nextPreviewOpen && (
                  <div style={{ display: 'flex', justifyContent: 'center' }}>
                    {nextSlide ? (
                      <div className="sf-thumb-frame">
                        <SlideThumbnail
                          doc={doc}
                          slide={nextSlide}
                          renderer={renderer}
                          width={Math.max(150, rightPanelWidth - 28)}
                          annotations={annotationsBySlide[nextSlide.id]}
                        />
                      </div>
                    ) : (
                      <div
                        style={{
                          width: Math.max(150, rightPanelWidth - 28),
                          height: 110,
                          display: 'grid',
                          placeItems: 'center',
                          background: 'var(--bg-canvas)',
                          border: '1px solid var(--border-hairline)',
                          borderRadius: 'var(--radius-sm)',
                          color: 'var(--text-muted)',
                          fontSize: 12,
                        }}
                      >
                        End of Presentation
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Speaker Notes Accordion */}
              <div
                className="sf-section"
                style={{
                  flex: notesOpen ? 1 : undefined,
                  minHeight: notesOpen ? 0 : undefined,
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <button
                    type="button"
                    className="sf-section-title"
                    onClick={() => setNotesOpen((v) => !v)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      background: 'transparent',
                      border: 'none',
                      padding: 0,
                      cursor: 'pointer',
                    }}
                  >
                    {notesOpen ? <ChevronDown size={13} strokeWidth={1.75} /> : <ChevronRight size={13} strokeWidth={1.75} />}
                    <span>Speaker Notes</span>
                  </button>
                  {notesOpen && (
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button
                        type="button"
                        className="sf-btn sf-btn-outline"
                        style={{ minHeight: 22, padding: '1px 6px', fontSize: 11 }}
                        onClick={() => setNotesFontSize((s) => Math.max(12, s - 2))}
                      >
                        A-
                      </button>
                      <button
                        type="button"
                        className="sf-btn sf-btn-outline"
                        style={{ minHeight: 22, padding: '1px 6px', fontSize: 11 }}
                        onClick={() => setNotesFontSize((s) => Math.min(34, s + 2))}
                      >
                        A+
                      </button>
                    </div>
                  )}
                </div>
                {notesOpen && (
                  <div
                    className="sf-scroll"
                    style={{
                      flex: 1,
                      fontSize: notesFontSize,
                      lineHeight: 1.55,
                      whiteSpace: 'pre-wrap',
                      color: curSlide.notes ? 'var(--text-primary)' : 'var(--text-muted)',
                    }}
                  >
                    {curSlide.notes || 'No speaker notes on this slide.'}
                  </div>
                )}
              </div>
            </aside>
          </>
        ) : (
          <button
            type="button"
            className="sf-btn sf-btn-outline"
            onClick={() => setRightOpen(true)}
            title={`Show Next Slide & Speaker Notes (${formatShortcut(keymap?.toggleRightPanel) || formatMenuShortcut({ mod: true, shift: true, key: '\\' })})`}
            aria-label="Expand presenter right panel"
            style={{
              position: 'absolute',
              right: 0,
              top: '50%',
              transform: 'translateY(-50%)',
              minWidth: 24,
              padding: '12px 4px',
              borderTopRightRadius: 0,
              borderBottomRightRadius: 0,
              zIndex: 25,
            }}
          >
            <ChevronLeft size={14} aria-hidden="true" />
          </button>
        )}
      </div>

      {/* End Presentation Confirmation Modal */}
      <dialog ref={endDialogRef} className="sf-dialog" aria-labelledby="end-show-title">
        <div className="sf-dialog-header">
          <h1 id="end-show-title" className="sf-dialog-title">
            End Presentation?
          </h1>
        </div>
        <div className="sf-dialog-body">
          <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 13, lineHeight: 1.5 }}>
            This will close the audience display windows and return to Reading/Edit mode. Any live annotations stay safely in your session unless cleared.
          </p>
        </div>
        <div className="sf-dialog-footer">
          <button
            type="button"
            className="sf-btn sf-btn-outline"
            autoFocus
            onClick={() => endDialogRef.current?.close()}
          >
            Keep Presenting
          </button>
          <button
            type="button"
            className="sf-btn sf-btn-danger"
            onClick={() => {
              endDialogRef.current?.close();
              onEndPresentation();
            }}
          >
            End Presentation
          </button>
        </div>
      </dialog>
    </div>
  );
};
