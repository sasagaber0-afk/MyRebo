import type { GestureActionId, GestureSettings } from '@shared/settings';

export interface TouchSampleInput {
  pointerId: number;
  x: number;
  y: number;
  pointerType: 'touch' | 'pen' | 'mouse' | string;
  width?: number;
  height?: number;
  pressure?: number;
  timestampMs?: number;
}

export type GestureRecognizedEvent =
  | {
      kind: 'pinch';
      scaleRatio: number;
      panDx: number;
      panDy: number;
      centerX: number;
      centerY: number;
    }
  | {
      kind: 'swipe-action';
      direction: 'up' | 'down' | 'left' | 'right';
      actionId: GestureActionId;
    }
  | {
      kind: 'three-finger-pan';
      dx: number;
      dy: number;
    }
  | {
      kind: 'rejected-palm';
      pointerId: number;
    };

interface TrackedTouch {
  startX: number;
  startY: number;
  curX: number;
  curY: number;
  lastSeenMs: number;
}

/**
 * Pure multi-touch gesture recognizer implementing:
 * - Palm contact rejection heuristic (oversized capacitive contacts ignored)
 * - Stylus isolation (active pen + short cooldown suppresses multi-finger slide flips)
 * - Clean pinch-to-zoom vs 2-finger parallel swipe disambiguation with single-latch per gesture
 * - Configurable 2-finger up/down/left/right actions (default: up -> prevSlide, down -> nextSlide)
 */
export class TouchGestureRecognizer {
  private readonly touches = new Map<number, TrackedTouch>();
  private latchedMode: 'none' | 'pinch' | 'swipe' | 'threePan' = 'none';
  private swipeFired = false;
  private prevPinchDist = 0;
  private prevPinchMid = { x: 0, y: 0 };
  private prevThreeMid = { x: 0, y: 0 };
  private stylusActiveUntilMs = 0;
  private static readonly STYLUS_ACTIVE_LEASE_MS = 1200;
  private static readonly TOUCH_STALE_TIMEOUT_MS = 4000;

  private pruneStaleTouches(nowMs: number): void {
    let removed = false;
    for (const [id, touch] of this.touches.entries()) {
      if (nowMs - touch.lastSeenMs > TouchGestureRecognizer.TOUCH_STALE_TIMEOUT_MS) {
        this.touches.delete(id);
        removed = true;
      }
    }
    if (removed) {
      if (this.touches.size < 3 && this.latchedMode === 'threePan') {
        this.latchedMode = 'none';
      }
      if (this.touches.size < 2) {
        this.resetTwoFingerSession();
      }
    }
  }

  public isPalmContact(sample: TouchSampleInput, settings: GestureSettings): boolean {
    if (!settings.palmFilterHeuristic) return false;
    if (sample.pointerType !== 'touch') return false;
    const w = sample.width ?? 0;
    const h = sample.height ?? 0;
    if (w > 42 || h > 42) return true;
    if (w > 0 && h > 0 && w * h > 1400) return true;
    return false;
  }

  public notifyStylusEvent(active: boolean, nowMs = Date.now()): void {
    // Bounded lease prevents dropped HID pen-up events from permanently locking touch navigation.
    this.stylusActiveUntilMs = active
      ? nowMs + TouchGestureRecognizer.STYLUS_ACTIVE_LEASE_MS
      : nowMs + 180;
    if (active) {
      this.resetTwoFingerSession();
    }
  }

  public isStylusLocked(settings: GestureSettings, nowMs = Date.now()): boolean {
    return settings.stylusIsolation && nowMs <= this.stylusActiveUntilMs;
  }

  public getActiveTouchCount(): number {
    return this.touches.size;
  }

  public resetAll(): void {
    this.touches.clear();
    this.resetTwoFingerSession();
  }

  private resetTwoFingerSession(): void {
    this.latchedMode = 'none';
    this.swipeFired = false;
    this.prevPinchDist = 0;
  }

  public onPointerDown(
    sample: TouchSampleInput,
    settings: GestureSettings
  ): GestureRecognizedEvent | null {
    const now = sample.timestampMs ?? Date.now();
    this.pruneStaleTouches(now);
    if (sample.pointerType === 'pen') {
      this.notifyStylusEvent(true, now);
      return null;
    }
    if (sample.pointerType !== 'touch') return null;

    if (this.isPalmContact(sample, settings)) {
      return { kind: 'rejected-palm', pointerId: sample.pointerId };
    }

    if (this.isStylusLocked(settings, now)) {
      return null;
    }

    this.touches.set(sample.pointerId, {
      startX: sample.x,
      startY: sample.y,
      curX: sample.x,
      curY: sample.y,
      lastSeenMs: now,
    });

    if (this.touches.size === 2) {
      const pts = [...this.touches.values()];
      pts[0].startX = pts[0].curX;
      pts[0].startY = pts[0].curY;
      pts[1].startX = pts[1].curX;
      pts[1].startY = pts[1].curY;
      this.prevPinchDist = Math.max(1, Math.hypot(pts[1].curX - pts[0].curX, pts[1].curY - pts[0].curY));
      this.prevPinchMid = {
        x: (pts[0].curX + pts[1].curX) * 0.5,
        y: (pts[0].curY + pts[1].curY) * 0.5,
      };
      this.latchedMode = 'none';
      this.swipeFired = false;
    } else if (this.touches.size === 3) {
      const pts = [...this.touches.values()];
      this.prevThreeMid = {
        x: (pts[0].curX + pts[1].curX + pts[2].curX) / 3,
        y: (pts[0].curY + pts[1].curY + pts[2].curY) / 3,
      };
      this.latchedMode = 'threePan';
    }
    return null;
  }

