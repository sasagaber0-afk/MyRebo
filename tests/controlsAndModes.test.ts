import { describe, expect, it } from 'vitest';
import {
  applyPresetToState,
  computeZoomOverviewToggle,
  CONTROLS_MODES_STORAGE_KEY,
  CONTROL_MODE_PRESETS,
  createDefaultControlsModesState,
  loadControlsModesFromStorage,
  parseControlsModesJson,
  patchControlsModes,
  resolveMouseButtonAction,
  resolveWheelIntent,
  saveControlsModesToStorage,
  serializeControlsModesJson,
  validateControlsModesState,
  type KeyValueStorageLike,
  type MouseButtonAction,
} from '@shared/controlsModes';
import { fitSlide, zoomAtPoint } from '@engine/zoom/zoomEngine';

function createMemoryStorage(): KeyValueStorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

describe('Controls & Modes — Presets, Mouse Hardware, Smart Board Suite & Overview Toggle', () => {
  it('switches cleanly between laptop, proMouse, and smartBoard presets and auto-selects custom on option edits', () => {
    const initial = createDefaultControlsModesState();
    expect(initial.activePreset).toBe('laptop');
    expect(initial.smartBoard.quickDockEnabled).toBe(false);
    expect(initial.smartBoard.largeTouchUi).toBe(false);
    expect(initial.smartBoard.edgeTapZones).toBe(false);
    expect(initial.smartBoard.swipeToSwitchAt1x).toBe(false);
    expect(initial.smartBoard.autoCollapsePanels).toBe(false);
    expect(initial.smartBoard.quickOverlayEnabled).toBe(false);

    const pro = applyPresetToState(initial, 'proMouse');
    expect(pro.activePreset).toBe('proMouse');
    expect(pro.mouse.sideWheelAction).toBe('smartHybrid');
    expect(pro.mouse.mouse4Action).toBe('prevSlide');
    expect(pro.mouse.mouse5Action).toBe('nextSlide');
    expect(pro.mouse.middleClickAction).toBe('toggleZoomOverview');
    expect(pro.smartBoard.quickOverlayEnabled).toBe(false);

    const sb = applyPresetToState(pro, 'smartBoard');
    expect(sb.activePreset).toBe('smartBoard');
    expect(sb.smartBoard.touchGesturesEnabled).toBe(true);
    expect(sb.smartBoard.swipeToSwitchAt1x).toBe(true);
    expect(sb.smartBoard.edgeTapZones).toBe(true);
    expect(sb.smartBoard.quickDockEnabled).toBe(true);
    expect(sb.smartBoard.largeTouchUi).toBe(true);
    expect(sb.smartBoard.autoCollapsePanels).toBe(true);
    expect(sb.smartBoard.quickOverlayEnabled).toBe(false);
    expect(sb.layout.panelsCollapsed).toBe(true);

    // Modifying layout-only state preserves the active preset
    const layoutTweaked = patchControlsModes(sb, { layout: { splitViewActive: true, splitRatio: 0.62 } });
    expect(layoutTweaked.activePreset).toBe('smartBoard');
    expect(layoutTweaked.layout.splitRatio).toBeCloseTo(0.62, 4);

    // Dragging free dock coordinates alone preserves active preset
    const draggedDock = patchControlsModes(layoutTweaked, {
      smartBoard: { quickDockFreePos: { x: 140, y: 220 } },
    });
    expect(draggedDock.activePreset).toBe('smartBoard');

    // Modifying any control option flips activePreset to 'custom'
    const customized = patchControlsModes(draggedDock, { mouse: { invertSideWheel: true } });
    expect(customized.activePreset).toBe('custom');
    expect(customized.mouse.invertSideWheel).toBe(true);

    const toggledOverlay = patchControlsModes(sb, { smartBoard: { quickOverlayEnabled: true } });
    expect(toggledOverlay.activePreset).toBe('custom');
    expect(toggledOverlay.smartBoard.quickOverlayEnabled).toBe(true);
  });

  it('persists across reloads via localStorage, recovers safely from corrupt payloads, and supports JSON export/import', () => {
    const storage = createMemoryStorage();

    // Missing storage key yields clean defaults
    expect(loadControlsModesFromStorage(storage)).toEqual(createDefaultControlsModesState());

    // Corrupt JSON recovers safely
    storage.setItem(CONTROLS_MODES_STORAGE_KEY, '{corrupt json!!!');
    expect(loadControlsModesFromStorage(storage)).toEqual(createDefaultControlsModesState());

    // Clamps out-of-range fields cleanly
    const clamped = validateControlsModesState({
      activePreset: 'proMouse',
      mouse: { zoomSensitivity: 99, panSensitivity: -5, mouse4Action: 'unknown' },
      layout: { splitRatio: 0.99 },
    });
    expect(clamped.mouse.zoomSensitivity).toBe(2.5);
    expect(clamped.mouse.panSensitivity).toBe(0.4);
    expect(clamped.mouse.mouse4Action).toBe('none');
    expect(clamped.layout.splitRatio).toBe(0.8);

    // Full save -> reload round-trip
    const custom = patchControlsModes(applyPresetToState(createDefaultControlsModesState(), 'proMouse'), {
      smartBoard: { edgeTapZones: true, quickDockEnabled: true, quickDockPosition: 'left' },
      layout: { splitViewActive: true, splitSyncZoomPan: false, panelsCollapsed: true },
    });
    saveControlsModesToStorage(custom, storage);
    const reloaded = loadControlsModesFromStorage(storage);
    expect(reloaded).toEqual(custom);

    // Export / Import JSON round-trip & invalid profile rejection
    const json = serializeControlsModesJson(custom);
    const imported = parseControlsModesJson(json);
    expect(imported.ok).toBe(true);
    if (imported.ok) {
      expect(imported.state).toEqual(custom);
    }

    expect(parseControlsModesJson('').ok).toBe(false);
    expect(parseControlsModesJson('{"hello":123}').ok).toBe(false);
    expect(parseControlsModesJson('[1,2,3]').ok).toBe(false);
  });

  it('resolves main wheel (zoom, vertical pan, slideNav), side thumb wheel (deltaX / Shift+Wheel), inversion, and sensitivity', () => {
    const proMouse = CONTROL_MODE_PRESETS.proMouse.mouse;

    // Main wheel default: zoom in on negative deltaY
    const zIn = resolveWheelIntent({
      deltaX: 0,
      deltaY: -100,
      deltaMode: 0,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      isZoomedIn: false,
      mouse: proMouse,
      platform: 'win32',
    });
    expect(zIn.kind).toBe('zoom');
    if (zIn.kind === 'zoom') expect(zIn.factor).toBeGreaterThan(1);

    // Inverted main wheel flips zoom direction
    const invZoom = resolveWheelIntent({
      deltaX: 0,
      deltaY: -100,
      deltaMode: 0,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      isZoomedIn: false,
      mouse: { ...proMouse, invertMainWheel: true },
      platform: 'win32',
    });
    expect(invZoom.kind).toBe('zoom');
    if (invZoom.kind === 'zoom') expect(invZoom.factor).toBeLessThan(1);

    // Main wheel mapped to vertical pan
    const vPan = resolveWheelIntent({
      deltaX: 0,
      deltaY: 40,
      deltaMode: 0,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      isZoomedIn: true,
      mouse: { ...proMouse, mainWheelAction: 'panVertical', panSensitivity: 1.5 },
      platform: 'win32',
    });
    expect(vPan).toEqual({ kind: 'pan', dx: -0, dy: -60 });

    // Main wheel mapped to slideNav
    const mainSlide = resolveWheelIntent({
      deltaX: 0,
      deltaY: 100,
      deltaMode: 0,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      isZoomedIn: false,
      mouse: { ...proMouse, mainWheelAction: 'slideNav' },
    });
    expect(mainSlide).toEqual({ kind: 'slide', delta: 1, magnitude: 100 });

    // Smart Hybrid side wheel: at 1x -> switch slides; when zoomed in -> horizontal pan
    const thumbAt1x = resolveWheelIntent({
      deltaX: 80,
      deltaY: 0,
      deltaMode: 0,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      isZoomedIn: false,
      mouse: proMouse,
    });
    expect(thumbAt1x).toEqual({ kind: 'slide', delta: 1, magnitude: 80 });

    const thumbZoomed = resolveWheelIntent({
      deltaX: 80,
      deltaY: 0,
      deltaMode: 0,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      isZoomedIn: true,
      mouse: { ...proMouse, panSensitivity: 1.25 },
    });
    expect(thumbZoomed).toEqual({ kind: 'pan', dx: -100, dy: 0 });

    // Shift + vertical wheel acts as side wheel and honors invertSideWheel
    const shiftWheelInverted = resolveWheelIntent({
      deltaX: 0,
      deltaY: 60,
      deltaMode: 0,
      ctrlKey: false,
      metaKey: false,
      shiftKey: true,
      isZoomedIn: false,
      mouse: { ...proMouse, sideWheelAction: 'slideNav', invertSideWheel: true },
    });
    expect(shiftWheelInverted).toEqual({ kind: 'slide', delta: -1, magnitude: 60 });
  });

  it('maps Mouse4 (btn 3), Mouse5 (btn 4), and Middle Click (btn 1) across every supported action', () => {
    const allActions: MouseButtonAction[] = [
      'nextSlide',
      'prevSlide',
      'toggleZoomOverview',
      'resetZoom',
      'togglePanels',
      'toggleSplitView',
      'toggleQuickOverlay',
      'none',
    ];

    for (const action of allActions) {
      const cfg = {
        ...CONTROL_MODE_PRESETS.laptop.mouse,
        mouse4Action: action,
        mouse5Action: action,
        middleClickAction: action,
      };
      expect(resolveMouseButtonAction(3, cfg)).toBe(action);
      expect(resolveMouseButtonAction(4, cfg)).toBe(action);
      expect(resolveMouseButtonAction(1, cfg)).toBe(action);
      expect(resolveMouseButtonAction(0, cfg)).toBe('none');
      expect(resolveMouseButtonAction(2, cfg)).toBe('none');
    }
  });

  it('toggles Zoom-out Overview and restores saved focal zoom detail cleanly per pane', () => {
    const baseFit = fitSlide(1000, 600, 960, 540, 32);
    const zoomedDetail = zoomAtPoint(baseFit, baseFit.zoom * 3.2, 720, 410);

    // 1. From zoomed detail -> zooms out to fit overview and saves normalized bookmark
    const step1 = computeZoomOverviewToggle(zoomedDetail, 960, 540, null);
    expect(step1.zoomedOutToOverview).toBe(true);
    expect(step1.nextViewport.zoom).toBeCloseTo(baseFit.zoom, 4);
    expect(step1.nextSaved).not.toBeNull();
    expect(step1.nextSaved?.relativeZoom).toBeCloseTo(3.2, 2);

    // 2. Toggle again from overview -> restores exact detail zoom & position cleanly
    const step2 = computeZoomOverviewToggle(step1.nextViewport, 960, 540, step1.nextSaved);
    expect(step2.zoomedOutToOverview).toBe(false);
    expect(step2.nextSaved).toBeNull();
    expect(step2.nextViewport.zoom).toBeCloseTo(zoomedDetail.zoom, 2);
    expect(step2.nextViewport.panX).toBeCloseTo(zoomedDetail.panX, 1);
    expect(step2.nextViewport.panY).toBeCloseTo(zoomedDetail.panY, 1);

    // 3. Starting from 1x overview with no bookmark -> zooms into detail cleanly
    const step3 = computeZoomOverviewToggle(baseFit, 960, 540, null);
    expect(step3.zoomedOutToOverview).toBe(false);
    expect(step3.nextViewport.zoom).toBeGreaterThan(baseFit.zoom * 1.5);
  });

  it('normalizes DOM_DELTA_LINE and DOM_DELTA_PAGE wheel deltas across Win/Mac and keeps split-pane overview bookmarks independent', () => {
    const proMouse = CONTROL_MODE_PRESETS.proMouse.mouse;

    // DOM_DELTA_LINE (deltaMode: 1) vertical pan scales deltaY * 16
    const linePan = resolveWheelIntent({
      deltaX: 0,
      deltaY: 3,
      deltaMode: 1,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      isZoomedIn: true,
      mouse: { ...proMouse, mainWheelAction: 'panVertical', panSensitivity: 1.0 },
    });
    expect(linePan).toEqual({ kind: 'pan', dx: -0, dy: -48 });

    // DOM_DELTA_PAGE (deltaMode: 2) side wheel scales deltaX * 100
    const pageSidePan = resolveWheelIntent({
      deltaX: 2,
      deltaY: 0,
      deltaMode: 2,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      isZoomedIn: true,
      mouse: { ...proMouse, sideWheelAction: 'panHorizontal', panSensitivity: 1.0 },
    });
    expect(pageSidePan).toEqual({ kind: 'pan', dx: -200, dy: 0 });

    // Independent Split View pane zoom bookmarks do not overwrite each other
    const leftFit = fitSlide(500, 600, 960, 540, 32);
    const rightFit = fitSlide(500, 600, 960, 540, 32);
    const leftZoomed = zoomAtPoint(leftFit, leftFit.zoom * 2.4, 150, 200);
    const rightZoomed = zoomAtPoint(rightFit, rightFit.zoom * 4.0, 360, 420);

    const leftOut = computeZoomOverviewToggle(leftZoomed, 960, 540, null);
    const rightOut = computeZoomOverviewToggle(rightZoomed, 960, 540, null);
    expect(leftOut.nextSaved?.relativeZoom).toBeCloseTo(2.4, 2);
    expect(rightOut.nextSaved?.relativeZoom).toBeCloseTo(4.0, 2);

    const leftBack = computeZoomOverviewToggle(leftOut.nextViewport, 960, 540, leftOut.nextSaved);
    const rightBack = computeZoomOverviewToggle(rightOut.nextViewport, 960, 540, rightOut.nextSaved);
    expect(leftBack.nextViewport.zoom).toBeCloseTo(leftZoomed.zoom, 2);
    expect(rightBack.nextViewport.zoom).toBeCloseTo(rightZoomed.zoom, 2);

    // Smart Board preset autoCollapsePanels collapses panels cleanly, and Reset Defaults restores clean laptop layout
    const sb = applyPresetToState(createDefaultControlsModesState(), 'smartBoard');
    expect(sb.smartBoard.autoCollapsePanels).toBe(true);
    expect(sb.layout.panelsCollapsed).toBe(true);

    const reset = createDefaultControlsModesState();
    expect(reset.activePreset).toBe('laptop');
    expect(reset.layout.panelsCollapsed).toBe(false);
    expect(reset.layout.splitViewActive).toBe(false);
    expect(reset.layout.splitSyncZoomPan).toBe(true);
  });
});
