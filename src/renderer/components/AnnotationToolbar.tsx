import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowUpRight,
  BoxSelect,
  Camera,
  Circle,
  CircleDot,
  Columns2,
  Compass,
  Contrast,
  Eraser,
  Eye,
  EyeOff,
  Film,
  GripVertical,
  Hand,
  Highlighter,
  Lasso,
  Layers,
  Lock,
  MapPin,
  Maximize2,
  Minimize2,
  Minus,
  MousePointer,
  Pen,
  Pentagon,
  Plus,
  Presentation,
  Redo2,
  RotateCcw,
  Ruler,
  ScanLine,
  Search,
  SlidersHorizontal,
  Sparkles,
  Square,
  Sun,
  Trash2,
  Type,
  Undo2,
  Unlock,
  X,
} from 'lucide-react';
import type { AnnotationLayerId, AnnotationLayerState, AnnotationTool } from '@shared/documentModel';
import {
  DEFAULT_RADIOLOGY_FILTER,
  type CameraBookmark,
  type RadiologyFilter,
  type WhiteboardState,
} from '@shared/ipc';
import type { SmartBoardSettings } from '@shared/settings';
import { getAltKeyLabel, isMacPlatform } from '@shared/platform';
import {
  formatShortcut,
  type ResolvedShortcutMap,
  type ShortcutActionId,
} from '@shared/shortcuts';
import type { AnnotationToolSettings } from '@engine/annotations/annotationEngine';
import {
  clampToolboxPosition,
  computeEdgeSnap,
  defaultToolboxPlacement,
  type ToolboxOrientation,
  type ToolboxPlacementState,
} from '@engine/ui/toolboxLayout';

interface AnnotationToolbarProps {
  settings: AnnotationToolSettings;
  onChange: (next: AnnotationToolSettings) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onClearSlide: () => void;
  smartBoardMode?: boolean;
  smartBoardSettings?: SmartBoardSettings;
  onChangeSmartBoardSettings?: (patch: Partial<SmartBoardSettings>) => void;
  radiologyFilter?: RadiologyFilter;
  onRadiologyFilterChange?: (next: RadiologyFilter) => void;
  keymap?: ResolvedShortcutMap;
  showShortcutHints?: boolean;
  // Before/After, Calibration, Quiz Pins, Whiteboard, Split Compare, Cine & Camera Bookmarks
  annotationsVisible?: boolean;
  onToggleAnnotationsVisible?: () => void;
  calibratingRuler?: boolean;
  calibrateTargetMm?: number;
  onChangeCalibrateTargetMm?: (mm: number) => void;
  onStartCalibration?: () => void;
  onCancelCalibration?: () => void;
  onRevealAllPins?: (revealed: boolean) => void;
  whiteboard?: WhiteboardState;
  onToggleWhiteboard?: () => void;
  splitActive?: boolean;
  onToggleSplitCompare?: () => void;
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
  layers?: AnnotationLayerState[];
  activeLayerId?: AnnotationLayerId;
  onSelectLayer?: (id: AnnotationLayerId) => void;
  onToggleLayerVisible?: (id: AnnotationLayerId) => void;
  onToggleLayerLocked?: (id: AnnotationLayerId) => void;
  onClearActiveLayer?: () => void;
  boxWidth?: number | null;
  boxHeight?: number | null;
  flipBelow?: boolean;
  orientation?: ToolboxOrientation;
  compact?: boolean;
  onToggleOrientation?: () => void;
  onToggleCompact?: () => void;
  onResetDock?: () => void;
  onHideDock?: () => void;
  dragHandleProps?: {
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
    onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
    onPointerUp: (e: React.PointerEvent<HTMLDivElement>) => void;
    onPointerCancel: (e: React.PointerEvent<HTMLDivElement>) => void;
    onLostPointerCapture?: () => void;
    onDoubleClick: () => void;
  };
}

const COLORS = ['#EF4444', '#3B82F6', '#10B981', '#F59E0B', '#A855F7', '#0F172A', '#FFFFFF'];

const RADIOLOGY_PRESETS: Array<{ label: string; filter: RadiologyFilter }> = [
  { label: 'Normal', filter: { brightness: 1, contrast: 1, invert: false, grayscale: false } },
  { label: 'Lung', filter: { brightness: 1.15, contrast: 1.75, invert: false, grayscale: true } },
  { label: 'Bone', filter: { brightness: 0.9, contrast: 2.1, invert: false, grayscale: true } },
  { label: 'Brain', filter: { brightness: 1.05, contrast: 1.45, invert: false, grayscale: true } },
];

