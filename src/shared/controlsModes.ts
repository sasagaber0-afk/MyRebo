import {
  clampPanToSlide,
  fitSlide,
  fromNormalizedViewport,
  toNormalizedViewport,
  zoomAtPoint,
  type ViewportState,
} from '../engine/zoom/zoomEngine';
import { computeWheelZoomFactor } from './platform';

export const CONTROLS_MODES_STORAGE_KEY = 'slideflow.controlsModes.v1';

export type ControlModePresetId = 'laptop' | 'proMouse' | 'smartBoard' | 'custom';
export type EditableControlModePresetId = Exclude<ControlModePresetId, 'custom'>;

export type MainWheelAction = 'zoom' | 'panVertical' | 'slideNav';
export type SideWheelAction = 'panHorizontal' | 'slideNav' | 'smartHybrid';
export type MouseButtonAction =
  | 'nextSlide'
  | 'prevSlide'
  | 'toggleZoomOverview'
  | 'resetZoom'
  | 'togglePanels'
  | 'toggleSplitView'
  | 'toggleQuickOverlay'
  | 'none';

export type QuickDockPosition = 'bottom' | 'left' | 'right' | 'free';
export type QuickOverlayMode = 'laser' | 'pen' | 'highlighter';

export interface MouseControlsConfig {
  mainWheelAction: MainWheelAction;
  sideWheelAction: SideWheelAction;
  mouse4Action: MouseButtonAction;
  mouse5Action: MouseButtonAction;
  middleClickAction: MouseButtonAction;
  invertMainWheel: boolean;
  invertSideWheel: boolean;
  panSensitivity: number;
  zoomSensitivity: number;
}

export interface SmartBoardControlsConfig {
  touchGesturesEnabled: boolean;
  swipeToSwitchAt1x: boolean;
  edgeTapZones: boolean;
  quickDockEnabled: boolean;
  quickDockPosition: QuickDockPosition;
  quickDockFreePos: { x: number; y: number } | null;
  largeTouchUi: boolean;
  quickOverlayEnabled: boolean;
  quickOverlayMode: QuickOverlayMode;
  quickOverlayColor: string;
  stylusDrawsWhileFingerPans: boolean;
  autoCollapsePanels: boolean;
}

export interface WorkspaceControlsLayout {
  panelsCollapsed: boolean;
  splitViewActive: boolean;
  splitRatio: number;
  splitSyncZoomPan: boolean;
}

export interface ControlsModesState {
  version: 1;
  activePreset: ControlModePresetId;
  mouse: MouseControlsConfig;
  smartBoard: SmartBoardControlsConfig;
  layout: WorkspaceControlsLayout;
}

export interface ControlsModesPatch {
  mouse?: Partial<MouseControlsConfig>;
  smartBoard?: Partial<SmartBoardControlsConfig>;
  layout?: Partial<WorkspaceControlsLayout>;
}

export interface QuickInkStroke {
  id: string;
  mode: 'pen' | 'highlighter';
  color: string;
  widthPt: number;
  points: Array<{ x: number; y: number }>;
}

export interface SavedZoomBookmark {
  centerSlideX: number;
  centerSlideY: number;
  relativeZoom: number;
}

export interface KeyValueStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const CONTROL_MODE_PRESET_LABELS: Record<ControlModePresetId, string> = {
  laptop: 'Laptop (Standard Mouse)',
  proMouse: 'Pro Mouse (Thumb Wheel & Side Buttons)',
  smartBoard: 'Smart Board (Touch & Standing Presenter)',
  custom: 'Custom',
};

export const MOUSE_BUTTON_ACTION_LABELS: Record<MouseButtonAction, string> = {
  nextSlide: 'Next Slide',
  prevSlide: 'Previous Slide',
  toggleZoomOverview: 'Toggle Zoom Overview (Zoom-out / Zoom-in)',
  resetZoom: 'Reset Zoom (1x / Fit)',
  togglePanels: 'Collapse / Expand Panels',
  toggleSplitView: 'Toggle Split View',
  toggleQuickOverlay: 'Toggle Quick Laser / Pen',
  none: 'None',
};

