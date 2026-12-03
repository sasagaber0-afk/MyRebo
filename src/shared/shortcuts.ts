import { isMacPlatform } from './platform';

export interface ShortcutBinding {
  code: string;
  mod?: boolean;
  shift?: boolean;
  alt?: boolean;
}

export interface ShortcutKeyEventLike {
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  key?: string;
}

export type ShortcutActionId =
  | 'slideNext'
  | 'slidePrev'
  | 'slideFirst'
  | 'slideLast'
  | 'newDeck'
  | 'openFile'
  | 'saveFile'
  | 'findInPresentation'
  | 'zoomIn'
  | 'zoomOut'
  | 'zoomFit'
  | 'zoom100'
  | 'zoom200'
  | 'zoom400'
  | 'toolPan'
  | 'toolSelect'
  | 'toolLaser'
  | 'toolSpotlight'
  | 'toolMagnifier'
  | 'toolFocusCircle'
  | 'toolFocusRect'
  | 'toolFocusFreehand'
  | 'toolRuler'
  | 'toolAngle'
  | 'toolPin'
  | 'toolPen'
  | 'toolHighlighter'
  | 'toolArrow'
  | 'toolEraser'
  | 'toggleBeforeAfter'
  | 'clearAnnotations'
  | 'undo'
  | 'redo'
  | 'pointerSizeDown'
  | 'pointerSizeUp'
  | 'magnifierZoomDown'
  | 'magnifierZoomUp'
  | 'radNormal'
  | 'radLung'
  | 'radBone'
  | 'radBrain'
  | 'radInvert'
  | 'radGrayscale'
  | 'radContrastDown'
  | 'radContrastUp'
  | 'radBrightnessDown'
  | 'radBrightnessUp'
  | 'radReset'
  | 'toggleLeftPanel'
  | 'toggleRightPanel'
  | 'toggleAllPanels'
  | 'openSlideBrowser'
  | 'toggleToolbar'
  | 'toggleShortcutHints'
  | 'toggleFavoriteSlide'
  | 'toggleWhiteboard'
  | 'toggleSplitCompare'
  | 'toggleCinePlay'
  | 'cameraView1'
  | 'cameraView2'
  | 'cameraView3'
  | 'cameraView4'
  | 'saveCameraView1'
  | 'saveCameraView2'
  | 'saveCameraView3'
  | 'saveCameraView4'
  | 'startPresenter'
  | 'outputBlack'
  | 'outputWhite'
  | 'outputFreeze'
  | 'toggleMirror'
  | 'toggleAudienceBox'
  | 'openShortcuts';

export type ShortcutGroup =
  | 'Navigation & Files'
  | 'Zoom & View'
  | 'Tools & Illuminated Shapes'
  | 'Spotlight & Magnifier Size'
  | 'CT / MRI Radiology'
  | 'Panels & Presenter';

export interface ShortcutDefinition {
  id: ShortcutActionId;
  label: string;
  group: ShortcutGroup;
  defaultBinding: ShortcutBinding;
  altBindings?: ShortcutBinding[];
  scope: 'global' | 'present' | 'presenter';
}

export const SHORTCUT_GROUPS_ORDER: ShortcutGroup[] = [
  'Navigation & Files',
  'Zoom & View',
  'Tools & Illuminated Shapes',
  'Spotlight & Magnifier Size',
  'CT / MRI Radiology',
  'Panels & Presenter',
];

