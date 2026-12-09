import {
  createDefaultTheme,
  type SlideFlowDocument,
  type SlideModel,
  type TextElement,
} from '@shared/documentModel';
import { createTextElement, makeId } from '@engine/document/documentFactory';

export interface PdfRuntimePage {
  pageNumber: number;
  widthPt: number;
  heightPt: number;
  renderViewportSlice: (
    ctx: CanvasRenderingContext2D,
    viewportZoom: number,
    panX: number,
    panY: number,
    dpr: number,
    canvasWidthCss: number,
    canvasHeightCss: number
  ) => Promise<void>;
}

export interface PdfRenderTaskLike {
  promise: Promise<unknown>;
  cancel?: () => void;
}

export interface PdfPageProxyLike {
  getViewport: (opts: { scale: number }) => { width: number; height: number };
  getTextContent?: () => Promise<{ items: unknown[] }>;
  render: (params: Record<string, unknown>) => PdfRenderTaskLike;
}

export interface PdfDocumentProxyLike {
  numPages?: number;
  getPage: (n: number) => Promise<PdfPageProxyLike>;
  cleanup?: () => Promise<void> | void;
  destroy?: () => Promise<void> | void;
}

export interface PdfLoadingTaskLike {
  promise: Promise<PdfDocumentProxyLike>;
  destroy?: () => Promise<void> | void;
}

export type PdfJsGetDocumentLike = (params: Record<string, unknown>) => PdfLoadingTaskLike;

export interface ParsedPdfBundle {
  readonly resourceId: string;
  document: SlideFlowDocument;
  renderPageToCanvas: (
    pageIndex: number,
    canvas: HTMLCanvasElement,
    scale: number
  ) => Promise<void>;
  renderPageViewport: (
    pageIndex: number,
    ctx: CanvasRenderingContext2D,
    zoom: number,
    panX: number,
    panY: number,
    dpr: number
  ) => Promise<void>;
  isReleased: () => boolean;
  cancelActiveRenders: () => void;
}

export interface PdfLease {
  readonly docId: string;
  readonly resourceId: string;
  readonly consumerId: string;
  readonly bundle: ParsedPdfBundle;
  release: () => Promise<void>;
}

export interface PdfReleaseResult {
  docId: string;
  status: 'released' | 'deferred' | 'already-released' | 'not-found';
  remainingLeases: number;
  pendingRenders: number;
}

export interface PdfRegistrySnapshot {
  runtimeDocIds: string[];
  base64DocIds: string[];
  entries: Array<{
    docId: string;
    resourceId: string;
    state: 'active' | 'releasing' | 'destroyed';
    leaseCount: number;
    leases: string[];
    pendingRenders: number;
    hasBase64: boolean;
  }>;
}

export interface PdfLoadOptions {
  filePath?: string;
  fileName?: string;
  ownerId?: string;
  storeBase64?: boolean;
  signal?: AbortSignal;
  getDocumentOverride?: PdfJsGetDocumentLike;
}

export interface PdfRegisterOptions {
  ownerId?: string;
  storeBase64?: boolean;
  forceNewInstance?: boolean;
  signal?: AbortSignal;
  getDocumentOverride?: PdfJsGetDocumentLike;
}

interface PdfRuntimeEntry {
  readonly resourceId: string;
  docId: string;
  byteSignature: string;
  base64Data?: string;
  bundle: ParsedPdfBundle;
  pdfDoc: PdfDocumentProxyLike;
  loadingTask: PdfLoadingTaskLike | null;
  destroyOnce: () => Promise<void>;
  state: 'active' | 'releasing' | 'destroyed';
  leases: Set<string>;
  activeRenderTasks: Set<{ cancel: () => void }>;
  pendingRenders: number;
  drainResolvers: Array<() => void>;
  destroyPromise: Promise<void> | null;
}

const DEFAULT_OWNER_ID = 'owner:default';
const RENDER_DRAIN_TIMEOUT_MS = 2000;

const pdfRuntimeRegistry = new Map<string, PdfRuntimeEntry>();
const pdfRetiringEntries = new Set<PdfRuntimeEntry>();
const cleanupListeners = new Set<(docId: string) => void>();

let leaseSeq = 0;
let resourceSeq = 0;