export const AnnotationToolbar: React.FC<AnnotationToolbarProps> = ({
  settings,
  onChange,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onClearSlide,
  smartBoardMode = false,
  smartBoardSettings,
  onChangeSmartBoardSettings,
  radiologyFilter,
  onRadiologyFilterChange,
  keymap,
  showShortcutHints = false,
  annotationsVisible = true,
  onToggleAnnotationsVisible,
  calibratingRuler = false,
  calibrateTargetMm = 50,
  onChangeCalibrateTargetMm,
  onStartCalibration,
  onCancelCalibration,
  onRevealAllPins,
  whiteboard,
  onToggleWhiteboard,
  splitActive = false,
  onToggleSplitCompare,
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
  layers,
  activeLayerId,
  onSelectLayer,
  onToggleLayerVisible,
  onToggleLayerLocked,
  onClearActiveLayer,
  boxWidth = null,
  boxHeight = null,
  flipBelow = false,
  orientation = 'horizontal',
  compact = false,
  onToggleOrientation,
  onToggleCompact,
  onResetDock,
  onHideDock,
  dragHandleProps,
}) => {
  const [ctOpen, setCtOpen] = useState(false);
  const [studioOpen, setStudioOpen] = useState(false);
  const [layersOpen, setLayersOpen] = useState(false);
  const [contextDismissed, setContextDismissed] = useState(false);

  const effectiveActiveLayerId = activeLayerId ?? settings.activeLayerId;
  const activeLayerObj = layers?.find((l) => l.id === effectiveActiveLayerId);

  useEffect(() => {
    setContextDismissed(false);
  }, [settings.tool, calibratingRuler]);

  const scaleClass =
    smartBoardMode && smartBoardSettings?.toolbarScale === 'xl'
      ? 'sf-smartboard-xl'
      : smartBoardMode
      ? 'sf-smartboard-large'
      : '';

  const curFilter = radiologyFilter ?? DEFAULT_RADIOLOGY_FILTER;
  const hasActiveFilter =
    Math.abs(curFilter.brightness - 1) > 0.01 ||
    Math.abs(curFilter.contrast - 1) > 0.01 ||
    curFilter.invert ||
    curFilter.grayscale;

  const iconSize = smartBoardMode ? 16 : 14;
  const tools: Array<{ id: AnnotationTool; label: string; action?: ShortcutActionId; icon: React.ReactNode }> = [
    { id: 'pan', label: 'Pan / Navigate', action: 'toolPan', icon: <Hand size={iconSize} strokeWidth={1.75} aria-hidden="true" /> },
    { id: 'select', label: 'Select & Edit Annotations', action: 'toolSelect', icon: <MousePointer size={iconSize} strokeWidth={1.75} aria-hidden="true" /> },
    { id: 'laser', label: 'Laser Pointer', action: 'toolLaser', icon: <Sparkles size={iconSize} strokeWidth={1.75} aria-hidden="true" /> },
    { id: 'spotlight', label: 'Spotlight Circle (Down to 8pt)', action: 'toolSpotlight', icon: <Sun size={iconSize} strokeWidth={1.75} aria-hidden="true" /> },
    { id: 'magnifier', label: 'Magnifier Loupe (Down to 16pt)', action: 'toolMagnifier', icon: <Search size={iconSize} strokeWidth={1.75} aria-hidden="true" /> },
    { id: 'focusCircle', label: 'Focus Circle (Light Dashed Mask)', action: 'toolFocusCircle', icon: <CircleDot size={iconSize} strokeWidth={1.75} aria-hidden="true" /> },
    { id: 'focusRect', label: 'Focus Box (Light Dashed Mask)', action: 'toolFocusRect', icon: <BoxSelect size={iconSize} strokeWidth={1.75} aria-hidden="true" /> },
    { id: 'focusFreehand', label: 'Focus Lasso (Light Dashed Mask)', action: 'toolFocusFreehand', icon: <Lasso size={iconSize} strokeWidth={1.75} aria-hidden="true" /> },
    { id: 'pen', label: 'Smooth Freehand Pen', action: 'toolPen', icon: <Pen size={iconSize} strokeWidth={1.75} aria-hidden="true" /> },
    { id: 'highlighter', label: 'Smooth Highlighter', action: 'toolHighlighter', icon: <Highlighter size={iconSize} strokeWidth={1.75} aria-hidden="true" /> },
    { id: 'arrow', label: 'Arrow', action: 'toolArrow', icon: <ArrowUpRight size={iconSize} strokeWidth={1.75} aria-hidden="true" /> },
    { id: 'ruler', label: 'Calibrated Medical Ruler', action: 'toolRuler', icon: <Ruler size={iconSize} strokeWidth={1.75} aria-hidden="true" /> },
    { id: 'angle', label: '3-Point Angle Measurement', action: 'toolAngle', icon: <Compass size={iconSize} strokeWidth={1.75} aria-hidden="true" /> },
    { id: 'cobbAngle', label: '4-Point Cobb Angle', icon: <ScanLine size={iconSize} strokeWidth={1.75} aria-hidden="true" /> },
    { id: 'roiEllipse', label: 'Ellipse ROI (Area & HU Stats)', icon: <Circle size={iconSize} strokeWidth={1.75} aria-hidden="true" /> },
    { id: 'roiPolygon', label: 'Polygon ROI (Area & HU Stats)', icon: <Pentagon size={iconSize} strokeWidth={1.75} aria-hidden="true" /> },
    { id: 'pin', label: 'Anatomical Quiz Pin', action: 'toolPin', icon: <MapPin size={iconSize} strokeWidth={1.75} aria-hidden="true" /> },
    { id: 'line', label: 'Line', icon: <Minus size={iconSize} strokeWidth={1.75} aria-hidden="true" /> },
    { id: 'rect', label: 'Rectangle', icon: <Square size={iconSize} strokeWidth={1.75} aria-hidden="true" /> },
    { id: 'circle', label: 'Circle', icon: <Circle size={iconSize} strokeWidth={1.75} aria-hidden="true" /> },
    { id: 'text', label: 'Text Note', icon: <Type size={iconSize} strokeWidth={1.75} aria-hidden="true" /> },
    { id: 'eraser', label: 'Eraser', action: 'toolEraser', icon: <Eraser size={iconSize} strokeWidth={1.75} aria-hidden="true" /> },
  ];

  const hintFor = (action?: ShortcutActionId) => {
    if (!showShortcutHints || !keymap || !action) return '';
    return formatShortcut(keymap[action]);
  };

  const hasContextTool =
    calibratingRuler ||
    settings.tool === 'spotlight' ||
    settings.tool === 'magnifier' ||
    settings.tool === 'focusCircle' ||
    settings.tool === 'focusRect' ||
    settings.tool === 'focusFreehand' ||
    settings.tool === 'ruler' ||
    settings.tool === 'angle' ||
    settings.tool === 'cobbAngle' ||
    settings.tool === 'roiEllipse' ||
    settings.tool === 'roiPolygon' ||
    settings.tool === 'pin' ||
    settings.tool === 'eraser';

  return (
    <div style={{ position: 'relative' }} data-tour-id="tour-annotation-dock">
      {/* Slim, Dismissible Contextual Mini-Bar */}
      {hasContextTool && !contextDismissed && (
        <div
          className="sf-context-strip"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            ...(flipBelow ? { top: 'calc(100% + 6px)' } : { bottom: 'calc(100% + 6px)' }),
            left: 0,
            padding: '4px 9px',
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 8,
            zIndex: 49,
            maxWidth: '90vw',
          }}
        >
          {settings.tool === 'spotlight' && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11 }}>
                <span style={{ fontWeight: 600, color: 'var(--accent-primary)' }}>Spotlight</span>
                <button
                  type="button"
                  className="sf-btn sf-icon-btn"
                  style={{ minWidth: 20, minHeight: 20 }}
                  onClick={(e) => {
                    e.currentTarget.blur();
                    const step = settings.spotlightRadius <= 40 ? 4 : 10;
                    onChange({ ...settings, spotlightRadius: Math.max(8, settings.spotlightRadius - step) });
                  }}
                  title="Shrink Spotlight"
                >
                  <Minus size={11} aria-hidden="true" />
                </button>
                <input
                  type="range"
                  min={8}
                  max={260}
                  step={2}
                  value={settings.spotlightRadius}
                  onChange={(e) => onChange({ ...settings, spotlightRadius: Number(e.target.value) })}
                  style={{ width: 84 }}
                />
                <button
                  type="button"
                  className="sf-btn sf-icon-btn"
                  style={{ minWidth: 20, minHeight: 20 }}
                  onClick={(e) => {
                    e.currentTarget.blur();
                    const step = settings.spotlightRadius < 40 ? 4 : 10;
                    onChange({ ...settings, spotlightRadius: Math.min(260, settings.spotlightRadius + step) });
                  }}
                  title="Enlarge Spotlight"
                >
                  <Plus size={11} aria-hidden="true" />
                </button>
                <span className="sf-tabular" style={{ minWidth: 32 }}>{settings.spotlightRadius}pt</span>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                <span>Dim</span>
                <input
                  type="range"
                  min={15}
                  max={90}
                  value={Math.round(settings.focusDimOpacity * 100)}
                  onChange={(e) => onChange({ ...settings, focusDimOpacity: Number(e.target.value) / 100 })}
                  style={{ width: 64 }}
                />
                <span className="sf-tabular">{Math.round(settings.focusDimOpacity * 100)}%</span>
              </label>
            </>
          )}

          {settings.tool === 'magnifier' && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11 }}>
                <span style={{ fontWeight: 600, color: 'var(--accent-cyan)' }}>Loupe</span>
                <button
                  type="button"
                  className="sf-btn sf-icon-btn"
                  style={{ minWidth: 20, minHeight: 20 }}
                  onClick={(e) => {
                    e.currentTarget.blur();
                    const step = settings.magnifierRadius <= 40 ? 4 : 10;
                    onChange({ ...settings, magnifierRadius: Math.max(16, settings.magnifierRadius - step) });
                  }}
                  title="Shrink Magnifier"
                >
                  <Minus size={11} aria-hidden="true" />
                </button>
                <input
                  type="range"
                  min={16}
                  max={240}
                  step={2}
                  value={settings.magnifierRadius}
                  onChange={(e) => onChange({ ...settings, magnifierRadius: Number(e.target.value) })}
                  style={{ width: 82 }}
                />
                <button
                  type="button"
                  className="sf-btn sf-icon-btn"
                  style={{ minWidth: 20, minHeight: 20 }}
                  onClick={(e) => {
                    e.currentTarget.blur();
                    const step = settings.magnifierRadius < 40 ? 4 : 10;
                    onChange({ ...settings, magnifierRadius: Math.min(240, settings.magnifierRadius + step) });
                  }}
                  title="Enlarge Magnifier"
                >
                  <Plus size={11} aria-hidden="true" />
                </button>
                <span className="sf-tabular" style={{ minWidth: 32 }}>{settings.magnifierRadius}pt</span>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                <span>Zoom</span>
                <input
                  type="range"
                  min={1.5}
                  max={6}
                  step={0.25}
                  value={settings.magnifierScale}
                  onChange={(e) => onChange({ ...settings, magnifierScale: Number(e.target.value) })}
                  style={{ width: 66 }}
                />
                <span className="sf-tabular">{settings.magnifierScale.toFixed(1)}×</span>
              </label>
            </>
          )}

          {(settings.tool === 'focusCircle' || settings.tool === 'focusRect' || settings.tool === 'focusFreehand') && (
            <>
              <button
                type="button"
                className="sf-btn"
                aria-pressed={settings.focusBorderDashed}
                style={{ minHeight: 22, padding: '1px 7px', fontSize: 11 }}
                onClick={(e) => {
                  e.currentTarget.blur();
                  onChange({ ...settings, focusBorderDashed: !settings.focusBorderDashed });
                }}
                title="Toggle Dashed / Solid Focus Outline"
              >
                {settings.focusBorderDashed ? 'Dashed' : 'Solid'}
              </button>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                <span>Line</span>
                <input
                  type="range"
                  min={10}
                  max={100}
                  value={Math.round(settings.focusBorderOpacity * 100)}
                  onChange={(e) => onChange({ ...settings, focusBorderOpacity: Number(e.target.value) / 100 })}
                  style={{ width: 58 }}
                />
                <span className="sf-tabular">{Math.round(settings.focusBorderOpacity * 100)}%</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                <span>Dim</span>
                <input
                  type="range"
                  min={15}
                  max={90}
                  value={Math.round(settings.focusDimOpacity * 100)}
                  onChange={(e) => onChange({ ...settings, focusDimOpacity: Number(e.target.value) / 100 })}
                  style={{ width: 58 }}
                />
                <span className="sf-tabular">{Math.round(settings.focusDimOpacity * 100)}%</span>
              </label>
              {onToggleAnnotationsVisible && (
                <button
                  type="button"
                  className="sf-btn sf-btn-outline"
                  aria-pressed={!annotationsVisible}
                  style={{ minHeight: 22, padding: '1px 7px', fontSize: 11 }}
                  onClick={(e) => {
                    e.currentTarget.blur();
                    onToggleAnnotationsVisible();
                  }}
                  title="Before / After Toggle (`)"
                >
                  <ArrowLeftRight size={11} aria-hidden="true" />
                  <span>{annotationsVisible ? 'Before' : 'After'}</span>
                </button>
              )}
            </>
          )}

          {(settings.tool === 'ruler' || calibratingRuler) && (
            <>
              <span style={{ fontSize: 11, fontWeight: 600, color: calibratingRuler ? 'var(--accent-amber)' : 'var(--text-secondary)' }}>
                {calibratingRuler
                  ? `Draw line over ${calibrateTargetMm}mm scale bar now`
                  : settings.mmPerPt
                  ? `Scale: 100pt = ${(settings.mmPerPt * 100).toFixed(1)}mm`
                  : 'Scale: Uncalibrated (pt)'}
              </span>
              {!calibratingRuler ? (
                <>
                  <input
                    type="number"
                    min={1}
                    max={1000}
                    className="sf-input"
                    value={calibrateTargetMm}
                    onChange={(e) => onChangeCalibrateTargetMm?.(Math.max(1, Number(e.target.value) || 50))}
                    style={{ width: 54, minHeight: 22, padding: '1px 5px', fontSize: 11 }}
                    aria-label="Known calibration length in mm"
                  />
                  <span style={{ fontSize: 11 }}>mm</span>
                  {onStartCalibration && (
                    <button
                      type="button"
                      className="sf-btn sf-btn-primary"
                      style={{ minHeight: 22, padding: '1px 8px', fontSize: 11 }}
                      onClick={(e) => {
                        e.currentTarget.blur();
                        onStartCalibration();
                      }}
                    >
                      Calibrate
                    </button>
                  )}
                  {settings.mmPerPt && (
                    <button
                      type="button"
                      className="sf-btn sf-btn-outline"
                      style={{ minHeight: 22, padding: '1px 7px', fontSize: 11 }}
                      onClick={() => onChange({ ...settings, mmPerPt: null })}
                    >
                      Reset pt
                    </button>
                  )}
                </>
              ) : (
                <button
                  type="button"
                  className="sf-btn sf-btn-outline"
                  style={{ minHeight: 22, padding: '1px 8px', fontSize: 11 }}
                  onClick={() => onCancelCalibration?.()}
                >
                  Cancel
                </button>
              )}
            </>
          )}

          {settings.tool === 'angle' && (
            <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
              Click/drag Point 1 → Vertex → Point 2 to measure angle
            </span>
          )}

          {settings.tool === 'cobbAngle' && (
            <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
              Cobb Angle: 4 clicks (2 endplates) to measure spinal curvature [0–90°]
            </span>
          )}

          {settings.tool === 'roiEllipse' && (
            <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
              Ellipse ROI: drag over anatomy for area & HU Mean ± SD stats
            </span>
          )}

          {settings.tool === 'roiPolygon' && (
            <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
              Polygon ROI: click vertices, double-click or click start vertex to close
            </span>
          )}

          {settings.tool === 'pin' && (
            <>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                <input
                  type="checkbox"
                  checked={settings.pinQuizHiddenByDefault}
                  onChange={(e) => onChange({ ...settings, pinQuizHiddenByDefault: e.target.checked })}
                />
                <span>Quiz Hidden</span>
              </label>
              {onRevealAllPins && (
                <>
                  <button
                    type="button"
                    className="sf-btn sf-btn-outline"
                    style={{ minHeight: 22, padding: '1px 7px', fontSize: 11 }}
                    onClick={() => onRevealAllPins(true)}
                  >
                    Reveal All
                  </button>
                  <button
                    type="button"
                    className="sf-btn sf-btn-outline"
                    style={{ minHeight: 22, padding: '1px 7px', fontSize: 11 }}
                    onClick={() => onRevealAllPins(false)}
                  >
                    Hide All
                  </button>
                </>
              )}
            </>
          )}

          {settings.tool === 'eraser' && (
            <>
              <div className="sf-segmented" title="Switch between partial stroke ink eraser and whole-object eraser">
                <button
                  type="button"
                  className={settings.eraserMode === 'partial' ? 'active' : ''}
                  onClick={() => onChange({ ...settings, eraserMode: 'partial' })}
                  style={{ fontSize: 11, padding: '2px 7px' }}
                >
                  Partial Ink
                </button>
                <button
                  type="button"
                  className={settings.eraserMode === 'object' ? 'active' : ''}
                  onClick={() => onChange({ ...settings, eraserMode: 'object' })}
                  style={{ fontSize: 11, padding: '2px 7px' }}
                >
                  Whole Object
                </button>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                <span>Radius</span>
                <input
                  type="range"
                  min={6}
                  max={48}
                  step={2}
                  value={settings.eraserSizePt}
                  onChange={(e) => onChange({ ...settings, eraserSizePt: Number(e.target.value) })}
                  style={{ width: 68 }}
                />
                <span className="sf-tabular">{settings.eraserSizePt}pt</span>
              </label>
            </>
          )}

          <button
            type="button"
            className="sf-btn sf-icon-btn"
            style={{ minWidth: 20, minHeight: 20, padding: 2 }}
            onClick={() => setContextDismissed(true)}
            title="Hide contextual options strip"
            aria-label="Hide contextual controls"
          >
            <X size={11} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* CT / MRI Radiology Popover Panel */}
      {ctOpen && onRadiologyFilterChange && (
        <div
          className="sf-popover"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            ...(flipBelow ? { top: 'calc(100% + 8px)' } : { bottom: 'calc(100% + 8px)' }),
            right: 0,
            width: 286,
            padding: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 9,
            zIndex: 50,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="sf-section-title">
              CT / MRI Window &amp; Level
            </span>
            <button
              type="button"
              className="sf-btn"
              style={{ minHeight: 22, padding: '2px 6px', fontSize: 11 }}
              onClick={() => onRadiologyFilterChange({ ...DEFAULT_RADIOLOGY_FILTER })}
            >
              <RotateCcw size={12} aria-hidden="true" />
              <span>Reset</span>
            </button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4 }}>
            {RADIOLOGY_PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                className="sf-btn sf-btn-outline"
                style={{ minHeight: 24, padding: '2px 6px', fontSize: 11 }}
                onClick={() => onRadiologyFilterChange({ ...p.filter })}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="sf-btn"
              style={{ flex: 1, minHeight: 26 }}
              aria-pressed={curFilter.invert}
              onClick={() => onRadiologyFilterChange({ ...curFilter, invert: !curFilter.invert })}
            >
              <Contrast size={13} aria-hidden="true" />
              <span>Invert</span>
            </button>
            <button
              type="button"
              className="sf-btn"
              style={{ flex: 1, minHeight: 26 }}
              aria-pressed={curFilter.grayscale}
              onClick={() => onRadiologyFilterChange({ ...curFilter, grayscale: !curFilter.grayscale })}
            >
              <span>Grayscale</span>
            </button>
          </div>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>Brightness (Level)</span>
              <span>{Math.round(curFilter.brightness * 100)}%</span>
            </div>
            <input
              type="range"
              min={30}
              max={250}
              value={Math.round(curFilter.brightness * 100)}
              onChange={(e) =>
                onRadiologyFilterChange({ ...curFilter, brightness: Number(e.target.value) / 100 })
              }
            />
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>Contrast (Window)</span>
              <span>{Math.round(curFilter.contrast * 100)}%</span>
            </div>
            <input
              type="range"
              min={30}
              max={300}
              value={Math.round(curFilter.contrast * 100)}
              onChange={(e) =>
                onRadiologyFilterChange({ ...curFilter, contrast: Number(e.target.value) / 100 })
              }
            />
          </label>
        </div>
      )}

      {/* Studio Extras Popover (Cine Loop & Camera Bookmarks) */}
      {layersOpen && layers && (
        <div
          className="sf-popover"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            ...(flipBelow ? { top: 'calc(100% + 8px)' } : { bottom: 'calc(100% + 8px)' }),
            right: 84,
            width: 268,
            padding: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            zIndex: 52,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="sf-section-title">Annotation Layers</span>
            <button
              type="button"
              className="sf-btn sf-icon-btn"
              style={{ minWidth: 22, minHeight: 22 }}
              onClick={() => setLayersOpen(false)}
              aria-label="Close annotation layers"
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {layers.map((layer) => {
              const isActive = layer.id === effectiveActiveLayerId;
              return (
                <div
                  key={layer.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '4px 6px',
                    borderRadius: 6,
                    background: isActive ? 'var(--accent-soft, rgba(59,130,246,0.16))' : 'transparent',
                    border: isActive ? '1px solid var(--accent)' : '1px solid transparent',
                  }}
                >
                  <button
                    type="button"
                    onClick={(e) => {
                      e.currentTarget.blur();
                      onSelectLayer?.(layer.id);
                    }}
                    style={{
                      flex: 1,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 7,
                      background: 'none',
                      border: 'none',
                      color: 'var(--text-primary)',
                      fontSize: 12,
                      fontWeight: isActive ? 600 : 400,
                      textAlign: 'left',
                      cursor: 'pointer',
                      padding: 0,
                      opacity: layer.visible ? 1 : 0.55,
                    }}
                    title={`Draw on "${layer.name}" layer`}
                  >
                    <span
                      style={{
                        width: 10,
                        height: 10,
                        borderRadius: 99,
                        background: layer.color,
                        flexShrink: 0,
                      }}
                    />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {layer.name}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="sf-btn sf-icon-btn"
                    style={{ minWidth: 24, minHeight: 24 }}
                    aria-pressed={!layer.visible}
                    onClick={(e) => {
                      e.currentTarget.blur();
                      onToggleLayerVisible?.(layer.id);
                    }}
                    title={layer.visible ? `Hide "${layer.name}"` : `Show "${layer.name}"`}
                    aria-label={layer.visible ? `Hide ${layer.name}` : `Show ${layer.name}`}
                  >
                    {layer.visible ? <Eye size={12} aria-hidden="true" /> : <EyeOff size={12} aria-hidden="true" />}
                  </button>
                  <button
                    type="button"
                    className="sf-btn sf-icon-btn"
                    style={{ minWidth: 24, minHeight: 24 }}
                    aria-pressed={layer.locked}
                    onClick={(e) => {
                      e.currentTarget.blur();
                      onToggleLayerLocked?.(layer.id);
                    }}
                    title={layer.locked ? `Unlock "${layer.name}"` : `Lock "${layer.name}"`}
                    aria-label={layer.locked ? `Unlock ${layer.name}` : `Lock ${layer.name}`}
                  >
                    {layer.locked ? <Lock size={12} aria-hidden="true" /> : <Unlock size={12} aria-hidden="true" />}
                  </button>
                </div>
              );
            })}
          </div>
          {onClearActiveLayer && (
            <button
              type="button"
              className="sf-btn sf-btn-danger"
              disabled={Boolean(activeLayerObj?.locked)}
              onClick={(e) => {
                e.currentTarget.blur();
                onClearActiveLayer();
              }}
              style={{ width: '100%', minHeight: 26, fontSize: 11 }}
              title={
                activeLayerObj?.locked
                  ? `Layer "${activeLayerObj.name}" is locked`
                  : `Clear "${activeLayerObj?.name ?? effectiveActiveLayerId}" items on current slide`
              }
            >
              <Trash2 size={12} aria-hidden="true" />
              <span>Clear {activeLayerObj?.name ?? 'Active Layer'} on Slide</span>
            </button>
          )}
        </div>
      )}

      {studioOpen && (
        <div
          className="sf-popover"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            ...(flipBelow ? { top: 'calc(100% + 8px)' } : { bottom: 'calc(100% + 8px)' }),
            right: 40,
            width: 280,
            padding: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            zIndex: 50,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="sf-section-title">
              Cine Stack &amp; Camera Bookmarks
            </span>
            <button
              type="button"
              className="sf-btn sf-icon-btn"
              style={{ minWidth: 22, minHeight: 22 }}
              onClick={() => setStudioOpen(false)}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {onToggleCinePlay && (
              <button
                type="button"
                className={`sf-btn ${cinePlaying ? 'sf-btn-primary' : 'sf-btn-outline'}`}
                onClick={onToggleCinePlay}
                style={{ minHeight: 26, fontSize: 11 }}
              >
                <Film size={13} aria-hidden="true" />
                <span>{cinePlaying ? 'Pause Cine' : 'Play Cine'}</span>
              </button>
            )}
            {onToggleCineScrollMode && (
              <button
                type="button"
                className="sf-btn sf-btn-outline"
                aria-pressed={cineScrollMode}
                onClick={onToggleCineScrollMode}
                style={{ minHeight: 26, fontSize: 11 }}
                title={`2-finger wheel scrolls CT slices (always available with ${getAltKeyLabel()}+Scroll)`}
              >
                <span>Scroll Slices</span>
              </button>
            )}
            {onToggleCineLockZoom && (
              <button
                type="button"
                className="sf-btn sf-btn-outline"
                aria-pressed={cineLockZoom}
                onClick={onToggleCineLockZoom}
                style={{ minHeight: 26, fontSize: 11 }}
                title="Keep Zoom & Pan position steady when flipping CT slices"
              >
                {cineLockZoom ? <Lock size={11} strokeWidth={1.75} aria-hidden="true" /> : <Unlock size={11} strokeWidth={1.75} aria-hidden="true" />}
                <span>{cineLockZoom ? 'Zoom Locked' : 'Lock Zoom'}</span>
              </button>
            )}
          </div>

          {onChangeCineFps && (
            <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11 }}>
              <span className="sf-tabular">Cine Speed ({cineFps} fps)</span>
              <input
                type="range"
                min={1}
                max={15}
                value={cineFps}
                onChange={(e) => onChangeCineFps(Number(e.target.value))}
                style={{ width: 110 }}
              />
            </label>
          )}

          {onSaveCameraBookmark && onJumpCameraBookmark && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <span className="sf-section-title">
                {isMacPlatform()
                  ? 'Slide Camera Bookmarks (⌥1–4 Jump, ⌥⇧1–4 Save)'
                  : 'Slide Camera Bookmarks (Alt+1–4 Jump, Alt+Shift+1–4 Save)'}
              </span>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4 }}>
                {([1, 2, 3, 4] as const).map((slot) => {
                  const saved = cameraBookmarks.find((b) => b.slot === slot);
                  return (
                    <div key={slot} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <button
                        type="button"
                        className={`sf-btn ${saved ? 'sf-btn-primary' : 'sf-btn-outline'}`}
                        style={{ minHeight: 24, padding: '2px 4px', fontSize: 11 }}
                        disabled={!saved}
                        onClick={() => onJumpCameraBookmark(slot)}
                        title={saved ? `Smooth zoom to Bookmark ${slot}` : `Save view ${slot} first`}
                      >
                        <Camera size={11} aria-hidden="true" />
                        <span>V{slot}</span>
                      </button>
                      <button
                        type="button"
                        className="sf-btn"
                        style={{ minHeight: 18, padding: '0 4px', fontSize: 10 }}
                        onClick={() => onSaveCameraBookmark(slot)}
                      >
                        {saved ? 'Update' : 'Save'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      <div
        role="toolbar"
        aria-label="Annotation, CT/MRI, and pointer tools"
        className={`sf-scroll sf-dock ${scaleClass}`}
        style={{
          display: 'flex',
          flexDirection: orientation === 'vertical' ? 'column' : 'row',
          alignItems: 'center',
          alignContent: 'flex-start',
          flexWrap: orientation === 'vertical' ? 'nowrap' : 'wrap',
          gap: 3,
          padding: smartBoardMode ? '7px 12px' : '4px 7px',
          width: boxWidth ?? undefined,
          height: boxHeight ?? undefined,
          minHeight: 38,
          maxWidth: boxWidth ?? (orientation === 'vertical' ? 140 : '100%'),
          maxHeight: boxHeight ?? (orientation === 'vertical' ? '80vh' : '42vh'),
          overflow: 'auto',
        }}
      >
        {/* Drag Handle + Orientation / Compact / Reset controls */}
        {(dragHandleProps || onToggleOrientation || onToggleCompact || onResetDock) && (
          <div
            style={{
              display: 'inline-flex',
              flexDirection: orientation === 'vertical' ? 'column' : 'row',
              alignItems: 'center',
              gap: 2,
            }}
          >
            {dragHandleProps && (
              <div
                {...dragHandleProps}
                title="Drag anywhere across workspace (Double-click to reset position)"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'grab',
                  padding: '4px 2px',
                  color: 'var(--text-muted)',
                  touchAction: 'none',
                }}
              >
                <GripVertical size={15} aria-hidden="true" />
              </div>
            )}
            {onToggleOrientation && (
              <button
                type="button"
                className="sf-btn sf-icon-btn"
                style={{ minHeight: 22, minWidth: 22, padding: 2 }}
                onClick={onToggleOrientation}
                title={`Switch to ${orientation === 'horizontal' ? 'vertical' : 'horizontal'} orientation`}
                aria-label="Toggle toolbar orientation"
              >
                <ArrowLeftRight size={12} aria-hidden="true" />
              </button>
            )}
            {onToggleCompact && (
              <button
                type="button"
                className="sf-btn sf-icon-btn"
                style={{ minHeight: 22, minWidth: 22, padding: 2 }}
                onClick={onToggleCompact}
                title={compact ? 'Expand full toolbar controls' : 'Compact toolbar'}
                aria-label={compact ? 'Expand toolbar' : 'Compact toolbar'}
              >
                {compact ? <Maximize2 size={11} aria-hidden="true" /> : <Minimize2 size={11} aria-hidden="true" />}
              </button>
            )}
            {onResetDock && (
              <button
                type="button"
                className="sf-btn sf-icon-btn"
                style={{ minHeight: 22, minWidth: 22, padding: 2 }}
                onClick={onResetDock}
                title="Reset floating toolbar position"
                aria-label="Reset toolbar position"
              >
                <RotateCcw size={11} aria-hidden="true" />
              </button>
            )}
          </div>
        )}

        {tools
          .filter((t) =>
            compact
              ? t.id === 'pan' || t.id === 'select' || t.id === 'laser' || t.id === 'pen' || t.id === 'highlighter' || t.id === 'eraser'
              : true
          )
          .map((t) => {
          const hint = hintFor(t.action);
          const isPressed = t.id === 'pan' ? settings.tool === 'pan' || settings.tool === 'none' : settings.tool === t.id;
          return (
            <button
              key={t.id}
              type="button"
              className="sf-btn"
              aria-pressed={isPressed}
              onClick={(e) => {
                e.currentTarget.blur();
                onChange({ ...settings, tool: t.id });
              }}
              title={hint ? `${t.label} (${hint})` : t.label}
              style={{ gap: 3, padding: hint ? '3px 6px' : '4px 6px' }}
            >
              {t.icon}
              {hint && !compact && <kbd className="sf-kbd-hint">{hint}</kbd>}
            </button>
          );
        })}

        <span className="sf-divider-v" style={{ margin: '0 1px' }} />

        {/* Color Swatches */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
          {COLORS.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={`Ink color ${c}`}
              onClick={(e) => {
                e.currentTarget.blur();
                onChange({ ...settings, color: c });
              }}
              style={{
                width: smartBoardMode ? 24 : 14,
                height: smartBoardMode ? 24 : 14,
                borderRadius: '50%',
                background: c,
                border: settings.color === c ? '2px solid var(--accent-primary)' : '1px solid var(--border-strong)',
                cursor: 'pointer',
              }}
            />
          ))}
          <input
            type="color"
            value={settings.color}
            onChange={(e) => onChange({ ...settings, color: e.target.value })}
            aria-label="Custom ink color"
            style={{ width: 18, height: 18, border: 'none', background: 'transparent', padding: 0 }}
          />
        </div>

        <span className="sf-divider-v" style={{ margin: '0 1px' }} />

        <label style={{ display: 'flex', alignItems: 'center', gap: 3, fontSize: 11 }}>
          <span>Size</span>
          <input
            type="range"
            min={1}
            max={16}
            step={0.5}
            value={settings.thickness}
            onChange={(e) => onChange({ ...settings, thickness: Number(e.target.value) })}
            style={{ width: 40 }}
          />
        </label>

        <label style={{ display: 'flex', alignItems: 'center', gap: 3, fontSize: 11 }}>
          <span>Op</span>
          <input
            type="range"
            min={20}
            max={100}
            value={Math.round(settings.opacity * 100)}
            onChange={(e) => onChange({ ...settings, opacity: Number(e.target.value) / 100 })}
            style={{ width: 34 }}
          />
        </label>

        <button
          type="button"
          className="sf-btn"
          aria-pressed={settings.temporary}
          onClick={(e) => {
            e.currentTarget.blur();
            onChange({ ...settings, temporary: !settings.temporary });
          }}
          title="Temporary strokes fade automatically after 5 seconds"
          style={smartBoardMode ? undefined : { padding: '2px 6px', fontSize: 11.5 }}
        >
          <span>{settings.temporary ? 'Temp' : 'Ink'}</span>
        </button>

        <span className="sf-divider-v" style={{ margin: '0 1px' }} />

        {/* Layers Popover Toggle */}
        {layers && layers.length > 0 && (
          <button
            type="button"
            className="sf-btn"
            aria-pressed={layersOpen}
            onClick={(e) => {
              e.currentTarget.blur();
              setLayersOpen((v) => !v);
              setCtOpen(false);
              setStudioOpen(false);
            }}
            title={`Active Layer: ${activeLayerObj?.name ?? effectiveActiveLayerId}${activeLayerObj?.locked ? ' (Locked)' : ''}`}
            style={smartBoardMode ? { gap: 4 } : { gap: 4, padding: '2px 6px', fontSize: 11.5 }}
          >
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: 99,
                background: activeLayerObj?.color ?? '#A855F7',
                flexShrink: 0,
              }}
            />
            <Layers size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>Layers</span>
            {activeLayerObj?.locked && <Lock size={10} aria-hidden="true" />}
          </button>
        )}

        {/* Before / After Toggle */}
        {onToggleAnnotationsVisible && (
          <button
            type="button"
            className="sf-btn"
            aria-pressed={!annotationsVisible}
            onClick={(e) => {
              e.currentTarget.blur();
              onToggleAnnotationsVisible();
            }}
            title={`Before / After Toggle (${hintFor('toggleBeforeAfter') || '`'})`}
            style={smartBoardMode ? { gap: 3 } : { gap: 3, padding: '2px 6px', fontSize: 11.5 }}
          >
            {annotationsVisible ? (
              <Eye size={13} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <EyeOff size={13} strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>{annotationsVisible ? 'After' : 'Before'}</span>
            {hintFor('toggleBeforeAfter') && <kbd className="sf-kbd-hint">{hintFor('toggleBeforeAfter')}</kbd>}
          </button>
        )}

        <button
          type="button"
          className="sf-btn sf-icon-btn"
          disabled={!canUndo}
          onClick={(e) => {
            e.currentTarget.blur();
            onUndo();
          }}
          title={hintFor('undo') ? `Undo Annotation (${hintFor('undo')})` : 'Undo Annotation'}
        >
          <Undo2 size={13} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="sf-btn sf-icon-btn"
          disabled={!canRedo}
          onClick={(e) => {
            e.currentTarget.blur();
            onRedo();
          }}
          title={hintFor('redo') ? `Redo Annotation (${hintFor('redo')})` : 'Redo Annotation'}
        >
          <Redo2 size={13} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="sf-btn sf-icon-btn sf-btn-danger"
          onClick={(e) => {
            e.currentTarget.blur();
            onClearSlide();
          }}
          title={hintFor('clearAnnotations') ? `Clear Slide Annotations (${hintFor('clearAnnotations')})` : 'Clear Slide Annotations'}
        >
          <Trash2 size={13} strokeWidth={1.75} aria-hidden="true" />
          {hintFor('clearAnnotations') && <kbd className="sf-kbd-hint">{hintFor('clearAnnotations')}</kbd>}
        </button>

        {/* Integrated Touch Lock */}
        {smartBoardSettings && onChangeSmartBoardSettings && (
          <>
            <span className="sf-divider-v" style={{ margin: '0 1px' }} />
            <button
              type="button"
              className="sf-btn"
              aria-pressed={smartBoardSettings.touchLock}
              onClick={(e) => {
                e.currentTarget.blur();
                onChangeSmartBoardSettings({ touchLock: !smartBoardSettings.touchLock });
              }}
              title="Touch Lock (Ignore accidental finger touches while drawing with stylus)"
              style={smartBoardMode ? undefined : { gap: 4, padding: '2px 6px', fontSize: 11.5 }}
            >
              {smartBoardSettings.touchLock ? (
                <Lock size={13} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Unlock size={13} strokeWidth={1.75} aria-hidden="true" />
              )}
              <span>{smartBoardSettings.touchLock ? 'Touch Locked' : 'Touch'}</span>
            </button>
          </>
        )}

        {/* Quick Lecture Controls */}
        {onToggleSplitCompare && (
          <button
            type="button"
            className="sf-btn"
            aria-pressed={splitActive}
            onClick={(e) => {
              e.currentTarget.blur();
              onToggleSplitCompare();
            }}
            title={`1x2 Side-by-Side Comparison (${hintFor('toggleSplitCompare') || formatShortcut({ code: 'KeyD', shift: true })})`}
            style={smartBoardMode ? undefined : { gap: 4, padding: '2px 6px', fontSize: 11.5 }}
          >
            <Columns2 size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>1×2</span>
          </button>
        )}

        {onToggleWhiteboard && (
          <button
            type="button"
            className="sf-btn"
            aria-pressed={Boolean(whiteboard?.active)}
            onClick={(e) => {
              e.currentTarget.blur();
              onToggleWhiteboard();
            }}
            title={`Instant Teaching Whiteboard (${hintFor('toggleWhiteboard') || formatShortcut({ code: 'KeyW', shift: true })})`}
            style={smartBoardMode ? undefined : { gap: 4, padding: '2px 6px', fontSize: 11.5 }}
          >
            <Presentation size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>Board</span>
          </button>
        )}

        <button
          type="button"
          className="sf-btn"
          aria-pressed={studioOpen || cinePlaying}
          onClick={(e) => {
            e.currentTarget.blur();
            setStudioOpen((v) => !v);
            setCtOpen(false);
            setLayersOpen(false);
          }}
          title="Cine Loop & Camera Bookmarks"
          style={smartBoardMode ? undefined : { gap: 4, padding: '2px 6px', fontSize: 11.5 }}
        >
          <Film size={13} strokeWidth={1.75} aria-hidden="true" />
          <span>Cine</span>
        </button>

        {onRadiologyFilterChange && (
          <button
            type="button"
            className="sf-btn"
            aria-pressed={ctOpen || hasActiveFilter}
            onClick={(e) => {
              e.currentTarget.blur();
              setCtOpen((v) => !v);
              setStudioOpen(false);
              setLayersOpen(false);
            }}
            title="CT / MRI Window, Level, Invert & Grayscale"
            style={smartBoardMode ? undefined : { gap: 4, padding: '2px 6px', fontSize: 11.5 }}
          >
            <Contrast size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>CT/MRI</span>
          </button>
        )}

        {onHideDock && (
          <button
            type="button"
            className="sf-btn sf-icon-btn"
            onClick={(e) => {
              e.currentTarget.blur();
              onHideDock();
            }}
            title="Hide Floating Toolbar (Press T to toggle)"
            aria-label="Hide floating toolbar"
          >
            <X size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
};

interface FloatingAnnotationDockProps
  extends Omit<
    AnnotationToolbarProps,
    | 'boxWidth'
    | 'boxHeight'
    | 'onHideDock'
    | 'dragHandleProps'
    | 'orientation'
    | 'compact'
    | 'onToggleOrientation'
    | 'onToggleCompact'
    | 'onResetDock'
  > {
  visible: boolean;
  onToggleVisible: () => void;
  defaultBottomPx?: number;
  placement?: ToolboxPlacementState;
  onChangePlacement?: (next: ToolboxPlacementState) => void;
}

export const FloatingAnnotationDock: React.FC<FloatingAnnotationDockProps> = ({
  visible,
  onToggleVisible,
  defaultBottomPx = 14,
  placement: controlledPlacement,
  onChangePlacement,
  ...toolbarProps
}) => {
  const [localPlacement, setLocalPlacement] = useState<ToolboxPlacementState>(() =>
    defaultToolboxPlacement(
      {
        width: typeof window !== 'undefined' ? window.innerWidth : 1280,
        height: typeof window !== 'undefined' ? window.innerHeight : 800,
      },
      { width: 640, height: 54 }
    )
  );
  const placement = controlledPlacement ?? localPlacement;
  const updatePlacement = (
    nextOrUpdater: ToolboxPlacementState | ((prev: ToolboxPlacementState) => ToolboxPlacementState)
  ) => {
    if (typeof nextOrUpdater === 'function') {
      const next = nextOrUpdater(placement);
      setLocalPlacement(next);
      onChangePlacement?.(next);
    } else {
      setLocalPlacement(nextOrUpdater);
      onChangePlacement?.(nextOrUpdater);
    }
  };

  const [boxWidth, setBoxWidth] = useState<number | null>(null);
  const [boxHeight, setBoxHeight] = useState<number | null>(null);
  const [dragPosOverride, setDragPosOverride] = useState<{ x: number; y: number } | null>(null);
  const dragLatestPosRef = useRef<{ x: number; y: number } | null>(null);
  const boxContainerRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<
    | { kind: 'move'; startClientX: number; startClientY: number; origX: number; origY: number }
    | { kind: 'resizeW'; startClientX: number; origW: number; origX: number }
    | { kind: 'resizeH'; startClientY: number; origH: number; origY: number }
    | { kind: 'resizeBoth'; startClientX: number; startClientY: number; origW: number; origH: number; origX: number; origY: number }
    | null
  >(null);

  // Re-clamp floating dock smoothly whenever the application window resizes
  useEffect(() => {
    const onResize = () => {
      const rect = boxContainerRef.current?.getBoundingClientRect();
      const size = {
        width: rect?.width || boxWidth || 540,
        height: rect?.height || boxHeight || 52,
      };
      const clamped = clampToolboxPosition(
        { x: placement.x, y: placement.y },
        size,
        { width: window.innerWidth, height: window.innerHeight },
        10
      );
      if (clamped.x !== placement.x || clamped.y !== placement.y) {
        updatePlacement({ ...placement, x: clamped.x, y: clamped.y });
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  });

  if (!visible) {
    return (
      <button
        type="button"
        className="sf-btn sf-btn-outline"
        onClick={onToggleVisible}
        title="Show Floating Toolbar (T)"
        style={{
          position: 'fixed',
          bottom: defaultBottomPx + 24,
          right: 16,
          zIndex: 82,
          boxShadow: 'var(--shadow-md)',
          borderRadius: 99,
          padding: '6px 12px',
        }}
      >
        <SlidersHorizontal size={14} aria-hidden="true" />
        <span>Tools</span>
      </button>
    );
  }

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const displayX = dragPosOverride?.x ?? placement.x;
  const displayY = dragPosOverride?.y ?? placement.y;

  return (
    <div
      ref={boxContainerRef}
      onPointerDown={(e) => e.stopPropagation()}
      style={{
        position: 'fixed',
        left: displayX,
        top: displayY,
        width: boxWidth ?? 'max-content',
        maxWidth: 'calc(100vw - 20px)',
        zIndex: 82,
      }}
    >
      <div style={{ position: 'relative' }}>
        <AnnotationToolbar
          {...toolbarProps}
          boxWidth={boxWidth}
          boxHeight={boxHeight}
          flipBelow={displayY < Math.round(vh * 0.45)}
          orientation={placement.orientation}
          compact={placement.compact}
          onToggleOrientation={() =>
            updatePlacement((prev) => ({
              ...prev,
              orientation: prev.orientation === 'horizontal' ? 'vertical' : 'horizontal',
            }))
          }
          onToggleCompact={() =>
            updatePlacement((prev) => ({
              ...prev,
              compact: !prev.compact,
            }))
          }
          onResetDock={() => {
            setBoxWidth(null);
            setBoxHeight(null);
            updatePlacement(defaultToolboxPlacement({ width: vw, height: vh }));
          }}
          onHideDock={onToggleVisible}
          dragHandleProps={{
            onDoubleClick: () => {
              setBoxWidth(null);
              setBoxHeight(null);
              updatePlacement(defaultToolboxPlacement({ width: vw, height: vh }));
            },
            onPointerDown: (e) => {
              e.stopPropagation();
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {
                // ignore
              }
              dragLatestPosRef.current = { x: placement.x, y: placement.y };
              setDragPosOverride({ x: placement.x, y: placement.y });
              dragStateRef.current = {
                kind: 'move',
                startClientX: e.clientX,
                startClientY: e.clientY,
                origX: placement.x,
                origY: placement.y,
              };
            },
            onPointerMove: (e) => {
              const st = dragStateRef.current;
              if (!st || st.kind !== 'move') return;
              const rect = boxContainerRef.current?.getBoundingClientRect();
              const clamped = clampToolboxPosition(
                {
                  x: st.origX + (e.clientX - st.startClientX),
                  y: st.origY + (e.clientY - st.startClientY),
                },
                {
                  width: rect?.width ?? boxWidth ?? 540,
                  height: rect?.height ?? boxHeight ?? 52,
                },
                { width: window.innerWidth, height: window.innerHeight },
                8
              );
              dragLatestPosRef.current = clamped;
              setDragPosOverride(clamped);
            },
            onPointerUp: (e) => {
              if (dragStateRef.current?.kind === 'move') {
                dragStateRef.current = null;
                try {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                } catch {
                  // ignore
                }
                const finalPos = dragLatestPosRef.current ?? { x: placement.x, y: placement.y };
                dragLatestPosRef.current = null;
                setDragPosOverride(null);
                const rect = boxContainerRef.current?.getBoundingClientRect();
                const snapped = computeEdgeSnap(
                  finalPos,
                  {
                    width: rect?.width ?? boxWidth ?? 540,
                    height: rect?.height ?? boxHeight ?? 52,
                  },
                  { width: window.innerWidth, height: window.innerHeight },
                  22,
                  10
                );
                updatePlacement({ ...placement, ...snapped });
              }
            },
            onPointerCancel: (e) => {
              if (dragStateRef.current?.kind === 'move') {
                dragStateRef.current = null;
                dragLatestPosRef.current = null;
                setDragPosOverride(null);
                try {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                } catch {
                  // ignore
                }
              }
            },
            onLostPointerCapture: () => {
              if (dragStateRef.current?.kind === 'move') {
                dragStateRef.current = null;
                dragLatestPosRef.current = null;
                setDragPosOverride(null);
              }
            },
          }}
        />

        {/* Bottom-Edge Height Resize Handle */}
        <div
          title="Drag vertically to resize toolbar height"
          onPointerDown={(e) => {
            e.stopPropagation();
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              // ignore
            }
            const curH = boxContainerRef.current?.getBoundingClientRect().height ?? 44;
            dragStateRef.current = {
              kind: 'resizeH',
              startClientY: e.clientY,
              origH: boxHeight ?? curH,
              origY: placement.y,
            };
          }}
          onPointerMove={(e) => {
            const st = dragStateRef.current;
            if (!st || st.kind !== 'resizeH') return;
            const nextH = Math.max(40, Math.min(Math.round(window.innerHeight * 0.72), Math.round(st.origH + (e.clientY - st.startClientY))));
            setBoxHeight(nextH);
          }}
          onPointerUp={(e) => {
            if (dragStateRef.current?.kind === 'resizeH') {
              dragStateRef.current = null;
              try {
                e.currentTarget.releasePointerCapture(e.pointerId);
              } catch {
                // ignore
              }
            }
          }}
          onPointerCancel={(e) => {
            if (dragStateRef.current?.kind === 'resizeH') {
              dragStateRef.current = null;
              try {
                e.currentTarget.releasePointerCapture(e.pointerId);
              } catch {
                // ignore
              }
            }
          }}
          onLostPointerCapture={() => {
            if (dragStateRef.current?.kind === 'resizeH') {
              dragStateRef.current = null;
            }
          }}
          style={{
            position: 'absolute',
            bottom: -3,
            left: 16,
            right: 16,
            height: 7,
            cursor: 'ns-resize',
            touchAction: 'none',
            zIndex: 55,
          }}
        />

        {/* Right-Edge Width Resize Handle */}
        <div
          title="Drag horizontally to resize toolbar width"
          onPointerDown={(e) => {
            e.stopPropagation();
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              // ignore
            }
            const curW = boxContainerRef.current?.getBoundingClientRect().width ?? 520;
            dragStateRef.current = {
              kind: 'resizeW',
              startClientX: e.clientX,
              origW: boxWidth ?? curW,
              origX: placement.x,
            };
          }}
          onPointerMove={(e) => {
            const st = dragStateRef.current;
            if (!st || st.kind !== 'resizeW') return;
            const rawW = st.origW + (e.clientX - st.startClientX);
            const clampedW = Math.max(120, Math.min(Math.round(window.innerWidth * 0.94), Math.round(rawW)));
            setBoxWidth(clampedW);
          }}
          onPointerUp={(e) => {
            if (dragStateRef.current?.kind === 'resizeW') {
              dragStateRef.current = null;
              try {
                e.currentTarget.releasePointerCapture(e.pointerId);
              } catch {
                // ignore
              }
            }
          }}
          onPointerCancel={(e) => {
            if (dragStateRef.current?.kind === 'resizeW') {
              dragStateRef.current = null;
              try {
                e.currentTarget.releasePointerCapture(e.pointerId);
              } catch {
                // ignore
              }
            }
          }}
          onLostPointerCapture={() => {
            if (dragStateRef.current?.kind === 'resizeW') {
              dragStateRef.current = null;
            }
          }}
          style={{
            position: 'absolute',
            right: -3,
            top: 12,
            bottom: 12,
            width: 7,
            cursor: 'ew-resize',
            touchAction: 'none',
            zIndex: 55,
          }}
        />

        {/* Bottom-Right Corner Resize Handle */}
        <div
          title="Drag corner to resize BOTH width & height together"
          onPointerDown={(e) => {
            e.stopPropagation();
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              // ignore
            }
            const rect = boxContainerRef.current?.getBoundingClientRect();
            dragStateRef.current = {
              kind: 'resizeBoth',
              startClientX: e.clientX,
              startClientY: e.clientY,
              origW: boxWidth ?? rect?.width ?? 520,
              origH: boxHeight ?? rect?.height ?? 44,
              origX: placement.x,
              origY: placement.y,
            };
          }}
          onPointerMove={(e) => {
            const st = dragStateRef.current;
            if (!st || st.kind !== 'resizeBoth') return;
            const clampedW = Math.max(
              120,
              Math.min(Math.round(window.innerWidth * 0.94), Math.round(st.origW + (e.clientX - st.startClientX)))
            );
            const clampedH = Math.max(
              40,
              Math.min(Math.round(window.innerHeight * 0.72), Math.round(st.origH + (e.clientY - st.startClientY)))
            );
            setBoxWidth(clampedW);
            setBoxHeight(clampedH);
          }}
          onPointerUp={(e) => {
            if (dragStateRef.current?.kind === 'resizeBoth') {
              dragStateRef.current = null;
              try {
                e.currentTarget.releasePointerCapture(e.pointerId);
              } catch {
                // ignore
              }
            }
          }}
          onPointerCancel={(e) => {
            if (dragStateRef.current?.kind === 'resizeBoth') {
              dragStateRef.current = null;
              try {
                e.currentTarget.releasePointerCapture(e.pointerId);
              } catch {
                // ignore
              }
            }
          }}
          onLostPointerCapture={() => {
            if (dragStateRef.current?.kind === 'resizeBoth') {
              dragStateRef.current = null;
            }
          }}
          style={{
            position: 'absolute',
            right: 1,
            bottom: 1,
            width: 12,
            height: 12,
            cursor: 'nwse-resize',
            borderRight: '2px solid var(--border-strong)',
            borderBottom: '2px solid var(--border-strong)',
            borderBottomRightRadius: 4,
            touchAction: 'none',
            zIndex: 56,
            opacity: 0.65,
          }}
        />
      </div>
    </div>
  );
};