export const MAIN_WHEEL_ACTION_LABELS: Record<MainWheelAction, string> = {
  zoom: 'Zoom In / Out',
  panVertical: 'Vertical Pan',
  slideNav: 'Next / Prev Slide',
};

export const SIDE_WHEEL_ACTION_LABELS: Record<SideWheelAction, string> = {
  panHorizontal: 'Horizontal Pan (Left / Right)',
  slideNav: 'Next / Prev Slide',
  smartHybrid: 'Smart Hybrid (Pan zoomed, Switch slide at 1x)',
};

export const CONTROL_MODE_PRESETS: Record<
  EditableControlModePresetId,
  {
    label: string;
    shortLabel: string;
    mouse: MouseControlsConfig;
    smartBoard: SmartBoardControlsConfig;
  }
> = {
  laptop: {
    label: 'Laptop (Standard Mouse)',
    shortLabel: 'Laptop',
    mouse: {
      mainWheelAction: 'zoom',
      sideWheelAction: 'panHorizontal',
      mouse4Action: 'none',
      mouse5Action: 'none',
      middleClickAction: 'none',
      invertMainWheel: false,
      invertSideWheel: false,
      panSensitivity: 1.0,
      zoomSensitivity: 1.0,
    },
    smartBoard: {
      touchGesturesEnabled: true,
      swipeToSwitchAt1x: false,
      edgeTapZones: false,
      quickDockEnabled: false,
      quickDockPosition: 'bottom',
      quickDockFreePos: null,
      largeTouchUi: false,
      quickOverlayEnabled: false,
      quickOverlayMode: 'laser',
      quickOverlayColor: '#EF4444',
      stylusDrawsWhileFingerPans: true,
      autoCollapsePanels: false,
    },
  },
  proMouse: {
    label: 'Pro Mouse (Thumb Wheel & Side Buttons)',
    shortLabel: 'Pro Mouse',
    mouse: {
      mainWheelAction: 'zoom',
      sideWheelAction: 'smartHybrid',
      mouse4Action: 'prevSlide',
      mouse5Action: 'nextSlide',
      middleClickAction: 'toggleZoomOverview',
      invertMainWheel: false,
      invertSideWheel: false,
      panSensitivity: 1.15,
      zoomSensitivity: 1.1,
    },
    smartBoard: {
      touchGesturesEnabled: true,
      swipeToSwitchAt1x: false,
      edgeTapZones: false,
      quickDockEnabled: false,
      quickDockPosition: 'bottom',
      quickDockFreePos: null,
      largeTouchUi: false,
      quickOverlayEnabled: false,
      quickOverlayMode: 'laser',
      quickOverlayColor: '#EF4444',
      stylusDrawsWhileFingerPans: true,
      autoCollapsePanels: false,
    },
  },
  smartBoard: {
    label: 'Smart Board (Touch & Standing Presenter)',
    shortLabel: 'Smart Board',
    mouse: {
      mainWheelAction: 'zoom',
      sideWheelAction: 'smartHybrid',
      mouse4Action: 'prevSlide',
      mouse5Action: 'nextSlide',
      middleClickAction: 'resetZoom',
      invertMainWheel: false,
      invertSideWheel: false,
      panSensitivity: 1.0,
      zoomSensitivity: 1.0,
    },
    smartBoard: {
      touchGesturesEnabled: true,
      swipeToSwitchAt1x: true,
      edgeTapZones: true,
      quickDockEnabled: true,
      quickDockPosition: 'bottom',
      quickDockFreePos: null,
      largeTouchUi: true,
      quickOverlayEnabled: false,
      quickOverlayMode: 'laser',
      quickOverlayColor: '#EF4444',
      stylusDrawsWhileFingerPans: true,
      autoCollapsePanels: true,
    },
  },
};

