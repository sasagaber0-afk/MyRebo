import { describe, expect, it } from 'vitest';
import { AnnotationStore, DEFAULT_ANNOTATION_SETTINGS, createAnnotationItem } from '../src/engine/annotations/annotationEngine';
import { DicomDecodeWorkerPool } from '../src/engine/dicom/dicomWorkerPool';
import { TouchGestureRecognizer } from '../src/engine/input/gestureEngine';
import { evaluateResourcePolicyWithHysteresis, resolveAdaptiveResourcePolicy } from '../src/shared/resourcePolicy';
import { DEFAULT_APP_SETTINGS } from '../src/shared/settings';

const GIB = 1024 * 1024 * 1024;

describe('Smart Board Freeze & Performance Hardening', () => {
  it('stylus hover (pressure 0) and dropped pen pointerup never permanently lock touch navigation', () => {
    const rec = new TouchGestureRecognizer();
    const g = { ...DEFAULT_APP_SETTINGS.gestures, enabled: true, stylusIsolation: true };

    // Passive stylus hover (pressure 0) over Smart Board must not engage stylus lockout
    rec.onPointerMove({ pointerId: 9, x: 200, y: 200, pointerType: 'pen', pressure: 0, timestampMs: 1000 }, g);
    expect(rec.isStylusLocked(g, 1001)).toBe(false);

    // Active stylus contact engages finite 1200ms lease; never Infinity
    rec.onPointerDown({ pointerId: 9, x: 200, y: 200, pointerType: 'pen', pressure: 0.7, timestampMs: 2000 }, g);
    expect(rec.isStylusLocked(g, 2500)).toBe(true);
    // Even if HID drops pen pointerup, touch recovers automatically after lease expires
    expect(rec.isStylusLocked(g, 3500)).toBe(false);
  });

  it('prunes stale orphaned touches after 4000ms so dropped HID pointerup cannot jam gestures', () => {
    const rec = new TouchGestureRecognizer();
    const g = { ...DEFAULT_APP_SETTINGS.gestures, enabled: true };

    rec.onPointerDown({ pointerId: 1, x: 100, y: 100, pointerType: 'touch', timestampMs: 1000 }, g);
    expect(rec.getActiveTouchCount()).toBe(1);

    // 5 seconds later without pointerup for pointerId=1, next touch cleanly prunes orphaned contact
    rec.onPointerDown({ pointerId: 2, x: 300, y: 300, pointerType: 'touch', timestampMs: 6000 }, g);
    expect(rec.getActiveTouchCount()).toBe(1);
  });

  it('AnnotationStore pruneExpiredTemporary skips scanning in O(1) when no temporary ink exists and expires stale ink accurately', () => {
    const store = new AnnotationStore();
    const slideId = 'slide-1';
    const permItem = createAnnotationItem(
      slideId,
      'pen',
      { ...DEFAULT_ANNOTATION_SETTINGS, temporary: false },
      [{ x: 10, y: 10 }, { x: 20, y: 20 }]
    );
    store.addItem(permItem);
    // With 0 temporary items, pruning immediately returns false without modifying map references
    const beforeMap = store.getAll();
    expect(store.pruneExpiredTemporary(5000, Date.now() + 60_000)).toBe(false);
    expect(store.getAll()).toBe(beforeMap);

    const tempItem = createAnnotationItem(
      slideId,
      'pen',
      { ...DEFAULT_ANNOTATION_SETTINGS, temporary: true },
      [{ x: 30, y: 30 }, { x: 40, y: 40 }]
    );
    store.addItem(tempItem);
    expect(store.getForSlide(slideId)).toHaveLength(2);
    expect(store.pruneExpiredTemporary(5000, tempItem.createdAt + 1000)).toBe(false);
    expect(store.pruneExpiredTemporary(5000, tempItem.createdAt + 6000)).toBe(true);
    expect(store.getForSlide(slideId)).toHaveLength(1);
    expect(store.getForSlide(slideId)[0].id).toBe(permItem.id);
    // Once pruned back to 0 temporary items, subsequent ticks remain no-op
    expect(store.pruneExpiredTemporary(5000, tempItem.createdAt + 12000)).toBe(false);
  });

  it('DICOM worker pool yields low-priority prefetch during active user navigation while dispatching high-priority immediately', async () => {
    const pool = new DicomDecodeWorkerPool(1);
    pool.notifyUserInteraction(180);

    // Invalid tiny payload suffices to prove immediate vs deferred queue dispatch deterministically
    const order: string[] = [];
    const lowPromise = pool
      .decodeDicomFile('doc-a', 'prefetch.dcm', new Uint8Array([1, 2, 3]), { priority: 'low' })
      .catch(() => {
        order.push('low');
      });
    const highPromise = pool
      .decodeDicomFile('doc-a', 'active.dcm', new Uint8Array([1, 2, 3]), { priority: 'high' })
      .catch(() => {
        order.push('high');
      });

    await Promise.all([lowPromise, highPromise]);
    expect(order[0]).toBe('high');
    pool.dispose();
  });

  it('resource policy hysteresis prevents tier oscillation near free-memory boundary', () => {
    const lowPrev = resolveAdaptiveResourcePolicy({
      cpuCores: 4,
      totalMemoryBytes: 16 * GIB,
      freeMemoryBytes: 1.0 * GIB,
    });
    expect(lowPrev.tier).toBe('low');

    // Recovering slightly above 1.25 GiB (1.6 GiB) stays in low due to +1 GiB hysteresis band (< 2.25 GiB)
    const slightRecovery = evaluateResourcePolicyWithHysteresis(lowPrev, {
      cpuCores: 4,
      totalMemoryBytes: 16 * GIB,
      freeMemoryBytes: 1.6 * GIB,
    });
    expect(slightRecovery.tier).toBe('low');

    // Sustained headroom above 2.25 GiB (3.0 GiB) promotes cleanly back to mid
    const strongRecovery = evaluateResourcePolicyWithHysteresis(lowPrev, {
      cpuCores: 4,
      totalMemoryBytes: 16 * GIB,
      freeMemoryBytes: 3.0 * GIB,
    });
    expect(strongRecovery.tier).toBe('mid');
  });
});
