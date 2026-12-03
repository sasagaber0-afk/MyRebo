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

export interface ParsedPdfBundle {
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
}

const pdfRuntimeRegistry = new Map<string, ParsedPdfBundle>();
const pdfBase64Registry = new Map<string, string>();

function bytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function getPdfBundle(docId: string): ParsedPdfBundle | undefined {
  return pdfRuntimeRegistry.get(docId);
}

export function getPdfBase64(docId: string): string | undefined {
  return pdfBase64Registry.get(docId);
}

function createBundleForPdfDoc(
  doc: SlideFlowDocument,
  pdfDoc: { getPage: (n: number) => Promise<any> }
): ParsedPdfBundle {
  const activeTasksByCtx = new WeakMap<CanvasRenderingContext2D, { cancel: () => void }>();

  return {
    document: doc,
    renderPageToCanvas: async (pageIndex, canvas, scale) => {
      const page = await pdfDoc.getPage(pageIndex + 1);
      const vp = page.getViewport({ scale });
      canvas.width = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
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
      const page = await pdfDoc.getPage(pageIndex + 1);
      const baseVp = page.getViewport({ scale: 1.0 });
      const desiredScale = Math.max(0.05, zoom * dpr);
      const maxDim = Math.max(1, baseVp.width, baseVp.height);
      const maxSafeScale = Math.max(2, Math.min(12, 8192 / maxDim));
      const renderScale = Math.min(desiredScale, maxSafeScale);
      const ratio = desiredScale / renderScale;
      const vp = page.getViewport({ scale: renderScale });
      const task = page.render({
        canvasContext: ctx,
        viewport: vp,
        transform: [ratio, 0, 0, ratio, panX * dpr, panY * dpr],
      });
      activeTasksByCtx.set(ctx, task);
      try {
        await task.promise;
      } catch {
        // Cancelled on rapid zoom/pan
      } finally {
        if (activeTasksByCtx.get(ctx) === task) {
          activeTasksByCtx.delete(ctx);
        }
      }
    },
  };
}

export async function registerPdfBundleForDoc(
  doc: SlideFlowDocument,
  bytes: Uint8Array
): Promise<ParsedPdfBundle> {
  const pdfjs = await import('pdfjs-dist');
  if (typeof window !== 'undefined' && pdfjs.GlobalWorkerOptions && !pdfjs.GlobalWorkerOptions.workerSrc) {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
  }
  const loadingTask = pdfjs.getDocument({ data: bytes.slice(), useWorkerFetch: false, isEvalSupported: false });
  const pdfDoc = await loadingTask.promise;
  const bundle = createBundleForPdfDoc(doc, pdfDoc);
  pdfRuntimeRegistry.set(doc.id, bundle);
  pdfBase64Registry.set(doc.id, bytesToBase64(bytes));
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

export async function parsePdfBuffer(
  bytes: Uint8Array,
  options?: { filePath?: string; fileName?: string }
): Promise<SlideFlowDocument> {
  const pdfjs = await import('pdfjs-dist');
  // In Vite/Electron browser context, point worker to bundled worker URL if not set
  if (typeof window !== 'undefined' && pdfjs.GlobalWorkerOptions && !pdfjs.GlobalWorkerOptions.workerSrc) {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
  }

  const loadingTask = pdfjs.getDocument({ data: bytes.slice(), useWorkerFetch: false, isEvalSupported: false });
  const pdfDoc = await loadingTask.promise;

  const slides: SlideModel[] = [];
  let slideWidth = 960;
  let slideHeight = 540;
  let pagesWithSelectableText = 0;

  for (let p = 1; p <= pdfDoc.numPages; p++) {
    const page = await pdfDoc.getPage(p);
    const vp = page.getViewport({ scale: 1.0 });
    if (p === 1) {
      slideWidth = Math.round(vp.width);
      slideHeight = Math.round(vp.height);
    }

    let extractedText = '';
    try {
      const txtContent = await page.getTextContent();
      extractedText = reconstructPdfPageReadingOrder(
        txtContent.items as Array<{ str?: string; transform?: number[]; hasEOL?: boolean }>
      );
    } catch {
      extractedText = '';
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

  const docId = makeId('pdfdoc');
  const warnings: SlideFlowDocument['warnings'] = [
    {
      code: 'PDF_VECTOR_READER',
      severity: 'info',
      message: `Loaded ${pdfDoc.numPages} PDF page(s) in vector-zoom reading mode. Edits made in Edit Mode overlay on top of pages or can be exported to PDF/images.`,
    },
  ];
  if (pdfDoc.numPages > 0 && pagesWithSelectableText === 0) {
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

  if (typeof btoa === 'function') {
    pdfBase64Registry.set(docId, bytesToBase64(bytes));
  }
  pdfRuntimeRegistry.set(docId, createBundleForPdfDoc(doc, pdfDoc));

  return doc;
}