const VALID_MAIN_WHEEL = new Set<MainWheelAction>(['zoom', 'panVertical', 'slideNav']);
const VALID_SIDE_WHEEL = new Set<SideWheelAction>(['panHorizontal', 'slideNav', 'smartHybrid']);
const VALID_MOUSE_BUTTON = new Set<MouseButtonAction>([
  'nextSlide',
  'prevSlide',
  'toggleZoomOverview',
  'resetZoom',
  'togglePanels',
  'toggleSplitView',
  'toggleQuickOverlay',
  'none',
]);
const VALID_DOCK_POS = new Set<QuickDockPosition>(['bottom', 'left', 'right', 'free']);
const VALID_OVERLAY_MODE = new Set<QuickOverlayMode>(['laser', 'pen', 'highlighter']);
const VALID_PRESETS = new Set<ControlModePresetId>(['laptop', 'proMouse', 'smartBoard', 'custom']);

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return Math.max(min, Math.min(max, n));
}

function validEnum<T extends string>(v: unknown, allowed: Set<T>, fallback: T): T {
  return typeof v === 'string' && allowed.has(v as T) ? (v as T) : fallback;
}

function validateFreePos(v: unknown): { x: number; y: number } | null {
  if (!v || typeof v !== 'object') return null;
  const raw = v as { x?: unknown; y?: unknown };
  if (typeof raw.x !== 'number' || typeof raw.y !== 'number') return null;
  if (!Number.isFinite(raw.x) || !Number.isFinite(raw.y)) return null;
  return {
    x: Math.max(0, Math.min(10000, Math.round(raw.x))),
    y: Math.max(0, Math.min(10000, Math.round(raw.y))),
  };
}

export function createDefaultControlsModesState(): ControlsModesState {
  const base = CONTROL_MODE_PRESETS.laptop;
  return {
    version: 1,
    activePreset: 'laptop',
    mouse: { ...base.mouse },
    smartBoard: { ...base.smartBoard },
    layout: {
      panelsCollapsed: false,
      splitViewActive: false,
      splitRatio: 0.5,
      splitSyncZoomPan: true,
    },
  };
}

