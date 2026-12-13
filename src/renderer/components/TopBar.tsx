import React from 'react';
import {
  ArrowRight,
  Circle,
  ClipboardList,
  Columns2,
  Download,
  FilePlus,
  FolderOpen,
  Grid,
  Hand,
  HelpCircle,
  Image,
  Keyboard,
  LayoutGrid,
  Monitor,
  MousePointer,
  PanelLeft,
  PenTool,
  Play,
  Printer,
  Redo2,
  Save,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Square,
  SunMoon,
  Type,
  Undo2,
  X,
  RefreshCw,
} from 'lucide-react';
import type { AppMode, ShapeKind, SlideFlowDocument, SlideLayoutKind } from '@shared/documentModel';
import type { SampleFileDescriptor } from '@shared/ipc';
import { formatMenuShortcut, isMacPlatform } from '@shared/platform';
import type { EditorGridSettings, RecentFileEntry } from '@shared/settings';
import type { AlignMode } from '@engine/editor/selectionEngine';
import { ZOOM_PRESETS_PERCENT } from '@engine/zoom/zoomEngine';
import type {
  ControlsModesPatch,
  ControlsModesState,
  EditableControlModePresetId,
} from '@shared/controlsModes';
import { ControlsModesPopover } from './ControlsModesPopover';
import type { HelpSectionId } from './HelpOnboardingDialog';
import type { TourId } from '../onboarding/tourDefinitions';
import { DropdownMenu, type MenuEntry } from './DropdownMenu';
import type { EditCanvasTool } from './SlideCanvas';