function computeBytesSignature(bytes: Uint8Array): string {
  const len = bytes.length;
  let hash = 0x811c9dc5;
  const mix = (b: number) => {
    hash ^= b;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  };
  if (len <= 65536) {
    for (let i = 0; i < len; i++) mix(bytes[i]);
  } else {
    const windowSize = 16384;
    for (let i = 0; i < windowSize; i++) mix(bytes[i]);
    const mid = Math.floor((len - windowSize) / 2);
    for (let i = 0; i < windowSize; i++) mix(bytes[mid + i]);
    const tail = len - windowSize;
    for (let i = 0; i < windowSize; i++) mix(bytes[tail + i]);
  }
  return `${len}:${hash.toString(16)}`;
}

/**
 * Resolves the local standardFontDataUrl for pdfjs-dist across Electron renderer,
 * Vite dev server, and Node/Vitest environments without network downloads.
 */
export function resolvePdfStandardFontDataUrl(runtime?: {
  href?: string;
  cwd?: string;
}): string | undefined {
  const href =
    runtime?.href !== undefined
      ? runtime.href
      : typeof window !== 'undefined' && typeof window.location?.href === 'string'
      ? window.location.href
      : undefined;

  if (href) {
    try {
      return new URL('./pdfjs/standard_fonts/', href).toString();
    } catch {
      // Fall through if href cannot be parsed
    }
  }

  const proc = (
    globalThis as {
      process?: {
        cwd?: () => string;
        getBuiltinModule?: (id: string) => unknown;
      };
    }
  ).process;
  const cwd = runtime?.cwd ?? (typeof proc?.cwd === 'function' ? proc.cwd() : '');
  if (!cwd) return undefined;

  try {
    const pathMod = proc?.getBuiltinModule?.('path') as
      | { join: (...parts: string[]) => string; sep: string }
      | undefined;
    const fsMod = proc?.getBuiltinModule?.('fs') as
      | { existsSync: (p: string) => boolean }
      | undefined;
    if (pathMod && fsMod) {
      const candidate = pathMod.join(cwd, 'node_modules', 'pdfjs-dist', 'standard_fonts');
      if (fsMod.existsSync(candidate)) {
        return `${candidate}${pathMod.sep}`;
      }
    }
  } catch {
    // Ignore in browser/sandboxed runtimes
  }
  return undefined;
}

export function registerPdfCleanupListener(listener: (docId: string) => void): () => void {
  cleanupListeners.add(listener);
  return () => {
    cleanupListeners.delete(listener);
  };
}

function notifyCleanupListeners(docId: string): void {
  for (const listener of [...cleanupListeners]) {
    try {
      listener(docId);
    } catch {
      // Listener errors must never block PDF resource cleanup
    }
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function createAbortError(): Error {
  const err = new Error('PDF loading was cancelled');
  err.name = 'AbortError';
  return err;
}

/**
 * Creates a single idempotent destructor per loadingTask/documentProxy pair.
 * In pdfjs-dist@4.10.38, PDFDocumentProxy.destroy() simply delegates to
 * loadingTask.destroy(), which tears down cached pages, commonObjs, fontLoader,
 * and terminates the underlying WebWorker without needing a separate blocking
 * pdfDoc.cleanup() RPC first.
 */
function createOnceTaskDestroyer(
  docIdHint: string,
  loadingTask: PdfLoadingTaskLike | null,
  getPdfDoc: () => PdfDocumentProxyLike | null
): () => Promise<void> {
  let destroyPromise: Promise<void> | null = null;
  return () => {
    if (destroyPromise) return destroyPromise;
    destroyPromise = (async () => {
      if (loadingTask?.destroy) {
        try {
          await loadingTask.destroy();
        } catch {
          console.warn('[SlideFlow PDF] Resource cleanup warning', {
            docId: docIdHint,
            phase: 'loadingTask.destroy',
          });
        }
        return;
      }
      const pdfDoc = getPdfDoc();
      if (pdfDoc?.destroy) {
        try {
          await pdfDoc.destroy();
        } catch {
          console.warn('[SlideFlow PDF] Resource cleanup warning', {
            docId: docIdHint,
            phase: 'pdfDoc.destroy',
          });
        }
      }
    })();
    return destroyPromise;
  };
}

function resolveDrainWaitersIfIdle(entry: PdfRuntimeEntry): void {
  if (entry.pendingRenders > 0 || entry.drainResolvers.length === 0) return;
  const waiters = entry.drainResolvers.splice(0, entry.drainResolvers.length);
  for (const resolve of waiters) {
    resolve();
  }
}

function waitForPendingRendersDrain(entry: PdfRuntimeEntry): Promise<void> {
  if (entry.pendingRenders <= 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      const idx = entry.drainResolvers.indexOf(done);
      if (idx >= 0) entry.drainResolvers.splice(idx, 1);
      done();
    }, RENDER_DRAIN_TIMEOUT_MS);
    entry.drainResolvers.push(done);
  });
}