export function validateControlsModesState(raw: unknown): ControlsModesState {
  const d = createDefaultControlsModesState();
  if (!raw || typeof raw !== 'object') return d;
  const src = raw as Partial<ControlsModesState>;
  const rawMouse = (src.mouse && typeof src.mouse === 'object' ? src.mouse : {}) as Partial<MouseControlsConfig>;
  const rawSb = (
    src.smartBoard && typeof src.smartBoard === 'object' ? src.smartBoard : {}
  ) as Partial<SmartBoardControlsConfig>;
  const rawLayout = (
    src.layout && typeof src.layout === 'object' ? src.layout : {}
  ) as Partial<WorkspaceControlsLayout>;

  return {
    version: 1,
    activePreset: validEnum(src.activePreset, VALID_PRESETS, d.activePreset),
    mouse: {
      mainWheelAction: validEnum(rawMouse.mainWheelAction, VALID_MAIN_WHEEL, d.mouse.mainWheelAction),
      sideWheelAction: validEnum(rawMouse.sideWheelAction, VALID_SIDE_WHEEL, d.mouse.sideWheelAction),
      mouse4Action: validEnum(rawMouse.mouse4Action, VALID_MOUSE_BUTTON, d.mouse.mouse4Action),
      mouse5Action: validEnum(rawMouse.mouse5Action, VALID_MOUSE_BUTTON, d.mouse.mouse5Action),
      middleClickAction: validEnum(rawMouse.middleClickAction, VALID_MOUSE_BUTTON, d.mouse.middleClickAction),
      invertMainWheel:
        typeof rawMouse.invertMainWheel === 'boolean' ? rawMouse.invertMainWheel : d.mouse.invertMainWheel,
      invertSideWheel:
        typeof rawMouse.invertSideWheel === 'boolean' ? rawMouse.invertSideWheel : d.mouse.invertSideWheel,
      panSensitivity: clampNum(rawMouse.panSensitivity, 0.4, 2.5, d.mouse.panSensitivity),
      zoomSensitivity: clampNum(rawMouse.zoomSensitivity, 0.4, 2.5, d.mouse.zoomSensitivity),
    },
    smartBoard: {
      touchGesturesEnabled:
        typeof rawSb.touchGesturesEnabled === 'boolean'
          ? rawSb.touchGesturesEnabled
          : d.smartBoard.touchGesturesEnabled,
      swipeToSwitchAt1x:
        typeof rawSb.swipeToSwitchAt1x === 'boolean' ? rawSb.swipeToSwitchAt1x : d.smartBoard.swipeToSwitchAt1x,
      edgeTapZones: typeof rawSb.edgeTapZones === 'boolean' ? rawSb.edgeTapZones : d.smartBoard.edgeTapZones,
      quickDockEnabled:
        typeof rawSb.quickDockEnabled === 'boolean' ? rawSb.quickDockEnabled : d.smartBoard.quickDockEnabled,
      quickDockPosition: validEnum(rawSb.quickDockPosition, VALID_DOCK_POS, d.smartBoard.quickDockPosition),
      quickDockFreePos: validateFreePos(rawSb.quickDockFreePos),
      largeTouchUi: typeof rawSb.largeTouchUi === 'boolean' ? rawSb.largeTouchUi : d.smartBoard.largeTouchUi,
      quickOverlayEnabled:
        typeof rawSb.quickOverlayEnabled === 'boolean'
          ? rawSb.quickOverlayEnabled
          : d.smartBoard.quickOverlayEnabled,
      quickOverlayMode: validEnum(rawSb.quickOverlayMode, VALID_OVERLAY_MODE, d.smartBoard.quickOverlayMode),
      quickOverlayColor:
        typeof rawSb.quickOverlayColor === 'string' && /^#[0-9a-f]{3,8}$/i.test(rawSb.quickOverlayColor.trim())
          ? rawSb.quickOverlayColor.trim()
          : d.smartBoard.quickOverlayColor,
      stylusDrawsWhileFingerPans:
        typeof rawSb.stylusDrawsWhileFingerPans === 'boolean'
          ? rawSb.stylusDrawsWhileFingerPans
          : d.smartBoard.stylusDrawsWhileFingerPans,
      autoCollapsePanels:
        typeof rawSb.autoCollapsePanels === 'boolean' ? rawSb.autoCollapsePanels : d.smartBoard.autoCollapsePanels,
    },
    layout: {
      panelsCollapsed:
        typeof rawLayout.panelsCollapsed === 'boolean' ? rawLayout.panelsCollapsed : d.layout.panelsCollapsed,
      splitViewActive:
        typeof rawLayout.splitViewActive === 'boolean' ? rawLayout.splitViewActive : d.layout.splitViewActive,
      splitRatio: clampNum(rawLayout.splitRatio, 0.2, 0.8, d.layout.splitRatio),
      splitSyncZoomPan:
        typeof rawLayout.splitSyncZoomPan === 'boolean' ? rawLayout.splitSyncZoomPan : d.layout.splitSyncZoomPan,
    },
  };
}

export function applyPresetToState(
  current: ControlsModesState,
  preset: EditableControlModePresetId
): ControlsModesState {
  const def = CONTROL_MODE_PRESETS[preset];
  return validateControlsModesState({
    ...current,
    activePreset: preset,
    mouse: { ...def.mouse },
    smartBoard: {
      ...def.smartBoard,
      quickDockFreePos: current.smartBoard.quickDockFreePos,
    },
    layout: {
      ...current.layout,
      panelsCollapsed: def.smartBoard.autoCollapsePanels ? true : current.layout.panelsCollapsed,
    },
  });
}