  public onPointerMove(
    sample: TouchSampleInput,
    settings: GestureSettings,
    touchSensitivity = 1.0
  ): GestureRecognizedEvent | null {
    const now = sample.timestampMs ?? Date.now();
    this.pruneStaleTouches(now);
    if (sample.pointerType === 'pen') {
      // Passive stylus hover (pressure === 0) must not engage stylus touch lockout
      if ((sample.pressure ?? 0) > 0) {
        this.notifyStylusEvent(true, now);
      }
      return null;
    }
    if (sample.pointerType !== 'touch') return null;

    const tracked = this.touches.get(sample.pointerId);
    if (!tracked) return null;
    tracked.curX = sample.x;
    tracked.curY = sample.y;
    tracked.lastSeenMs = now;

    if (!settings.enabled || this.isStylusLocked(settings, now)) {
      return null;
    }

    if (this.touches.size >= 3) {
      const pts = [...this.touches.values()];
      const midX = pts.slice(0, 3).reduce((s, p) => s + p.curX, 0) / 3;
      const midY = pts.slice(0, 3).reduce((s, p) => s + p.curY, 0) / 3;
      const dx = midX - this.prevThreeMid.x;
      const dy = midY - this.prevThreeMid.y;
      this.prevThreeMid = { x: midX, y: midY };
      if (Math.hypot(dx, dy) > 0.25) {
        return { kind: 'three-finger-pan', dx, dy };
      }
      return null;
    }

    if (this.touches.size === 2) {
      const [a, b] = [...this.touches.values()];
      const midX = (a.curX + b.curX) * 0.5;
      const midY = (a.curY + b.curY) * 0.5;
      const dist = Math.max(1, Math.hypot(b.curX - a.curX, b.curY - a.curY));

      const daX = a.curX - a.startX;
      const daY = a.curY - a.startY;
      const dbX = b.curX - b.startX;
      const dbY = b.curY - b.startY;

      const avgDx = (daX + dbX) * 0.5;
      const avgDy = (daY + dbY) * 0.5;
      const dot = daX * dbX + daY * dbY;
      const magA = Math.hypot(daX, daY);
      const magB = Math.hypot(dbX, dbY);
      const minMag = Math.min(magA, magB);
      const cosTheta = magA > 1 && magB > 1 ? dot / (magA * magB) : 0;
      const centroidDisp = Math.hypot(avgDx, avgDy);
      const startDist = Math.max(1, Math.hypot(b.startX - a.startX, b.startY - a.startY));
      const pinchDeltaTotal = Math.abs(dist - startDist);

      const effThreshold = Math.max(
        20,
        settings.twoFingerSwipeThresholdPx / Math.max(0.5, touchSensitivity)
      );

      if (this.latchedMode === 'none') {
        const bothMovingOpposite = minMag >= 8 && cosTheta < -0.2 && pinchDeltaTotal >= 14;
        const singleAnchorSpread = pinchDeltaTotal >= 48 && pinchDeltaTotal >= centroidDisp * 1.45;
        if (settings.pinchZoomEnabled && (bothMovingOpposite || singleAnchorSpread)) {
          this.latchedMode = 'pinch';
        } else if (
          minMag >= effThreshold * 0.5 &&
          cosTheta > 0.35 &&
          centroidDisp >= effThreshold &&
          pinchDeltaTotal < effThreshold * 0.65
        ) {
          this.latchedMode = 'swipe';
        }
      }

      if (this.latchedMode === 'pinch' && settings.pinchZoomEnabled) {
        const scaleRatio = dist / Math.max(1, this.prevPinchDist);
        const panDx = midX - this.prevPinchMid.x;
        const panDy = midY - this.prevPinchMid.y;
        this.prevPinchDist = dist;
        this.prevPinchMid = { x: midX, y: midY };
        return {
          kind: 'pinch',
          scaleRatio,
          panDx,
          panDy,
          centerX: midX,
          centerY: midY,
        };
      }

      if (this.latchedMode === 'swipe' && !this.swipeFired) {
        this.swipeFired = true;
        let direction: 'up' | 'down' | 'left' | 'right';
        if (Math.abs(avgDy) >= Math.abs(avgDx)) {
          direction = avgDy < 0 ? 'up' : 'down';
          if (settings.reverseVerticalSwipe) {
            direction = direction === 'up' ? 'down' : 'up';
          }
        } else {
          direction = avgDx < 0 ? 'left' : 'right';
        }
        const actionId =
          direction === 'up'
            ? settings.twoFingerSwipeUp
            : direction === 'down'
            ? settings.twoFingerSwipeDown
            : direction === 'left'
            ? settings.twoFingerSwipeLeft
            : settings.twoFingerSwipeRight;

        if (actionId !== 'none') {
          return { kind: 'swipe-action', direction, actionId };
        }
      }
    }

    return null;
  }

  public onPointerUpOrCancel(
    sample: Pick<TouchSampleInput, 'pointerId' | 'pointerType' | 'timestampMs'>
  ): void {
    const now = sample.timestampMs ?? Date.now();
    if (sample.pointerType === 'pen') {
      this.notifyStylusEvent(false, now);
      return;
    }
    this.touches.delete(sample.pointerId);
    if (this.touches.size < 3 && this.latchedMode === 'threePan') {
      this.latchedMode = 'none';
    }
    if (this.touches.size < 2) {
      this.resetTwoFingerSession();
    }
  }
}