function cancelEntryRenders(entry: PdfRuntimeEntry): void {
  for (const task of [...entry.activeRenderTasks]) {
    try {
      task.cancel();
    } catch {
      // Ignore cancellation errors on torn-down tasks
    }
  }
}

function isEntryClosedForRender(entry: PdfRuntimeEntry): boolean {
  return entry.state === 'destroyed' || (entry.state === 'releasing' && entry.leases.size === 0);
}

function allocateLeaseToken(entry: PdfRuntimeEntry, prefix: string): string {
  const clean = prefix.trim() || 'consumer';
  if (!entry.leases.has(clean)) {
    return clean;
  }
  leaseSeq += 1;
  return `${clean}#${leaseSeq}`;
}

function destroyEntryResources(entry: PdfRuntimeEntry, cancelRenders = true): Promise<void> {
  if (entry.destroyPromise) {
    return entry.destroyPromise;
  }

  entry.state = 'releasing';
  if (pdfRuntimeRegistry.get(entry.docId) === entry) {
    pdfRuntimeRegistry.delete(entry.docId);
  }
  pdfRetiringEntries.add(entry);
  entry.base64Data = undefined;
  notifyCleanupListeners(entry.docId);

  if (cancelRenders) {
    cancelEntryRenders(entry);
  }

  entry.destroyPromise = (async () => {
    try {
      await waitForPendingRendersDrain(entry);
      await entry.destroyOnce();
    } finally {
      entry.state = 'destroyed';
      entry.activeRenderTasks.clear();
      pdfRetiringEntries.delete(entry);
      if (pdfRuntimeRegistry.get(entry.docId) === entry) {
        pdfRuntimeRegistry.delete(entry.docId);
      }
    }
  })();

  return entry.destroyPromise;
}

function retireEntryForReplacement(entry: PdfRuntimeEntry, ownerToRelease?: string): Promise<void> {
  if (pdfRuntimeRegistry.get(entry.docId) === entry) {
    pdfRuntimeRegistry.delete(entry.docId);
  }
  pdfRetiringEntries.add(entry);
  if (entry.state === 'active') {
    entry.state = 'releasing';
  }
  if (ownerToRelease) {
    entry.leases.delete(ownerToRelease);
  }
  if (!entry.leases.has('live-audience-doc')) {
    entry.base64Data = undefined;
  }
  notifyCleanupListeners(entry.docId);

  if (entry.leases.size === 0) {
    return destroyEntryResources(entry, true);
  }
  return Promise.resolve();
}

function collectEntriesForDoc(docId: string): PdfRuntimeEntry[] {
  const list: PdfRuntimeEntry[] = [];
  const active = pdfRuntimeRegistry.get(docId);
  if (active) list.push(active);
  for (const e of pdfRetiringEntries) {
    if (e.docId === docId && e !== active) {
      list.push(e);
    }
  }
  return list;
}

