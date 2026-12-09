import type { AnnotationItem, SlideFlowDocument, SlideModel } from '@shared/documentModel';
import { fitSlide } from '@engine/zoom/zoomEngine';
import { acquirePdfLease, registerPdfCleanupListener } from '@engine/parser/pdfParser';
import type { SlideRenderer } from './slideRenderer';

export type ThumbnailBucketWidth = 120 | 240 | 420;

export function quantizeThumbnailWidth(logicalWidth: number): ThumbnailBucketWidth {
  if (logicalWidth <= 145) return 120;
  if (logicalWidth <= 290) return 240;
  return 420;
}

export function computeAnnotationSignature(annotations?: AnnotationItem[]): string {
  if (!annotations || annotations.length === 0) return '0';
  let sum = 0;
  for (let i = 0; i < annotations.length; i++) {
    const a = annotations[i];
    sum = (sum * 31 + a.points.length + Math.round(a.thickness * 10) + (a.revealed ? 7 : 0)) | 0;
  }
  return `${annotations.length}_${sum}`;
}

export function computeSlideContentRevision(slide: SlideModel, docModified = 0): string {
  // Fast deterministic structural fingerprint so edited/dirty slides invalidate automatically
  let hash = slide.elements.length * 17 + (slide.notes?.length ?? 0) * 3;
  for (let i = 0; i < slide.elements.length; i++) {
    const el = slide.elements[i];
    hash =
      (hash * 31 +
        Math.round(el.x + el.y + el.width + el.height) +
        (el.hidden ? 1 : 0)) |
      0;
  }
  const modStamp = slide.dirty ? docModified : 0;
  return `${slide.id}:${slide.background.type}:${modStamp}:${hash}`;
}

export function buildThumbnailCacheKey(params: {
  docId: string;
  slideId: string;
  contentRev: string;
  bucketWidth: ThumbnailBucketWidth;
  dpr: number;
  annSig: string;
}): string {
  const dprBucket = params.dpr >= 1.5 ? 2 : 1;
  return `${params.docId}|${params.slideId}|${params.contentRev}|${params.bucketWidth}|${dprBucket}|${params.annSig}`;
}

export interface ThumbnailCacheStats {
  size: number;
  maxEntries: number;
  hits: number;
  misses: number;
  evictions: number;
}

/**
 * Bounded LRU thumbnail cache that stores pre-rendered bitmaps/canvases across width buckets
 * and serializes heavy offscreen PDF rasterization so scrolling large decks stays smooth.
 */
export class LRUBitmapCache<TBitmap> {
  private readonly cache = new Map<string, TBitmap>();
  private readonly maxEntries: number;
  private readonly onEvict?: (bitmap: TBitmap, key: string) => void;
  private hits = 0;
  private misses = 0;
  private evictions = 0;

  constructor(maxEntries = 160, onEvict?: (bitmap: TBitmap, key: string) => void) {
    this.maxEntries = Math.max(8, maxEntries);
    this.onEvict = onEvict;
  }

  public get(key: string): TBitmap | undefined {
    const existing = this.cache.get(key);
    if (existing === undefined) {
      this.misses += 1;
      return undefined;
    }
    this.hits += 1;
    // Refresh recency
    this.cache.delete(key);
    this.cache.set(key, existing);
    return existing;
  }

  public peek(key: string): TBitmap | undefined {
    return this.cache.get(key);
  }

  public set(key: string, bitmap: TBitmap): void {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    }
    this.cache.set(key, bitmap);
    while (this.cache.size > this.maxEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestVal = this.cache.get(oldestKey);
      this.cache.delete(oldestKey);
      this.evictions += 1;
      if (oldestVal !== undefined) {
        this.onEvict?.(oldestVal, oldestKey);
      }
    }
  }

  public invalidateBySlideId(slideId: string): number {
    let removed = 0;
    const token = `|${slideId}|`;
    for (const [key, val] of this.cache.entries()) {
      if (key.includes(token)) {
        this.cache.delete(key);
        this.onEvict?.(val, key);
        removed += 1;
      }
    }
    return removed;
  }

  public invalidateByDocId(docId: string): number {
    let removed = 0;
    const prefix = `${docId}|`;
    for (const [key, val] of this.cache.entries()) {
      if (key.startsWith(prefix)) {
        this.cache.delete(key);
        this.onEvict?.(val, key);
        removed += 1;
      }
    }
    return removed;
  }

  public clear(): void {
    for (const [key, val] of this.cache.entries()) {
      this.onEvict?.(val, key);
    }
    this.cache.clear();
  }

  public getStats(): ThumbnailCacheStats {
    return {
      size: this.cache.size,
      maxEntries: this.maxEntries,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
    };
  }
}

export class SlideThumbnailService {
  private readonly lru: LRUBitmapCache<HTMLCanvasElement>;
  private readonly inflight = new Map<string, Promise<HTMLCanvasElement | null>>();
  private readonly docGenerations = new Map<string, number>();
  private clearGeneration = 0;
  private pdfQueue: Promise<void> = Promise.resolve();

