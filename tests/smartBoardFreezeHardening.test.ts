import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AnnotationStore, DEFAULT_ANNOTATION_SETTINGS, createAnnotationItem } from '../src/engine/annotations/annotationEngine';
import { DicomDecodeWorkerPool } from '../src/engine/dicom/dicomWorkerPool';
import { TouchGestureRecognizer } from '../src/engine/input/gestureEngine';
import { StorageAndRecoveryManager } from '../src/main/recoveryManager';
import { evaluateResourcePolicyWithHysteresis, resolveAdaptiveResourcePolicy } from '../src/shared/resourcePolicy';
import { DEFAULT_APP_SETTINGS } from '../src/shared/settings';

const GIB = 1024 * 1024 * 1024;
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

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

  it('AnnotationStore keeps temporaryCount exact across mutations, partial erase, transaction rollback, owner undo/redo, and persistent reload', () => {
    const store = new AnnotationStore();
    const sid = 's-temp-inv';
    const temp1 = createAnnotationItem(
      sid,
      'pen',
      { ...DEFAULT_ANNOTATION_SETTINGS, temporary: true },
      [{ x: 10, y: 10 }, { x: 40, y: 10 }],
      undefined,
      { author: 'operator' }
    );
    const temp2 = createAnnotationItem(
      sid,
      'pen',
      { ...DEFAULT_ANNOTATION_SETTINGS, temporary: true },
      [{ x: 10, y: 50 }, { x: 40, y: 50 }],
      undefined,
      { author: 'board' }
    );
    const perm1 = createAnnotationItem(
      sid,
      'pen',
      { ...DEFAULT_ANNOTATION_SETTINGS, temporary: false },
      [{ x: 10, y: 90 }, { x: 40, y: 90 }]
    );

    expect(store.getTemporaryCount()).toBe(0);
    store.addItem(temp1);
    store.addItem(temp2);
    store.addItem(perm1);
    expect(store.getTemporaryCount()).toBe(2);

    // Partial erase splits temp1 into two temporary pieces -> count increases accurately
    store.beginTransaction(sid, 'operator');
    store.eraseAlongSegment(sid, { x: 25, y: 0 }, { x: 25, y: 20 }, 4, 'partial', 'operator');
    expect(store.getTemporaryCount()).toBe(3);

    // Cancelled erase transaction restores original temporaryCount (2)
    store.cancelTransaction();
    expect(store.getTemporaryCount()).toBe(2);

    // Converting temp2 to persistent updates count -> 1, then board undo/redo stays consistent
    store.updateItemsById(sid, (it) => ({ ...it, temporary: false }), [temp2.id], true, 'board');
    expect(store.getTemporaryCount()).toBe(1);
    expect(store.undoForOwner('board')).toBe(true);
    expect(store.getTemporaryCount()).toBe(2);
    expect(store.redoForOwner('board')).toBe(true);
    expect(store.getTemporaryCount()).toBe(1);

    // Clear layer drops remaining temp1
    store.clearLayerOnSlide(sid, 'live-ink', 'operator');
    expect(store.getTemporaryCount()).toBe(0);
    expect(store.pruneExpiredTemporary(5000, Date.now() + 99_999)).toBe(false);

    // Undo restores temp1, then loadPersistentState resets temp count to 0
    store.undo();
    expect(store.getTemporaryCount()).toBe(1);
    store.loadPersistentState({ [sid]: [perm1] });
    expect(store.getTemporaryCount()).toBe(0);
  });

  it('StorageAndRecoveryManager prevents concurrent clear/save snapshot resurrection and flushes cleanly', async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-rec-race-'));
    tempDirs.push(userData);
    const mgr = new StorageAndRecoveryManager(userData);

    const pWrite1 = mgr.writeRecoverySnapshot({
      docId: 'race_doc_1',
      title: 'Race Case',
      savedAt: 1000,
      documentJson: '{"slides":[1]}',
    });
    const pClear1 = mgr.clearRecoverySnapshot('race_doc_1');
    await Promise.all([pWrite1, pClear1]);
    expect(mgr.listRecoverySnapshots()).toEqual([]);

    // Now test global clearAllRecoverySnapshots against queued per-doc writes
    const pWrite2 = mgr.writeRecoverySnapshot({
      docId: 'race_doc_2',
      title: 'Race Case 2',
      savedAt: 2000,
      documentJson: '{"slides":[2]}',
    });
    const pClearAll = mgr.clearAllRecoverySnapshots();
    await Promise.all([pWrite2, pClearAll]);
    expect(mgr.listRecoverySnapshots()).toEqual([]);

    // Valid sequential write persists cleanly and flushPendingWrites resolves cleanly
    await mgr.writeRecoverySnapshot({
      docId: 'race_doc_3',
      title: 'Saved Case 3',
      savedAt: 3000,
      documentJson: '{"slides":[3]}',
    });
    await mgr.flushPendingWrites();
    expect(mgr.listRecoverySnapshots().map((e) => e.docId)).toEqual(['race_doc_3']);

    // Failed write rejects (never swallows I/O error silently) so caller autosave retries on next tick
    const recDir = path.join(userData, 'recovery');
    if (process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0) {
      fs.chmodSync(recDir, 0o555);
      try {
        await expect(
          mgr.writeRecoverySnapshot({
            docId: 'race_doc_fail',
            title: 'Should Reject',
            savedAt: 4000,
            documentJson: '{"slides":[]}',
          })
        ).rejects.toThrow();
      } finally {
        fs.chmodSync(recDir, 0o755);
      }
    }
  });

  it('TouchGestureRecognizer pointercancel/lost-capture recovery clears active touches cleanly without stranding navigation', () => {
    const rec = new TouchGestureRecognizer();
    const g = { ...DEFAULT_APP_SETTINGS.gestures, enabled: true, stylusIsolation: true };

    rec.onPointerDown({ pointerId: 11, x: 50, y: 50, pointerType: 'touch', timestampMs: 100 }, g);
    rec.onPointerDown({ pointerId: 12, x: 150, y: 50, pointerType: 'touch', timestampMs: 110 }, g);
    expect(rec.getActiveTouchCount()).toBe(2);

    rec.onPointerUpOrCancel({ pointerId: 11, pointerType: 'touch', timestampMs: 150 });
    rec.onPointerUpOrCancel({ pointerId: 12, pointerType: 'touch', timestampMs: 160 });
    expect(rec.getActiveTouchCount()).toBe(0);

    rec.onPointerDown({ pointerId: 13, x: 200, y: 200, pointerType: 'pen', pressure: 0.6, timestampMs: 200 }, g);
    rec.onPointerUpOrCancel({ pointerId: 13, pointerType: 'pen', timestampMs: 250 });
    expect(rec.isStylusLocked(g, 500)).toBe(false);
  });
});
