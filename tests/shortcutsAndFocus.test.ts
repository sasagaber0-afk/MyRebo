import { describe, expect, it } from 'vitest';
import {
  AnnotationStore,
  computeAngleDeg,
  computeDistancePt,
  createAnnotationItem,
  DEFAULT_ANNOTATION_SETTINGS,
} from '../src/engine/annotations/annotationEngine';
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
    expect(formatShortcut(captured)).toBe('⌘⇧F');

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
