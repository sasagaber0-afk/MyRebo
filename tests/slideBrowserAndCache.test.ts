import { describe, expect, it } from 'vitest';
import { addSlideAt, reorderSlidesByIds } from '@engine/editor/slideOperations';
import { HistoryManager } from '@engine/editor/historyManager';
import { createBlankDocument } from '@engine/document/documentFactory';
import {
  buildThumbnailCacheKey,
  computeAnnotationSignature,
  computeSlideContentRevision,
  LRUBitmapCache,
  quantizeThumbnailWidth,
} from '@engine/renderer/thumbnailCache';
import {
  computeVirtualizedWindow,
  isSlideOrganizationAllowed,
} from '@renderer/components/SlideBrowser';
import { matchesAction, resolveShortcuts } from '@shared/shortcuts';

describe('Task C — Thumbnail Cache, Slide Browser Virtualization & Safe Organization', () => {
  it('enforces bounded LRU eviction, recency refresh, and slide/doc invalidation', () => {
    const evicted: string[] = [];
    // LRUBitmapCache clamps min capacity to 8
    const cache = new LRUBitmapCache<string>(8, (_val, key) => evicted.push(key));

    for (let i = 1; i <= 10; i++) {
      const slideKey = `doc1|s${i}|rev|120|1|0`;
      cache.set(slideKey, `bmp-${i}`);
      if (i === 1) {
        // Immediately access s1 while pushing more keys so s2/s3 become oldest instead of s1
      }
      if (i === 4) {
        expect(cache.get('doc1|s1|rev|120|1|0')).toBe('bmp-1');
      }
    }

    expect(cache.getStats().size).toBe(8);
    expect(cache.peek('doc1|s1|rev|120|1|0')).toBe('bmp-1'); // Survived due to LRU touch!
    expect(cache.peek('doc1|s2|rev|120|1|0')).toBeUndefined(); // Evicted
    expect(evicted).toContain('doc1|s2|rev|120|1|0');

    cache.set('doc2|s99|rev|240|2|0', 'other-doc');
    const removedSlide = cache.invalidateBySlideId('s10');
    expect(removedSlide).toBe(1);
    const removedDoc = cache.invalidateByDocId('doc1');
    expect(removedDoc).toBe(6);
    expect(cache.peek('doc2|s99|rev|240|2|0')).toBe('other-doc');
  });

  it('quantizes thumbnail widths into stable resolution buckets and tracks content/annotation revisions', () => {
    expect(quantizeThumbnailWidth(96)).toBe(120);
    expect(quantizeThumbnailWidth(145)).toBe(120);
    expect(quantizeThumbnailWidth(180)).toBe(240);
    expect(quantizeThumbnailWidth(290)).toBe(240);
    expect(quantizeThumbnailWidth(360)).toBe(420);

    const doc = createBlankDocument('Cache Keys');
    const slide = doc.slides[0];
    const rev1 = computeSlideContentRevision(slide, 100);
    const key1 = buildThumbnailCacheKey({
      docId: doc.id,
      slideId: slide.id,
      contentRev: rev1,
      bucketWidth: 240,
      dpr: 2,
      annSig: computeAnnotationSignature([]),
    });

    slide.dirty = true;
    slide.notes = 'Updated lecture notes';
    const rev2 = computeSlideContentRevision(slide, 200);
    const key2 = buildThumbnailCacheKey({
      docId: doc.id,
      slideId: slide.id,
      contentRev: rev2,
      bucketWidth: 240,
      dpr: 2,
      annSig: computeAnnotationSignature([
        {
          id: 'a1',
          slideId: slide.id,
          kind: 'pen',
          color: '#ef4444',
          thickness: 3,
          opacity: 1,
          temporary: false,
          points: [{ x: 10, y: 10 }, { x: 20, y: 20 }],
          createdAt: 1,
        },
      ]),
    });

    expect(key1).not.toBe(key2);
  });

  it('virtualizes 500-slide Grid & 120-slide Filmstrip cleanly to a small visible slice', () => {
    const win500 = computeVirtualizedWindow({
      totalItems: 500,
      columns: 4,
      scrollOffset: 0,
      viewportExtent: 640,
      itemMainExtent: 150,
      overscanRows: 2,
    });
    expect(win500.totalRows).toBe(125);
    expect(win500.startIndex).toBe(0);
    expect(win500.endIndex - win500.startIndex + 1).toBeLessThanOrEqual(36);
    expect(win500.totalExtentPx).toBe(125 * 150);

    const scrolled500 = computeVirtualizedWindow({
      totalItems: 500,
      columns: 4,
      scrollOffset: 15000,
      viewportExtent: 640,
      itemMainExtent: 150,
      overscanRows: 2,
    });
    expect(scrolled500.startIndex).toBeGreaterThan(350);
    expect(scrolled500.offsetBeforePx).toBeGreaterThan(12000);
    expect(scrolled500.endIndex - scrolled500.startIndex + 1).toBeLessThanOrEqual(40);

    const strip120 = computeVirtualizedWindow({
      totalItems: 120,
      columns: 1,
      scrollOffset: 1600,
      viewportExtent: 800,
      itemMainExtent: 160,
      overscanRows: 2,
    });
    expect(strip120.startIndex).toBe(8);
    expect(strip120.endIndex).toBe(17);
  });

  it('guards read-only decks from structural slide organization while allowing undo/redo on PPTX decks', () => {
    const doc = createBlankDocument('Editable');
    doc.sourceFormat = 'pptx';
    expect(isSlideOrganizationAllowed(doc).allowed).toBe(true);

    doc.sourceFormat = 'pdf';
    expect(isSlideOrganizationAllowed(doc).allowed).toBe(false);
    doc.sourceFormat = 'ppt';
    expect(isSlideOrganizationAllowed(doc).allowed).toBe(false);
    doc.sourceFormat = 'pptm';
    expect(isSlideOrganizationAllowed(doc).allowed).toBe(false);

    // Safe undo/redo test
    doc.sourceFormat = 'pptx';
    const history = new HistoryManager();
    let cur = addSlideAt(doc, 'blank', 1).doc;
    const id0 = cur.slides[0].id;
    const id1 = cur.slides[1].id;
    cur = history.commitTransform(cur, 'Reorder Slides', (d) => reorderSlidesByIds(d, [id1], 0));
    expect(cur.slides[0].id).toBe(id1);
    const undone = history.undo(cur);
    expect(undone?.slides[0].id).toBe(id0);
  });

  it('binds Shift+G to openSlideBrowser without conflicting with bare G radGrayscale', () => {
    const keymap = resolveShortcuts();
    const shiftG = {
      code: 'KeyG',
      key: 'G',
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: true,
    } as KeyboardEvent;
    const bareG = {
      code: 'KeyG',
      key: 'g',
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
    } as KeyboardEvent;

    expect(matchesAction(shiftG, 'openSlideBrowser', keymap)).toBe(true);
    expect(matchesAction(bareG, 'openSlideBrowser', keymap)).toBe(false);
    expect(matchesAction(bareG, 'radGrayscale', keymap)).toBe(true);
    expect(matchesAction(shiftG, 'radGrayscale', keymap)).toBe(false);
  });
});
