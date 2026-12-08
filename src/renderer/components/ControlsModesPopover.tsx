import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Check,
  Columns2,
  Copy,
  Download,
  Eraser,
  Maximize2,
  Monitor,
  Mouse,
  PanelLeftClose,
  PanelLeftOpen,
  Presentation,
  RotateCcw,
  ScanSearch,
  SlidersHorizontal,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import {
  CONTROL_MODE_PRESETS,
  CONTROL_MODE_PRESET_LABELS,
  MAIN_WHEEL_ACTION_LABELS,
  MOUSE_BUTTON_ACTION_LABELS,
  SIDE_WHEEL_ACTION_LABELS,
  parseControlsModesJson,
  serializeControlsModesJson,
  type ControlModePresetId,
  type ControlsModesPatch,
  type ControlsModesState,
  type EditableControlModePresetId,
  type MainWheelAction,
  type MouseButtonAction,
  type QuickDockPosition,
  type QuickOverlayMode,
  type SideWheelAction,
} from '@shared/controlsModes';

export interface ControlsModesPopoverProps {
  state: ControlsModesState;
  onApplyPreset: (preset: EditableControlModePresetId) => void;
  onPatchState: (patch: ControlsModesPatch) => void;
  onResetDefaults: () => void;
  onImportState: (next: ControlsModesState) => void;
  onToggleCollapsePanels: () => void;
  onToggleSplitView: () => void;
  onSwapSplitPanes: () => void;
  onResetActivePaneZoom: () => void;
  onToggleZoomOverview: () => void;
  onClearQuickOverlay: () => void;
  onNotify: (msg: string) => void;
}

type PopoverTabId = 'mouse' | 'smartBoard' | 'workspace';

const OVERLAY_SWATCHES = ['#EF4444', '#3B82F6', '#10B981', '#F59E0B', '#A855F7'];

interface ToggleRowProps {
  label: string;
  description?: string;
  checked: boolean;
  onToggle: (next: boolean) => void;
}

const ToggleRow: React.FC<ToggleRowProps> = ({ label, description, checked, onToggle }) => (
  <div
    style={{
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
      padding: '5px 0',
    }}
  >
    <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
      <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-primary)' }}>{label}</span>
      {description && (
        <span style={{ fontSize: 10.5, color: 'var(--text-muted)', lineHeight: 1.3 }}>{description}</span>
      )}
    </div>
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="sf-toggle-switch"
      onClick={() => onToggle(!checked)}
    >
      <span className="sf-toggle-thumb" />
    </button>
  </div>
);