interface TopBarProps {
  openDocs: SlideFlowDocument[];
  activeDoc: SlideFlowDocument | null;
  mode: AppMode;
  theme: 'dark' | 'light';
  isPresenting: boolean;
  hasPendingEdits: boolean;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  editTool: EditCanvasTool;
  gridSettings: EditorGridSettings;
  recentFiles: RecentFileEntry[];
  sampleFiles: SampleFileDescriptor[];
  hasSelectedElements: boolean;
  canGroup: boolean;
  canUngroup: boolean;
  canDistribute: boolean;
  onSelectDocTab: (docId: string) => void;
  onCloseDocTab: (docId: string) => void;
  onNewDeck: () => void;
  onOpenFile: () => void;
  onOpenDicomFolder?: () => void;
  onOpenRecent: (recentId: string) => void;
  onOpenSample: (sampleName: string) => void;
  onImportSlides: () => void;
  onSave: () => void;
  onSaveAs: () => void;
  onSaveTeachingSession?: () => void;
  onLoadTeachingSession?: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onChangeMode: (mode: AppMode) => void;
  onToggleTheme: () => void;
  onOpenExport: () => void;
  onPrint: () => void;
  onOpenDisplays: () => void;
  onOpenSettings: () => void;
  onOpenWarnings: () => void;
  onSetEditTool: (tool: EditCanvasTool) => void;
  onAddSlideLayout: (layout: SlideLayoutKind) => void;
  onInsertTextBox: () => void;
  onInsertImage: () => void;
  onInsertMedia?: () => void;
  onInsertShape: (kind: ShapeKind) => void;
  onInsertLine: (arrow: boolean, connector?: boolean) => void;
  onFormatText: (action: 'bold' | 'italic' | 'underline' | 'strike' | 'left' | 'center' | 'right' | 'bullet' | 'number' | 'incSize' | 'decSize') => void;
  onArrange: (action: 'group' | 'ungroup' | 'forward' | 'backward' | 'front' | 'back' | 'lock' | 'distH' | 'distV' | AlignMode) => void;
  onUpdateGridSettings: (patch: Partial<EditorGridSettings>) => void;
  onSetZoomPercent: (pct: number) => void;
  onFitSlide: () => void;
  onFitWidth: () => void;
  onFitHeight: () => void;
  onApplyLiveChangesToAudience: () => void;
  onPreviewLiveChanges: () => void;
  panelsHidden?: boolean;
  onTogglePanelsHidden?: () => void;
  toolbarVisible?: boolean;
  onToggleToolbarVisible?: () => void;
  mirrorMode?: boolean;
  onToggleMirrorMode?: () => void;
  showShortcutHints?: boolean;
  onToggleShortcutHints?: () => void;
  onOpenShortcuts?: () => void;
  onOpenSearch?: () => void;
  onOpenSlideBrowser?: () => void;
  teachingCaseOpen?: boolean;
  onToggleTeachingCase?: () => void;
  controlsModes?: ControlsModesState;
  onApplyControlsPreset?: (preset: EditableControlModePresetId) => void;
  onPatchControlsModes?: (patch: ControlsModesPatch) => void;
  onResetControlsDefaults?: () => void;
  onImportControlsModes?: (next: ControlsModesState) => void;
  splitViewActive?: boolean;
  onToggleSplitView?: () => void;
  onSwapSplitPanes?: () => void;
  onResetActivePaneZoom?: () => void;
  onToggleZoomOverview?: () => void;
  onClearQuickOverlay?: () => void;
  onNotify?: (msg: string) => void;
  onOpenHelp?: (section?: HelpSectionId) => void;
  onStartTour?: (tourId: TourId) => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  openDocs,
  activeDoc,
  mode,
  theme,
  isPresenting,
  hasPendingEdits,
  canUndo,
  canRedo,
  undoLabel,
  redoLabel,
  editTool,
  gridSettings,
  recentFiles,
  sampleFiles,
  hasSelectedElements,
  canGroup,
  canUngroup,
  canDistribute,
  onSelectDocTab,
  onCloseDocTab,
  onNewDeck,
  onOpenFile,
  onOpenDicomFolder,
  onOpenRecent,
  onOpenSample,
  onImportSlides,
  onSave,
  onSaveAs,
  onSaveTeachingSession,
  onLoadTeachingSession,
  onUndo,
  onRedo,
  onChangeMode,
  onToggleTheme,
  onOpenExport,
  onPrint,
  onOpenDisplays,
  onOpenSettings,
  onOpenWarnings,
  onSetEditTool,
  onAddSlideLayout,
  onInsertTextBox,
  onInsertImage,
  onInsertMedia,
  onInsertShape,
  onInsertLine,
  onFormatText,
  onArrange,
  onUpdateGridSettings,
  onSetZoomPercent,
  onFitSlide,
  onFitWidth,
  onFitHeight,
  onApplyLiveChangesToAudience,
  onPreviewLiveChanges,
  panelsHidden = false,
  onTogglePanelsHidden,
  toolbarVisible = true,
  onToggleToolbarVisible,
  mirrorMode = true,
  onToggleMirrorMode,
  showShortcutHints = true,
  onToggleShortcutHints,
  onOpenShortcuts,
  onOpenSearch,
  onOpenSlideBrowser,
  teachingCaseOpen = false,
  onToggleTeachingCase,
  controlsModes,
  onApplyControlsPreset,
  onPatchControlsModes,
  onResetControlsDefaults,
  onImportControlsModes,
  splitViewActive = false,
  onToggleSplitView,
  onSwapSplitPanes,
  onResetActivePaneZoom,
  onToggleZoomOverview,
  onClearQuickOverlay,
  onNotify,
  onOpenHelp,
  onStartTour,
}) => {
  const isMac = isMacPlatform();

  const fileMenuItems: MenuEntry[] = [
    { id: 'new', label: 'New Presentation', shortcut: formatMenuShortcut({ mod: true, key: 'N' }), onSelect: onNewDeck },
    { id: 'open', label: 'Open File…', shortcut: formatMenuShortcut({ mod: true, key: 'O' }), onSelect: onOpenFile },
    ...(onOpenDicomFolder
      ? [{ id: 'open-dicom-folder', label: 'Open DICOM Series / Folder…', onSelect: onOpenDicomFolder }]
      : []),
    { id: 'import', label: 'Import Slides from PPTX…', onSelect: onImportSlides },
    { id: 'd1', label: '', divider: true },
    { id: 'save', label: 'Save', shortcut: formatMenuShortcut({ mod: true, key: 'S' }), onSelect: onSave },
    {
      id: 'saveas',
      label: 'Save As PPTX…',
      shortcut: formatMenuShortcut({ mod: true, shift: true, key: 'S' }),
      onSelect: onSaveAs,
    },
    ...(onSaveTeachingSession
      ? [{ id: 'save-session', label: 'Save Teaching Session (.sfsession)…', onSelect: onSaveTeachingSession }]
      : []),
    ...(onLoadTeachingSession
      ? [{ id: 'load-session', label: 'Load Teaching Session (.sfsession)…', onSelect: onLoadTeachingSession }]
      : []),
    { id: 'export', label: 'Export PDF / PNG / JPEG…', onSelect: onOpenExport },
    { id: 'print', label: 'Print…', shortcut: formatMenuShortcut({ mod: true, key: 'P' }), onSelect: onPrint },
    { id: 'd2', label: '', divider: true },
    { id: 'warn', label: `Compatibility Report (${activeDoc?.warnings.length ?? 0})`, onSelect: onOpenWarnings },
    ...(recentFiles.some((r) => Boolean(r.id))
      ? [
          { id: 'd-rec', label: '', divider: true },
          ...recentFiles
            .filter((r) => Boolean(r.id))
            .slice(0, 5)
            .map((r, i) => ({
              id: `rec-${i}`,
              label: `Recent: ${r.title}`,
              onSelect: () => onOpenRecent(r.id!),
            })),
        ]
      : []),
    ...(sampleFiles.length > 0
      ? [
          { id: 'd-smp', label: '', divider: true },
          ...sampleFiles.map((s, i) => ({
            id: `smp-${i}`,
            label: `Sample: ${s.name}`,
            onSelect: () => onOpenSample(s.name),
          })),
        ]
      : []),
  ];

  const insertMenuItems: MenuEntry[] = [
    { id: 'slide-tc', label: 'New Slide (Title & Content)', onSelect: () => onAddSlideLayout('titleAndContent') },
    { id: 'slide-blank', label: 'New Blank Slide', onSelect: () => onAddSlideLayout('blank') },
    { id: 'slide-two', label: 'New Two-Column Slide', onSelect: () => onAddSlideLayout('twoContent') },
    { id: 'd1', label: '', divider: true },
    { id: 'txt', label: 'Text Box', onSelect: onInsertTextBox },
    { id: 'img', label: 'Image (PNG / JPEG / SVG / WebP)…', onSelect: onInsertImage },
    ...(onInsertMedia ? [{ id: 'med', label: 'Video / Ultrasound Clip…', onSelect: onInsertMedia }] : []),
    { id: 'd2', label: '', divider: true },
    { id: 'rect', label: 'Rectangle', onSelect: () => onInsertShape('rect') },
    { id: 'rrect', label: 'Rounded Rectangle', onSelect: () => onInsertShape('roundRect') },
    { id: 'circle', label: 'Circle / Ellipse', onSelect: () => onInsertShape('circle') },
    { id: 'star', label: '5-Point Star', onSelect: () => onInsertShape('star5') },
    { id: 'arrow', label: 'Arrow Line', onSelect: () => onInsertLine(true, false) },
    { id: 'conn', label: 'Elbow Connector', onSelect: () => onInsertLine(true, true) },
    { id: 'free', label: 'Draw Freeform Shape', onSelect: () => onSetEditTool('freeform') },
    { id: 'd3', label: '', divider: true },
    { id: 'diag-p', label: 'Diagram: Process Flow', onSelect: () => onInsertShape('diagramProcess') },
    { id: 'diag-h', label: 'Diagram: Hierarchy', onSelect: () => onInsertShape('diagramHierarchy') },
    { id: 'diag-c', label: 'Diagram: Cycle', onSelect: () => onInsertShape('diagramCycle') },
  ];

  const formatMenuItems: MenuEntry[] = [
    { id: 'bold', label: 'Bold', disabled: !hasSelectedElements, onSelect: () => onFormatText('bold') },
    { id: 'italic', label: 'Italic', disabled: !hasSelectedElements, onSelect: () => onFormatText('italic') },
    { id: 'under', label: 'Underline', disabled: !hasSelectedElements, onSelect: () => onFormatText('underline') },
    { id: 'strike', label: 'Strikethrough', disabled: !hasSelectedElements, onSelect: () => onFormatText('strike') },
    { id: 'd1', label: '', divider: true },
    { id: 'inc', label: 'Increase Font Size (+2 pt)', disabled: !hasSelectedElements, onSelect: () => onFormatText('incSize') },
    { id: 'dec', label: 'Decrease Font Size (-2 pt)', disabled: !hasSelectedElements, onSelect: () => onFormatText('decSize') },
    { id: 'd2', label: '', divider: true },
    { id: 'al', label: 'Align Text Left', disabled: !hasSelectedElements, onSelect: () => onFormatText('left') },
    { id: 'ac', label: 'Align Text Center', disabled: !hasSelectedElements, onSelect: () => onFormatText('center') },
    { id: 'ar', label: 'Align Text Right', disabled: !hasSelectedElements, onSelect: () => onFormatText('right') },
    { id: 'd3', label: '', divider: true },
    { id: 'bul', label: 'Toggle Bulleted List', disabled: !hasSelectedElements, onSelect: () => onFormatText('bullet') },
    { id: 'num', label: 'Toggle Numbered List', disabled: !hasSelectedElements, onSelect: () => onFormatText('number') },
  ];

  const arrangeMenuItems: MenuEntry[] = [
    {
      id: 'grp',
      label: 'Group Selected',
      shortcut: formatMenuShortcut({ mod: true, key: 'G' }),
      disabled: !canGroup,
      onSelect: () => onArrange('group'),
    },
    {
      id: 'ungrp',
      label: 'Ungroup',
      shortcut: formatMenuShortcut({ mod: true, shift: true, key: 'G' }),
      disabled: !canUngroup,
      onSelect: () => onArrange('ungroup'),
    },
    { id: 'd1', label: '', divider: true },
    { id: 'fwd', label: 'Bring Forward', disabled: !hasSelectedElements, onSelect: () => onArrange('forward') },
    { id: 'front', label: 'Bring to Front', disabled: !hasSelectedElements, onSelect: () => onArrange('front') },
    { id: 'bwd', label: 'Send Backward', disabled: !hasSelectedElements, onSelect: () => onArrange('backward') },
    { id: 'back', label: 'Send to Back', disabled: !hasSelectedElements, onSelect: () => onArrange('back') },
    { id: 'd2', label: '', divider: true },
    { id: 'al-l', label: 'Align Left', disabled: !hasSelectedElements, onSelect: () => onArrange('left') },
    { id: 'al-c', label: 'Align Center', disabled: !hasSelectedElements, onSelect: () => onArrange('center') },
    { id: 'al-r', label: 'Align Right', disabled: !hasSelectedElements, onSelect: () => onArrange('right') },
    { id: 'al-m', label: 'Align Middle', disabled: !hasSelectedElements, onSelect: () => onArrange('middle') },
    { id: 'dist-h', label: 'Distribute Horizontally', disabled: !canDistribute, onSelect: () => onArrange('distH') },
    { id: 'dist-v', label: 'Distribute Vertically', disabled: !canDistribute, onSelect: () => onArrange('distV') },
    { id: 'd3', label: '', divider: true },
    { id: 'lock', label: 'Lock / Unlock Selected', disabled: !hasSelectedElements, onSelect: () => onArrange('lock') },
  ];

  const viewMenuItems: MenuEntry[] = [
    { id: 'fit', label: 'Fit Slide', shortcut: formatMenuShortcut({ mod: true, key: '0' }), onSelect: onFitSlide },
    { id: 'fitw', label: 'Fit Width', onSelect: onFitWidth },
    { id: 'fith', label: 'Fit Height', onSelect: onFitHeight },
    { id: 'z100', label: 'Actual Size (100%)', onSelect: () => onSetZoomPercent(100) },
    { id: 'z400', label: 'Zoom 400%', onSelect: () => onSetZoomPercent(400) },
    { id: 'z1600', label: 'Zoom 1600%', onSelect: () => onSetZoomPercent(1600) },
    { id: 'z3600', label: 'Zoom 3600% (Max)', onSelect: () => onSetZoomPercent(ZOOM_PRESETS_PERCENT[ZOOM_PRESETS_PERCENT.length - 1]) },
    { id: 'd1', label: '', divider: true },
    {
      id: 'grid',
      label: 'Show Grid',
      checked: gridSettings.showGrid,
      onSelect: () => onUpdateGridSettings({ showGrid: !gridSettings.showGrid }),
    },
    {
      id: 'snapg',
      label: 'Snap to Grid',
      checked: gridSettings.snapToGrid,
      onSelect: () => onUpdateGridSettings({ snapToGrid: !gridSettings.snapToGrid }),
    },
    {
      id: 'snapo',
      label: 'Smart Alignment Guides',
      checked: gridSettings.showSmartGuides,
      onSelect: () => onUpdateGridSettings({ showSmartGuides: !gridSettings.showSmartGuides }),
    },
    {
      id: 'diag',
      label: 'Rendering Diagnostics',
      checked: gridSettings.showDiagnostics,
      onSelect: () => onUpdateGridSettings({ showDiagnostics: !gridSettings.showDiagnostics }),
    },
    { id: 'd2', label: '', divider: true },
    ...(onTogglePanelsHidden
      ? [{ id: 'fullc', label: panelsHidden ? 'Show Side Panels' : 'Full Canvas (Hide Panels)', shortcut: 'F', onSelect: onTogglePanelsHidden }]
      : []),
    ...(onOpenSlideBrowser
      ? [{ id: 'slide-browser', label: 'Full-Screen Slide Browser', shortcut: 'Shift+G', onSelect: onOpenSlideBrowser }]
      : []),
    ...(onOpenShortcuts
      ? [{ id: 'keys', label: 'Keyboard Shortcuts & Gestures', shortcut: '?', onSelect: onOpenShortcuts }]
      : []),
    { id: 'theme', label: `Switch to ${theme === 'dark' ? 'Light' : 'Dark'} Theme`, onSelect: onToggleTheme },
  ];

  const helpMenuItems: MenuEntry[] = [
    ...(onStartTour
      ? [
          {
            id: 'help-start-tour',
            label: 'Start Interactive Guided Tour (Spotlight)',
            onSelect: () => onStartTour('quickstart'),
          },
          { id: 'help-div0', label: '', divider: true },
        ]
      : []),
    {
      id: 'help-onboarding',
      label: 'Quick Start & Onboarding Checklist',
      shortcut: 'F1',
      onSelect: () => onOpenHelp?.('onboarding'),
    },
    {
      id: 'help-documents',
      label: 'Complete Feature Guide (Documents, Export & Search)',
      onSelect: () => onOpenHelp?.('documents'),
    },
    {
      id: 'help-navigation',
      label: 'Smooth Zoom, Pan & Slide Browser',
      onSelect: () => onOpenHelp?.('navigation'),
    },
    {
      id: 'help-multipane',
      label: 'Multi-Pane Comparison (1×2 / 2×2 & Sync)',
      onSelect: () => onOpenHelp?.('multipane'),
    },
    {
      id: 'help-annotations',
      label: 'Annotations, 5 Medical Layers & Eraser',
      onSelect: () => onOpenHelp?.('annotations'),
    },
    {
      id: 'help-video',
      label: 'Medical Video Cine, Movable Bar & Gestures',
      onSelect: () => onOpenHelp?.('video'),
    },
    {
      id: 'help-dicom',
      label: 'DICOM Series, W/L, Measurements & 3D MPR',
      onSelect: () => onOpenHelp?.('dicom'),
    },
    {
      id: 'help-smartboard',
      label: 'Smart Board Modes, Presenter & Audience',
      onSelect: () => onOpenHelp?.('smartboard'),
    },
    { id: 'help-div1', label: '', divider: true },
    ...(onOpenShortcuts
      ? [{ id: 'help-keys', label: 'Keyboard Shortcuts & Gestures', shortcut: '?', onSelect: onOpenShortcuts }]
      : []),
    {
      id: 'help-videos',
      label: 'Demo Videos & Interactive Tours',
      onSelect: () => onOpenHelp?.('videos-roadmap'),
    },
  ];

  return (
    <header
      className="no-print"
      style={{
        background: 'var(--bg-app)',
        borderBottom: '1px solid var(--border-hairline)',
        display: 'flex',
        flexDirection: 'column',
        flexShrink: 0,
      }}
    >
      {/* Document Tabs + Window Title Row */}
      <div
        className={isMac ? 'sf-drag-region' : undefined}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: isMac ? '0 12px 0 76px' : '0 12px',
          height: 38,
          borderBottom: '1px solid var(--border-hairline)',
        }}
      >
        <div className="sf-no-drag" style={{ display: 'flex', alignItems: 'center', gap: 7, marginRight: 6 }}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="2" y="3" width="20" height="14" rx="4" fill="var(--accent-primary)" />
            <path d="M9.5 7.5L15.5 10L9.5 12.5V7.5Z" fill="#FFFFFF" />
            <path d="M8 20H16" stroke="var(--text-muted)" strokeWidth="1.75" strokeLinecap="round" />
          </svg>
          <span style={{ fontWeight: 600, fontSize: 12.5, letterSpacing: '-0.02em', color: 'var(--text-primary)' }}>
            SlideFlow Studio
          </span>
        </div>

        <div className="sf-no-drag sf-scroll" style={{ display: 'flex', alignItems: 'center', gap: 3, flex: 1 }}>
          {openDocs.map((d) => {
            const active = activeDoc?.id === d.id;
            return (
              <div
                key={d.id}
                onClick={() => onSelectDocTab(d.id)}
                className={`sf-doc-tab ${active ? 'active' : ''}`}
              >
                <span style={{ maxWidth: 190, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {d.title}
                </span>
                {d.dirty && (
                  <span
                    aria-label="Unsaved changes"
                    style={{
                      width: 5,
                      height: 5,
                      borderRadius: '50%',
                      background: 'var(--accent-amber)',
                      flexShrink: 0,
                    }}
                  />
                )}
                {openDocs.length > 1 && (
                  <button
                    type="button"
                    aria-label={`Close ${d.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseDocTab(d.id);
                    }}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      padding: 1,
                      cursor: 'pointer',
                      display: 'inline-flex',
                      color: 'var(--text-muted)',
                      borderRadius: 3,
                    }}
                  >
                    <X size={11} aria-hidden="true" />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {/* Mode Switcher */}
        <div className="sf-no-drag sf-segmented" role="group" aria-label="Workspace mode" data-tour-id="tour-mode-switcher">
          {(
            [
              { id: 'reading', label: 'Reading' },
              { id: 'presenter', label: 'Presenter' },
              { id: 'smartboard', label: 'Smart Board' },
              { id: 'edit', label: 'Edit Mode' },
            ] as const
          ).map((m) => (
            <button
              key={m.id}
              type="button"
              className="sf-segmented-btn"
              aria-pressed={mode === m.id}
              onClick={() => onChangeMode(m.id)}
            >
              {m.label}
            </button>
          ))}
        </div>

        <div className="sf-no-drag" style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          <button
            type="button"
            className="sf-btn sf-icon-btn"
            data-tour-id="tour-display-manager"
            onClick={onOpenDisplays}
            title="Display Manager (Laptop + Smart Board + Projector)"
          >
            <Monitor size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
          {onToggleShortcutHints && (
            <button
              type="button"
              className="sf-btn"
              aria-pressed={showShortcutHints}
              style={{ minHeight: 26, padding: '0 8px', fontSize: 11.5 }}
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleShortcutHints();
              }}
              title="Show / Hide Shortcut Badges on Buttons (Shift+H)"
            >
              <span>Keys</span>
            </button>
          )}
          {onToggleTeachingCase && (
            <button
              type="button"
              className="sf-btn"
              data-tour-id="tour-case-btn"
              aria-pressed={teachingCaseOpen}
              onClick={onToggleTeachingCase}
              title="Toggle Clinical Teaching Case Organizer"
              style={{
                minHeight: 26,
                padding: '0 8px',
                fontSize: 11.5,
                gap: 4,
                display: 'inline-flex',
                alignItems: 'center',
                border: teachingCaseOpen ? '1px solid var(--accent-primary)' : undefined,
              }}
            >
              <ClipboardList size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>Case</span>
            </button>
          )}
          {onOpenSlideBrowser && (
            <button
              type="button"
              className="sf-btn sf-icon-btn"
              data-tour-id="tour-slide-browser"
              onClick={onOpenSlideBrowser}
              title="Full-Screen Slide Browser (Shift+G)"
              aria-label="Open Full-Screen Slide Browser"
            >
              <LayoutGrid size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>
          )}
          {onOpenSearch && (
            <button
              type="button"
              className="sf-btn sf-icon-btn"
              data-tour-id="tour-search-btn"
              onClick={onOpenSearch}
              title={`Find in Presentation (${formatMenuShortcut({ mod: true, key: 'F' })})`}
              aria-label="Find in presentation"
            >
              <Search size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>
          )}
          {onOpenShortcuts && (
            <button
              type="button"
              className="sf-btn sf-icon-btn"
              onClick={onOpenShortcuts}
              title={`Keyboard Shortcuts & Customize (? / ${formatMenuShortcut({ mod: true, key: '/' })})`}
            >
              <Keyboard size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>
          )}
          {onOpenHelp && (
            <button
              type="button"
              className="sf-btn"
              data-tour-id="tour-help-button"
              style={{ minHeight: 26, padding: '0 8px', fontSize: 11.5, gap: 4, display: 'inline-flex', alignItems: 'center' }}
              onClick={() => onOpenHelp('onboarding')}
              title="Help & Onboarding Center (F1)"
              aria-label="Open Help and Onboarding Center"
            >
              <HelpCircle size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>Help</span>
            </button>
          )}
          <button
            type="button"
            className="sf-btn sf-icon-btn"
            onClick={onToggleTheme}
            title={`Switch to ${theme === 'dark' ? 'Light' : 'Dark'} Theme`}
          >
            <SunMoon size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button type="button" className="sf-btn sf-icon-btn" data-tour-id="tour-settings-btn" onClick={onOpenSettings} title="Settings">
            <Settings size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Main Command & Editing Menu / Toolbar (Hidden in Presenter Mode to avoid clutter) */}
      {(mode !== 'presenter' || (isPresenting && hasPendingEdits)) && (
      <div
        role="toolbar"
        aria-label="Primary actions and editing menus"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 3,
          padding: '4px 12px',
          minHeight: 34,
          background: 'var(--bg-surface)',
          flexWrap: 'wrap',
        }}
      >
        {mode !== 'presenter' && (
          <>
        <span data-tour-id="tour-file-menu" style={{ display: 'inline-flex', alignItems: 'center' }}>
          <DropdownMenu label="File" items={fileMenuItems} />
        </span>
        {mode === 'edit' && (
          <>
            <DropdownMenu label="Insert" items={insertMenuItems} />
            <DropdownMenu label="Format" items={formatMenuItems} />
            <DropdownMenu label="Arrange" items={arrangeMenuItems} />
          </>
        )}
        <span data-tour-id="tour-view-menu" style={{ display: 'inline-flex', alignItems: 'center' }}>
          <DropdownMenu label="View" items={viewMenuItems} />
        </span>
        {onOpenHelp && <DropdownMenu label="Help" items={helpMenuItems} />}

        <span role="separator" aria-orientation="vertical" className="sf-divider-v" />

        <button type="button" className="sf-btn sf-icon-btn" onClick={onNewDeck} title="New Presentation">
          <FilePlus size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <button type="button" className="sf-btn sf-icon-btn" data-tour-id="tour-open-file" onClick={onOpenFile} title="Open PPTX, PPSX, PPTM, PPT, or PDF">
          <FolderOpen size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <button type="button" className="sf-btn sf-icon-btn" data-tour-id="tour-export-btn" onClick={onOpenExport} title="Export PDF / PNG / JPEG">
          <Download size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <button type="button" className="sf-btn sf-icon-btn" onClick={onPrint} title="Print Presentation">
          <Printer size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>

        {onTogglePanelsHidden && (
          <button
            type="button"
            className="sf-btn"
            data-tour-id="tour-full-canvas"
            aria-pressed={panelsHidden}
            onClick={onTogglePanelsHidden}
            title="Toggle Full-Screen Canvas / Hide Sidebars (F)"
          >
            <PanelLeft size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{panelsHidden ? 'Show Panels' : 'Full Canvas'}</span>
          </button>
        )}
        {mode !== 'edit' && onToggleSplitView && (
          <button
            type="button"
            className="sf-btn"
            data-tour-id="tour-split-view"
            aria-pressed={splitViewActive}
            onClick={onToggleSplitView}
            title="Toggle 1x2 Split View"
          >
            <Columns2 size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>Split View</span>
          </button>
        )}
        {controlsModes &&
          onApplyControlsPreset &&
          onPatchControlsModes &&
          onResetControlsDefaults &&
          onImportControlsModes &&
          onTogglePanelsHidden &&
          onToggleSplitView &&
          onSwapSplitPanes &&
          onResetActivePaneZoom &&
          onToggleZoomOverview &&
          onClearQuickOverlay &&
          onNotify && (
            <ControlsModesPopover
              state={controlsModes}
              onApplyPreset={onApplyControlsPreset}
              onPatchState={onPatchControlsModes}
              onResetDefaults={onResetControlsDefaults}
              onImportState={onImportControlsModes}
              onToggleCollapsePanels={onTogglePanelsHidden}
              onToggleSplitView={onToggleSplitView}
              onSwapSplitPanes={onSwapSplitPanes}
              onResetActivePaneZoom={onResetActivePaneZoom}
              onToggleZoomOverview={onToggleZoomOverview}
              onClearQuickOverlay={onClearQuickOverlay}
              onNotify={onNotify}
            />
          )}
        {mode !== 'edit' && (
          <>
            <span role="separator" aria-orientation="vertical" className="sf-divider-v" />
            {onToggleToolbarVisible && (
              <button
                type="button"
                className="sf-btn"
                data-tour-id="tour-tools-toggle"
                aria-pressed={toolbarVisible}
                onClick={onToggleToolbarVisible}
                title="Show / Hide Floating Tools Dock (T)"
              >
                <SlidersHorizontal size={14} strokeWidth={1.75} aria-hidden="true" />
                <span>Tools</span>
              </button>
            )}
            <button type="button" className="sf-btn sf-btn-primary" data-tour-id="tour-start-presenter" onClick={() => onChangeMode('presenter')}>
              <Play size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>Start Presenter</span>
            </button>
          </>
        )}
        {isPresenting && onToggleMirrorMode && (
          <button
            type="button"
            className="sf-btn"
            aria-pressed={mirrorMode}
            onClick={onToggleMirrorMode}
            title="Mirror Zoom & Pan live onto Audience Display"
          >
            <Monitor size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>{mirrorMode ? 'Mirror Zoom: On' : 'Mirror Zoom: Off'}</span>
          </button>
        )}

        {mode === 'edit' && (
          <>
            <span role="separator" aria-orientation="vertical" className="sf-divider-v" />
            <button type="button" className="sf-btn" onClick={onSave} title="Save">
              <Save size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>Save</span>
            </button>
            <button
              type="button"
              className="sf-btn sf-icon-btn"
              disabled={!canUndo}
              onClick={onUndo}
              title={
                undoLabel
                  ? `Undo: ${undoLabel} (${formatMenuShortcut({ mod: true, key: 'Z' })})`
                  : `Undo (${formatMenuShortcut({ mod: true, key: 'Z' })})`
              }
            >
              <Undo2 size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="sf-btn sf-icon-btn"
              disabled={!canRedo}
              onClick={onRedo}
              title={
                redoLabel
                  ? `Redo: ${redoLabel} (${formatMenuShortcut({ mod: true, shift: true, key: 'Z' })})`
                  : `Redo (${formatMenuShortcut({ mod: true, shift: true, key: 'Z' })})`
              }
            >
              <Redo2 size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>

            <span role="separator" aria-orientation="vertical" className="sf-divider-v" />

            <button
              type="button"
              className="sf-btn sf-icon-btn"
              aria-pressed={editTool === 'select'}
              onClick={() => onSetEditTool('select')}
              title="Select & Transform"
            >
              <MousePointer size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="sf-btn sf-icon-btn"
              aria-pressed={editTool === 'pan'}
              onClick={() => onSetEditTool('pan')}
              title="Pan Canvas (Space+Drag)"
            >
              <Hand size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>

            <span role="separator" aria-orientation="vertical" className="sf-divider-v" />

            <button type="button" className="sf-btn" onClick={onInsertTextBox} title="Insert Text Box">
              <Type size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>Text</span>
            </button>
            <button type="button" className="sf-btn" onClick={onInsertImage} title="Insert Image">
              <Image size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>Image</span>
            </button>
            <button type="button" className="sf-btn sf-icon-btn" onClick={() => onInsertShape('rect')} title="Insert Rectangle">
              <Square size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>
            <button type="button" className="sf-btn sf-icon-btn" onClick={() => onInsertShape('circle')} title="Insert Circle">
              <Circle size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>
            <button type="button" className="sf-btn sf-icon-btn" onClick={() => onInsertLine(true, false)} title="Insert Arrow">
              <ArrowRight size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="sf-btn sf-icon-btn"
              aria-pressed={editTool === 'freeform'}
              onClick={() => onSetEditTool(editTool === 'freeform' ? 'select' : 'freeform')}
              title="Draw Freeform Shape"
            >
              <PenTool size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="sf-btn"
              aria-pressed={gridSettings.showGrid}
              onClick={() => onUpdateGridSettings({ showGrid: !gridSettings.showGrid })}
              title="Toggle Grid"
            >
              <Grid size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>Grid</span>
            </button>
          </>
        )}
          </>
        )}

        {isPresenting && hasPendingEdits && (
          <div
            style={{
              marginLeft: 'auto',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '2px 8px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--accent-amber-bg)',
              border: '1px solid var(--accent-amber-border)',
            }}
          >
            <Sparkles size={12} color="var(--accent-amber)" aria-hidden="true" />
            <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--accent-amber)' }}>Unpushed Edits</span>
            <button type="button" className="sf-btn" style={{ padding: '1px 7px', minHeight: 22 }} onClick={onPreviewLiveChanges}>
              Preview
            </button>
            <button
              type="button"
              className="sf-btn sf-btn-primary"
              style={{ padding: '1px 7px', minHeight: 22 }}
              onClick={onApplyLiveChangesToAudience}
            >
              <RefreshCw size={11} aria-hidden="true" />
              <span>Push Live</span>
            </button>
          </div>
        )}
      </div>
      )}
    </header>
  );
};