export const SHORTCUT_DEFINITIONS: ShortcutDefinition[] = [
  // Navigation & Files
  {
    id: 'slideNext',
    label: 'Next slide (also Space tap)',
    group: 'Navigation & Files',
    defaultBinding: { code: 'ArrowRight' },
    altBindings: [{ code: 'ArrowDown' }, { code: 'PageDown' }],
    scope: 'present',
  },
  {
    id: 'slidePrev',
    label: 'Previous slide',
    group: 'Navigation & Files',
    defaultBinding: { code: 'ArrowLeft' },
    altBindings: [{ code: 'ArrowUp' }, { code: 'PageUp' }],
    scope: 'present',
  },
  {
    id: 'slideFirst',
    label: 'Jump to first slide',
    group: 'Navigation & Files',
    defaultBinding: { code: 'Home' },
    scope: 'present',
  },
  {
    id: 'slideLast',
    label: 'Jump to last slide',
    group: 'Navigation & Files',
    defaultBinding: { code: 'End' },
    scope: 'present',
  },
  {
    id: 'newDeck',
    label: 'New presentation',
    group: 'Navigation & Files',
    defaultBinding: { code: 'KeyN', mod: true },
    scope: 'global',
  },
  {
    id: 'openFile',
    label: 'Open presentation or PDF',
    group: 'Navigation & Files',
    defaultBinding: { code: 'KeyO', mod: true },
    scope: 'global',
  },
  {
    id: 'saveFile',
    label: 'Save presentation',
    group: 'Navigation & Files',
    defaultBinding: { code: 'KeyS', mod: true },
    scope: 'global',
  },
  {
    id: 'findInPresentation',
    label: 'Find in presentation',
    group: 'Navigation & Files',
    defaultBinding: { code: 'KeyF', mod: true },
    scope: 'global',
  },

  // Zoom & View
  {
    id: 'zoomIn',
    label: 'Zoom in at cursor',
    group: 'Zoom & View',
    defaultBinding: { code: 'Equal' },
    altBindings: [{ code: 'NumpadAdd' }, { code: 'Equal', mod: true }, { code: 'NumpadAdd', mod: true }],
    scope: 'global',
  },
  {
    id: 'zoomOut',
    label: 'Zoom out at cursor',
    group: 'Zoom & View',
    defaultBinding: { code: 'Minus' },
    altBindings: [{ code: 'NumpadSubtract' }, { code: 'Minus', mod: true }, { code: 'NumpadSubtract', mod: true }],
    scope: 'global',
  },
  {
    id: 'zoomFit',
    label: 'Fit slide to window',
    group: 'Zoom & View',
    defaultBinding: { code: 'Digit0' },
    altBindings: [{ code: 'Numpad0' }, { code: 'Digit0', mod: true }, { code: 'Numpad0', mod: true }],
    scope: 'global',
  },
  {
    id: 'zoom100',
    label: 'Zoom to 100%',
    group: 'Zoom & View',
    defaultBinding: { code: 'Digit1', mod: true },
    scope: 'global',
  },
  {
    id: 'zoom200',
    label: 'Zoom to 200%',
    group: 'Zoom & View',
    defaultBinding: { code: 'Digit2', mod: true },
    scope: 'global',
  },
  {
    id: 'zoom400',
    label: 'Zoom to 400%',
    group: 'Zoom & View',
    defaultBinding: { code: 'Digit4', mod: true },
    scope: 'global',
  },

  // Tools & Illuminated Shapes
  {
    id: 'toolPan',
    label: 'Pan / Navigate cursor',
    group: 'Tools & Illuminated Shapes',
    defaultBinding: { code: 'KeyV' },
    altBindings: [{ code: 'Escape' }],
    scope: 'present',
  },
  {
    id: 'toolSelect',
    label: 'Annotation Select / Edit cursor',
    group: 'Tools & Illuminated Shapes',
    defaultBinding: { code: 'KeyV', shift: true },
    scope: 'present',
  },
  {
    id: 'toolLaser',
    label: 'Laser pointer',
    group: 'Tools & Illuminated Shapes',
    defaultBinding: { code: 'KeyL' },
    scope: 'present',
  },
  {
    id: 'toolSpotlight',
    label: 'Spotlight circle',
    group: 'Tools & Illuminated Shapes',
    defaultBinding: { code: 'KeyS' },
    scope: 'present',
  },
  {
    id: 'toolMagnifier',
    label: 'Magnifier loupe',
    group: 'Tools & Illuminated Shapes',
    defaultBinding: { code: 'KeyM' },
    scope: 'present',
  },
  {
    id: 'toolFocusCircle',
    label: 'Illuminated Focus Circle (dims outside)',
    group: 'Tools & Illuminated Shapes',
    defaultBinding: { code: 'KeyO' },
    scope: 'present',
  },
  {
    id: 'toolFocusRect',
    label: 'Illuminated Focus Rectangle (dims outside)',
    group: 'Tools & Illuminated Shapes',
    defaultBinding: { code: 'KeyU' },
    scope: 'present',
  },
  {
    id: 'toolFocusFreehand',
    label: 'Illuminated Focus Lasso (custom shape)',
    group: 'Tools & Illuminated Shapes',
    defaultBinding: { code: 'KeyQ' },
    scope: 'present',
  },
  {
    id: 'toolRuler',
    label: 'Calibrated Medical Ruler',
    group: 'Tools & Illuminated Shapes',
    defaultBinding: { code: 'KeyD' },
    scope: 'present',
  },
  {
    id: 'toolAngle',
    label: 'Cobb / Angle Measurement Tool',
    group: 'Tools & Illuminated Shapes',
    defaultBinding: { code: 'KeyX' },
    scope: 'present',
  },
  {
    id: 'toolPin',
    label: 'Anatomical Quiz Pin (click to reveal)',
    group: 'Tools & Illuminated Shapes',
    defaultBinding: { code: 'KeyN' },
    scope: 'present',
  },
  {
    id: 'toggleBeforeAfter',
    label: 'Before / After (Reveal original vs focus/ink)',
    group: 'Tools & Illuminated Shapes',
    defaultBinding: { code: 'Backquote' },
    scope: 'present',
  },
  {
    id: 'toolPen',
    label: 'Freehand pen',
    group: 'Tools & Illuminated Shapes',
    defaultBinding: { code: 'KeyP' },
    scope: 'present',
  },
  {
    id: 'toolHighlighter',
    label: 'Highlighter',
    group: 'Tools & Illuminated Shapes',
    defaultBinding: { code: 'KeyH' },
    scope: 'present',
  },
  {
    id: 'toolArrow',
    label: 'Arrow annotation',
    group: 'Tools & Illuminated Shapes',
    defaultBinding: { code: 'KeyA' },
    scope: 'present',
  },
  {
    id: 'toolEraser',
    label: 'Eraser',
    group: 'Tools & Illuminated Shapes',
    defaultBinding: { code: 'KeyE' },
    scope: 'present',
  },
  {
    id: 'clearAnnotations',
    label: 'Clear all ink & focus shapes on slide',
    group: 'Tools & Illuminated Shapes',
    defaultBinding: { code: 'KeyC' },
    scope: 'present',
  },
  {
    id: 'undo',
    label: 'Undo ink / edit',
    group: 'Tools & Illuminated Shapes',
    defaultBinding: { code: 'KeyZ', mod: true },
    scope: 'global',
  },
  {
    id: 'redo',
    label: 'Redo ink / edit',
    group: 'Tools & Illuminated Shapes',
    defaultBinding: { code: 'KeyZ', mod: true, shift: true },
    altBindings: [{ code: 'KeyY', mod: true }],
    scope: 'global',
  },

  // Spotlight & Magnifier Size
  {
    id: 'pointerSizeDown',
    label: 'Shrink Spotlight / Magnifier / Focus ring',
    group: 'Spotlight & Magnifier Size',
    defaultBinding: { code: 'BracketLeft', shift: true },
    scope: 'present',
  },
  {
    id: 'pointerSizeUp',
    label: 'Enlarge Spotlight / Magnifier / Focus ring',
    group: 'Spotlight & Magnifier Size',
    defaultBinding: { code: 'BracketRight', shift: true },
    scope: 'present',
  },
  {
    id: 'magnifierZoomDown',
    label: 'Decrease Magnifier zoom level',
    group: 'Spotlight & Magnifier Size',
    defaultBinding: { code: 'Minus', shift: true },
    scope: 'present',
  },
  {
    id: 'magnifierZoomUp',
    label: 'Increase Magnifier zoom level',
    group: 'Spotlight & Magnifier Size',
    defaultBinding: { code: 'Equal', shift: true },
    scope: 'present',
  },

  // CT / MRI Radiology
  {
    id: 'radNormal',
    label: 'CT/MRI Normal window preset',
    group: 'CT / MRI Radiology',
    defaultBinding: { code: 'Digit1' },
    scope: 'present',
  },
  {
    id: 'radLung',
    label: 'CT/MRI Lung window preset',
    group: 'CT / MRI Radiology',
    defaultBinding: { code: 'Digit2' },
    scope: 'present',
  },
  {
    id: 'radBone',
    label: 'CT/MRI Bone window preset',
    group: 'CT / MRI Radiology',
    defaultBinding: { code: 'Digit3' },
    scope: 'present',
  },
  {
    id: 'radBrain',
    label: 'CT/MRI Brain window preset',
    group: 'CT / MRI Radiology',
    defaultBinding: { code: 'Digit4' },
    scope: 'present',
  },
  {
    id: 'radInvert',
    label: 'Toggle CT/MRI Invert',
    group: 'CT / MRI Radiology',
    defaultBinding: { code: 'KeyI' },
    scope: 'present',
  },
  {
    id: 'radGrayscale',
    label: 'Toggle CT/MRI Grayscale',
    group: 'CT / MRI Radiology',
    defaultBinding: { code: 'KeyG' },
    scope: 'present',
  },
  {
    id: 'radContrastDown',
    label: 'Decrease Contrast (Window)',
    group: 'CT / MRI Radiology',
    defaultBinding: { code: 'BracketLeft' },
    scope: 'present',
  },
  {
    id: 'radContrastUp',
    label: 'Increase Contrast (Window)',
    group: 'CT / MRI Radiology',
    defaultBinding: { code: 'BracketRight' },
    scope: 'present',
  },
  {
    id: 'radBrightnessDown',
    label: 'Decrease Brightness (Level)',
    group: 'CT / MRI Radiology',
    defaultBinding: { code: 'Semicolon' },
    scope: 'present',
  },
  {
    id: 'radBrightnessUp',
    label: 'Increase Brightness (Level)',
    group: 'CT / MRI Radiology',
    defaultBinding: { code: 'Quote' },
    scope: 'present',
  },
  {
    id: 'radReset',
    label: 'Reset CT/MRI Filter',
    group: 'CT / MRI Radiology',
    defaultBinding: { code: 'KeyR' },
    scope: 'present',
  },

  // Panels & Presenter
  {
    id: 'toggleLeftPanel',
    label: 'Toggle Left Slides panel',
    group: 'Panels & Presenter',
    defaultBinding: { code: 'Backslash', mod: true },
    scope: 'global',
  },
  {
    id: 'toggleRightPanel',
    label: 'Toggle Right Notes / Inspector panel',
    group: 'Panels & Presenter',
    defaultBinding: { code: 'Backslash', mod: true, shift: true },
    scope: 'global',
  },
  {
    id: 'toggleAllPanels',
    label: 'Full Canvas (Collapse / Expand panels)',
    group: 'Panels & Presenter',
    defaultBinding: { code: 'KeyF' },
    scope: 'global',
  },
  {
    id: 'openSlideBrowser',
    label: 'Open Full-Screen Slide Browser',
    group: 'Panels & Presenter',
    defaultBinding: { code: 'KeyG', shift: true },
    scope: 'global',
  },
  {
    id: 'toggleToolbar',
    label: 'Show / Hide floating tools dock',
    group: 'Panels & Presenter',
    defaultBinding: { code: 'KeyT' },
    scope: 'present',
  },
  {
    id: 'toggleShortcutHints',
    label: 'Show / Hide shortcut badges on buttons',
    group: 'Panels & Presenter',
    defaultBinding: { code: 'KeyH', shift: true },
    scope: 'global',
  },
  {
    id: 'toggleFavoriteSlide',
    label: 'Star / Unstar current slide as Favorite',
    group: 'Panels & Presenter',
    defaultBinding: { code: 'KeyS', shift: true },
    scope: 'global',
  },
  {
    id: 'toggleWhiteboard',
    label: 'Toggle Blank Teaching Whiteboard',
    group: 'Panels & Presenter',
    defaultBinding: { code: 'KeyW', shift: true },
    scope: 'present',
  },
  {
    id: 'toggleSplitCompare',
    label: 'Toggle 1x2 Split Comparison View',
    group: 'Panels & Presenter',
    defaultBinding: { code: 'KeyD', shift: true },
    scope: 'present',
  },
  {
    id: 'toggleCinePlay',
    label: 'Play / Pause Cine Stack Loop',
    group: 'Panels & Presenter',
    defaultBinding: { code: 'KeyC', shift: true },
    scope: 'present',
  },
  {
    id: 'cameraView1',
    label: 'Smooth Jump to Camera Bookmark 1',
    group: 'Zoom & View',
    defaultBinding: { code: 'Digit1', alt: true },
    scope: 'present',
  },
  {
    id: 'cameraView2',
    label: 'Smooth Jump to Camera Bookmark 2',
    group: 'Zoom & View',
    defaultBinding: { code: 'Digit2', alt: true },
    scope: 'present',
  },
  {
    id: 'cameraView3',
    label: 'Smooth Jump to Camera Bookmark 3',
    group: 'Zoom & View',
    defaultBinding: { code: 'Digit3', alt: true },
    scope: 'present',
  },
  {
    id: 'cameraView4',
    label: 'Smooth Jump to Camera Bookmark 4',
    group: 'Zoom & View',
    defaultBinding: { code: 'Digit4', alt: true },
    scope: 'present',
  },
  {
    id: 'saveCameraView1',
    label: 'Save Current View to Bookmark 1',
    group: 'Zoom & View',
    defaultBinding: { code: 'Digit1', alt: true, shift: true },
    scope: 'present',
  },
  {
    id: 'saveCameraView2',
    label: 'Save Current View to Bookmark 2',
    group: 'Zoom & View',
    defaultBinding: { code: 'Digit2', alt: true, shift: true },
    scope: 'present',
  },
  {
    id: 'saveCameraView3',
    label: 'Save Current View to Bookmark 3',
    group: 'Zoom & View',
    defaultBinding: { code: 'Digit3', alt: true, shift: true },
    scope: 'present',
  },
  {
    id: 'saveCameraView4',
    label: 'Save Current View to Bookmark 4',
    group: 'Zoom & View',
    defaultBinding: { code: 'Digit4', alt: true, shift: true },
    scope: 'present',
  },
  {
    id: 'startPresenter',
    label: 'Start Presenter Mode',
    group: 'Panels & Presenter',
    defaultBinding: { code: 'F5' },
    altBindings: [{ code: 'KeyP', shift: true }],
    scope: 'global',
  },
  {
    id: 'outputBlack',
    label: 'Black audience screen',
    group: 'Panels & Presenter',
    defaultBinding: { code: 'KeyB' },
    scope: 'presenter',
  },
  {
    id: 'outputWhite',
    label: 'White audience screen',
    group: 'Panels & Presenter',
    defaultBinding: { code: 'KeyW' },
    scope: 'presenter',
  },
  {
    id: 'outputFreeze',
    label: 'Freeze audience screen',
    group: 'Panels & Presenter',
    defaultBinding: { code: 'KeyK' },
    scope: 'presenter',
  },
  {
    id: 'toggleMirror',
    label: 'Toggle Mirror Zoom to audience',
    group: 'Panels & Presenter',
    defaultBinding: { code: 'KeyM', shift: true },
    scope: 'global',
  },
  {
    id: 'toggleAudienceBox',
    label: 'Show / Hide Dashed Audience Framing Box',
    group: 'Panels & Presenter',
    defaultBinding: { code: 'KeyB', shift: true },
    scope: 'presenter',
  },
  {
    id: 'openShortcuts',
    label: 'Open Keyboard Shortcuts & Customization',
    group: 'Panels & Presenter',
    defaultBinding: { code: 'Slash', mod: true },
    altBindings: [{ code: 'Slash', shift: true }],
    scope: 'global',
  },
];