function attachBundleMethods(entry: PdfRuntimeEntry, doc: SlideFlowDocument): ParsedPdfBundle {
  const activeTasksByCtx = new WeakMap<CanvasRenderingContext2D, { cancel: () => void }>();

  const cancelTaskSafely = (renderTask: PdfRenderTaskLike) => {
    try {
      renderTask.cancel?.();
    } catch {
      // Ignore cancellation failure
    }
  };

  const bundle: ParsedPdfBundle = {
    resourceId: entry.resourceId,
    document: doc,
    isReleased: () => isEntryClosedForRender(entry),
    cancelActiveRenders: () => cancelEntryRenders(entry),
    renderPageToCanvas: async (pageIndex, canvas, scale) => {
      if (isEntryClosedForRender(entry)) return;
      entry.pendingRenders += 1;
      try {
        const page = await entry.pdfDoc.getPage(pageIndex + 1);
        if (isEntryClosedForRender(entry)) return;
        const vp = page.getViewport({ scale });
        canvas.width = Math.max(1, Math.round(vp.width));
        canvas.height = Math.max(1, Math.round(vp.height));
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const rawTask = page.render({ canvasContext: ctx, viewport: vp });
        const wrappedTask = { cancel: () => cancelTaskSafely(rawTask) };
        entry.activeRenderTasks.add(wrappedTask);
        try {
          await rawTask.promise;
        } catch (err) {
          const isCancelled =
            isEntryClosedForRender(entry) ||
            (err instanceof Error && err.name === 'RenderingCancelledException');
          if (!isCancelled) throw err;
        } finally {
          entry.activeRenderTasks.delete(wrappedTask);
        }
      } finally {
        entry.pendingRenders = Math.max(0, entry.pendingRenders - 1);
        resolveDrainWaitersIfIdle(entry);
      }
    },
    renderPageViewport: async (pageIndex, ctx, zoom, panX, panY, dpr) => {
      const prevTask = activeTasksByCtx.get(ctx);
      if (prevTask) {
        try {
          prevTask.cancel();
        } catch {
          // ignore
        }
      }
      if (isEntryClosedForRender(entry)) return;

      entry.pendingRenders += 1;
      try {
        const page = await entry.pdfDoc.getPage(pageIndex + 1);
        if (isEntryClosedForRender(entry)) return;
        const baseVp = page.getViewport({ scale: 1.0 });
        const desiredScale = Math.max(0.05, zoom * dpr);
        const maxDim = Math.max(1, baseVp.width, baseVp.height);
        const maxSafeScale = Math.max(2, Math.min(12, 8192 / maxDim));
        const renderScale = Math.min(desiredScale, maxSafeScale);
        const ratio = desiredScale / renderScale;
        const vp = page.getViewport({ scale: renderScale });
        const rawTask = page.render({
          canvasContext: ctx,
          viewport: vp,
          transform: [ratio, 0, 0, ratio, panX * dpr, panY * dpr],
        });
        const wrappedTask = { cancel: () => cancelTaskSafely(rawTask) };
        activeTasksByCtx.set(ctx, wrappedTask);
        entry.activeRenderTasks.add(wrappedTask);
        try {
          await rawTask.promise;
        } catch {
          // Cancelled on rapid zoom/pan or document release
        } finally {
          if (activeTasksByCtx.get(ctx) === wrappedTask) {
            activeTasksByCtx.delete(ctx);
          }
          entry.activeRenderTasks.delete(wrappedTask);
        }
      } finally {
        entry.pendingRenders = Math.max(0, entry.pendingRenders - 1);
        resolveDrainWaitersIfIdle(entry);
      }
    },
  };

  entry.bundle = bundle;
  return bundle;
}

function acquireLeaseOnEntry(entry: PdfRuntimeEntry, consumerPrefix = 'consumer'): PdfLease {
  const token = allocateLeaseToken(entry, consumerPrefix);
  entry.leases.add(token);

  let released = false;
  return {
    docId: entry.docId,
    resourceId: entry.resourceId,
    consumerId: token,
    bundle: entry.bundle,
    release: async () => {
      if (released) return;
      released = true;
      entry.leases.delete(token);
      if (entry.leases.size === 0 && entry.state !== 'destroyed') {
        await destroyEntryResources(entry, true);
      }
    },
  };
}

export function getPdfBundle(docId: string): ParsedPdfBundle | undefined {
  const entry = pdfRuntimeRegistry.get(docId);
  if (!entry || entry.state !== 'active') return undefined;
  return entry.bundle;
}

export function getPdfBase64(docId: string): string | undefined {
  const active = pdfRuntimeRegistry.get(docId);
  if (active && active.state === 'active' && active.base64Data !== undefined) {
    return active.base64Data;
  }
  for (const entry of pdfRetiringEntries) {
    if (
      entry.docId === docId &&
      entry.state !== 'destroyed' &&
      entry.leases.has('live-audience-doc') &&
      entry.base64Data !== undefined
    ) {
      return entry.base64Data;
    }
  }
  return undefined;
}

/**
 * Acquires a consumer lease keeping the PDF runtime alive while active work
 * (Audience rendering, frozen snapshot, export, thumbnail generation) runs.
 */
export function acquirePdfLease(docId: string, consumerPrefix = 'consumer'): PdfLease | null {
  const entry = pdfRuntimeRegistry.get(docId);
  if (!entry || entry.state !== 'active') return null;
  return acquireLeaseOnEntry(entry, consumerPrefix);
}

/**
 * Releases a named consumer lease across active or retiring entries for docId.
 * Destroys runtime resources only when the last consumer on an entry releases.
 */
