import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { AudiencePdfLifecycleController } from '../src/engine/parser/audiencePdfController';
import {
  acquirePdfLease,
  getPdfBase64,
  getPdfBundle,
  getPdfRegistrySnapshot,
  parsePdfBuffer,
  registerPdfBundleForDoc,
  registerPdfBundleWithLease,
  registerPdfCleanupListener,
  releaseAllPdfBundles,
  releasePdfBundle,
  releasePdfConsumer,
  resolvePdfStandardFontDataUrl,
  type PdfDocumentProxyLike,
  type PdfJsGetDocumentLike,
} from '../src/engine/parser/pdfParser';
import { exportSlideToImageBytes } from '../src/engine/export/exportEngine';
import { SlideRenderer } from '../src/engine/renderer/slideRenderer';
import { SlideThumbnailService, sharedThumbnailService } from '../src/engine/renderer/thumbnailCache';
import { createDefaultTheme, type SlideFlowDocument } from '../src/shared/documentModel';
import { pdfjsStandardFontsPlugin } from '../vite.config';

function makeMockCtx() {
  const noop = () => {};
  return {
    save: noop,
    restore: noop,
    setTransform: noop,
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    beginPath: noop,
    closePath: noop,
    rect: noop,
    clip: noop,
    arc: noop,
    moveTo: noop,
    lineTo: noop,
    stroke: noop,
    fill: noop,
    setLineDash: noop,
    fillText: noop,
    measureText: (txt: string) => ({ width: txt.length * 6 }),
    strokeStyle: '#000',
    fillStyle: '#000',
    lineWidth: 1,
    globalAlpha: 1,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    imageSmoothingEnabled: true,
    imageSmoothingQuality: 'high',
  } as unknown as CanvasRenderingContext2D;
}

function makeMockCanvas(initialW = 100, initialH = 100): HTMLCanvasElement {
  const ctx = makeMockCtx();
  const canvas = {
    width: initialW,
    height: initialH,
    getContext: (kind: string) => (kind === '2d' ? ctx : null),
    toBlob: (cb: (b: Blob | null) => void, mime = 'image/png') => {
      cb(new Blob([new Uint8Array([137, 80, 78, 71])], { type: mime }));
    },
  };
  return canvas as unknown as HTMLCanvasElement;
}

function makeDeferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (err?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makePdfDocStub(id: string, title = 'Study', pageCount = 1): SlideFlowDocument {
  return {
    id,
    title,
    sourceFormat: 'pdf',
    readOnlySource: true,
    hasMacros: false,
    slideWidth: 960,
    slideHeight: 540,
    slides: Array.from({ length: pageCount }, (_, i) => ({
      id: `${id}-s${i + 1}`,
      index: i,
      title: `Page ${i + 1}`,
      layout: 'blank',
      hidden: false,
      background: { type: 'solid', color: '#FFFFFF', opacity: 1 },
      elements: [],
      notes: '',
      animationsCount: 0,
      pdfPageIndex: i + 1,
    })),
    sections: [],
    assets: {},
    theme: createDefaultTheme(),
    bookmarks: [],
    favorites: [],
    recentSlides: [0],
    warnings: [],
    dirty: false,
    lastModified: 1,
  };
}

function makePptxDocStub(id: string, title = 'Deck'): SlideFlowDocument {
  return {
    ...makePdfDocStub(id, title, 1),
    sourceFormat: 'pptx',
    slides: [
      {
        id: `${id}-s1`,
        index: 0,
        title: 'Slide 1',
        layout: 'blank',
        hidden: false,
        background: { type: 'solid', color: '#FFFFFF', opacity: 1 },
        elements: [],
        notes: '',
        animationsCount: 0,
      },
    ],
  };
}

interface ControlledPdfHarness {
  getDocument: PdfJsGetDocumentLike;
  createdProxies: Array<{
    cleanupCalls: number;
    docDestroyCalls: number;
    taskDestroyCalls: number;
    renderCalls: number;
    cancelCalls: number;
  }>;
}

function createControlledPdfHarness(opts?: {
  numPages?: number;
  deferredOpen?: () => { promise: Promise<void>; resolve: () => void; reject: (err?: unknown) => void };
  deferredRender?: () => { promise: Promise<void>; resolve: () => void; reject: (err?: unknown) => void };
  failGetDocument?: Error;
  failPageIndex?: number;
  onPageRequested?: (pageNum: number) => Promise<void> | void;
  failDestroy?: boolean;
  omitTaskDestroy?: boolean;
}): ControlledPdfHarness {
  const createdProxies: ControlledPdfHarness['createdProxies'] = [];

  const getDocument: PdfJsGetDocumentLike = () => {
    const stats = {
      cleanupCalls: 0,
      docDestroyCalls: 0,
      taskDestroyCalls: 0,
      renderCalls: 0,
      cancelCalls: 0,
    };
    createdProxies.push(stats);

    const pdfDoc: PdfDocumentProxyLike = {
      numPages: opts?.numPages ?? 2,
      getPage: async (n: number) => {
        if (stats.docDestroyCalls > 0 || stats.taskDestroyCalls > 0) {
          throw new Error('Accessed destroyed PDFDocumentProxy');
        }
        await opts?.onPageRequested?.(n);
        if (opts?.failPageIndex && n === opts.failPageIndex) {
          throw new Error(`Simulated corrupted page ${n}`);
        }
        return {
          getViewport: ({ scale }: { scale: number }) => ({ width: 960 * scale, height: 540 * scale }),
          getTextContent: async () => ({
            items: [{ str: `Clinical Slide ${n}`, transform: [1, 0, 0, 1, 40, 480], hasEOL: true }],
          }),
          render: () => {
            if (stats.docDestroyCalls > 0 || stats.taskDestroyCalls > 0) {
              throw new Error('Rendered using destroyed PDFDocumentProxy');
            }
            stats.renderCalls += 1;
            const deferred = opts?.deferredRender?.();
            if (!deferred) {
              return {
                promise: Promise.resolve(),
                cancel: () => {
                  stats.cancelCalls += 1;
                },
              };
            }
            return {
              promise: deferred.promise,
              cancel: () => {
                stats.cancelCalls += 1;
                const cancelErr = new Error('Rendering cancelled');
                cancelErr.name = 'RenderingCancelledException';
                deferred.reject(cancelErr);
              },
            };
          },
        };
      },
      cleanup: async () => {
        stats.cleanupCalls += 1;
        if (opts?.failDestroy) throw new Error('cleanup boom');
      },
      destroy: async () => {
        stats.docDestroyCalls += 1;
        if (opts?.failDestroy) throw new Error('destroy boom');
      },
    };

    const openDeferred = opts?.deferredOpen?.();
    const promise = opts?.failGetDocument
      ? Promise.reject(opts.failGetDocument)
      : openDeferred
      ? openDeferred.promise.then(() => pdfDoc)
      : Promise.resolve(pdfDoc);

    if (opts?.omitTaskDestroy) {
      return { promise };
    }

    return {
      promise,
      destroy: async () => {
        stats.taskDestroyCalls += 1;
        if (openDeferred) {
          openDeferred.reject(new Error('Worker destroyed during open'));
        }
        if (opts?.failDestroy) throw new Error('loadingTask.destroy boom');
      },
    };
  };

  return { getDocument, createdProxies };
}

function bytesToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

describe('PDF Resource Lifecycle, Cleanup & Remediation Tests', () => {
  afterEach(async () => {
    await releaseAllPdfBundles({ force: true });
    sharedThumbnailService.clear();
    vi.restoreAllMocks();
  });

  it('1. loads real and controlled PDFs cleanly and releases proxy, worker, and base64 cache', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const page = pdf.addPage([960, 540]);
    page.drawText('Thoracic Case Study', { x: 40, y: 400, size: 22, font });
    const realPdfBytes = await pdf.save();

    const realDoc = await parsePdfBuffer(realPdfBytes, { fileName: 'Thoracic.pdf' });
    expect(getPdfBundle(realDoc.id)).toBeDefined();
    expect(getPdfBase64(realDoc.id)).toBeDefined();

    const resReal = await releasePdfBundle(realDoc.id);
    expect(resReal.status).toBe('released');
    expect(getPdfBundle(realDoc.id)).toBeUndefined();
    expect(getPdfBase64(realDoc.id)).toBeUndefined();
    expect(getPdfRegistrySnapshot().entries).toHaveLength(0);

    // Controlled mock verifies loadingTask.destroy() runs strictly once and does not double-call pdfDoc.destroy()
    const harness = createControlledPdfHarness({ numPages: 2 });
    const mockDoc = await parsePdfBuffer(new Uint8Array([1, 2, 3]), {
      fileName: 'Controlled.pdf',
      getDocumentOverride: harness.getDocument,
    });
    expect(harness.createdProxies).toHaveLength(1);

    const resMock = await releasePdfBundle(mockDoc.id);
    expect(resMock.status).toBe('released');
    expect(harness.createdProxies[0].taskDestroyCalls).toBe(1);
    expect(harness.createdProxies[0].docDestroyCalls).toBe(0);
    expect(getPdfRegistrySnapshot().entries).toHaveLength(0);
  });

  it('2. Fix C: deduplicates loadingTask destruction across concurrent destroy, abort+catch, and fallback paths', async () => {
    // (a) Multiple concurrent release calls + direct abort share a single destroy execution
    const harness = createControlledPdfHarness({ numPages: 1 });
    const doc = await parsePdfBuffer(new Uint8Array([9, 9]), {
      fileName: 'Idempotent.pdf',
      getDocumentOverride: harness.getDocument,
    });

    const [first, second, third] = await Promise.all([
      releasePdfBundle(doc.id),
      releasePdfBundle(doc.id),
      releasePdfBundle(doc.id),
    ]);
    const fourth = await releasePdfBundle(doc.id);
    const unknown = await releasePdfBundle('missing-doc-id');

    expect([first.status, second.status, third.status]).toContain('released');
    expect(fourth.status).toBe('not-found');
    expect(unknown.status).toBe('not-found');
    expect(harness.createdProxies[0].taskDestroyCalls).toBe(1);
    expect(harness.createdProxies[0].docDestroyCalls).toBe(0);

    // (b) Abort while loadingTask.promise is pending: onAbort + catch must destroy strictly once
    const pendingOpen = makeDeferred<void>();
    const pendingHarness = createControlledPdfHarness({
      numPages: 2,
      deferredOpen: () => pendingOpen,
    });
    const acPending = new AbortController();
    const loadPendingPromise = parsePdfBuffer(new Uint8Array([1, 2, 3]), {
      fileName: 'PendingOpenAbort.pdf',
      signal: acPending.signal,
      getDocumentOverride: pendingHarness.getDocument,
    });
    await Promise.resolve();
    acPending.abort();
    await expect(loadPendingPromise).rejects.toThrow();
    expect(pendingHarness.createdProxies[0].taskDestroyCalls).toBe(1);
    expect(pendingHarness.createdProxies[0].docDestroyCalls).toBe(0);
    expect(getPdfRegistrySnapshot().entries).toHaveLength(0);

    // (c) Abort AFTER document proxy creation (inside page loop) destroys strictly once
    const acAfterProxy = new AbortController();
    const afterProxyHarness = createControlledPdfHarness({
      numPages: 3,
      onPageRequested: (n) => {
        if (n === 2) acAfterProxy.abort();
      },
    });
    await expect(
      parsePdfBuffer(new Uint8Array([4, 5, 6]), {
        fileName: 'AfterProxyAbort.pdf',
        signal: acAfterProxy.signal,
        getDocumentOverride: afterProxyHarness.getDocument,
      })
    ).rejects.toThrow(/cancelled/i);
    expect(afterProxyHarness.createdProxies[0].taskDestroyCalls).toBe(1);
    expect(afterProxyHarness.createdProxies[0].docDestroyCalls).toBe(0);
    expect(getPdfRegistrySnapshot().entries).toHaveLength(0);

    // (d) Cleanup failure on loadingTask.destroy() NEVER falls through to double-call pdfDoc.destroy(),
    // and throwing cleanup listener NEVER prevents loadingTask.destroy() from executing
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failHarness = createControlledPdfHarness({ numPages: 1, failDestroy: true });
    const badDoc = await parsePdfBuffer(new Uint8Array([7]), {
      fileName: 'Patient_MRN_987654_Secret.pdf',
      getDocumentOverride: failHarness.getDocument,
    });
    const unsubBadListener = registerPdfCleanupListener(() => {
      throw new Error('listener boom');
    });
    try {
      const relRes = await releasePdfBundle(badDoc.id);
      expect(relRes.status).toBe('released');
    } finally {
      unsubBadListener();
    }
    expect(failHarness.createdProxies[0].taskDestroyCalls).toBe(1);
    expect(failHarness.createdProxies[0].docDestroyCalls).toBe(0);
    expect(getPdfRegistrySnapshot().entries).toHaveLength(0);
    const logged = JSON.stringify(warnSpy.mock.calls);
    expect(logged).toContain(badDoc.id);
    expect(logged).not.toContain('MRN_987654');
    expect(logged).not.toContain('Secret');

    // (e) Fallback when loadingTask.destroy is absent invokes pdfDoc.destroy() strictly once
    const fallbackHarness = createControlledPdfHarness({ numPages: 1, omitTaskDestroy: true });
    const fbDoc = await parsePdfBuffer(new Uint8Array([8]), {
      fileName: 'FallbackDestroy.pdf',
      getDocumentOverride: fallbackHarness.getDocument,
    });
    await releasePdfBundle(fbDoc.id);
    expect(fallbackHarness.createdProxies[0].docDestroyCalls).toBe(1);
  });

  it('3. cancels pending renders and drains active render tasks before single destruction', async () => {
    const deferred = makeDeferred();
    const harness = createControlledPdfHarness({
      numPages: 1,
      deferredRender: () => deferred,
    });
    const doc = await parsePdfBuffer(new Uint8Array([1, 2]), {
      fileName: 'PendingRender.pdf',
      getDocumentOverride: harness.getDocument,
    });
    const bundle = getPdfBundle(doc.id)!;

    const renderPromise = bundle.renderPageViewport(0, makeMockCtx(), 1.5, 0, 0, 1);
    await Promise.resolve();
    await Promise.resolve();
    expect(harness.createdProxies[0].renderCalls).toBe(1);

    const releasePromise = releasePdfBundle(doc.id);
    expect(harness.createdProxies[0].cancelCalls).toBe(1);

    await Promise.all([renderPromise, releasePromise]);
    expect(harness.createdProxies[0].taskDestroyCalls).toBe(1);
    expect(bundle.isReleased()).toBe(true);

    // Calling render again after release must be a safe no-op
    await bundle.renderPageViewport(0, makeMockCtx(), 1.5, 0, 0, 1);
    expect(harness.createdProxies[0].renderCalls).toBe(1);
  });

  it('4. cleans up partial initialization on immediate or mid-parse errors', async () => {
    const failOpen = createControlledPdfHarness({ failGetDocument: new Error('Corrupt header') });
    await expect(
      parsePdfBuffer(new Uint8Array([0]), {
        fileName: 'Corrupt.pdf',
        getDocumentOverride: failOpen.getDocument,
      })
    ).rejects.toThrow('Corrupt header');
    expect(failOpen.createdProxies[0].taskDestroyCalls).toBe(1);
    expect(getPdfRegistrySnapshot().entries).toHaveLength(0);

    const failPage2 = createControlledPdfHarness({ numPages: 3, failPageIndex: 2 });
    await expect(
      parsePdfBuffer(new Uint8Array([1]), {
        fileName: 'MidFail.pdf',
        getDocumentOverride: failPage2.getDocument,
      })
    ).rejects.toThrow('Simulated corrupted page 2');
    expect(failPage2.createdProxies[0].taskDestroyCalls).toBe(1);
    expect(getPdfRegistrySnapshot().runtimeDocIds).toHaveLength(0);
    expect(getPdfRegistrySnapshot().base64DocIds).toHaveLength(0);
  });

  it('5. Fix A & Fix E: preserves active PDFs, thumbnails, and exports across React StrictMode replay and clones', async () => {
    const origDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { document: unknown }).document = {
      createElement: () => makeMockCanvas(168, 95),
    };

    try {
      const renderDeferred = makeDeferred();
      const harness = createControlledPdfHarness({
        numPages: 1,
        deferredRender: () => renderDeferred,
      });
      const bytes = new Uint8Array([11, 22, 33]);
      const doc = await parsePdfBuffer(bytes, {
        fileName: 'StrictModeSafe.pdf',
        getDocumentOverride: harness.getDocument,
      });
      const thumbService = new SlideThumbnailService(16);
      const renderer = new SlideRenderer();
      const fastHarness = createControlledPdfHarness({ numPages: 1 });
      const thumbDoc = await parsePdfBuffer(new Uint8Array([44, 55]), {
        fileName: 'ThumbDoc.pdf',
        getDocumentOverride: fastHarness.getDocument,
      });
      await thumbService.getOrRender({
        doc: thumbDoc,
        slide: thumbDoc.slides[0],
        renderer,
        logicalWidth: 168,
        dpr: 1,
      });
      expect(thumbService.getStats().size).toBe(1);

      // Start an active export on `doc`
      const exportPromise = exportSlideToImageBytes(doc, 0, 'png', 1);
      await Promise.resolve();
      await Promise.resolve();
      expect(harness.createdProxies[0].renderCalls).toBe(1);

      // Simulate AudiencePdfLifecycleController StrictMode setup -> cleanup -> setup replay
      const ctrl = new AudiencePdfLifecycleController(thumbService);
      ctrl.activate();
      ctrl.handleSync({
        currentDoc: null,
        hasDocumentUpdate: true,
        nextDocumentPayload: doc,
        outputState: 'normal',
        prevOutputState: 'normal',
      });
      expect(ctrl.getOwnedState().liveConsumerId).toBe('audience-live');

      // StrictMode replay cleanup MUST release only Audience controller's own lease — NOT global bundles/thumbnails/export
      ctrl.releaseOwnedResources();
      expect(harness.createdProxies[0].taskDestroyCalls).toBe(0);
      expect(fastHarness.createdProxies[0].taskDestroyCalls).toBe(0);
      expect(thumbService.getStats().size).toBe(1);
      expect(getPdfBundle(doc.id)?.isReleased()).toBe(false);

      // StrictMode re-mount (second setup) works cleanly
      ctrl.activate();
      ctrl.handleSync({
        currentDoc: null,
        hasDocumentUpdate: true,
        nextDocumentPayload: doc,
        outputState: 'normal',
        prevOutputState: 'normal',
      });
      expect(ctrl.getOwnedState().liveConsumerId).toBe('audience-live');

      // Fix E: liveAudienceDoc clone keeps same stable ID; closing Studio tab preserves live-audience-doc lease
      const liveAudienceLease = acquirePdfLease(doc.id, 'live-audience-doc');
      expect(liveAudienceLease).not.toBeNull();
      const tabClose = await releasePdfBundle(doc.id);
      expect(tabClose.status).toBe('deferred');
      expect(harness.createdProxies[0].taskDestroyCalls).toBe(0);
      expect(getPdfBase64(doc.id)).toBeDefined();

      // Finish active export cleanly while StrictMode controller is still live
      renderDeferred.resolve();
      const exportedBytes = await exportPromise;
      expect(exportedBytes.byteLength).toBeGreaterThan(0);
      expect(harness.createdProxies[0].taskDestroyCalls).toBe(0);

      // Verify App.tsx effect dependencies statically match Fix A & Fix E requirements
      const appSource = fs.readFileSync(path.resolve(process.cwd(), 'src/renderer/App.tsx'), 'utf8');
      expect(appSource).toContain('}, [liveAudiencePdfDocId]);');
      expect(appSource).not.toMatch(/removeEventListener\('beforeunload', onBeforeUnload\);\s*sharedThumbnailService\.clear/);

      // Releasing only controller's owned lease STILL does not destroy doc while liveAudienceLease is active
      ctrl.releaseOwnedResources();
      expect(harness.createdProxies[0].taskDestroyCalls).toBe(0);

      // Releasing liveAudienceLease now destroys `doc` (last consumer) without touching `thumbDoc`
      await liveAudienceLease!.release();
      expect(harness.createdProxies[0].taskDestroyCalls).toBe(1);
      expect(fastHarness.createdProxies[0].taskDestroyCalls).toBe(0);

      // Real renderer shutdown (`beforeunload`) cleans up all remaining bundles & thumbnails
      await ctrl.handleRendererShutdown();
      expect(fastHarness.createdProxies[0].taskDestroyCalls).toBe(1);
      expect(thumbService.getStats().size).toBe(0);
      expect(getPdfRegistrySnapshot().entries).toHaveLength(0);
    } finally {
      if (origDocument === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document?: unknown }).document = origDocument;
      }
    }
  });

  it('6. Fix B & Fix D: tracks exact Audience leases, prevents duplicate leases on rapid sync, and isolates frozen snapshot ownership', async () => {
    const openA = makeDeferred<void>();
    const harnessA = createControlledPdfHarness({ numPages: 1, deferredOpen: () => openA });
    const harnessB = createControlledPdfHarness({ numPages: 1 });
    const docA = makePdfDocStub('aud-a', 'PDF A');
    const docB = makePdfDocStub('aud-b', 'PDF B');
    const docC = makePdfDocStub('aud-c', 'PDF C');
    const pptxA = makePptxDocStub('pptx-a', 'PPTX A');
    const b64A = bytesToBase64(new Uint8Array([1, 2, 3]));
    const b64B = bytesToBase64(new Uint8Array([4, 5, 6]));
    const b64C = bytesToBase64(new Uint8Array([7, 8, 9]));

    const ctrl = new AudiencePdfLifecycleController();
    ctrl.activate();

    // Sync 1 + Sync 2 arriving WHILE initial registration for PDF A is still pending
    ctrl.handleSync({
      currentDoc: null,
      hasDocumentUpdate: true,
      nextDocumentPayload: docA,
      outputState: 'normal',
      prevOutputState: 'normal',
      pdfBytesBase64: b64A,
      getDocumentOverride: harnessA.getDocument,
    });
    ctrl.handleSync({
      currentDoc: docA,
      hasDocumentUpdate: false,
      outputState: 'normal',
      prevOutputState: 'normal',
      pdfBytesBase64: b64A,
      getDocumentOverride: harnessA.getDocument,
    });
    expect(harnessA.createdProxies).toHaveLength(1);

    openA.resolve();
    await new Promise((r) => setTimeout(r, 15));

    // Repeated syncs on already-loaded PDF A never mint 'audience-live#1'
    ctrl.handleSync({
      currentDoc: docA,
      hasDocumentUpdate: false,
      outputState: 'normal',
      prevOutputState: 'normal',
      pdfBytesBase64: b64A,
      getDocumentOverride: harnessA.getDocument,
    });
    ctrl.handleSync({
      currentDoc: docA,
      hasDocumentUpdate: true,
      nextDocumentPayload: docA,
      outputState: 'normal',
      prevOutputState: 'normal',
      pdfBytesBase64: b64A,
      getDocumentOverride: harnessA.getDocument,
    });
    expect(ctrl.getOwnedState().liveConsumerId).toBe('audience-live');
    expect(getPdfRegistrySnapshot().entries[0].leases).toEqual(['audience-live']);

    // Freeze PDF A -> switch B -> switch C -> return to A -> unfreeze -> switch away to B
    ctrl.handleSync({
      currentDoc: docA,
      hasDocumentUpdate: false,
      outputState: 'frozen',
      prevOutputState: 'normal',
    });
    expect(ctrl.getOwnedState().frozenDocId).toBe(docA.id);
    expect(ctrl.getOwnedState().frozenConsumerId).toBe('audience-frozen');

    ctrl.handleSync({
      currentDoc: docA,
      hasDocumentUpdate: true,
      nextDocumentPayload: docB,
      outputState: 'frozen',
      prevOutputState: 'frozen',
      pdfBytesBase64: b64B,
      getDocumentOverride: harnessB.getDocument,
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(getPdfBundle(docA.id)).toBeDefined();
    expect(harnessA.createdProxies[0].taskDestroyCalls).toBe(0);
    expect(getPdfBundle(docB.id)).toBeDefined();

    ctrl.handleSync({
      currentDoc: docB,
      hasDocumentUpdate: true,
      nextDocumentPayload: docC,
      outputState: 'frozen',
      prevOutputState: 'frozen',
      pdfBytesBase64: b64C,
      getDocumentOverride: harnessB.getDocument,
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(harnessB.createdProxies[0].taskDestroyCalls).toBe(1); // docB released on switch to docC
    expect(getPdfBundle(docA.id)).toBeDefined(); // frozen PDF A still intact

    // Return to PDF A while still frozen -> exact live lease restored cleanly on existing bundle
    ctrl.handleSync({
      currentDoc: docC,
      hasDocumentUpdate: true,
      nextDocumentPayload: docA,
      outputState: 'frozen',
      prevOutputState: 'frozen',
      pdfBytesBase64: b64A,
      getDocumentOverride: harnessA.getDocument,
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(ctrl.getOwnedState().liveDocId).toBe(docA.id);
    expect(ctrl.getOwnedState().liveConsumerId).toBe('audience-live');
    expect(harnessA.createdProxies).toHaveLength(1); // reused without new worker!

    // Unfreeze -> switches to PPTX A cleanly and releases PDF A completely
    ctrl.handleSync({
      currentDoc: docA,
      hasDocumentUpdate: false,
      outputState: 'normal',
      prevOutputState: 'frozen',
    });
    expect(ctrl.getOwnedState().frozenDocId).toBeNull();
    expect(getPdfBundle(docA.id)).toBeDefined();

    ctrl.handleSync({
      currentDoc: docA,
      hasDocumentUpdate: true,
      nextDocumentPayload: pptxA,
      outputState: 'normal',
      prevOutputState: 'normal',
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(harnessA.createdProxies[0].taskDestroyCalls).toBe(1);

    // Fix D critical test: Freeze PPTX A -> switch live document to PDF B -> PDF B MUST NOT acquire audience-frozen!
    ctrl.handleSync({
      currentDoc: pptxA,
      hasDocumentUpdate: false,
      outputState: 'frozen',
      prevOutputState: 'normal',
    });
    expect(ctrl.getOwnedState().frozenDocId).toBe(pptxA.id);
    expect(ctrl.getOwnedState().frozenConsumerId).toBeNull();

    ctrl.handleSync({
      currentDoc: pptxA,
      hasDocumentUpdate: true,
      nextDocumentPayload: docB,
      outputState: 'frozen',
      prevOutputState: 'frozen',
      pdfBytesBase64: b64B,
      getDocumentOverride: harnessB.getDocument,
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(ctrl.getOwnedState().frozenDocId).toBe(pptxA.id);
    expect(ctrl.getOwnedState().frozenConsumerId).toBeNull();
    const docBEntry = getPdfRegistrySnapshot().entries.find((e) => e.docId === docB.id);
    expect(docBEntry?.leases).toEqual(['audience-live']);

    // Unmount Audience while next PDF C load is pending -> aborts and cleans up zero leftover leases
    const openC = makeDeferred<void>();
    const abortHarnessC = createControlledPdfHarness({ numPages: 1, deferredOpen: () => openC });
    ctrl.handleSync({
      currentDoc: docB,
      hasDocumentUpdate: true,
      nextDocumentPayload: docC,
      outputState: 'frozen',
      prevOutputState: 'frozen',
      pdfBytesBase64: b64C,
      getDocumentOverride: abortHarnessC.getDocument,
    });
    ctrl.releaseOwnedResources();
    await new Promise((r) => setTimeout(r, 15));
    expect(abortHarnessC.createdProxies[0].taskDestroyCalls).toBe(1);
    expect(getPdfRegistrySnapshot().entries).toHaveLength(0);
  });

  it('7. Fix F: reuses identical resource registrations and safely retires replaced generations without breaking active consumers', async () => {
    const origDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { document: unknown }).document = {
      createElement: () => makeMockCanvas(168, 95),
    };

    try {
      const harness = createControlledPdfHarness({ numPages: 1 });
      const doc = makePdfDocStub('replace-doc', 'Replace Test');
      const sameBytes = new Uint8Array([10, 20, 30, 40]);
      const diffBytes = new Uint8Array([99, 88, 77, 66]);

      // Identical resource registered twice reuses exact same resourceId & worker
      const lease1 = await registerPdfBundleWithLease(doc, sameBytes, {
        ownerId: 'audience-live',
        getDocumentOverride: harness.getDocument,
      });
      const lease2 = await registerPdfBundleWithLease(doc, sameBytes, {
        ownerId: 'second-consumer',
        getDocumentOverride: harness.getDocument,
      });
      expect(harness.createdProxies).toHaveLength(1);
      expect(lease2.resourceId).toBe(lease1.resourceId);

      // Hold active export + frozen consumers on generation 1, plus slow thumbnail render
      const exportRenderDeferred = makeDeferred<void>();
      const gen1ExportDeferredHarness = createControlledPdfHarness({
        numPages: 1,
        deferredRender: () => exportRenderDeferred,
      });
      const genDoc = await parsePdfBuffer(sameBytes, {
        fileName: 'Gen1.pdf',
        getDocumentOverride: gen1ExportDeferredHarness.getDocument,
      });
      const exportPromise = exportSlideToImageBytes(genDoc, 0, 'png', 1);
      const frozenLease = acquirePdfLease(genDoc.id, 'audience-frozen')!;
      await Promise.resolve();
      await Promise.resolve();
      expect(gen1ExportDeferredHarness.createdProxies[0].renderCalls).toBe(1);

      // Replace genDoc.id with genuinely different bytes while export & audience-frozen hold gen1!
      const gen2Harness = createControlledPdfHarness({ numPages: 1 });
      const gen2Lease = await registerPdfBundleWithLease(genDoc, diffBytes, {
        ownerId: 'owner:default',
        getDocumentOverride: gen2Harness.getDocument,
      });

      // Gen 2 is now live in registry with distinct resourceId; Gen 1 stays alive (NOT destroyed!) for export & frozen
      expect(gen2Lease.resourceId).not.toBe(frozenLease.resourceId);
      expect(getPdfBundle(genDoc.id)?.resourceId).toBe(gen2Lease.resourceId);
      expect(frozenLease.bundle.isReleased()).toBe(false);
      expect(gen1ExportDeferredHarness.createdProxies[0].taskDestroyCalls).toBe(0);

      // Export finishes cleanly on Gen 1
      exportRenderDeferred.resolve();
      const out = await exportPromise;
      expect(out.byteLength).toBeGreaterThan(0);
      expect(gen1ExportDeferredHarness.createdProxies[0].taskDestroyCalls).toBe(0); // still held by frozenLease!

      // Releasing frozenLease finally destroys Gen 1 while Gen 2 stays completely intact
      await frozenLease.release();
      expect(gen1ExportDeferredHarness.createdProxies[0].taskDestroyCalls).toBe(1);
      expect(gen2Harness.createdProxies[0].taskDestroyCalls).toBe(0);
      expect(getPdfBundle(genDoc.id)?.isReleased()).toBe(false);

      await lease1.release();
      await lease2.release();
      await gen2Lease.release();
      expect(gen2Harness.createdProxies[0].taskDestroyCalls).toBe(1);
    } finally {
      if (origDocument === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document?: unknown }).document = origDocument;
      }
    }
  });

  it('8. Fix G: SlideThumbnailService.clear() discards in-flight renders for never-invalidated docs and releases leases', async () => {
    const createdCanvases: HTMLCanvasElement[] = [];
    const origDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { document: unknown }).document = {
      createElement: () => {
        const c = makeMockCanvas(168, 95);
        createdCanvases.push(c);
        return c;
      },
    };

    try {
      const thumbDeferred = makeDeferred<void>();
      const harness = createControlledPdfHarness({
        numPages: 1,
        deferredRender: () => thumbDeferred,
      });
      // Fresh docId NEVER previously passed to invalidateDoc()
      const freshDoc = await parsePdfBuffer(new Uint8Array([3, 1, 4]), {
        fileName: 'NeverInvalidated.pdf',
        getDocumentOverride: harness.getDocument,
      });
      const thumbService = new SlideThumbnailService(16);
      const renderer = new SlideRenderer();

      const pendingThumb = thumbService.getOrRender({
        doc: freshDoc,
        slide: freshDoc.slides[0],
        renderer,
        logicalWidth: 168,
        dpr: 1,
      });
      await new Promise((r) => setTimeout(r, 10));
      expect(harness.createdProxies[0].renderCalls).toBe(1);

      // Global clear() BEFORE render finishes must invalidate this doc even without prior docGenerations entry
      thumbService.clear();
      await releasePdfBundle(freshDoc.id); // deferred until thumbDeferred resolves
      expect(harness.createdProxies[0].taskDestroyCalls).toBe(0);

      thumbDeferred.resolve();
      const result = await pendingThumb;
      expect(result).toBeNull();
      expect(thumbService.getStats().size).toBe(0);
      expect(createdCanvases[0].width).toBe(0);
      expect(createdCanvases[0].height).toBe(0);
      expect(harness.createdProxies[0].taskDestroyCalls).toBe(1);
      expect(getPdfRegistrySnapshot().entries).toHaveLength(0);
    } finally {
      if (origDocument === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document?: unknown }).document = origDocument;
      }
    }
  });

  it('9. Fix H: protects multi-slide batch image export when PDF tab closes between slides', async () => {
    const origDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { document: unknown }).document = {
      createElement: () => makeMockCanvas(200, 112),
    };

    try {
      const harness = createControlledPdfHarness({ numPages: 3 });
      const doc = await parsePdfBuffer(new Uint8Array([5, 5, 5]), {
        fileName: 'BatchExport.pdf',
        getDocumentOverride: harness.getDocument,
      });

      const batchLease = acquirePdfLease(doc.id, 'export-batch');
      expect(batchLease).not.toBeNull();
      try {
        const img1 = await exportSlideToImageBytes(doc, 0, 'png', 2, undefined, {
          pdfBundle: batchLease!.bundle,
        });
        expect(img1.byteLength).toBeGreaterThan(0);

        // Simulate user closing PDF tab during async saveFileDialog between slide 1 & slide 2
        const closeRes = await releasePdfBundle(doc.id);
        expect(closeRes.status).toBe('deferred');
        expect(harness.createdProxies[0].taskDestroyCalls).toBe(0);

        const img2 = await exportSlideToImageBytes(doc, 1, 'jpeg', 2, undefined, {
          pdfBundle: batchLease!.bundle,
        });
        expect(img2.byteLength).toBeGreaterThan(0);
        expect(harness.createdProxies[0].renderCalls).toBe(2);
      } finally {
        await batchLease!.release();
      }

      expect(harness.createdProxies[0].taskDestroyCalls).toBe(1);
      expect(getPdfRegistrySnapshot().entries).toHaveLength(0);
    } finally {
      if (origDocument === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document?: unknown }).document = origDocument;
      }
    }
  });

  it('10. allows cleanly reopening the same PDF after release across repeated cycles', async () => {
    const harness = createControlledPdfHarness({ numPages: 2 });
    const bytes = new Uint8Array([10, 20, 30]);

    const first = await parsePdfBuffer(bytes, {
      fileName: 'Reopen.pdf',
      getDocumentOverride: harness.getDocument,
    });
    const firstBundle = getPdfBundle(first.id)!;
    await releasePdfBundle(first.id);
    expect(firstBundle.isReleased()).toBe(true);
    expect(harness.createdProxies[0].taskDestroyCalls).toBe(1);

    const reLease = await registerPdfBundleWithLease(first, bytes, {
      getDocumentOverride: harness.getDocument,
    });
    expect(reLease.bundle.isReleased()).toBe(false);
    await reLease.bundle.renderPageViewport(0, makeMockCtx(), 1, 0, 0, 1);
    expect(harness.createdProxies[1].renderCalls).toBe(1);
    expect(harness.createdProxies[0].renderCalls).toBe(0);
    await reLease.release();
    expect(harness.createdProxies[1].taskDestroyCalls).toBe(1);

    for (let i = 0; i < 10; i++) {
      const cycleDoc = await parsePdfBuffer(bytes, {
        fileName: `Cycle_${i}.pdf`,
        getDocumentOverride: harness.getDocument,
      });
      await getPdfBundle(cycleDoc.id)!.renderPageViewport(i % 2, makeMockCtx(), 1, 0, 0, 1);
      expect((await releasePdfBundle(cycleDoc.id)).status).toBe('released');
    }
    expect(getPdfRegistrySnapshot().entries).toHaveLength(0);
  });

  it('11. Fix I & standard fonts: safely rejects malformed font URIs, resolves custom outDir, and avoids font warnings', async () => {
    const nodeFontUrl = resolvePdfStandardFontDataUrl({ cwd: process.cwd() });
    expect(nodeFontUrl).toBeDefined();
    expect(nodeFontUrl!.endsWith(path.sep)).toBe(true);
    expect(fs.existsSync(path.join(nodeFontUrl!, 'LiberationSans-Regular.ttf'))).toBe(true);

    expect(resolvePdfStandardFontDataUrl({ href: 'http://localhost:5173/#audience?displayId=1' })).toBe(
      'http://localhost:5173/pdfjs/standard_fonts/'
    );
    expect(
      resolvePdfStandardFontDataUrl({
        href: 'file:///Applications/SlideFlow%20Studio.app/Contents/Resources/app.asar/dist/index.html#audience?displayId=2',
      })
    ).toBe(
      'file:///Applications/SlideFlow%20Studio.app/Contents/Resources/app.asar/dist/pdfjs/standard_fonts/'
    );
    expect(
      resolvePdfStandardFontDataUrl({
        href: 'file:///C:/Program%20Files/SlideFlow%20Studio/resources/app.asar/dist/index.html#audience?displayId=3',
      })
    ).toBe(
      'file:///C:/Program%20Files/SlideFlow%20Studio/resources/app.asar/dist/pdfjs/standard_fonts/'
    );

    // Verify Vite standard fonts plugin dev middleware & custom outDir resolution
    const plugin = pdfjsStandardFontsPlugin();
    let middleware!: (req: { url?: string }, res: EventEmitter & { statusCode?: number; setHeader?: (k: string, v: string) => void; end: (b?: string) => void }, next: () => void) => void;
    (plugin.configureServer as (srv: any) => void)({
      middlewares: {
        use: (fn: any) => {
          middleware = fn;
        },
      },
    });

    const invokeMiddleware = (url: string) => {
      const headers: Record<string, string> = {};
      let body = '';
      let nextCalled = false;
      const res: any = Object.assign(new EventEmitter(), {
        statusCode: 200,
        setHeader: (k: string, v: string) => {
          headers[k] = v;
        },
        end: (chunk = '') => {
          body += chunk;
        },
        write: (chunk: Buffer | string) => {
          body += chunk.toString();
          return true;
        },
      });
      middleware({ url }, res, () => {
        nextCalled = true;
      });
      return { res, headers, getBody: () => body, nextCalled };
    };

    const malformed = invokeMiddleware('/pdfjs/standard_fonts/%E0%A4%A');
    expect(malformed.res.statusCode).toBe(400);

    const traversal = invokeMiddleware('/pdfjs/standard_fonts/..%2Fpackage.json');
    expect(traversal.res.statusCode).toBe(400);

    const missing = invokeMiddleware('/pdfjs/standard_fonts/NoSuchFont.ttf');
    expect(missing.res.statusCode).toBe(404);

    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-vite-fonts-'));
    try {
      (plugin.configResolved as (cfg: any) => void)({
        root: tmpOut,
        build: { outDir: 'custom-out' },
      });
      (plugin.closeBundle as () => void)();
      expect(
        fs.existsSync(path.join(tmpOut, 'custom-out', 'pdfjs', 'standard_fonts', 'LiberationSans-Regular.ttf'))
      ).toBe(true);
    } finally {
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }

    // Confirm real pdfjs-dist parse emits zero standardFontDataUrl missing warnings
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const p = pdf.addPage([960, 540]);
    p.drawText('Standard Font Check', { x: 40, y: 300, size: 20, font });
    const realDoc = await parsePdfBuffer(await pdf.save(), { fileName: 'FontCheck.pdf' });
    await releasePdfBundle(realDoc.id);

    const output = [...logSpy.mock.calls, ...warnSpy.mock.calls].flat().join(' ');
    expect(output).not.toContain('standardFontDataUrl');
  });

  it('12. Workstream A Fix A: preserves pending frozen PDF load when switching to live PDF B (A finishes before B and B before A)', async () => {
    for (const resolveOrder of ['A-first', 'B-first'] as const) {
      await releaseAllPdfBundles({ force: true });
      const openA = makeDeferred<void>();
      const openB = makeDeferred<void>();
      const harnessA = createControlledPdfHarness({ numPages: 1, deferredOpen: () => openA });
      const harnessB = createControlledPdfHarness({ numPages: 1, deferredOpen: () => openB });
      const docA = makePdfDocStub(`pend-a-${resolveOrder}`, 'Pending A');
      const docB = makePdfDocStub(`pend-b-${resolveOrder}`, 'Pending B');
      const b64A = btoa('pending-pdf-a');
      const b64B = btoa('pending-pdf-b');

      const ctrl = new AudiencePdfLifecycleController(new SlideThumbnailService(8));
      ctrl.activate();

      // Start loading PDF A
      ctrl.handleSync({
        currentDoc: null,
        hasDocumentUpdate: true,
        nextDocumentPayload: docA,
        outputState: 'normal',
        prevOutputState: 'normal',
        pdfBytesBase64: b64A,
        getDocumentOverride: harnessA.getDocument,
      });
      expect(ctrl.getOwnedState().pendingLiveDocId).toBe(docA.id);

      // Freeze while PDF A is still loading, then switch live document to PDF B
      ctrl.handleSync({
        currentDoc: docA,
        hasDocumentUpdate: false,
        frozenSnapshotDoc: docA,
        outputState: 'frozen',
        prevOutputState: 'normal',
        pdfBytesBase64: b64A,
        getDocumentOverride: harnessA.getDocument,
      });
      ctrl.handleSync({
        currentDoc: docA,
        hasDocumentUpdate: true,
        nextDocumentPayload: docB,
        frozenSnapshotDoc: docA,
        outputState: 'frozen',
        prevOutputState: 'frozen',
        pdfBytesBase64: b64B,
        getDocumentOverride: harnessB.getDocument,
      });

      const midState = ctrl.getOwnedState();
      expect(midState.frozenDocId).toBe(docA.id);
      expect(midState.pendingFrozenDocId).toBe(docA.id);
      expect(midState.pendingLiveDocId).toBe(docB.id);
      expect(harnessA.createdProxies[0].taskDestroyCalls).toBe(0);

      if (resolveOrder === 'A-first') {
        openA.resolve();
        await new Promise((r) => setTimeout(r, 15));
        expect(harnessA.createdProxies[0].taskDestroyCalls).toBe(0);
        const snapMid = getPdfRegistrySnapshot().entries.find((e) => e.docId === docA.id);
        expect(snapMid?.leases).toEqual(['audience-frozen']);

        openB.resolve();
        await new Promise((r) => setTimeout(r, 15));
      } else {
        openB.resolve();
        await new Promise((r) => setTimeout(r, 15));
        expect(harnessA.createdProxies[0].taskDestroyCalls).toBe(0);
        expect(getPdfRegistrySnapshot().entries.find((e) => e.docId === docB.id)?.leases).toEqual([
          'audience-live',
        ]);

        openA.resolve();
        await new Promise((r) => setTimeout(r, 15));
      }

      const stateAfterBoth = ctrl.getOwnedState();
      expect(stateAfterBoth.frozenDocId).toBe(docA.id);
      expect(stateAfterBoth.frozenConsumerId).toBe('audience-frozen');
      expect(stateAfterBoth.liveDocId).toBe(docB.id);
      expect(stateAfterBoth.liveConsumerId).toBe('audience-live');
      expect(harnessA.createdProxies[0].taskDestroyCalls).toBe(0);
      expect(harnessB.createdProxies[0].taskDestroyCalls).toBe(0);

      // Unfreeze releases frozen A cleanly while keeping live B active
      ctrl.handleSync({
        currentDoc: docB,
        hasDocumentUpdate: false,
        outputState: 'normal',
        prevOutputState: 'frozen',
      });
      await new Promise((r) => setTimeout(r, 15));
      expect(harnessA.createdProxies[0].taskDestroyCalls).toBe(1);
      expect(getPdfBundle(docA.id)).toBeUndefined();
      expect(getPdfBundle(docB.id)).toBeDefined();
      expect(harnessB.createdProxies[0].taskDestroyCalls).toBe(0);

      ctrl.releaseOwnedResources();
      await new Promise((r) => setTimeout(r, 15));
      expect(harnessB.createdProxies[0].taskDestroyCalls).toBe(1);
      expect(getPdfRegistrySnapshot().entries).toHaveLength(0);
    }
  });

  it('13. Workstream A Fix A: aborts pending frozen PDF load cleanly if unfrozen before it settles', async () => {
    const openA = makeDeferred<void>();
    const openB = makeDeferred<void>();
    const harnessA = createControlledPdfHarness({ numPages: 1, deferredOpen: () => openA });
    const harnessB = createControlledPdfHarness({ numPages: 1, deferredOpen: () => openB });
    const docA = makePdfDocStub('unfreeze-pend-a', 'Unfreeze Pending A');
    const docB = makePdfDocStub('unfreeze-pend-b', 'Unfreeze Pending B');

    const ctrl = new AudiencePdfLifecycleController(new SlideThumbnailService(8));
    ctrl.activate();

    ctrl.handleSync({
      currentDoc: null,
      hasDocumentUpdate: true,
      nextDocumentPayload: docA,
      outputState: 'normal',
      prevOutputState: 'normal',
      pdfBytesBase64: btoa('pdf-a'),
      getDocumentOverride: harnessA.getDocument,
    });
    ctrl.handleSync({
      currentDoc: docA,
      hasDocumentUpdate: false,
      frozenSnapshotDoc: docA,
      outputState: 'frozen',
      prevOutputState: 'normal',
    });
    ctrl.handleSync({
      currentDoc: docA,
      hasDocumentUpdate: true,
      nextDocumentPayload: docB,
      frozenSnapshotDoc: docA,
      outputState: 'frozen',
      prevOutputState: 'frozen',
      pdfBytesBase64: btoa('pdf-b'),
      getDocumentOverride: harnessB.getDocument,
    });
    expect(ctrl.getOwnedState().pendingFrozenDocId).toBe(docA.id);

    // Unfreeze while A is still pending -> A must be aborted while B finishes normally
    ctrl.handleSync({
      currentDoc: docB,
      hasDocumentUpdate: false,
      outputState: 'normal',
      prevOutputState: 'frozen',
    });
    expect(ctrl.getOwnedState().pendingFrozenDocId).toBeNull();
    expect(ctrl.getOwnedState().pendingLiveDocId).toBe(docB.id);

    openA.resolve();
    openB.resolve();
    await new Promise((r) => setTimeout(r, 15));

    expect(harnessA.createdProxies[0].taskDestroyCalls).toBe(1);
    expect(getPdfBundle(docA.id)).toBeUndefined();
    expect(getPdfBundle(docB.id)).toBeDefined();
    expect(getPdfRegistrySnapshot().entries.map((e) => e.docId)).toEqual([docB.id]);

    ctrl.releaseOwnedResources();
    await new Promise((r) => setTimeout(r, 15));
    expect(harnessB.createdProxies[0].taskDestroyCalls).toBe(1);
    expect(getPdfRegistrySnapshot().entries).toHaveLength(0);
  });

  it('14. Workstream A Fix B: recovers initial frozen PDF lease and PPTX thumbnail guard after React StrictMode replay', async () => {
    const origDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { document: unknown }).document = {
      createElement: () => makeMockCanvas(168, 95),
    };

    try {
      // Case 1: Audience opens directly into an already-frozen PDF A under StrictMode
      const harnessA = createControlledPdfHarness({ numPages: 1 });
      const harnessB = createControlledPdfHarness({ numPages: 1 });
      const pdfA = makePdfDocStub('sm-frozen-pdf-a', 'SM Frozen A');
      const pdfB = makePdfDocStub('sm-live-pdf-b', 'SM Live B');
      const b64A = btoa('strictmode-frozen-pdf-a');
      const b64B = btoa('strictmode-live-pdf-b');

      const ctrl = new AudiencePdfLifecycleController(new SlideThumbnailService(16));
      ctrl.activate();
      // Mount 1: initial payload already has outputState = 'frozen'
      ctrl.handleSync({
        currentDoc: null,
        hasDocumentUpdate: true,
        nextDocumentPayload: pdfA,
        frozenSnapshotDoc: pdfA,
        outputState: 'frozen',
        prevOutputState: 'normal',
        pdfBytesBase64: b64A,
        getDocumentOverride: harnessA.getDocument,
      });
      await new Promise((r) => setTimeout(r, 15));
      expect(ctrl.getOwnedState().frozenConsumerId).toBe('audience-frozen');

      // StrictMode Cleanup 1
      ctrl.releaseOwnedResources();
      await new Promise((r) => setTimeout(r, 15));
      expect(harnessA.createdProxies[0].taskDestroyCalls).toBe(1);

      // StrictMode Mount 2: prevOutputState is now 'frozen' in component ref, outputState is still 'frozen'
      ctrl.activate();
      ctrl.handleSync({
        currentDoc: pdfA,
        hasDocumentUpdate: true,
        nextDocumentPayload: pdfA,
        frozenSnapshotDoc: pdfA,
        outputState: 'frozen',
        prevOutputState: 'frozen',
        pdfBytesBase64: b64A,
        getDocumentOverride: harnessA.getDocument,
      });
      await new Promise((r) => setTimeout(r, 15));
      expect(ctrl.getOwnedState().frozenDocId).toBe(pdfA.id);
      expect(ctrl.getOwnedState().frozenConsumerId).toBe('audience-frozen');
      expect(ctrl.getOwnedState().liveConsumerId).toBe('audience-live');

      // Switching live doc to PDF B must keep frozen PDF A alive
      ctrl.handleSync({
        currentDoc: pdfA,
        hasDocumentUpdate: true,
        nextDocumentPayload: pdfB,
        frozenSnapshotDoc: pdfA,
        outputState: 'frozen',
        prevOutputState: 'frozen',
        pdfBytesBase64: b64B,
        getDocumentOverride: harnessB.getDocument,
      });
      await new Promise((r) => setTimeout(r, 15));
      expect(harnessA.createdProxies[1].taskDestroyCalls).toBe(0);
      expect(getPdfBundle(pdfA.id)).toBeDefined();
      expect(getPdfBundle(pdfB.id)).toBeDefined();

      // Unfreeze destroys A while keeping B
      ctrl.handleSync({
        currentDoc: pdfB,
        hasDocumentUpdate: false,
        frozenSnapshotDoc: null,
        outputState: 'normal',
        prevOutputState: 'frozen',
      });
      await new Promise((r) => setTimeout(r, 15));
      expect(harnessA.createdProxies[1].taskDestroyCalls).toBe(1);
      expect(getPdfBundle(pdfB.id)).toBeDefined();
      ctrl.releaseOwnedResources();
      await new Promise((r) => setTimeout(r, 15));

      // Case 2: Audience opens directly into an already-frozen PPTX A under StrictMode
      const thumbService = new SlideThumbnailService(16);
      const pptxA = makePptxDocStub('sm-frozen-pptx-a', 'SM Frozen PPTX A');
      const pptxB = makePptxDocStub('sm-live-pptx-b', 'SM Live PPTX B');
      const renderer = new SlideRenderer();
      await thumbService.getOrRender({
        doc: pptxA,
        slide: pptxA.slides[0],
        renderer,
        logicalWidth: 168,
        dpr: 1,
      });
      expect(thumbService.getStats().size).toBe(1);

      const pptxCtrl = new AudiencePdfLifecycleController(thumbService);
      pptxCtrl.activate();
      pptxCtrl.handleSync({
        currentDoc: null,
        hasDocumentUpdate: true,
        nextDocumentPayload: pptxA,
        frozenSnapshotDoc: pptxA,
        outputState: 'frozen',
        prevOutputState: 'normal',
      });
      pptxCtrl.releaseOwnedResources();
      pptxCtrl.activate();
      pptxCtrl.handleSync({
        currentDoc: pptxA,
        hasDocumentUpdate: true,
        nextDocumentPayload: pptxA,
        frozenSnapshotDoc: pptxA,
        outputState: 'frozen',
        prevOutputState: 'frozen',
      });
      // Switch live PPTX A -> PPTX B while frozen on PPTX A -> must NOT invalidate PPTX A thumbnails!
      pptxCtrl.handleSync({
        currentDoc: pptxA,
        hasDocumentUpdate: true,
        nextDocumentPayload: pptxB,
        frozenSnapshotDoc: pptxA,
        outputState: 'frozen',
        prevOutputState: 'frozen',
      });
      expect(thumbService.getStats().size).toBe(1);
      expect(pptxCtrl.getOwnedState().frozenDocId).toBe(pptxA.id);
    } finally {
      if (origDocument === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document?: unknown }).document = origDocument;
      }
    }
  });

  it('15. Workstream A Fix C: deprecated registerPdfBundleForDoc avoids duplicate default owner leases', async () => {
    const harness = createControlledPdfHarness({ numPages: 1 });
    const doc = makePdfDocStub('legacy-idempotent', 'Legacy Helper');
    const bytes = new Uint8Array([7, 8, 9, 10]);

    // Sequential duplicate registration with same doc.id, bytes, and default owner
    const b1 = await registerPdfBundleForDoc(doc, bytes, { getDocumentOverride: harness.getDocument });
    const b2 = await registerPdfBundleForDoc(doc, bytes, { getDocumentOverride: harness.getDocument });
    expect(b2.resourceId).toBe(b1.resourceId);
    expect(harness.createdProxies).toHaveLength(1);

    let snap = getPdfRegistrySnapshot();
    expect(snap.entries).toHaveLength(1);
    expect(snap.entries[0].leases).toEqual(['owner:default']);

    // Concurrent duplicate registration must also leave a single owner:default lease
    const openConc = makeDeferred<void>();
    const concHarness = createControlledPdfHarness({ numPages: 1, deferredOpen: () => openConc });
    const concDoc = makePdfDocStub('legacy-concurrent', 'Legacy Concurrent');
    const p1 = registerPdfBundleForDoc(concDoc, bytes, { getDocumentOverride: concHarness.getDocument });
    const p2 = registerPdfBundleForDoc(concDoc, bytes, { getDocumentOverride: concHarness.getDocument });
    openConc.resolve();
    const [cb1, cb2] = await Promise.all([p1, p2]);
    expect(cb2.resourceId).toBe(cb1.resourceId);

    snap = getPdfRegistrySnapshot();
    const concEntry = snap.entries.find((e) => e.docId === concDoc.id);
    expect(concEntry?.leases).toEqual(['owner:default']);

    const rel1 = await releasePdfBundle(doc.id);
    const rel2 = await releasePdfBundle(concDoc.id);
    expect(rel1.status).toBe('released');
    expect(rel2.status).toBe('released');
    expect(getPdfRegistrySnapshot().entries).toHaveLength(0);
  });
});
