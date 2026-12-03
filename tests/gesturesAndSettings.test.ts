import { describe, expect, it } from 'vitest';
import { TouchGestureRecognizer } from '@engine/input/gestureEngine';
import {
  DEFAULT_APP_SETTINGS,
  migrateAndValidateSettings,
  resetSettingsSection,
} from '@shared/settings';

describe('Task E — Touch Gestures, Stylus Isolation & Settings v2 Migration', () => {
  it('recognizes default 2-finger swipe up as prevSlide and swipe down as nextSlide with single-latch per gesture', () => {
    const rec = new TouchGestureRecognizer();
    const gs = { ...DEFAULT_APP_SETTINGS.gestures };

    // Two fingers touch down at y=300
    rec.onPointerDown({ pointerId: 1, x: 200, y: 300, pointerType: 'touch', timestampMs: 10 }, gs);
    rec.onPointerDown({ pointerId: 2, x: 260, y: 300, pointerType: 'touch', timestampMs: 12 }, gs);

    // Move both fingers together UP (-75px -> y=225): should trigger prevSlide ONCE
    const move1 = rec.onPointerMove({ pointerId: 1, x: 202, y: 225, pointerType: 'touch', timestampMs: 25 }, gs);
    expect(move1).toBeNull(); // waiting on finger 2 move to confirm parallel displacement
    const move2 = rec.onPointerMove({ pointerId: 2, x: 262, y: 225, pointerType: 'touch', timestampMs: 30 }, gs);
    expect(move2).toEqual({
      kind: 'swipe-action',
      direction: 'up',
      actionId: 'prevSlide',
    });

    // Further continuous movement in the SAME swipe must NOT re-trigger (single latch)
    const move3 = rec.onPointerMove({ pointerId: 1, x: 204, y: 120, pointerType: 'touch', timestampMs: 45 }, gs);
    const move4 = rec.onPointerMove({ pointerId: 2, x: 264, y: 120, pointerType: 'touch', timestampMs: 50 }, gs);
    expect(move3).toBeNull();
    expect(move4).toBeNull();

    // Release fingers cleanly
    rec.onPointerUpOrCancel({ pointerId: 1, pointerType: 'touch', timestampMs: 60 });
    rec.onPointerUpOrCancel({ pointerId: 2, pointerType: 'touch', timestampMs: 65 });

    // New gesture: 2-finger swipe DOWN (+80px) triggers nextSlide
    rec.onPointerDown({ pointerId: 3, x: 200, y: 150, pointerType: 'touch', timestampMs: 100 }, gs);
    rec.onPointerDown({ pointerId: 4, x: 260, y: 150, pointerType: 'touch', timestampMs: 102 }, gs);
    rec.onPointerMove({ pointerId: 3, x: 202, y: 230, pointerType: 'touch', timestampMs: 120 }, gs);
    const downRes = rec.onPointerMove({ pointerId: 4, x: 262, y: 230, pointerType: 'touch', timestampMs: 124 }, gs);
    expect(downRes).toEqual({
      kind: 'swipe-action',
      direction: 'down',
      actionId: 'nextSlide',
    });
  });

  it('supports reverseVerticalSwipe and custom swipe action mapping', () => {
    const rec = new TouchGestureRecognizer();
    const gs = {
      ...DEFAULT_APP_SETTINGS.gestures,
      reverseVerticalSwipe: true,
      twoFingerSwipeLeft: 'toggleSlideBrowser' as const,
    };

    rec.onPointerDown({ pointerId: 1, x: 200, y: 300, pointerType: 'touch' }, gs);
    rec.onPointerDown({ pointerId: 2, x: 260, y: 300, pointerType: 'touch' }, gs);
    rec.onPointerMove({ pointerId: 1, x: 200, y: 220, pointerType: 'touch' }, gs);
    const reversedRes = rec.onPointerMove({ pointerId: 2, x: 260, y: 220, pointerType: 'touch' }, gs);
    expect(reversedRes).toEqual({
      kind: 'swipe-action',
      direction: 'down',
      actionId: 'nextSlide',
    });

    rec.resetAll();
    rec.onPointerDown({ pointerId: 5, x: 400, y: 200, pointerType: 'touch' }, gs);
    rec.onPointerDown({ pointerId: 6, x: 400, y: 260, pointerType: 'touch' }, gs);
    rec.onPointerMove({ pointerId: 5, x: 310, y: 200, pointerType: 'touch' }, gs);
    const customLeft = rec.onPointerMove({ pointerId: 6, x: 310, y: 260, pointerType: 'touch' }, gs);
    expect(customLeft).toEqual({
      kind: 'swipe-action',
      direction: 'left',
      actionId: 'toggleSlideBrowser',
    });
  });

  it('cleanly disambiguates pinch-to-zoom from parallel 2-finger swipe', () => {
    const rec = new TouchGestureRecognizer();
    const gs = { ...DEFAULT_APP_SETTINGS.gestures };

    // Fingers start 80px apart and spread apart symmetrically (opposite directions)
    rec.onPointerDown({ pointerId: 1, x: 200, y: 200, pointerType: 'touch' }, gs);
    rec.onPointerDown({ pointerId: 2, x: 280, y: 200, pointerType: 'touch' }, gs);

    rec.onPointerMove({ pointerId: 1, x: 160, y: 200, pointerType: 'touch' }, gs);
    const pinchRes = rec.onPointerMove({ pointerId: 2, x: 320, y: 200, pointerType: 'touch' }, gs);

    expect(pinchRes?.kind).toBe('pinch');
    if (pinchRes?.kind === 'pinch') {
      expect(pinchRes.scaleRatio).toBeCloseTo(2.0, 1);
    }
  });

  it('rejects oversized palm contacts and isolates touch gestures while stylus is active', () => {
    const rec = new TouchGestureRecognizer();
    const gs = { ...DEFAULT_APP_SETTINGS.gestures };

    // Oversized palm (>42px width)
    const palm = rec.onPointerDown(
      { pointerId: 9, x: 300, y: 300, pointerType: 'touch', width: 58, height: 48 },
      gs
    );
    expect(palm).toEqual({ kind: 'rejected-palm', pointerId: 9 });
    expect(rec.getActiveTouchCount()).toBe(0);

    // Active stylus locks out touch gestures during pen down + 180ms cooldown
    rec.onPointerDown({ pointerId: 10, x: 150, y: 150, pointerType: 'pen', timestampMs: 1000 }, gs);
    const blockedTouch = rec.onPointerDown({ pointerId: 11, x: 200, y: 200, pointerType: 'touch', timestampMs: 1010 }, gs);
    expect(blockedTouch).toBeNull();
    expect(rec.getActiveTouchCount()).toBe(0);

    // Lift stylus at t=1050 -> still locked at t=1150, unlocked after t=1250
    rec.onPointerUpOrCancel({ pointerId: 10, pointerType: 'pen', timestampMs: 1050 });
    expect(rec.isStylusLocked(gs, 1150)).toBe(true);
    expect(rec.isStylusLocked(gs, 1260)).toBe(false);
  });

  it('losslessly migrates v1 settings to v2, clamps corrupted fields, and resets sections cleanly', () => {
    const legacyV1 = {
      theme: 'light',
      autosaveIntervalSec: 45,
      showShortcutHints: false,
      smartBoard: {
        touchSensitivity: 9.9, // out-of-range -> should clamp to 2.0
        twoFingerPinchZoom: false,
        toolbarScale: 'xl',
      },
      customShortcuts: { toolPen: null },
      recentFiles: [{ filePath: '/tmp/deck.pptx', title: 'Deck', openedAt: 123, lastSlideIndex: 4 }],
    };

    const migrated = migrateAndValidateSettings(legacyV1);
    expect(migrated.settingsVersion).toBe(2);
    expect(migrated.theme).toBe('light');
    expect(migrated.autosaveIntervalSec).toBe(45);
    expect(migrated.showShortcutHints).toBe(false);
    expect(migrated.smartBoard.touchSensitivity).toBe(2.0);
    expect(migrated.smartBoard.toolbarScale).toBe('xl');
    expect(migrated.gestures.pinchZoomEnabled).toBe(false); // Carried from v1 smartBoard!
    expect(migrated.gestures.twoFingerSwipeUp).toBe('prevSlide');
    expect(migrated.gestures.twoFingerSwipeDown).toBe('nextSlide');
    expect(migrated.recentFiles.length).toBe(1);

    // Section reset leaves recentFiles & other sections intact
    const resetGest = resetSettingsSection(migrated, 'gestures');
    expect(resetGest.gestures.pinchZoomEnabled).toBe(true);
    expect(resetGest.theme).toBe('light');

    const resetAll = resetSettingsSection(migrated, 'all');
    expect(resetAll.theme).toBe('dark');
    expect(resetAll.recentFiles.length).toBe(1); // Recent files preserved across settings reset
  });
});