export async function releasePdfConsumer(
  docId: string,
  consumerId: string,
  options?: { cancelRenders?: boolean }
): Promise<PdfReleaseResult> {
  const entries = collectEntriesForDoc(docId).filter((e) => e.state !== 'destroyed');
  if (entries.length === 0) {
    return { docId, status: 'not-found', remainingLeases: 0, pendingRenders: 0 };
  }

  let totalRemaining = 0;
  let totalPending = 0;
  let releasedAny = false;

  for (const entry of entries) {
    entry.leases.delete(consumerId);
    if (entry.leases.size > 0) {
      totalRemaining += entry.leases.size;
      totalPending += entry.pendingRenders;
    } else {
      releasedAny = true;
      await destroyEntryResources(entry, options?.cancelRenders !== false);
    }
  }

  if (totalRemaining > 0) {
    return {
      docId,
      status: 'deferred',
      remainingLeases: totalRemaining,
      pendingRenders: totalPending,
    };
  }
  return {
    docId,
    status: releasedAny ? 'released' : 'already-released',
    remainingLeases: 0,
    pendingRenders: 0,
  };
}

/**
 * Releases primary ownership (or forces full teardown) of PDF runtime entries for docId.
 * When non-owner leases (export, thumbnails, live-audience-doc, frozen snapshot) remain
 * active and `force` is false, the entry retires non-destructively until those finish.
 */
export async function releasePdfBundle(
  docId: string,
  options?: { ownerId?: string; force?: boolean; cancelRenders?: boolean }
): Promise<PdfReleaseResult> {
  const entries = collectEntriesForDoc(docId);
  if (entries.length === 0) {
    return { docId, status: 'not-found', remainingLeases: 0, pendingRenders: 0 };
  }

  const liveEntries = entries.filter((e) => e.state !== 'destroyed');
  if (liveEntries.length === 0) {
    return { docId, status: 'already-released', remainingLeases: 0, pendingRenders: 0 };
  }

  if (options?.force) {
    await Promise.all(
      liveEntries.map((entry) => {
        entry.leases.clear();
        return destroyEntryResources(entry, options?.cancelRenders !== false);
      })
    );
    return { docId, status: 'released', remainingLeases: 0, pendingRenders: 0 };
  }

  const ownerId = options?.ownerId ?? DEFAULT_OWNER_ID;
  let totalRemaining = 0;
  let totalPending = 0;

  for (const entry of liveEntries) {
    entry.leases.delete(ownerId);
    if (entry.leases.size > 0) {
      await retireEntryForReplacement(entry);
      totalRemaining += entry.leases.size;
      totalPending += entry.pendingRenders;
    } else {
      await destroyEntryResources(entry, options?.cancelRenders !== false);
    }
  }

  if (totalRemaining > 0) {
    return {
      docId,
      status: 'deferred',
      remainingLeases: totalRemaining,
      pendingRenders: totalPending,
    };
  }
  return { docId, status: 'released', remainingLeases: 0, pendingRenders: 0 };
}

export async function releaseAllPdfBundles(options?: { force?: boolean }): Promise<void> {
  const allIds = new Set<string>(pdfRuntimeRegistry.keys());
  for (const entry of pdfRetiringEntries) {
    allIds.add(entry.docId);
  }
  await Promise.all(
    [...allIds].map((id) =>
      releasePdfBundle(id, { force: options?.force ?? true, cancelRenders: true })
    )
  );
}

export function getPdfRegistrySnapshot(): PdfRegistrySnapshot {
  const seen = new Set<PdfRuntimeEntry>();
  const all: PdfRuntimeEntry[] = [];
  for (const entry of pdfRuntimeRegistry.values()) {
    if (!seen.has(entry)) {
      seen.add(entry);
      all.push(entry);
    }
  }
  for (const entry of pdfRetiringEntries) {
    if (!seen.has(entry)) {
      seen.add(entry);
      all.push(entry);
    }
  }

  const base64DocIds = [...new Set(all.filter((e) => e.base64Data !== undefined).map((e) => e.docId))];
  return {
    runtimeDocIds: [...pdfRuntimeRegistry.keys()],
    base64DocIds,
    entries: all.map((e) => ({
      docId: e.docId,
      resourceId: e.resourceId,
      state: e.state,
      leaseCount: e.leases.size,
      leases: [...e.leases],
      pendingRenders: e.pendingRenders,
      hasBase64: e.base64Data !== undefined,
    })),
  };
}