const DEFINITION_MAP = new Map<ShortcutActionId, ShortcutDefinition>(
  SHORTCUT_DEFINITIONS.map((d) => [d.id, d])
);

export type ResolvedShortcutMap = Record<ShortcutActionId, ShortcutBinding | null>;

export function resolveShortcuts(
  custom?: Partial<Record<ShortcutActionId, ShortcutBinding | null>>
): ResolvedShortcutMap {
  const out = {} as ResolvedShortcutMap;
  for (const def of SHORTCUT_DEFINITIONS) {
    if (custom && Object.prototype.hasOwnProperty.call(custom, def.id)) {
      const val = custom[def.id];
      out[def.id] = val ? { ...val } : null;
    } else {
      out[def.id] = { ...def.defaultBinding };
    }
  }
  return out;
}

export function matchesBinding(e: ShortcutKeyEventLike, binding: ShortcutBinding | null | undefined): boolean {
  if (!binding) return false;
  if (e.code !== binding.code) return false;
  const hasMod = Boolean(e.metaKey || e.ctrlKey);
  if (hasMod !== Boolean(binding.mod)) return false;
  if (Boolean(e.shiftKey) !== Boolean(binding.shift)) return false;
  if (Boolean(e.altKey) !== Boolean(binding.alt)) return false;
  return true;
}

