import type { AnnotationTool } from './documentModel';
import { clampToolboxPosition, type ToolboxPlacementState } from '../engine/ui/toolboxLayout';

export type MedicalTouchMode = 'navigate' | 'ink' | 'wl-drag' | 'slice-scrub' | 'touch-lock';
export type ReachDockPreset = 'bottom' | 'left' | 'right' | 'floating';
export type PalmStylusPolicy =
  | 'auto'
  | 'stylus-ink-finger-pan'
  | 'touch-and-stylus'
  | 'strict-stylus-only';

export const MEDICAL_TOUCH_MODE_LABELS: Record<MedicalTouchMode, string> = {
  navigate: 'Navigate (Pan & Pinch)',
  ink: 'Single-Finger Ink',
  'wl-drag': 'Touch Window / Level Drag',
  'slice-scrub': 'Slice / Cine Scrub',
  'touch-lock': 'Touch Lock (Stylus Only)',
};

export const REACH_DOCK_PRESET_LABELS: Record<ReachDockPreset, string> = {
  bottom: 'Bottom Reach Bar',
  left: 'Lower-Left Edge',
  right: 'Lower-Right Edge',
  floating: 'Floating Lower Stage',
};

export const PALM_STYLUS_POLICY_LABELS: Record<PalmStylusPolicy, string> = {
  auto: 'Auto (Smart Stylus & Palm Filter)',
  'stylus-ink-finger-pan': 'Stylus Ink · Finger Pan',
  'touch-and-stylus': 'Touch & Stylus Both Draw',
  'strict-stylus-only': 'Strict Stylus Only (Ignore Finger)',
};

export interface SmartBoardPointerBehaviorInput {
  pointerType: 'mouse' | 'touch' | 'pen' | string;
  buttons: number;
  button: number;
  rawTool: AnnotationTool;
  medicalTouchMode?: MedicalTouchMode;
  palmStylusPolicy?: PalmStylusPolicy;
  touchLock?: boolean;
  penAutoInk?: boolean;
  stylusOnlyInk?: boolean;
}

export interface SmartBoardPointerBehaviorResult {
  action: 'tool' | 'pan' | 'windowLevel' | 'sliceScrub' | 'ignore';
  effectiveTool: AnnotationTool;
  reason:
    | 'stylus-eraser'
    | 'touch-lock'
    | 'strict-stylus-only'
    | 'medical-wl-drag'
    | 'medical-slice-scrub'
    | 'stylus-ink-finger-pan'
    | 'medical-single-finger-ink'
    | 'pen-auto-ink'
    | 'default';
}

