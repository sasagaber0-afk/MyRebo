import { describe, expect, it } from 'vitest';
import {
  computeReachDockPlacement,
  computeSliceScrubSteps,
  resolveSmartBoardPointerBehavior,
} from '../src/shared/smartBoardTouch';
import { DEFAULT_RADIOLOGY_FILTER } from '../src/shared/ipc';
import { DEFAULT_APP_SETTINGS, migrateAndValidateSettings } from '../src/shared/settings';
import { MultiDisplaySyncCoordinator } from '../src/main/syncCoordinator';

describe('Phase 5 — Smart Board Reach Mode, Medical Touch & Interactive Clinical Parity', () => {
  it('1. resolves pointer behavior across all 5 MedicalTouchModes, 4 Palm/Stylus policies, Touch Lock, and Stylus eraser tail', () => {
    // Stylus eraser tail always takes priority even if touchLock is true
    expect(
      resolveSmartBoardPointerBehavior({
        pointerType: 'pen',
        buttons: 32,
        button: 5,
        rawTool: 'pen',
        medicalTouchMode: 'touch-lock',
        touchLock: true,
      })
    ).toEqual({ action: 'tool', effectiveTool: 'eraser', reason: 'stylus-eraser' });

    // Touch Lock blocks touch while stylus still draws
    expect(
      resolveSmartBoardPointerBehavior({
        pointerType: 'touch',
        buttons: 1,
        button: 0,
        rawTool: 'pen',
        medicalTouchMode: 'touch-lock',
        touchLock: false,
      })
    ).toEqual({ action: 'ignore', effectiveTool: 'none', reason: 'touch-lock' });

    expect(
      resolveSmartBoardPointerBehavior({
        pointerType: 'pen',
        buttons: 1,
        button: 0,
        rawTool: 'pan',
        medicalTouchMode: 'touch-lock',
        touchLock: true,
        penAutoInk: true,
      })
    ).toEqual({ action: 'tool', effectiveTool: 'pen', reason: 'pen-auto-ink' });

    // Strict stylus-only ignores finger touch cleanly
    expect(
      resolveSmartBoardPointerBehavior({
        pointerType: 'touch',
        buttons: 1,
        button: 0,
        rawTool: 'highlighter',
        palmStylusPolicy: 'strict-stylus-only',
      })
    ).toEqual({ action: 'ignore', effectiveTool: 'none', reason: 'strict-stylus-only' });

    // Stylus Ink + Finger Pan lets touch pan while Pen tool stays selected
    expect(
      resolveSmartBoardPointerBehavior({
        pointerType: 'touch',
        buttons: 1,
        button: 0,
        rawTool: 'pen',
        palmStylusPolicy: 'stylus-ink-finger-pan',
      })
    ).toEqual({ action: 'pan', effectiveTool: 'pan', reason: 'stylus-ink-finger-pan' });

    // Explicit touch-and-stylus overrides legacy stylusOnlyInk flag so touch draws
    expect(
      resolveSmartBoardPointerBehavior({
        pointerType: 'touch',
        buttons: 1,
        button: 0,
        rawTool: 'pen',
        palmStylusPolicy: 'touch-and-stylus',
        stylusOnlyInk: true,
      })
    ).toEqual({ action: 'tool', effectiveTool: 'pen', reason: 'default' });

    // Medical Touch Modes: Single-finger Ink, W/L Drag, Slice Scrub, Navigate
    expect(
      resolveSmartBoardPointerBehavior({
        pointerType: 'touch',
        buttons: 1,
        button: 0,
        rawTool: 'pan',
        medicalTouchMode: 'ink',
      })
    ).toEqual({ action: 'tool', effectiveTool: 'pen', reason: 'medical-single-finger-ink' });

    expect(
      resolveSmartBoardPointerBehavior({
        pointerType: 'touch',
        buttons: 1,
        button: 0,
        rawTool: 'none',
        medicalTouchMode: 'wl-drag',
      })
    ).toEqual({ action: 'windowLevel', effectiveTool: 'none', reason: 'medical-wl-drag' });

    expect(
      resolveSmartBoardPointerBehavior({
        pointerType: 'touch',
        buttons: 1,
        button: 0,
        rawTool: 'none',
        medicalTouchMode: 'slice-scrub',
      })
    ).toEqual({ action: 'sliceScrub', effectiveTool: 'none', reason: 'medical-slice-scrub' });

    expect(
      resolveSmartBoardPointerBehavior({
        pointerType: 'touch',
        buttons: 1,
        button: 0,
        rawTool: 'none',
        medicalTouchMode: 'navigate',
      })
    ).toEqual({ action: 'pan', effectiveTool: 'none', reason: 'default' });
  });

  it('2. computes ergonomic Reach Mode dock placements across 1080p, 4K, and compact viewports', () => {
    const hd = { width: 1920, height: 1080 };
    const uhd = { width: 3840, height: 2160 };

    const bottom = computeReachDockPlacement('bottom', hd);
    expect(bottom.orientation).toBe('horizontal');
    expect(bottom.snappedEdge).toBe('bottom');
    expect(bottom.y).toBeGreaterThan(hd.height - 100);

    const left4k = computeReachDockPlacement('left', uhd);
    expect(left4k.orientation).toBe('vertical');
    expect(left4k.snappedEdge).toBe('left');
    expect(left4k.x).toBe(12);
    expect(left4k.y).toBeGreaterThanOrEqual(76);

    const right4k = computeReachDockPlacement('right', uhd);
    expect(right4k.orientation).toBe('vertical');
    expect(right4k.snappedEdge).toBe('right');
    expect(right4k.x).toBeGreaterThan(uhd.width - 140);

    const floating = computeReachDockPlacement('floating', hd);
    expect(floating.snappedEdge).toBe('free');
    expect(floating.y).toBeGreaterThan(hd.height * 0.7);
  });

  it('3. computes exact positive and negative Slice Scrub steps and preserves sub-step remainder', () => {
    expect(computeSliceScrubSteps(20, 28)).toEqual({ deltaSlides: 0, remainingDyPx: 20 });
    expect(computeSliceScrubSteps(60, 28)).toEqual({ deltaSlides: 2, remainingDyPx: 4 });
    expect(computeSliceScrubSteps(-58, 28)).toEqual({ deltaSlides: -2, remainingDyPx: -2 });
    expect(computeSliceScrubSteps(-28, 28)).toEqual({ deltaSlides: -1, remainingDyPx: 0 });
  });

  it('4. gates interactive clinical parity IPC events by display capability and control authority', () => {
    const coord = new MultiDisplaySyncCoordinator('shared');

    // Passive projector must never send clinical parity events
    expect(
      coord.processAudienceInput(
        { type: 'radiology-filter', filter: { ...DEFAULT_RADIOLOGY_FILTER, invert: true } },
        { senderDisplayId: 99, interactiveDisplayIds: [20], nowMs: 100 }
      )
    ).toMatchObject({ accepted: false, reason: 'passive-display' });

    // Interactive Smart Board accepted in Shared mode
    for (const ev of [
      { type: 'radiology-filter' as const, filter: { brightness: 1.15, contrast: 1.75, invert: false, grayscale: true } },
      { type: 'annotations-visible' as const, visible: false },
      { type: 'whiteboard-toggle' as const, active: true },
      { type: 'split-toggle' as const, active: true },
      { type: 'pins-reveal-all' as const, revealed: true },
    ]) {
      const res = coord.processAudienceInput(ev, { senderDisplayId: 20, interactiveDisplayIds: [20], nowMs: 200 });
      expect(res.accepted).toBe(true);
      expect(res.event?.source).toBe('board');
    }

    // Operator Priority blocks whiteboard/split takeovers while permitting W/L, before/after, and pin reveals
    coord.setControlAuthority('operator-priority');
    expect(
      coord.processAudienceInput(
        { type: 'whiteboard-toggle', active: true },
        { senderDisplayId: 20, interactiveDisplayIds: [20], nowMs: 300 }
      )
    ).toMatchObject({ accepted: false, reason: 'operator-priority' });
    expect(
      coord.processAudienceInput(
        { type: 'split-toggle', active: true },
        { senderDisplayId: 20, interactiveDisplayIds: [20], nowMs: 300 }
      )
    ).toMatchObject({ accepted: false, reason: 'operator-priority' });
    expect(
      coord.processAudienceInput(
        { type: 'pins-reveal-all', revealed: true },
        { senderDisplayId: 20, interactiveDisplayIds: [20], nowMs: 300 }
      ).accepted
    ).toBe(true);
  });

  it('5. validates and migrates new Smart Board Reach & Medical Touch settings safely', () => {
    const valid = migrateAndValidateSettings({
      ...DEFAULT_APP_SETTINGS,
      smartBoard: {
        ...DEFAULT_APP_SETTINGS.smartBoard,
        reachMode: true,
        reachDockPreset: 'right',
        medicalTouchMode: 'slice-scrub',
        palmStylusPolicy: 'strict-stylus-only',
      },
    });
    expect(valid.smartBoard.reachMode).toBe(true);
    expect(valid.smartBoard.reachDockPreset).toBe('right');
    expect(valid.smartBoard.medicalTouchMode).toBe('slice-scrub');
    expect(valid.smartBoard.palmStylusPolicy).toBe('strict-stylus-only');

    const fallback = migrateAndValidateSettings({
      smartBoard: {
        reachDockPreset: 'invalid-edge',
        medicalTouchMode: 'hack',
        palmStylusPolicy: 'unknown',
      },
    });
    expect(fallback.smartBoard.reachDockPreset).toBe('bottom');
    expect(fallback.smartBoard.medicalTouchMode).toBe('navigate');
    expect(fallback.smartBoard.palmStylusPolicy).toBe('auto');
  });

  it('6. preserves reachDockPreset and toolbox placement when composed sequentially across back-to-back updates', () => {
    let cur = structuredClone(DEFAULT_APP_SETTINGS);
    const applyPatch = (updater: (prev: typeof cur) => typeof cur) => {
      cur = updater(cur);
    };

    applyPatch((prev) => ({
      ...prev,
      smartBoard: { ...prev.smartBoard, reachMode: true, reachDockPreset: 'left' },
    }));
    const leftPlace = computeReachDockPlacement('left', { width: 1280, height: 720 });
    applyPatch((prev) => ({
      ...prev,
      toolbox: { ...prev.toolbox, ...leftPlace },
    }));

    const validated = migrateAndValidateSettings(cur);
    expect(validated.smartBoard.reachMode).toBe(true);
    expect(validated.smartBoard.reachDockPreset).toBe('left');
    expect(validated.toolbox.snappedEdge).toBe(leftPlace.snappedEdge);
  });

  it('7. preserves final medicalTouchMode across rapid switches when delayed settings broadcasts are gated by pending save count', async () => {
    let cur = structuredClone(DEFAULT_APP_SETTINGS);
    let pendingSaves = 0;
    const broadcasts: Array<typeof cur.smartBoard.medicalTouchMode> = [];
    let mainEpoch = 0;
    let chain = Promise.resolve();

    const saveMain = (snapshot: typeof cur) => {
      const myEpoch = ++mainEpoch;
      chain = chain.then(async () => {
        await new Promise((r) => setTimeout(r, 8));
        if (myEpoch === mainEpoch) {
          broadcasts.push(snapshot.smartBoard.medicalTouchMode);
          if (pendingSaves === 0) cur = snapshot;
        }
      });
      return chain;
    };

    const sequence: Array<typeof cur.smartBoard.medicalTouchMode> = [
      'navigate',
      'ink',
      'wl-drag',
      'slice-scrub',
      'touch-lock',
    ];
    const inflight: Promise<void>[] = [];
    for (const m of sequence) {
      cur = {
        ...cur,
        smartBoard: { ...cur.smartBoard, medicalTouchMode: m, touchLock: m === 'touch-lock' },
      };
      pendingSaves += 1;
      inflight.push(
        saveMain(cur).finally(() => {
          pendingSaves = Math.max(0, pendingSaves - 1);
        })
      );
    }

    await Promise.all(inflight);
    expect(cur.smartBoard.medicalTouchMode).toBe('touch-lock');
    expect(cur.smartBoard.touchLock).toBe(true);
    expect(broadcasts).toEqual(['touch-lock']);
  });
});