  constructor(maxEntries = 160) {
    this.lru = new LRUBitmapCache<HTMLCanvasElement>(maxEntries, (canvas) => {
      canvas.width = 0;
      canvas.height = 0;
    });
  }

  public getCached(key: string): HTMLCanvasElement | undefined {
    return this.lru.get(key);
  }

  public invalidateSlide(slideId: string): number {
    return this.lru.invalidateBySlideId(slideId);
  }

  public invalidateDoc(docId: string): number {
    this.docGenerations.set(docId, (this.docGenerations.get(docId) ?? 0) + 1);
    const prefix = `${docId}|`;
    for (const key of [...this.inflight.keys()]) {
      if (key.startsWith(prefix)) {
        this.inflight.delete(key);
      }
    }
    return this.lru.invalidateByDocId(docId);
  }

  public clear(): void {
    this.clearGeneration += 1;
    this.docGenerations.clear();
    this.inflight.clear();
    this.lru.clear();
  }

  public getStats(): ThumbnailCacheStats {
    return this.lru.getStats();
  }

  public getOrRender(params: {
    doc: SlideFlowDocument;
    slide: SlideModel;
    renderer: SlideRenderer;
    logicalWidth: number;
    dpr: number;
    annotations?: AnnotationItem[];
  }): Promise<HTMLCanvasElement | null> {
    const { doc, slide, renderer, logicalWidth, dpr, annotations } = params;
    const startClearGen = this.clearGeneration;
    const startDocGen = this.docGenerations.get(doc.id) ?? 0;
    const isStale = () =>
      this.clearGeneration !== startClearGen || (this.docGenerations.get(doc.id) ?? 0) !== startDocGen;

    const bucketWidth = quantizeThumbnailWidth(logicalWidth);
    const contentRev = computeSlideContentRevision(slide, doc.lastModified);
    const annSig = computeAnnotationSignature(annotations);
    const key = buildThumbnailCacheKey({
      docId: doc.id,
      slideId: slide.id,
      contentRev,
      bucketWidth,
      dpr,
      annSig,
    });

    const cached = this.lru.get(key);
    if (cached) return Promise.resolve(cached);

    const existingPromise = this.inflight.get(key);
    if (existingPromise) return existingPromise;

    const isPdfSlide = Boolean(doc.sourceFormat === 'pdf' && slide.pdfPageIndex);
    const pdfLease = isPdfSlide ? acquirePdfLease(doc.id, 'thumbnail') : null;
    if (isPdfSlide && !pdfLease) {
      return Promise.resolve(null);
    }

    const task = (async (): Promise<HTMLCanvasElement | null> => {
      if (typeof document === 'undefined' || isStale()) {
        await pdfLease?.release();
        return null;
      }

      const aspect = doc.slideHeight / Math.max(1, doc.slideWidth);
      const bucketHeight = Math.max(1, Math.round(bucketWidth * aspect));
      const dprScale = dpr >= 1.5 ? 2 : 1;

      const offscreen = document.createElement('canvas');
      offscreen.width = Math.max(1, Math.round(bucketWidth * dprScale));
      offscreen.height = Math.max(1, Math.round(bucketHeight * dprScale));

      try {
        const ctx = offscreen.getContext('2d');
        if (!ctx) {
          offscreen.width = 0;
          offscreen.height = 0;
          return null;
        }

        const vp = fitSlide(bucketWidth, bucketHeight, doc.slideWidth, doc.slideHeight, 0);

        if (pdfLease && slide.pdfPageIndex) {
          // Serialize PDF page rendering so rapid scrolling never overloads pdfjs page workers
          const runSerialized = this.pdfQueue.then(async () => {
            try {
              if (isStale() || pdfLease.bundle.isReleased()) {
                return;
              }
              ctx.setTransform(1, 0, 0, 1, 0, 0);
              ctx.clearRect(0, 0, offscreen.width, offscreen.height);
              await pdfLease.bundle.renderPageViewport(
                slide.pdfPageIndex! - 1,
                ctx,
                vp.zoom,
                vp.panX,
                vp.panY,
                dprScale
              );
              if (isStale() || pdfLease.bundle.isReleased()) {
                return;
              }
              renderer.renderSlideToCanvas(
                ctx,
                doc,
                slide,
                vp,
                dprScale,
                { skipBaseBackdrop: true, preserveCanvas: true },
                annotations
              );
            } finally {
              await pdfLease.release();
            }
          });
          this.pdfQueue = runSerialized.catch(() => {});
          await runSerialized;
        } else if (!isStale()) {
          renderer.renderSlideToCanvas(ctx, doc, slide, vp, dprScale, undefined, annotations);
        }

        if (isStale() || pdfLease?.bundle.isReleased()) {
          offscreen.width = 0;
          offscreen.height = 0;
          return null;
        }

        this.lru.set(key, offscreen);
        return offscreen;
      } finally {
        await pdfLease?.release();
      }
    })().finally(() => {
      if (this.inflight.get(key) === task) {
        this.inflight.delete(key);
      }
    });

    this.inflight.set(key, task);
    return task;
  }
}

export const sharedThumbnailService = new SlideThumbnailService(160);

registerPdfCleanupListener((docId) => {
  sharedThumbnailService.invalidateDoc(docId);
});