export function resolveSmartBoardPointerBehavior(
  input: SmartBoardPointerBehaviorInput
): SmartBoardPointerBehaviorResult {
  const {
    pointerType,
    buttons,
    button,
    rawTool,
    medicalTouchMode = 'navigate',
    palmStylusPolicy = 'auto',
    touchLock = false,
    penAutoInk = true,
    stylusOnlyInk = false,
  } = input;

  // 1. Physical stylus eraser tail always erases immediately
  if (pointerType === 'pen' && ((buttons & 32) !== 0 || button === 5)) {
    return { action: 'tool', effectiveTool: 'eraser', reason: 'stylus-eraser' };
  }

  // 2. Touch Lock ignores finger touch while stylus & mouse remain active
  if (pointerType === 'touch' && (touchLock || medicalTouchMode === 'touch-lock')) {
    return { action: 'ignore', effectiveTool: 'none', reason: 'touch-lock' };
  }

  // 3. Strict stylus-only rejects all finger touches
  if (pointerType === 'touch' && palmStylusPolicy === 'strict-stylus-only') {
    return { action: 'ignore', effectiveTool: 'none', reason: 'strict-stylus-only' };
  }

  // 4. Touch / primary-click W/L drag mode
  if (medicalTouchMode === 'wl-drag' && (pointerType === 'touch' || (pointerType === 'mouse' && button === 0))) {
    return { action: 'windowLevel', effectiveTool: 'none', reason: 'medical-wl-drag' };
  }

  // 5. Touch / primary-click Slice / Cine scrub mode
  if (medicalTouchMode === 'slice-scrub' && (pointerType === 'touch' || (pointerType === 'mouse' && button === 0))) {
    return { action: 'sliceScrub', effectiveTool: 'none', reason: 'medical-slice-scrub' };
  }

  // 6. Configurable Stylus-Ink / Finger-Pan separation (respects explicit 'touch-and-stylus' override)
  const fingerShouldPan =
    pointerType === 'touch' &&
    (rawTool === 'pen' || rawTool === 'highlighter') &&
    (palmStylusPolicy === 'stylus-ink-finger-pan' ||
      (palmStylusPolicy === 'auto' && stylusOnlyInk));
  if (fingerShouldPan) {
    return { action: 'pan', effectiveTool: 'pan', reason: 'stylus-ink-finger-pan' };
  }

  // 7. Single-finger Medical Ink mode allows finger annotation without pre-picking Pen tool
  if (medicalTouchMode === 'ink' && pointerType === 'touch') {
    const toolForFinger: AnnotationTool =
      rawTool === 'none' || rawTool === 'pan' ? 'pen' : rawTool;
    return { action: 'tool', effectiveTool: toolForFinger, reason: 'medical-single-finger-ink' };
  }

  // 8. Stylus Pen Auto-Ink when active tool is navigate/pan
  if (pointerType === 'pen' && (rawTool === 'none' || rawTool === 'pan') && penAutoInk) {
    return { action: 'tool', effectiveTool: 'pen', reason: 'pen-auto-ink' };
  }

  return {
    action: rawTool === 'none' || rawTool === 'pan' ? 'pan' : 'tool',
    effectiveTool: rawTool,
    reason: 'default',
  };
}

export function computeReachDockPlacement(
  preset: ReachDockPreset,
  viewport: { width: number; height: number },
  dockSize?: { width?: number; height?: number }
): ToolboxPlacementState {
  const vw = Math.max(320, viewport.width);
  const vh = Math.max(240, viewport.height);
  const isVertical = preset === 'left' || preset === 'right';
  const width = Math.max(56, dockSize?.width ?? (isVertical ? 84 : Math.min(720, vw - 40)));
  const height = Math.max(44, dockSize?.height ?? (isVertical ? Math.min(440, Math.round(vh * 0.5)) : 56));

  let rawX = Math.round((vw - width) / 2);
  let rawY = vh - height - 18;
  let snappedEdge: ToolboxPlacementState['snappedEdge'] = 'bottom';

  if (preset === 'left') {
    rawX = 12;
    rawY = Math.max(76, Math.round(vh * 0.44));
    snappedEdge = 'left';
  } else if (preset === 'right') {
    rawX = vw - width - 12;
    rawY = Math.max(76, Math.round(vh * 0.44));
    snappedEdge = 'right';
  } else if (preset === 'floating') {
    rawX = Math.round((vw - width) / 2);
    rawY = Math.max(96, vh - height - 86);
    snappedEdge = 'free';
  }

  const clamped = clampToolboxPosition({ x: rawX, y: rawY }, { width, height }, { width: vw, height: vh }, 10);
  return {
    x: clamped.x,
    y: clamped.y,
    orientation: isVertical ? 'vertical' : 'horizontal',
    compact: false,
    snappedEdge,
  };
}

export function computeSliceScrubSteps(
  accumulatedDyPx: number,
  stepThresholdPx = 28
): { deltaSlides: number; remainingDyPx: number } {
  const step = Math.max(4, stepThresholdPx);
  const rawSteps =
    accumulatedDyPx >= 0
      ? Math.floor(accumulatedDyPx / step)
      : Math.ceil(accumulatedDyPx / step);
  const deltaSlides = rawSteps === 0 ? 0 : rawSteps;
  const rem = accumulatedDyPx - deltaSlides * step;
  return {
    deltaSlides,
    remainingDyPx: Math.abs(rem) < 1e-9 ? 0 : rem,
  };
}