async function openPdfDocumentWithLifecycle(
  bytes: Uint8Array,
  docIdHint: string,
  options?: { signal?: AbortSignal; getDocumentOverride?: PdfJsGetDocumentLike }
): Promise<{
  loadingTask: PdfLoadingTaskLike;
  pdfDoc: PdfDocumentProxyLike;
  destroyOnce: () => Promise<void>;
}> {
  if (options?.signal?.aborted) {
    throw createAbortError();
  }

  let getDocumentFn = options?.getDocumentOverride;
  if (!getDocumentFn) {
    const pdfjs = await import('pdfjs-dist');
    if (typeof window !== 'undefined' && pdfjs.GlobalWorkerOptions && !pdfjs.GlobalWorkerOptions.workerSrc) {
      pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
    }
    getDocumentFn = (params) => pdfjs.getDocument(params as any) as unknown as PdfLoadingTaskLike;
  }

  if (options?.signal?.aborted) {
    throw createAbortError();
  }

  const standardFontDataUrl = resolvePdfStandardFontDataUrl();
  const docParams: Record<string, unknown> = {
    data: bytes.slice(),
    useWorkerFetch: false,
    isEvalSupported: false,
  };
  if (standardFontDataUrl) {
    docParams.standardFontDataUrl = standardFontDataUrl;
  }

  const loadingTask = getDocumentFn(docParams);
  let resolvedDoc: PdfDocumentProxyLike | null = null;
  let abortedDuringOpen = false;
  const destroyOnce = createOnceTaskDestroyer(docIdHint, loadingTask, () => resolvedDoc);

  const onAbort = () => {
    abortedDuringOpen = true;
    void destroyOnce();
  };

  options?.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    resolvedDoc = await loadingTask.promise;
    if (abortedDuringOpen || options?.signal?.aborted) {
      throw createAbortError();
    }
    return { loadingTask, pdfDoc: resolvedDoc, destroyOnce };
  } catch (err) {
    await destroyOnce();
    throw err;
  } finally {
    options?.signal?.removeEventListener('abort', onAbort);
  }
}

function storeNewEntry(params: {
  doc: SlideFlowDocument;
  byteSignature: string;
  pdfDoc: PdfDocumentProxyLike;
  loadingTask: PdfLoadingTaskLike;
  destroyOnce: () => Promise<void>;
  base64Data?: string;
}): PdfRuntimeEntry {
  resourceSeq += 1;
  const entry: PdfRuntimeEntry = {
    resourceId: `pdfres_${resourceSeq}`,
    docId: params.doc.id,
    byteSignature: params.byteSignature,
    base64Data: params.base64Data,
    bundle: undefined as unknown as ParsedPdfBundle,
    pdfDoc: params.pdfDoc,
    loadingTask: params.loadingTask,
    destroyOnce: params.destroyOnce,
    state: 'active',
    leases: new Set(),
    activeRenderTasks: new Set(),
    pendingRenders: 0,
    drainResolvers: [],
    destroyPromise: null,
  };
  attachBundleMethods(entry, params.doc);
  pdfRuntimeRegistry.set(params.doc.id, entry);
  return entry;
}

/**
 * Registers (or safely reuses/replaces) a PDF runtime resource and returns the exact
 * PdfLease handle owned by this caller. If an active entry for `doc.id` already exists
 * with identical bytes, the active instance is reused cleanly without duplicate workers;
 * if replaced with different bytes while active consumers still hold the prior generation,
 * the old generation retires non-destructively until its last consumer releases.
 *
 * Resource identity invariant: Studio currently mints a unique `docId` per parsed PDF
 * (`makeId('pdfdoc')`), so lookup by `docId` is unambiguous today. Any future in-place
 * PDF replacement under an existing `docId` must propagate `resourceId` or pass the
 * leased `ParsedPdfBundle` explicitly to Presenter and frozen `SlideCanvas` consumers.
 */