export const ControlsModesPopover: React.FC<ControlsModesPopoverProps> = ({
  state,
  onApplyPreset,
  onPatchState,
  onResetDefaults,
  onImportState,
  onToggleCollapsePanels,
  onToggleSplitView,
  onSwapSplitPanes,
  onResetActivePaneZoom,
  onToggleZoomOverview,
  onClearQuickOverlay,
  onNotify,
}) => {
  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<PopoverTabId>('mouse');
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [copiedJson, setCopiedJson] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number }>({ top: 76, left: 16 });

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const reposition = useCallback(() => {
    const trig = triggerRef.current;
    if (!trig) return;
    const rect = trig.getBoundingClientRect();
    const panelWidth = Math.min(436, Math.max(300, window.innerWidth - 16));
    const left = Math.max(8, Math.min(window.innerWidth - panelWidth - 8, rect.left));
    const top = Math.max(8, Math.min(window.innerHeight - 160, rect.bottom + 6));
    setCoords({ top, left });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    reposition();
  }, [open, reposition]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', reposition);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', reposition);
    };
  }, [open, reposition]);

  const presetBadgeLabel =
    state.activePreset === 'custom'
      ? 'Custom'
      : CONTROL_MODE_PRESETS[state.activePreset].shortLabel;

  const handleCopyJson = async () => {
    const json = serializeControlsModesJson(state);
    try {
      await navigator.clipboard.writeText(json);
      setCopiedJson(true);
      onNotify('Controls & Modes settings JSON copied to clipboard.');
      window.setTimeout(() => setCopiedJson(false), 1800);
    } catch {
      setImportOpen(true);
      setImportText(json);
      setImportError(null);
      onNotify('Copy failed directly — settings JSON opened below for manual copy.');
    }
  };

  const handleExportFile = () => {
    const json = serializeControlsModesJson(state);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'slideflow-controls-profile.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    onNotify('Exported slideflow-controls-profile.json');
  };

  const handleApplyImportedText = (rawText: string) => {
    const parsed = parseControlsModesJson(rawText);
    if (!parsed.ok) {
      setImportError(parsed.error);
      return;
    }
    onImportState(parsed.state);
    setImportError(null);
    setImportOpen(false);
    setImportText('');
    onNotify(`Imported Controls & Modes (${CONTROL_MODE_PRESET_LABELS[parsed.state.activePreset]})`);
  };

  const handlePresetClick = (preset: EditableControlModePresetId) => {
    onApplyPreset(preset);
    if (preset === 'smartBoard') {
      setActiveTab('smartBoard');
    } else if (preset === 'proMouse') {
      setActiveTab('mouse');
    }
  };

  const renderMouseButtonSelect = (
    label: string,
    value: MouseButtonAction,
    onChange: (next: MouseButtonAction) => void,
    hint?: string
  ) => (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
        <span style={{ fontSize: 11.5, fontWeight: 500, color: 'var(--text-secondary)' }}>{label}</span>
        {hint && <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>{hint}</span>}
      </div>
      <select
        className="sf-select"
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value as MouseButtonAction)}
        style={{ width: '100%' }}
      >
        {(Object.keys(MOUSE_BUTTON_ACTION_LABELS) as MouseButtonAction[]).map((act) => (
          <option key={act} value={act}>
            {MOUSE_BUTTON_ACTION_LABELS[act]}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="sf-btn sf-btn-outline"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-pressed={open}
        onClick={() => setOpen((v) => !v)}
        title="Customize Mouse Wheel, Extra Buttons, Smart Board Touch & Presets"
        style={{ gap: 6 }}
      >
        <SlidersHorizontal size={14} strokeWidth={1.75} aria-hidden="true" />
        <span>Controls & Modes</span>
        <span
          className={`sf-badge ${
            state.activePreset === 'smartBoard'
              ? 'sf-badge-emerald'
              : state.activePreset === 'proMouse' || state.activePreset === 'custom'
              ? 'sf-badge-primary'
              : ''
          }`}
          style={{ height: 17, fontSize: 10, padding: '0 6px' }}
        >
          {presetBadgeLabel}
        </span>
      </button>

      {open && (
        <div
          ref={panelRef}
          role="dialog"
          aria-label="Controls & Modes Customizer"
          className="sf-popover"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            top: coords.top,
            left: coords.left,
            width: 'min(436px, calc(100vw - 16px))',
            maxHeight: 'min(80vh, 640px)',
            zIndex: 140,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          {/* Header */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '10px 14px',
              borderBottom: '1px solid var(--border-hairline)',
              flexShrink: 0,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <SlidersHorizontal size={14} color="var(--accent-primary)" aria-hidden="true" />
              <span style={{ fontWeight: 600, fontSize: 13 }}>Controls & Modes</span>
              <span className="sf-badge sf-badge-primary">{CONTROL_MODE_PRESET_LABELS[state.activePreset]}</span>
            </div>
            <button
              type="button"
              className="sf-btn sf-icon-btn"
              onClick={() => setOpen(false)}
              aria-label="Close Controls & Modes"
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>

          {/* Quick Presets */}
          <div
            style={{
              padding: '10px 14px',
              borderBottom: '1px solid var(--border-hairline)',
              background: 'var(--bg-surface-2)',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              flexShrink: 0,
            }}
          >
            <span className="sf-section-title">Quick Presets (One-Click)</span>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 6 }}>
              {(
                [
                  { id: 'laptop', icon: Monitor, title: 'Laptop (Standard Mouse)' },
                  { id: 'proMouse', icon: Mouse, title: 'Pro Mouse (Thumb & Side)' },
                  { id: 'smartBoard', icon: Presentation, title: 'Smart Board (Touch)' },
                ] as const
              ).map((p) => {
                const Icon = p.icon;
                const active = state.activePreset === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={`sf-btn ${active ? 'sf-btn-primary' : 'sf-btn-outline'}`}
                    aria-pressed={active}
                    onClick={() => handlePresetClick(p.id)}
                    style={{ justifyContent: 'flex-start', padding: '5px 8px', fontSize: 11.5 }}
                  >
                    <Icon size={13} aria-hidden="true" />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.title}</span>
                  </button>
                );
              })}
              <div
                aria-label="Custom preset indicator"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '5px 8px',
                  borderRadius: 'var(--radius-sm)',
                  border: `1px solid ${state.activePreset === 'custom' ? 'var(--accent-primary-border)' : 'var(--border-hairline)'}`,
                  background: state.activePreset === 'custom' ? 'var(--bg-active)' : 'var(--bg-surface)',
                  color: state.activePreset === 'custom' ? 'var(--accent-primary)' : 'var(--text-muted)',
                  fontSize: 11.5,
                  fontWeight: 500,
                }}
              >
                <Sparkles size={13} aria-hidden="true" />
                <span>Custom {state.activePreset === 'custom' ? '(Active)' : '(Auto)'}</span>
              </div>
            </div>
          </div>

          {/* Section Tabs */}
          <div style={{ padding: '8px 14px 4px', flexShrink: 0 }}>
            <div className="sf-segmented" style={{ width: '100%', display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)' }}>
              {(
                [
                  { id: 'mouse', label: 'Mouse & Wheel' },
                  { id: 'smartBoard', label: 'Smart Board' },
                  { id: 'workspace', label: 'Workspace' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  className="sf-segmented-btn"
                  aria-pressed={activeTab === tab.id}
                  onClick={() => setActiveTab(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {/* Scrollable Body */}
          <div
            className="sf-scroll"
            style={{
              flex: 1,
              minHeight: 0,
              padding: '8px 14px 12px',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            {activeTab === 'mouse' && (
              <>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <span style={{ fontSize: 11.5, fontWeight: 500, color: 'var(--text-secondary)' }}>
                    Main Scroll Wheel (deltaY)
                  </span>
                  <select
                    className="sf-select"
                    aria-label="Main Scroll Wheel"
                    value={state.mouse.mainWheelAction}
                    onChange={(e) =>
                      onPatchState({ mouse: { mainWheelAction: e.target.value as MainWheelAction } })
                    }
                    style={{ width: '100%' }}
                  >
                    {(Object.keys(MAIN_WHEEL_ACTION_LABELS) as MainWheelAction[]).map((k) => (
                      <option key={k} value={k}>
                        {MAIN_WHEEL_ACTION_LABELS[k]}
                      </option>
                    ))}
                  </select>
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <span style={{ fontSize: 11.5, fontWeight: 500, color: 'var(--text-secondary)' }}>
                    Side / Thumb Wheel (deltaX or Shift+Wheel)
                  </span>
                  <select
                    className="sf-select"
                    aria-label="Side or Thumb Wheel"
                    value={state.mouse.sideWheelAction}
                    onChange={(e) =>
                      onPatchState({ mouse: { sideWheelAction: e.target.value as SideWheelAction } })
                    }
                    style={{ width: '100%' }}
                  >
                    {(Object.keys(SIDE_WHEEL_ACTION_LABELS) as SideWheelAction[]).map((k) => (
                      <option key={k} value={k}>
                        {SIDE_WHEEL_ACTION_LABELS[k]}
                      </option>
                    ))}
                  </select>
                </label>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 8 }}>
                  {renderMouseButtonSelect(
                    'Mouse4 / Back (Button 3)',
                    state.mouse.mouse4Action,
                    (mouse4Action) => onPatchState({ mouse: { mouse4Action } })
                  )}
                  {renderMouseButtonSelect(
                    'Mouse5 / Forward (Button 4)',
                    state.mouse.mouse5Action,
                    (mouse5Action) => onPatchState({ mouse: { mouse5Action } })
                  )}
                  {renderMouseButtonSelect(
                    'Middle Click (Button 1)',
                    state.mouse.middleClickAction,
                    (middleClickAction) => onPatchState({ mouse: { middleClickAction } }),
                    'None keeps middle-drag pan'
                  )}
                </div>

                <div
                  style={{
                    borderTop: '1px solid var(--border-hairline)',
                    paddingTop: 6,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                  }}
                >
                  <ToggleRow
                    label="Invert Main Wheel"
                    checked={state.mouse.invertMainWheel}
                    onToggle={(invertMainWheel) => onPatchState({ mouse: { invertMainWheel } })}
                  />
                  <ToggleRow
                    label="Invert Side Wheel"
                    checked={state.mouse.invertSideWheel}
                    onToggle={(invertSideWheel) => onPatchState({ mouse: { invertSideWheel } })}
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
                      <span style={{ color: 'var(--text-secondary)' }}>Pan Sensitivity</span>
                      <span className="sf-tabular" style={{ fontWeight: 600 }}>
                        {state.mouse.panSensitivity.toFixed(2)}×
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.4}
                      max={2.5}
                      step={0.05}
                      value={state.mouse.panSensitivity}
                      aria-label="Pan sensitivity"
                      onChange={(e) => onPatchState({ mouse: { panSensitivity: Number(e.target.value) } })}
                    />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
                      <span style={{ color: 'var(--text-secondary)' }}>Zoom Sensitivity</span>
                      <span className="sf-tabular" style={{ fontWeight: 600 }}>
                        {state.mouse.zoomSensitivity.toFixed(2)}×
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.4}
                      max={2.5}
                      step={0.05}
                      value={state.mouse.zoomSensitivity}
                      aria-label="Zoom sensitivity"
                      onChange={(e) => onPatchState({ mouse: { zoomSensitivity: Number(e.target.value) } })}
                    />
                  </label>
                </div>
              </>
            )}

            {activeTab === 'smartBoard' && (
              <>
                <ToggleRow
                  label="Touch Gestures (Pinch-Zoom & Pan)"
                  description="Two-finger pinch anchored at midpoint + single-finger zoomed pan"
                  checked={state.smartBoard.touchGesturesEnabled}
                  onToggle={(touchGesturesEnabled) => onPatchState({ smartBoard: { touchGesturesEnabled } })}
                />
                <ToggleRow
                  label="Swipe Left/Right to Switch Slides (at 1x)"
                  description="Turn OFF to strictly prevent accidental slide turns while panning"
                  checked={state.smartBoard.swipeToSwitchAt1x}
                  onToggle={(swipeToSwitchAt1x) => onPatchState({ smartBoard: { swipeToSwitchAt1x } })}
                />
                <ToggleRow
                  label="Edge Tap Zones (at 1x)"
                  description="Translucent left/right edge chevrons for one-tap slide changes"
                  checked={state.smartBoard.edgeTapZones}
                  onToggle={(edgeTapZones) => onPatchState({ smartBoard: { edgeTapZones } })}
                />

                <div
                  style={{
                    borderTop: '1px solid var(--border-hairline)',
                    paddingTop: 6,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <ToggleRow
                    label="Floating / Dockable Quick Dock"
                    description="Ergonomic >= 48px control pill on Bottom, Left, Right, or Free position"
                    checked={state.smartBoard.quickDockEnabled}
                    onToggle={(quickDockEnabled) => onPatchState({ smartBoard: { quickDockEnabled } })}
                  />
                  {state.smartBoard.quickDockEnabled && (
                    <div className="sf-segmented" style={{ width: '100%', display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)' }}>
                      {(['bottom', 'left', 'right', 'free'] as QuickDockPosition[]).map((pos) => (
                        <button
                          key={pos}
                          type="button"
                          className="sf-segmented-btn"
                          aria-pressed={state.smartBoard.quickDockPosition === pos}
                          onClick={() => onPatchState({ smartBoard: { quickDockPosition: pos } })}
                          style={{ textTransform: 'capitalize' }}
                        >
                          {pos}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <ToggleRow
                  label="Large Touch UI Mode (>= 44-48px targets)"
                  description="Expands toolbar buttons, Split divider grab zone (24px), and tap feedback"
                  checked={state.smartBoard.largeTouchUi}
                  onToggle={(largeTouchUi) => onPatchState({ smartBoard: { largeTouchUi } })}
                />

                <div
                  style={{
                    borderTop: '1px solid var(--border-hairline)',
                    paddingTop: 6,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <ToggleRow
                    label="Quick Laser / Annotation Overlay"
                    description="Lightweight fading laser or quick ink directly over zoomed slides"
                    checked={state.smartBoard.quickOverlayEnabled}
                    onToggle={(quickOverlayEnabled) => onPatchState({ smartBoard: { quickOverlayEnabled } })}
                  />
                  {state.smartBoard.quickOverlayEnabled && (
                    <div
                      className="sf-dialog-card"
                      style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                        <div className="sf-segmented">
                          {(['laser', 'pen', 'highlighter'] as QuickOverlayMode[]).map((m) => (
                            <button
                              key={m}
                              type="button"
                              className="sf-segmented-btn"
                              aria-pressed={state.smartBoard.quickOverlayMode === m}
                              onClick={() => onPatchState({ smartBoard: { quickOverlayMode: m } })}
                              style={{ textTransform: 'capitalize' }}
                            >
                              {m}
                            </button>
                          ))}
                        </div>
                        <button
                          type="button"
                          className="sf-btn sf-btn-outline"
                          onClick={onClearQuickOverlay}
                          title="Clear Quick Overlay Ink"
                        >
                          <Eraser size={12} aria-hidden="true" />
                          <span>Clear</span>
                        </button>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Ink Color:</span>
                        {OVERLAY_SWATCHES.map((hex) => (
                          <button
                            key={hex}
                            type="button"
                            aria-label={`Select quick overlay color ${hex}`}
                            onClick={() => onPatchState({ smartBoard: { quickOverlayColor: hex } })}
                            style={{
                              width: 18,
                              height: 18,
                              borderRadius: '50%',
                              background: hex,
                              border:
                                state.smartBoard.quickOverlayColor === hex
                                  ? '2px solid var(--text-primary)'
                                  : '1px solid var(--border-strong)',
                              cursor: 'pointer',
                            }}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                  <ToggleRow
                    label="Stylus Draws While Fingers Pan"
                    description="Active pen draws/points while fingers still pinch-zoom & pan"
                    checked={state.smartBoard.stylusDrawsWhileFingerPans}
                    onToggle={(stylusDrawsWhileFingerPans) =>
                      onPatchState({ smartBoard: { stylusDrawsWhileFingerPans } })
                    }
                  />
                </div>
              </>
            )}

            {activeTab === 'workspace' && (
              <>
                <ToggleRow
                  label="Auto-Collapse Side Panels"
                  description="Collapse thumbnail & inspector drawers when switching to Smart Board preset"
                  checked={state.smartBoard.autoCollapsePanels}
                  onToggle={(autoCollapsePanels) => onPatchState({ smartBoard: { autoCollapsePanels } })}
                />
                <ToggleRow
                  label="Split View (1x2 Compare)"
                  description="Compare two slides side-by-side in the main workspace"
                  checked={state.layout.splitViewActive}
                  onToggle={() => onToggleSplitView()}
                />
                <ToggleRow
                  label="Sync Zoom / Pan Across Split Panes"
                  description="Keep both Split View panes zoomed & centered identically"
                  checked={state.layout.splitSyncZoomPan}
                  onToggle={(splitSyncZoomPan) => onPatchState({ layout: { splitSyncZoomPan } })}
                />

                <div
                  style={{
                    borderTop: '1px solid var(--border-hairline)',
                    paddingTop: 8,
                    display: 'grid',
                    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                    gap: 6,
                  }}
                >
                  <button type="button" className="sf-btn sf-btn-outline" onClick={onToggleCollapsePanels}>
                    {state.layout.panelsCollapsed ? (
                      <PanelLeftOpen size={13} aria-hidden="true" />
                    ) : (
                      <PanelLeftClose size={13} aria-hidden="true" />
                    )}
                    <span>{state.layout.panelsCollapsed ? 'Expand Panels' : 'Collapse Panels'}</span>
                  </button>
                  <button type="button" className="sf-btn sf-btn-outline" onClick={onToggleZoomOverview}>
                    <ScanSearch size={13} aria-hidden="true" />
                    <span>Zoom Overview</span>
                  </button>
                  <button
                    type="button"
                    className="sf-btn sf-btn-outline"
                    disabled={!state.layout.splitViewActive}
                    onClick={onSwapSplitPanes}
                  >
                    <Columns2 size={13} aria-hidden="true" />
                    <span>Swap Panes</span>
                  </button>
                  <button type="button" className="sf-btn sf-btn-outline" onClick={onResetActivePaneZoom}>
                    <Maximize2 size={13} aria-hidden="true" />
                    <span>Reset Pane Zoom</span>
                  </button>
                </div>
              </>
            )}

            {/* Inline JSON Import Drawer */}
            {importOpen && (
              <div
                className="sf-dialog-card"
                style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: 11.5, fontWeight: 600 }}>Import Controls & Modes JSON</span>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button
                      type="button"
                      className="sf-btn"
                      style={{ fontSize: 11, padding: '2px 7px' }}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <Upload size={11} aria-hidden="true" />
                      <span>Choose File</span>
                    </button>
                    <button
                      type="button"
                      className="sf-btn sf-icon-btn"
                      onClick={() => {
                        setImportOpen(false);
                        setImportError(null);
                      }}
                      aria-label="Cancel JSON import"
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </div>
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  style={{ display: 'none' }}
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const text = await file.text();
                    setImportText(text);
                    handleApplyImportedText(text);
                    e.target.value = '';
                  }}
                />
                <textarea
                  className="sf-input sf-scroll"
                  rows={4}
                  placeholder="Paste exported JSON settings here..."
                  value={importText}
                  onChange={(e) => {
                    setImportText(e.target.value);
                    setImportError(null);
                  }}
                  style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: 10.5, resize: 'vertical' }}
                />
                {importError && (
                  <span style={{ fontSize: 11, color: 'var(--accent-red)' }}>{importError}</span>
                )}
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                  <button
                    type="button"
                    className="sf-btn sf-btn-primary"
                    onClick={() => handleApplyImportedText(importText)}
                  >
                    Apply Profile
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Portability & Reset Footer */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 6,
              padding: '8px 14px',
              borderTop: '1px solid var(--border-hairline)',
              background: 'var(--bg-surface-2)',
              flexShrink: 0,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="sf-btn sf-btn-outline"
                onClick={() => void handleCopyJson()}
                title="Copy Controls & Modes JSON to clipboard"
                style={{ fontSize: 11 }}
              >
                {copiedJson ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                <span>{copiedJson ? 'Copied' : 'Copy JSON'}</span>
              </button>
              <button
                type="button"
                className="sf-btn sf-btn-outline"
                onClick={handleExportFile}
                title="Download settings JSON file"
                style={{ fontSize: 11 }}
              >
                <Download size={12} aria-hidden="true" />
                <span>Export</span>
              </button>
              <button
                type="button"
                className="sf-btn sf-btn-outline"
                onClick={() => setImportOpen((v) => !v)}
                aria-pressed={importOpen}
                title="Import JSON profile from clipboard or file"
                style={{ fontSize: 11 }}
              >
                <Upload size={12} aria-hidden="true" />
                <span>Import</span>
              </button>
            </div>
            <button
              type="button"
              className="sf-btn sf-btn-danger"
              onClick={onResetDefaults}
              title="Reset Controls & Modes to Laptop Defaults"
              style={{ fontSize: 11 }}
            >
              <RotateCcw size={12} aria-hidden="true" />
              <span>Reset Defaults</span>
            </button>
          </div>
        </div>
      )}
    </>
  );
};