export function patchControlsModes(
  current: ControlsModesState,
  patch: ControlsModesPatch
): ControlsModesState {
  const sbKeys = patch.smartBoard ? Object.keys(patch.smartBoard) : [];
  const onlyFreeDragPos = sbKeys.length === 1 && sbKeys[0] === 'quickDockFreePos';
  const modifiesControlOption = Boolean(patch.mouse) || (sbKeys.length > 0 && !onlyFreeDragPos);

  const merged: ControlsModesState = {
    version: 1,
    activePreset: modifiesControlOption ? 'custom' : current.activePreset,
    mouse: patch.mouse ? { ...current.mouse, ...patch.mouse } : { ...current.mouse },
    smartBoard: patch.smartBoard ? { ...current.smartBoard, ...patch.smartBoard } : { ...current.smartBoard },
    layout: patch.layout ? { ...current.layout, ...patch.layout } : { ...current.layout },
  };
  return validateControlsModesState(merged);
}

function getDefaultStorage(): KeyValueStorageLike | undefined {
  return (globalThis as { localStorage?: KeyValueStorageLike }).localStorage;
}

export function loadControlsModesFromStorage(storage = getDefaultStorage()): ControlsModesState {
  if (!storage) return createDefaultControlsModesState();
  try {
    const raw = storage.getItem(CONTROLS_MODES_STORAGE_KEY);
    if (!raw) return createDefaultControlsModesState();
    const parsed: unknown = JSON.parse(raw);
    return validateControlsModesState(parsed);
  } catch {
    return createDefaultControlsModesState();
  }
}

export function saveControlsModesToStorage(
  state: ControlsModesState,
  storage = getDefaultStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(CONTROLS_MODES_STORAGE_KEY, JSON.stringify(validateControlsModesState(state)));
  } catch {
    // Ignore storage quota or private browsing errors cleanly
  }
}

export function serializeControlsModesJson(state: ControlsModesState): string {
  return JSON.stringify(
    {
      app: 'SlideFlow Studio',
      kind: 'controls-modes-profile',
      ...validateControlsModesState(state),
    },
    null,
    2
  );
}