async function registerPdfBundleInternal(
  doc: SlideFlowDocument,
  bytes: Uint8Array,
  options?: PdfRegisterOptions,
  reuseSameOwner = false
): Promise<{ bundle: ParsedPdfBundle; lease?: PdfLease }> {
  const ownerId = options?.ownerId ?? DEFAULT_OWNER_ID;
  const byteSignature = computeBytesSignature(bytes);

  if (!options?.forceNewInstance) {
    const existing = pdfRuntimeRegistry.get(doc.id);
    if (existing && existing.state === 'active' && existing.byteSignature === byteSignature) {
      if (options?.storeBase64 && existing.base64Data === undefined && typeof btoa === 'function') {
        existing.base64Data = bytesToBase64(bytes);
      }
      if (reuseSameOwner && existing.leases.has(ownerId)) {
        return { bundle: existing.bundle };
      }
      const lease = acquireLeaseOnEntry(existing, ownerId);
      return { bundle: lease.bundle, lease };
    }
  }

  const { loadingTask, pdfDoc, destroyOnce } = await openPdfDocumentWithLifecycle(bytes, doc.id, {
    signal: options?.signal,
    getDocumentOverride: options?.getDocumentOverride,
  });

  try {
    if (options?.signal?.aborted) {
      throw createAbortError();
    }

    const current = pdfRuntimeRegistry.get(doc.id);
    if (current && current.state === 'active') {
      if (!options?.forceNewInstance && current.byteSignature === byteSignature) {
        await destroyOnce();
        if (options?.storeBase64 && current.base64Data === undefined && typeof btoa === 'function') {
          current.base64Data = bytesToBase64(bytes);
        }
        if (reuseSameOwner && current.leases.has(ownerId)) {
          return { bundle: current.bundle };
        }
        const lease = acquireLeaseOnEntry(current, ownerId);
        return { bundle: lease.bundle, lease };
      }
      await retireEntryForReplacement(current, ownerId);
    }

    const base64Data =
      options?.storeBase64 && typeof btoa === 'function' ? bytesToBase64(bytes) : undefined;
    const entry = storeNewEntry({
      doc,
      byteSignature,
      pdfDoc,
      loadingTask,
      destroyOnce,
      base64Data,
    });
    const lease = acquireLeaseOnEntry(entry, ownerId);
    return { bundle: lease.bundle, lease };
  } catch (err) {
    await destroyOnce();
    throw err;
  }
}

export async function registerPdfBundleWithLease(
  doc: SlideFlowDocument,
  bytes: Uint8Array,
  options?: PdfRegisterOptions
): Promise<PdfLease> {
  const { lease } = await registerPdfBundleInternal(doc, bytes, options, false);
  return lease!;
}

/**
 * @deprecated Use `registerPdfBundleWithLease` and release the returned `PdfLease` handle
 * explicitly. Repeated calls for the same `doc.id`, bytes, and `ownerId` intentionally
 * reuse the existing owner lease rather than minting untracked duplicate `#N` tokens.
 */
export async function registerPdfBundleForDoc(
  doc: SlideFlowDocument,
  bytes: Uint8Array,
  options?: PdfRegisterOptions
): Promise<ParsedPdfBundle> {
  const { bundle } = await registerPdfBundleInternal(doc, bytes, options, true);
  return bundle;
}

export function reconstructPdfPageReadingOrder(items: Array<{ str?: string; transform?: number[]; hasEOL?: boolean }>): string {
  const positioned: Array<{ str: string; x: number; y: number; hasEOL: boolean }> = [];
  for (const it of items) {
    const str = typeof it.str === 'string' ? it.str : '';
    if (!str && !it.hasEOL) continue;
    const t = Array.isArray(it.transform) ? it.transform : [1, 0, 0, 1, 0, 0];
    positioned.push({
      str,
      x: Number(t[4] ?? 0),
      y: Number(t[5] ?? 0),
      hasEOL: Boolean(it.hasEOL),
    });
  }
  if (positioned.length === 0) return '';

  // Sort top-to-bottom (higher PDF Y first), grouping same visual line within 3.5pt
  positioned.sort((a, b) => {
    if (Math.abs(a.y - b.y) > 3.5) return b.y - a.y;
    return a.x - b.x;
  });

  const lines: string[] = [];
  let currentY = positioned[0].y;
  let currentLine: string[] = [];
  for (const item of positioned) {
    if (Math.abs(item.y - currentY) > 3.5) {
      const joined = currentLine.join(' ').replace(/\s+/g, ' ').trim();
      if (joined) lines.push(joined);
      currentLine = [];
      currentY = item.y;
    }
    if (item.str.trim()) currentLine.push(item.str.trim());
    if (item.hasEOL) {
      const joined = currentLine.join(' ').replace(/\s+/g, ' ').trim();
      if (joined) lines.push(joined);
      currentLine = [];
    }
  }
  if (currentLine.length > 0) {
    const joined = currentLine.join(' ').replace(/\s+/g, ' ').trim();
    if (joined) lines.push(joined);
  }
  return lines.join('\n').trim();
}

/**
 * Parses PDF bytes into a SlideFlowDocument and registers its initial owner lease.
 * Each call mints a unique `docId` (`makeId('pdfdoc')`); any future in-place replacement
 * reusing a `docId` must propagate `resourceId` or pass the leased `ParsedPdfBundle`.
 */