export function matchesAction(
  e: ShortcutKeyEventLike,
  actionId: ShortcutActionId,
  keymap: ResolvedShortcutMap,
  custom?: Partial<Record<ShortcutActionId, ShortcutBinding | null>>
): boolean {
  const binding = keymap[actionId];
  if (binding === null) return false;
  if (matchesBinding(e, binding)) return true;

  // Check default secondary altBindings only when user hasn't explicitly overridden or cleared this action
  const hasCustom = Boolean(custom && Object.prototype.hasOwnProperty.call(custom, actionId));
  if (!hasCustom) {
    const def = DEFINITION_MAP.get(actionId);
    if (def?.altBindings) {
      for (const alt of def.altBindings) {
        if (matchesBinding(e, alt)) return true;
      }
    }
  }
  return false;
}

export function areBindingsEqual(a: ShortcutBinding | null | undefined, b: ShortcutBinding | null | undefined): boolean {
  if (!a || !b) return false;
  return (
    a.code === b.code &&
    Boolean(a.mod) === Boolean(b.mod) &&
    Boolean(a.shift) === Boolean(b.shift) &&
    Boolean(a.alt) === Boolean(b.alt)
  );
}

const MODIFIER_CODES = new Set([
  'ShiftLeft',
  'ShiftRight',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
  'CapsLock',
]);

