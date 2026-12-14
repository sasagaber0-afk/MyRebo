import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AnnotationStore,
  computeAngleDeg,
  computeDistancePt,
  createAnnotationItem,
  DEFAULT_ANNOTATION_SETTINGS,
} from '../src/engine/annotations/annotationEngine';
import { SafeFileWriteError } from '../src/main/platform/safeFileWrite';
import {
  computeWheelZoomFactor,
  formatFileWriteErrorMessage,
  formatMenuShortcut,
  getAltKeyLabel,
  getModKeyLabel,
  getRuntimePlatform,
} from '../src/shared/platform';
import {
  areBindingsEqual,
  eventToBinding,
  formatShortcut,
  matchesAction,
  matchesBinding,
  resolveShortcuts,
} from '../src/shared/shortcuts';

describe('Layout-Independent Editable Shortcuts & Focus Mask Annotations', () => {
  it('matches physical e.code even when OS keyboard layout emits Arabic characters', () => {
    const keymap = resolveShortcuts();

    // User presses physical 'L' while macOS input is switched to Arabic ('م')
    const arabicLaserEvent = {
      code: 'KeyL',
      key: 'م',
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
    };
    expect(matchesAction(arabicLaserEvent, 'toolLaser', keymap)).toBe(true);

    // User presses physical 'P' while Arabic layout emits 'ح'
    const arabicPenEvent = {
      code: 'KeyP',
      key: 'ح',
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
    };
    expect(matchesAction(arabicPenEvent, 'toolPen', keymap)).toBe(true);

    // User presses physical '[' while Arabic layout emits 'ج'
    const arabicContrastDownEvent = {
      code: 'BracketLeft',
      key: 'ج',
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
    };
    expect(matchesAction(arabicContrastDownEvent, 'radContrastDown', keymap)).toBe(true);
    // Shift+BracketLeft maps strictly to pointerSizeDown, not radContrastDown
    expect(
      matchesAction({ ...arabicContrastDownEvent, shiftKey: true }, 'radContrastDown', keymap)
    ).toBe(false);
    expect(
      matchesAction({ ...arabicContrastDownEvent, shiftKey: true }, 'pointerSizeDown', keymap)
    ).toBe(true);
  });

  it('supports custom shortcut rebinding, unbinding, formatting, and capture conversion', () => {
    const captured = eventToBinding({
      code: 'KeyF',
      metaKey: true,
      ctrlKey: false,
      shiftKey: true,
      altKey: false,
    });
    expect(captured).toEqual({ code: 'KeyF', mod: true, shift: true });
    expect(formatShortcut(captured, 'darwin')).toBe('⌘⇧F');
    expect(formatShortcut(captured, 'win32')).toBe('Ctrl+Shift+F');

    // Ignores standalone modifier keydown
    expect(
      eventToBinding({
        code: 'ShiftLeft',
        metaKey: false,
        ctrlKey: false,
        shiftKey: true,
        altKey: false,
      })
    ).toBeNull();

    const custom = {
      toolSpotlight: { code: 'KeyJ', alt: true },
      outputBlack: null,
    };
    const keymap = resolveShortcuts(custom);

    expect(
      matchesAction(
        { code: 'KeyJ', key: 'ت', metaKey: false, ctrlKey: false, shiftKey: false, altKey: true },
        'toolSpotlight',
        keymap,
        custom
      )
    ).toBe(true);
    // Old default 'S' no longer fires once reassigned
    expect(
      matchesAction(
        { code: 'KeyS', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false },
        'toolSpotlight',
        keymap,
        custom
      )
    ).toBe(false);
    // Explicitly unbound action stays disabled
    expect(
      matchesAction(
        { code: 'KeyB', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false },
        'outputBlack',
        keymap,
        custom
      )
    ).toBe(false);
    expect(areBindingsEqual(keymap.toolSpotlight, { code: 'KeyJ', alt: true })).toBe(true);
    expect(matchesBinding({ code: 'F5', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }, keymap.startPresenter)).toBe(true);
  });

  it('stores, erases along borders, and undo/redoes focusCircle, focusRect, and focusFreehand masks', () => {
    const store = new AnnotationStore();
    const slideId = 'slide-ct-1';
    const baseSettings = { ...DEFAULT_ANNOTATION_SETTINGS, focusDimOpacity: 0.78 };

    const focusBox = createAnnotationItem(slideId, 'focusRect', baseSettings, [
      { x: 100, y: 100 },
      { x: 300, y: 220 },
    ]);
    const focusRing = createAnnotationItem(slideId, 'focusCircle', baseSettings, [
      { x: 400, y: 120 },
      { x: 520, y: 240 },
    ]);
    const focusLasso = createAnnotationItem(slideId, 'focusFreehand', baseSettings, [
      { x: 600, y: 100 },
      { x: 700, y: 100 },
      { x: 700, y: 200 },
      { x: 600, y: 200 },
    ]);

    expect(focusBox.dimOpacity).toBe(0.78);
    store.addItem(focusBox);
    store.addItem(focusRing);
    store.addItem(focusLasso);
    expect(store.getForSlide(slideId)).toHaveLength(3);

    // Erase along bottom border of focusRect (midpoint (200, 220), nowhere near corners)
    const erasedBox = store.eraseAtPoint(slideId, { x: 200, y: 220 }, 10);
    expect(erasedBox).toBe(true);
    expect(store.getForSlide(slideId).map((i) => i.kind)).toEqual(['focusCircle', 'focusFreehand']);

    // Erase along right perimeter of focusCircle (center (460, 180), rx=60 -> point (520, 180))
    const erasedCircle = store.eraseAtPoint(slideId, { x: 520, y: 180 }, 10);
    expect(erasedCircle).toBe(true);
    expect(store.getForSlide(slideId).map((i) => i.kind)).toEqual(['focusFreehand']);

    // Erase along closing segment of focusFreehand polygon ((600, 200) -> (600, 100), midpoint (600, 150))
    const erasedLasso = store.eraseAtPoint(slideId, { x: 600, y: 150 }, 10);
    expect(erasedLasso).toBe(true);
    expect(store.getForSlide(slideId)).toHaveLength(0);

    // Undo restores all three sequentially
    store.undo();
    expect(store.getForSlide(slideId)).toHaveLength(1);
    store.undo();
    store.undo();
    expect(store.getForSlide(slideId)).toHaveLength(3);
  });

  it('computes calibrated ruler distance, 3-point angle, and quiz pins', () => {
    expect(computeDistancePt({ x: 10, y: 20 }, { x: 13, y: 24 })).toBeCloseTo(5, 6);
    expect(computeAngleDeg({ x: 10, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 10 })).toBeCloseTo(90, 4);
    expect(computeAngleDeg({ x: 10, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 10 })).toBeCloseTo(45, 4);
    expect(computeAngleDeg({ x: -10, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBeCloseTo(180, 4);

    const store = new AnnotationStore();
    const slideId = 'slide-rad-2';
    const radSettings = {
      ...DEFAULT_ANNOTATION_SETTINGS,
      mmPerPt: 0.5,
      pinQuizHiddenByDefault: true,
    };

    const ruler = createAnnotationItem(slideId, 'ruler', radSettings, [
      { x: 0, y: 0 },
      { x: 30, y: 40 },
    ]);
    expect(ruler.mmPerPt).toBe(0.5);
    expect(computeDistancePt(ruler.points[0], ruler.points[1]) * (ruler.mmPerPt ?? 1)).toBeCloseTo(25, 4);

    const angle = createAnnotationItem(slideId, 'angle', radSettings, [
      { x: 100, y: 50 },
      { x: 100, y: 100 },
      { x: 150, y: 100 },
    ]);

    const pinNum1 = store.nextPinNumber(slideId);
    expect(pinNum1).toBe(1);
    const pin1 = createAnnotationItem(slideId, 'pin', radSettings, [{ x: 240, y: 180 }], 'Aorta', {
      pinNumber: pinNum1,
      revealed: false,
    });
    store.addItem(ruler);
    store.addItem(angle);
    store.addItem(pin1);

    const pinNum2 = store.nextPinNumber(slideId);
    expect(pinNum2).toBe(2);
    const pin2 = createAnnotationItem(slideId, 'pin', radSettings, [{ x: 340, y: 180 }], 'IVC', {
      pinNumber: pinNum2,
      revealed: false,
    });
    store.addItem(pin2);

    const hit = store.hitTestPin(slideId, { x: 244, y: 183 }, 12);
    expect(hit?.id).toBe(pin1.id);
    expect(pin1.revealed).toBe(false);

    expect(store.togglePinRevealed(slideId, pin1.id)).toBe(true);
    expect(store.getForSlide(slideId).find((i) => i.id === pin1.id)?.revealed).toBe(true);

    store.setAllPinsRevealed(slideId, true);
    expect(
      store
        .getForSlide(slideId)
        .filter((i) => i.kind === 'pin')
        .every((i) => i.revealed === true)
    ).toBe(true);
    store.setAllPinsRevealed(slideId, false);
    expect(
      store
        .getForSlide(slideId)
        .filter((i) => i.kind === 'pin')
        .every((i) => i.revealed === false)
    ).toBe(true);

    expect(store.eraseAtPoint(slideId, { x: 15, y: 20 }, 6)).toBe(true);
    expect(store.eraseAtPoint(slideId, { x: 100, y: 75 }, 6)).toBe(true);
    expect(store.eraseAtPoint(slideId, { x: 240, y: 180 }, 12)).toBe(true);
    expect(store.getForSlide(slideId).map((i) => i.id)).toEqual([pin2.id]);

    store.undo();
    expect(store.getForSlide(slideId).some((i) => i.id === pin1.id)).toBe(true);
  });

  it('matches physical shortcuts for studio medical tools even under Arabic keyboard layout', () => {
    const keymap = resolveShortcuts();

    expect(
      matchesAction(
        { code: 'Backquote', key: 'ذ', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false },
        'toggleBeforeAfter',
        keymap
      )
    ).toBe(true);
    expect(
      matchesAction(
        { code: 'KeyD', key: 'ي', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false },
        'toolRuler',
        keymap
      )
    ).toBe(true);
    expect(
      matchesAction(
        { code: 'KeyX', key: 'ء', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false },
        'toolAngle',
        keymap
      )
    ).toBe(true);
    expect(
      matchesAction(
        { code: 'KeyN', key: 'ى', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false },
        'toolPin',
        keymap
      )
    ).toBe(true);
    expect(
      matchesAction(
        { code: 'KeyW', key: 'ص', metaKey: false, ctrlKey: false, shiftKey: true, altKey: false },
        'toggleWhiteboard',
        keymap
      )
    ).toBe(true);
    expect(
      matchesAction(
        { code: 'KeyD', key: 'ي', metaKey: false, ctrlKey: false, shiftKey: true, altKey: false },
        'toggleSplitCompare',
        keymap
      )
    ).toBe(true);
    expect(
      matchesAction(
        { code: 'KeyC', key: 'ؤ', metaKey: false, ctrlKey: false, shiftKey: true, altKey: false },
        'toggleCinePlay',
        keymap
      )
    ).toBe(true);
    expect(
      matchesAction(
        { code: 'KeyS', key: 'س', metaKey: false, ctrlKey: false, shiftKey: true, altKey: false },
        'toggleFavoriteSlide',
        keymap
      )
    ).toBe(true);
    expect(
      matchesAction(
        { code: 'Digit1', key: '١', metaKey: false, ctrlKey: false, shiftKey: false, altKey: true },
        'cameraView1',
        keymap
      )
    ).toBe(true);
    expect(
      matchesAction(
        { code: 'Digit1', key: '١', metaKey: false, ctrlKey: false, shiftKey: true, altKey: true },
        'saveCameraView1',
        keymap
      )
    ).toBe(true);
  });

  it('live-updates dimOpacity, borderOpacity, and dashed style across existing focus masks', () => {
    const store = new AnnotationStore();
    const slideId = 'slide-focus-live';
    const settings = { ...DEFAULT_ANNOTATION_SETTINGS, focusDimOpacity: 0.56, focusBorderOpacity: 0.65, focusBorderDashed: true };

    const rect = createAnnotationItem(slideId, 'focusRect', settings, [{ x: 10, y: 10 }, { x: 100, y: 100 }]);
    const circle = createAnnotationItem(slideId, 'focusCircle', settings, [{ x: 120, y: 20 }, { x: 200, y: 100 }]);
    const lasso = createAnnotationItem(slideId, 'focusFreehand', settings, [{ x: 10, y: 200 }, { x: 50, y: 220 }, { x: 20, y: 250 }]);
    const pen = createAnnotationItem(slideId, 'pen', settings, [{ x: 5, y: 5 }, { x: 25, y: 25 }]);
    store.addItem(rect);
    store.addItem(circle);
    store.addItem(lasso);
    store.addItem(pen);

    const changed = store.updateFocusMaskStyle(slideId, {
      dimOpacity: 0.85,
      borderOpacity: 0.35,
      dashed: false,
    });
    expect(changed).toBe(true);

    const items = store.getForSlide(slideId);
    for (const f of items.slice(0, 3)) {
      expect(f.dimOpacity).toBe(0.85);
      expect(f.borderOpacity).toBe(0.35);
      expect(f.dashed).toBe(false);
    }
    // Non-focus items remain unaffected
    expect(items[3].dimOpacity).toBeUndefined();
    expect(items[3].borderOpacity).toBeUndefined();

    // No-op update returns false
    expect(
      store.updateFocusMaskStyle(slideId, { dimOpacity: 0.85, borderOpacity: 0.35, dashed: false })
    ).toBe(false);
  });
});

describe('T4 Cross-Platform Shortcuts, Wheel Normalization & File Error Messaging', () => {
  it('formats shortcuts, menu hints, and modifier labels distinctly for macOS and Windows', () => {
    expect(getRuntimePlatform('darwin')).toBe('darwin');
    expect(getRuntimePlatform('win32')).toBe('win32');
    expect(getRuntimePlatform('Win64')).toBe('win32');
    expect(getModKeyLabel('darwin')).toBe('Cmd');
    expect(getModKeyLabel('win32')).toBe('Ctrl');
    expect(getAltKeyLabel('darwin')).toBe('Option');
    expect(getAltKeyLabel('win32')).toBe('Alt');

    expect(formatMenuShortcut({ mod: true, key: 'N' }, 'darwin')).toBe('Cmd+N');
    expect(formatMenuShortcut({ mod: true, key: 'N' }, 'win32')).toBe('Ctrl+N');
    expect(formatMenuShortcut({ mod: true, shift: true, key: '\\' }, 'darwin')).toBe('Cmd+Shift+\\');
    expect(formatMenuShortcut({ mod: true, shift: true, key: '\\' }, 'win32')).toBe('Ctrl+Shift+\\');
    expect(formatMenuShortcut({ mod: true, key: '/' }, 'win32')).toBe('Ctrl+/');

    expect(formatShortcut({ code: 'Slash', mod: true }, 'darwin')).toBe('⌘/');
    expect(formatShortcut({ code: 'Slash', mod: true }, 'win32')).toBe('Ctrl+/');
    expect(formatShortcut({ code: 'Backslash', mod: true, shift: true }, 'darwin')).toBe('⌘⇧\\');
    expect(formatShortcut({ code: 'Backslash', mod: true, shift: true }, 'win32')).toBe('Ctrl+Shift+\\');
    expect(formatShortcut({ code: 'Digit1', alt: true }, 'darwin')).toBe('⌥1');
    expect(formatShortcut({ code: 'Digit1', alt: true }, 'win32')).toBe('Alt+1');
    expect(formatShortcut({ code: 'Backspace' }, 'darwin')).toBe('⌫');
    expect(formatShortcut({ code: 'Backspace' }, 'win32')).toBe('Backspace');
    expect(formatShortcut({ code: 'Enter' }, 'darwin')).toBe('↩');
    expect(formatShortcut({ code: 'Enter' }, 'win32')).toBe('Enter');
    expect(formatShortcut({ code: 'KeyL' }, 'win32')).toBe('L');
    expect(formatShortcut(null, 'win32')).toBe('');
  });

  it('matches Windows Ctrl/Alt/Shift shortcuts cleanly without AltGr or Ctrl+P conflicts', () => {
    const keymap = resolveShortcuts();

    expect(
      matchesAction(
        { code: 'KeyN', metaKey: false, ctrlKey: true, shiftKey: false, altKey: false },
        'newDeck',
        keymap
      )
    ).toBe(true);
    expect(
      matchesAction(
        { code: 'KeyO', metaKey: false, ctrlKey: true, shiftKey: false, altKey: false },
        'openFile',
        keymap
      )
    ).toBe(true);
    expect(
      matchesAction(
        { code: 'KeyS', key: 'س', metaKey: false, ctrlKey: true, shiftKey: false, altKey: false },
        'saveFile',
        keymap
      )
    ).toBe(true);
    expect(
      matchesAction(
        { code: 'KeyZ', metaKey: false, ctrlKey: true, shiftKey: false, altKey: false },
        'undo',
        keymap
      )
    ).toBe(true);
    expect(
      matchesAction(
        { code: 'KeyY', metaKey: false, ctrlKey: true, shiftKey: false, altKey: false },
        'redo',
        keymap
      )
    ).toBe(true);
    expect(
      matchesAction(
        { code: 'KeyZ', metaKey: false, ctrlKey: true, shiftKey: true, altKey: false },
        'redo',
        keymap
      )
    ).toBe(true);
    expect(
      matchesAction(
        { code: 'Slash', key: 'ظ', metaKey: false, ctrlKey: true, shiftKey: false, altKey: false },
        'openShortcuts',
        keymap
      )
    ).toBe(true);
    expect(
      matchesAction(
        { code: 'Backslash', metaKey: false, ctrlKey: true, shiftKey: false, altKey: false },
        'toggleLeftPanel',
        keymap
      )
    ).toBe(true);
    expect(
      matchesAction(
        { code: 'Backslash', metaKey: false, ctrlKey: true, shiftKey: true, altKey: false },
        'toggleRightPanel',
        keymap
      )
    ).toBe(true);
    expect(
      matchesAction(
        { code: 'Digit1', metaKey: false, ctrlKey: false, shiftKey: true, altKey: true },
        'saveCameraView1',
        keymap
      )
    ).toBe(true);

    // Windows AltGr (Ctrl+Alt together) must NOT falsely fire Ctrl+/ or Ctrl+Shift+...
    expect(
      matchesAction(
        { code: 'Slash', metaKey: false, ctrlKey: true, shiftKey: false, altKey: true },
        'openShortcuts',
        keymap
      )
    ).toBe(false);

    // Ctrl+P / Cmd+P print shortcut must NOT hijack toolPen ('P') or startPresenter ('Shift+P')
    const ctrlPEvent = { code: 'KeyP', key: 'p', metaKey: false, ctrlKey: true, shiftKey: false, altKey: false };
    expect(matchesAction(ctrlPEvent, 'toolPen', keymap)).toBe(false);
    expect(matchesAction(ctrlPEvent, 'startPresenter', keymap)).toBe(false);
  });

  it('normalizes Windows mouse Ctrl+Wheel notches while preserving macOS and touchpad pinch physics', () => {
    // macOS trackpad pinch (exact baseline formula)
    expect(
      computeWheelZoomFactor({
        deltaY: -10,
        deltaMode: 0,
        ctrlKey: true,
        metaKey: false,
        speed: 1.0,
        invertWheelZoom: false,
        platform: 'darwin',
      })
    ).toBeCloseTo(Math.exp(10 * 0.011), 8);

    // macOS Cmd+Wheel (exact baseline formula)
    expect(
      computeWheelZoomFactor({
        deltaY: -100,
        deltaMode: 0,
        ctrlKey: false,
        metaKey: true,
        speed: 1.0,
        invertWheelZoom: false,
        platform: 'darwin',
      })
    ).toBeCloseTo(Math.exp(45 * 0.004), 8);

    // Windows mouse Ctrl+Wheel notch (-120 px) must NOT over-zoom with 0.011 pinch curve (~1.64x);
    // instead it normalizes smoothly to ~1.20x like Cmd+Wheel on macOS and obeys invert/speed.
    const winNotchIn = computeWheelZoomFactor({
      deltaY: -120,
      deltaMode: 0,
      ctrlKey: true,
      metaKey: false,
      speed: 1.0,
      invertWheelZoom: false,
      platform: 'win32',
    });
    expect(winNotchIn).toBeCloseTo(Math.exp(45 * 0.004), 8);
    expect(winNotchIn).toBeLessThan(1.25);

    const winNotchInverted = computeWheelZoomFactor({
      deltaY: -120,
      deltaMode: 0,
      ctrlKey: true,
      metaKey: false,
      speed: 1.0,
      invertWheelZoom: true,
      platform: 'win32',
    });
    expect(winNotchInverted).toBeCloseTo(Math.exp(-45 * 0.004), 8);

    // Windows DOM_DELTA_LINE mouse Ctrl+Wheel (deltaMode === 1, deltaY === -3 -> -48px clamped to -45px)
    expect(
      computeWheelZoomFactor({
        deltaY: -3,
        deltaMode: 1,
        ctrlKey: true,
        metaKey: false,
        speed: 1.0,
        invertWheelZoom: false,
        platform: 'win32',
      })
    ).toBeCloseTo(Math.exp(45 * 0.004), 8);

    // Windows Precision Touchpad pinch (fractional small deltaY with ctrlKey) keeps smooth pinch gain
    expect(
      computeWheelZoomFactor({
        deltaY: -8.5,
        deltaMode: 0,
        ctrlKey: true,
        metaKey: false,
        speed: 1.0,
        invertWheelZoom: false,
        platform: 'win32',
      })
    ).toBeCloseTo(Math.exp(8.5 * 0.011), 8);
  });

  it('formats FILE_LOCKED and safe-write errors clearly without exposing stack traces or IPC internals', () => {
    const lockedErr = new SafeFileWriteError(
      'FILE_LOCKED',
      'C:\\Decks\\GrandRounds.pptx',
      6,
      'Destination "GrandRounds.pptx" is locked by another process (close it or use Save As): EPERM'
    );
    const lockedMsg = formatFileWriteErrorMessage(lockedErr, { action: 'save', fileName: 'GrandRounds.pptx' });
    expect(lockedMsg).toContain('GrandRounds.pptx');
    expect(lockedMsg).toContain('locked by another app');
    expect(lockedMsg).toContain('Save As');
    expect(lockedMsg).toContain('original file was not modified');

    // Electron ipcRenderer serializes thrown errors into multiline strings with IPC prefix + stack trace
    const ipcLockedErr = new Error(
      "Error invoking remote method 'file:write-authorized': SafeFileWriteError: Destination \"Case.pptx\" is locked by another process (close it or use Save As): EBUSY\n    at C:\\app\\safeFileWrite.js:179:17\n    at async Session.<anonymous>"
    );
    const ipcMsg = formatFileWriteErrorMessage(ipcLockedErr, { action: 'save', fileName: 'Case.pptx' });
    expect(ipcMsg).toContain('Case.pptx');
    expect(ipcMsg).toContain('Save As');
    expect(ipcMsg).not.toContain('Error invoking remote method');
    expect(ipcMsg).not.toContain('SafeFileWriteError');
    expect(ipcMsg).not.toContain('at C:');

    const fullDiskMsg = formatFileWriteErrorMessage(new Error('ENOSPC: no space left on device\n    at write'), {
      action: 'export',
      fileName: 'Lecture',
    });
    expect(fullDiskMsg).toContain('export "Lecture"');
    expect(fullDiskMsg).toContain('disk is full');
    expect(fullDiskMsg).not.toContain('at write');

    const permMsg = formatFileWriteErrorMessage(new Error('EACCES: permission denied'), {
      action: 'save',
      fileName: 'Locked.pptx',
    });
    expect(permMsg).toContain('permission denied');

    const unknownMsg = formatFileWriteErrorMessage(new Error('INTERNAL WEIRD STACK\n    at foo.ts:99:1'), {
      action: 'save',
    });
    expect(unknownMsg).toContain('Could not save');
    expect(unknownMsg).not.toContain('INTERNAL WEIRD STACK');
    expect(unknownMsg).not.toContain('foo.ts');
  });

  it('[BUG-13 & BUG-15] guards global shortcuts behind Help/Tour/Recovery modals and adds capture/cancel cleanup across canvases and docks', () => {
    const appSrc = fs.readFileSync(path.resolve(__dirname, '../src/renderer/App.tsx'), 'utf8');
    expect(appSrc).toContain('helpOpen ||');
    expect(appSrc).toContain('Boolean(activeTourId) ||');
    expect(appSrc).toContain('recoveryEntries.length > 0');

    const helpSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/renderer/components/HelpOnboardingDialog.tsx'),
      'utf8'
    );
    expect(helpSrc).toContain('e.preventDefault();');
    expect(helpSrc).toContain("{ capture: true }");

    const mprSrc = fs.readFileSync(path.resolve(__dirname, '../src/renderer/components/MprViewer.tsx'), 'utf8');
    expect(mprSrc).toContain('onPointerCancel=');
    expect(mprSrc).toContain('onLostPointerCapture=');

    const canvasSrc = fs
      .readFileSync(path.resolve(__dirname, '../src/renderer/components/SlideCanvas.tsx'), 'utf8')
      .replace(/\r\n/g, '\n');
    expect(canvasSrc).toContain('safeSetPointerCapture(e.currentTarget, e.pointerId);\n        if (gestureRecognizerRef.current.getActiveTouchCount() >= 2)');
    expect(canvasSrc).toContain("e.pointerType !== 'touch' && activeTouchesRef.current.size === 0");
  });
});