export function parseControlsModesJson(
  json: string
): { ok: true; state: ControlsModesState } | { ok: false; error: string } {
  const trimmed = json.trim();
  if (!trimmed) {
    return { ok: false, error: 'Settings JSON is empty.' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    return {
      ok: false,
      error: `Invalid JSON syntax: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Settings profile must be a JSON object.' };
  }
  const obj = parsed as Record<string, unknown>;
  if (!('mouse' in obj) && !('smartBoard' in obj) && !('activePreset' in obj) && !('layout' in obj)) {
    return { ok: false, error: 'JSON does not match a SlideFlow Controls & Modes profile.' };
  }
  return { ok: true, state: validateControlsModesState(obj) };
}

export function resolveMouseButtonAction(button: number, mouse: MouseControlsConfig): MouseButtonAction {
  if (button === 3) return mouse.mouse4Action;
  if (button === 4) return mouse.mouse5Action;
  if (button === 1) return mouse.middleClickAction;
  return 'none';
}

export type WheelIntent =
  | { kind: 'zoom'; factor: number }
  | { kind: 'pan'; dx: number; dy: number }
  | { kind: 'slide'; delta: 1 | -1; magnitude: number }
  | { kind: 'noop' };

export function resolveWheelIntent(input: {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  isZoomedIn: boolean;
  mouse: MouseControlsConfig;
  platform?: string;
}): WheelIntent {
  const { mouse } = input;
  if (input.ctrlKey || input.metaKey) {
    if (input.deltaY === 0) return { kind: 'noop' };
    const factor = computeWheelZoomFactor({
      deltaY: input.deltaY,
      deltaMode: input.deltaMode,
      ctrlKey: input.ctrlKey,
      metaKey: input.metaKey,
      speed: mouse.zoomSensitivity,
      invertWheelZoom: mouse.invertMainWheel,
      platform: input.platform,
    });
    return { kind: 'zoom', factor };
  }

  const scale = input.deltaMode === 1 ? 16 : input.deltaMode === 2 ? 100 : 1;
  const dxNorm = input.deltaX * scale;
  const dyNorm = input.deltaY * scale;

  const isSideWheel =
    input.shiftKey || (Math.abs(dxNorm) > Math.abs(dyNorm) * 1.15 && Math.abs(dxNorm) > 0);

  if (isSideWheel) {
    const effectiveRaw = input.shiftKey && Math.abs(dxNorm) < Math.abs(dyNorm) ? dyNorm : dxNorm;
    const signedDelta = effectiveRaw * (mouse.invertSideWheel ? -1 : 1);
    if (signedDelta === 0) return { kind: 'noop' };

    if (
      mouse.sideWheelAction === 'slideNav' ||
      (mouse.sideWheelAction === 'smartHybrid' && !input.isZoomedIn)
    ) {
      return {
        kind: 'slide',
        delta: signedDelta > 0 ? 1 : -1,
        magnitude: Math.abs(signedDelta),
      };
    }

    return {
      kind: 'pan',
      dx: -signedDelta * mouse.panSensitivity,
      dy: 0,
    };
  }

  const signedDy = dyNorm * (mouse.invertMainWheel ? -1 : 1);
  if (signedDy === 0 && dxNorm === 0) return { kind: 'noop' };

  if (mouse.mainWheelAction === 'zoom') {
    const clampedDy = Math.max(-60, Math.min(60, signedDy));
    const factor = Math.exp(-clampedDy * 0.0042 * mouse.zoomSensitivity);
    return { kind: 'zoom', factor };
  }

  if (mouse.mainWheelAction === 'slideNav') {
    if (signedDy === 0) return { kind: 'noop' };
    return {
      kind: 'slide',
      delta: signedDy > 0 ? 1 : -1,
      magnitude: Math.abs(signedDy),
    };
  }

  // panVertical
  return {
    kind: 'pan',
    dx: -dxNorm * (mouse.invertSideWheel ? -1 : 1) * mouse.panSensitivity,
    dy: -signedDy * mouse.panSensitivity,
  };
}

/**
 * Toggles between an active zoomed-in detail view and a full-slide overview while
 * preserving a normalized bookmark so the user can bounce right back to the detail spot.
 */
export function computeZoomOverviewToggle(
  currentVp: ViewportState,
  slideWidth: number,
  slideHeight: number,
  saved: SavedZoomBookmark | null,
  focalScreen?: { x: number; y: number }
): {
  nextViewport: ViewportState;
  nextSaved: SavedZoomBookmark | null;
  zoomedOutToOverview: boolean;
} {
  const fitVp = fitSlide(currentVp.viewportWidth, currentVp.viewportHeight, slideWidth, slideHeight, 32);
  if (currentVp.zoom > fitVp.zoom * 1.15) {
    const bookmark = toNormalizedViewport(currentVp, slideWidth, slideHeight, 32);
    return {
      nextViewport: fitVp,
      nextSaved: bookmark,
      zoomedOutToOverview: true,
    };
  }

  if (saved && saved.relativeZoom > 1.15) {
    const restored = clampPanToSlide(
      fromNormalizedViewport(saved, currentVp.viewportWidth, currentVp.viewportHeight, slideWidth, slideHeight, 32),
      slideWidth,
      slideHeight
    );
    return {
      nextViewport: restored,
      nextSaved: null,
      zoomedOutToOverview: false,
    };
  }

  const fx = focalScreen?.x ?? currentVp.viewportWidth / 2;
  const fy = focalScreen?.y ?? currentVp.viewportHeight / 2;
  const targetZoom = Math.max(fitVp.zoom * 2.5, 2.0);
  const zoomedIn = clampPanToSlide(zoomAtPoint(currentVp, targetZoom, fx, fy), slideWidth, slideHeight);
  return {
    nextViewport: zoomedIn,
    nextSaved: null,
    zoomedOutToOverview: false,
  };
}