export function eventToBinding(e: ShortcutKeyEventLike): ShortcutBinding | null {
  if (!e.code || MODIFIER_CODES.has(e.code)) return null;
  const binding: ShortcutBinding = { code: e.code };
  if (e.metaKey || e.ctrlKey) binding.mod = true;
  if (e.shiftKey) binding.shift = true;
  if (e.altKey) binding.alt = true;
  return binding;
}

const CODE_LABELS: Record<string, string> = {
  ArrowRight: '→',
  ArrowLeft: '←',
  ArrowUp: '↑',
  ArrowDown: '↓',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
  Equal: '=',
  Minus: '-',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Slash: '/',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Backquote: '`',
  Space: 'Space',
  Escape: 'Esc',
  Backspace: '⌫',
  Delete: 'Del',
  Enter: '↩',
  Tab: 'Tab',
  Home: 'Home',
  End: 'End',
  NumpadAdd: 'Num+',
  NumpadSubtract: 'Num-',
};

const WIN_CODE_LABELS: Record<string, string> = {
  Backspace: 'Backspace',
  Enter: 'Enter',
};

function formatCodeLabel(code: string, isMac: boolean): string {
  if (!isMac && WIN_CODE_LABELS[code]) return WIN_CODE_LABELS[code];
  if (CODE_LABELS[code]) return CODE_LABELS[code];
  if (code.startsWith('Key') && code.length === 4) return code.slice(3);
  if (code.startsWith('Digit') && code.length === 6) return code.slice(5);
  if (code.startsWith('Numpad') && code.length === 7) return `Num${code.slice(6)}`;
  return code;
}

export function formatShortcut(binding: ShortcutBinding | null | undefined, platform?: string): string {
  if (!binding) return '';
  const isMac = isMacPlatform(platform);
  const label = formatCodeLabel(binding.code, isMac);
  if (isMac) {
    const mods: string[] = [];
    if (binding.mod) mods.push('⌘');
    if (binding.alt) mods.push('⌥');
    if (binding.shift) mods.push('⇧');
    return `${mods.join('')}${label}`;
  }
  const mods: string[] = [];
  if (binding.mod) mods.push('Ctrl');
  if (binding.alt) mods.push('Alt');
  if (binding.shift) mods.push('Shift');
  return mods.length > 0 ? `${mods.join('+')}+${label}` : label;
}