export async function parsePdfBuffer(
  bytes: Uint8Array,
  options?: PdfLoadOptions
): Promise<SlideFlowDocument> {
  const docId = makeId('pdfdoc');
  const { loadingTask, pdfDoc, destroyOnce } = await openPdfDocumentWithLifecycle(bytes, docId, {
    signal: options?.signal,
    getDocumentOverride: options?.getDocumentOverride,
  });

  const onLoopAbort = () => {
    void destroyOnce();
  };
  options?.signal?.addEventListener('abort', onLoopAbort, { once: true });

  try {
    const totalPages = Math.max(0, Number(pdfDoc.numPages ?? 0));
    const slides: SlideModel[] = [];
    let slideWidth = 960;
    let slideHeight = 540;
    let pagesWithSelectableText = 0;

    for (let p = 1; p <= totalPages; p++) {
      if (options?.signal?.aborted) {
        throw createAbortError();
      }
      const page = await pdfDoc.getPage(p);
      if (options?.signal?.aborted) {
        throw createAbortError();
      }
      const vp = page.getViewport({ scale: 1.0 });
      if (p === 1) {
        slideWidth = Math.round(vp.width);
        slideHeight = Math.round(vp.height);
      }

      let extractedText = '';
      if (typeof page.getTextContent === 'function') {
        try {
          const txtContent = await page.getTextContent();
          extractedText = reconstructPdfPageReadingOrder(
            txtContent.items as Array<{ str?: string; transform?: number[]; hasEOL?: boolean }>
          );
        } catch {
          extractedText = '';
        }
      }

      const hasSelectable = extractedText.length > 0;
      if (hasSelectable) pagesWithSelectableText += 1;

      // Store extracted PDF text transparently as searchable metadata text box (hidden visually when PDF canvas layer renders)
      const searchEl: TextElement = {
        ...createTextElement(24, 24, vp.width - 48, vp.height - 48, extractedText, {
          fontSize: 12,
          color: '#0F172A',
        }),
        hidden: true,
        name: 'PDF Searchable Text',
      };

      slides.push({
        id: makeId('slide'),
        index: p - 1,
        title: `Page ${p}`,
        layout: 'blank',
        hidden: false,
        background: { type: 'solid', color: '#FFFFFF', opacity: 1 },
        elements: hasSelectable ? [searchEl] : [],
        notes: '',
        animationsCount: 0,
        pdfPageIndex: p,
        pdfHasSelectableText: hasSelectable,
        dirty: false,
      });
    }

    const warnings: SlideFlowDocument['warnings'] = [
      {
        code: 'PDF_VECTOR_READER',
        severity: 'info',
        message: `Loaded ${totalPages} PDF page(s) in vector-zoom reading mode. Edits made in Edit Mode overlay on top of pages or can be exported to PDF/images.`,
      },
    ];
    if (totalPages > 0 && pagesWithSelectableText === 0) {
      warnings.push({
        code: 'PDF_NO_SELECTABLE_TEXT',
        severity: 'warning',
        message: 'This PDF appears to be image/scanned without embedded selectable text. Native text search is unavailable without an external OCR step.',
      });
    }

    const doc: SlideFlowDocument = {
      id: docId,
      title: (options?.fileName ?? 'Document').replace(/\.pdf$/i, ''),
      filePath: options?.filePath,
      sourceFormat: 'pdf',
      readOnlySource: true,
      hasMacros: false,
      slideWidth,
      slideHeight,
      slides,
      sections: [],
      assets: {},
      theme: createDefaultTheme(),
      bookmarks: [],
      favorites: [],
      recentSlides: slides.length > 0 ? [0] : [],
      warnings,
      dirty: false,
      lastModified: Date.now(),
    };

    const storeBase64 = options?.storeBase64 ?? true;
    const base64Data = storeBase64 && typeof btoa === 'function' ? bytesToBase64(bytes) : undefined;
    const entry = storeNewEntry({
      doc,
      byteSignature: computeBytesSignature(bytes),
      pdfDoc,
      loadingTask,
      destroyOnce,
      base64Data,
    });
    acquireLeaseOnEntry(entry, options?.ownerId ?? DEFAULT_OWNER_ID);

    return doc;
  } catch (err) {
    const existing = pdfRuntimeRegistry.get(docId);
    if (existing) pdfRuntimeRegistry.delete(docId);
    await destroyOnce();
    throw err;
  } finally {
    options?.signal?.removeEventListener('abort', onLoopAbort);
  }
}
