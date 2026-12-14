import { PDFDocument } from 'pdf-lib';
import {
  resolveAnnotationLayerId,
  type AnnotationItem,
  type AnnotationLayerId,
  type MediaAsset,
  type SlideElement,
  type SlideFlowDocument,
  type SlideModel,
} from '@shared/documentModel';
import type { DicomWindowLevel } from '@shared/dicomModel';
import { buildRadiologyCssFilter, type RadiologyFilter } from '@shared/ipc';
import { SlideRenderer } from '@engine/renderer/slideRenderer';
import { fitSlide } from '@engine/zoom/zoomEngine';
import { acquirePdfLease, getPdfBundle, type ParsedPdfBundle } from '@engine/parser/pdfParser';
import type { DicomSliceStore } from '@engine/dicom/dicomPixelPipeline';

export interface ExportOptions {
  format: 'pdf' | 'png' | 'jpeg';
  slideIndices: number[];
  scaleFactor: number; // 1, 2, 3, 4
  includeAnnotations: boolean;
  annotationsBySlide: Record<string, AnnotationItem[]>;
  visibleLayerIds?: AnnotationLayerId[];
  layout?: 'standard' | 'handout';
  radiologyFilter?: RadiologyFilter;
  dicomWindowLevel?: DicomWindowLevel | null;
  dicomStore?: DicomSliceStore;
}

export function filterExportAnnotations(
  annotations?: AnnotationItem[],
  visibleLayerIds?: AnnotationLayerId[]
): AnnotationItem[] | undefined {
  if (!annotations) return undefined;
  const layerSet = visibleLayerIds ? new Set<AnnotationLayerId>(visibleLayerIds) : null;
  return annotations.filter(
    (item) => !item.temporary && (!layerSet || layerSet.has(resolveAnnotationLayerId(item)))
  );
}

function collectSlideAssetsToPreload(doc: SlideFlowDocument, slide: SlideModel): MediaAsset[] {
  const assets: MediaAsset[] = [];
  const seenIds = new Set<string>();
  const addAsset = (assetId?: string) => {
    if (!assetId || seenIds.has(assetId)) return;
    const asset = doc.assets[assetId];
    if (asset) {
      seenIds.add(assetId);
      assets.push(asset);
    }
  };
  const collectElements = (elements: SlideElement[]) => {
    for (const el of elements) {
      if (el.type === 'image') {
        addAsset(el.assetId);
      } else if (el.type === 'media' && el.assetId) {
        addAsset(el.assetId);
      } else if (el.type === 'group') {
        collectElements(el.children);
      }
    }
  };
  collectElements(slide.elements);
  if (slide.background.type === 'image') {
    addAsset(slide.background.imageAssetId);
  }
  return assets;
}

async function renderSlideToDataUrl(
  renderer: SlideRenderer,
  doc: SlideFlowDocument,
  slide: SlideModel,
  scaleFactor: number,
  mime: 'image/png' | 'image/jpeg',
  annotations?: AnnotationItem[],
  activePdfBundle?: ParsedPdfBundle,
  radiologyFilter?: RadiologyFilter,
  dicomWindowLevel?: DicomWindowLevel | null,
  dicomStoreOverride?: DicomSliceStore
): Promise<{ bytes: Uint8Array; widthPx: number; heightPx: number }> {
  const w = Math.max(64, Math.round(doc.slideWidth * scaleFactor));
  const h = Math.max(64, Math.round(doc.slideHeight * scaleFactor));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Unable to create offscreen 2D canvas for export');

    const assetsToPreload = collectSlideAssetsToPreload(doc, slide);
    for (const asset of assetsToPreload) {
      await renderer.imageCache.ensureLoaded(asset);
    }

    // DICOM slices apply 16-bit/8-bit VOI LUT via dicomWindowLevel rather than CSS radiologyFilter.
    const cssFilter = slide.dicomMeta ? undefined : buildRadiologyCssFilter(radiologyFilter);
    const pdfBundle = activePdfBundle ?? (doc.sourceFormat === 'pdf' ? getPdfBundle(doc.id) : undefined);
    const vp = fitSlide(doc.slideWidth, doc.slideHeight, doc.slideWidth, doc.slideHeight, 0);

    const renderBaseContent = async (
      targetCanvas: HTMLCanvasElement,
      targetCtx: CanvasRenderingContext2D,
      slideAnnotations?: AnnotationItem[]
    ) => {
      let isCustomBackdrop = false;
      if (slide.pdfPageIndex && doc.sourceFormat === 'pdf') {
        if (!pdfBundle || pdfBundle.isReleased()) {
          throw new Error('PDF resources are unavailable or have been released during export');
        }
        await pdfBundle.renderPageToCanvas(slide.pdfPageIndex - 1, targetCanvas, scaleFactor);
        isCustomBackdrop = true;
      } else if (slide.dicomMeta) {
        const dicomMod = await import('@engine/dicom/dicomPixelPipeline');
        const activeDicomStore = dicomStoreOverride ?? dicomMod.dicomRuntimeStore;
        const sliceEntry =
          activeDicomStore.getSlice(doc.id, slide.dicomMeta.sliceKey) ??
          (await activeDicomStore.ensureSlice(doc.id, slide.dicomMeta.sliceKey, { priority: 'high' }));

        targetCtx.save();
        targetCtx.setTransform(1, 0, 0, 1, 0, 0);
        targetCtx.fillStyle = '#020617';
        targetCtx.fillRect(0, 0, targetCanvas.width, targetCanvas.height);

        if (sliceEntry?.pixels && sliceEntry.pixels.length > 0) {
          const cols = Math.max(1, sliceEntry.meta.columns);
          const rows = Math.max(1, sliceEntry.meta.rows);
          const effWl =
            !dicomWindowLevel || dicomWindowLevel.windowWidth <= 0
              ? {
                  ...dicomMod.computeAutoWindowLevel(sliceEntry.pixels, sliceEntry.meta),
                  invert: Boolean(dicomWindowLevel?.invert),
                }
              : dicomWindowLevel;
          const rgba = dicomMod.renderDicomSliceToRgba(sliceEntry, effWl);
          const off = document.createElement('canvas');
          off.width = cols;
          off.height = rows;
          try {
            const octx = off.getContext('2d');
            if (octx) {
              const imgData =
                typeof ImageData !== 'undefined'
                  ? new ImageData(new Uint8ClampedArray(rgba), cols, rows)
                  : (() => {
                      const created = octx.createImageData(cols, rows);
                      created.data.set(rgba);
                      return created;
                    })();
              octx.putImageData(imgData, 0, 0);
              targetCtx.imageSmoothingEnabled = true;
              targetCtx.imageSmoothingQuality = 'high';
              targetCtx.drawImage(
                off as unknown as CanvasImageSource,
                0,
                0,
                targetCanvas.width,
                targetCanvas.height
              );
            }
          } finally {
            off.width = 0;
            off.height = 0;
          }
        } else if (sliceEntry?.encodedFrameBytes && sliceEntry.encodedFrameBytes.byteLength > 0) {
          if (typeof createImageBitmap === 'function') {
            const blob = new Blob([sliceEntry.encodedFrameBytes as unknown as BlobPart], {
              type: sliceEntry.encodedMimeType || 'image/jpeg',
            });
            const bmp = await createImageBitmap(blob);
            try {
              targetCtx.imageSmoothingEnabled = true;
              targetCtx.imageSmoothingQuality = 'high';
              targetCtx.drawImage(
                bmp as unknown as CanvasImageSource,
                0,
                0,
                targetCanvas.width,
                targetCanvas.height
              );
            } finally {
              bmp.close?.();
            }
          }
        } else if (!sliceEntry && !activeDicomStore.hasSliceSource(doc.id, slide.dicomMeta.sliceKey)) {
          throw new Error(`DICOM slice data is unavailable for "${slide.title}" during export.`);
        }
        targetCtx.restore();
        isCustomBackdrop = true;
      }

      renderer.renderSlideToCanvas(
        targetCtx,
        doc,
        slide,
        vp,
        scaleFactor,
        { skipBaseBackdrop: isCustomBackdrop, preserveCanvas: isCustomBackdrop },
        slideAnnotations
      );
    };

    if (cssFilter) {
      const contentCanvas = document.createElement('canvas');
      contentCanvas.width = w;
      contentCanvas.height = h;
      try {
        const contentCtx = contentCanvas.getContext('2d');
        if (!contentCtx) throw new Error('Unable to create offscreen filter canvas for export');
        await renderBaseContent(contentCanvas, contentCtx, undefined);

        ctx.save();
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, w, h);
        ctx.filter = cssFilter;
        ctx.drawImage(contentCanvas as unknown as CanvasImageSource, 0, 0, w, h);
        ctx.restore();
      } finally {
        contentCanvas.width = 0;
        contentCanvas.height = 0;
      }

      if (annotations && annotations.length > 0) {
        ctx.save();
        ctx.filter = 'none';
        renderer.renderAnnotationsOverlay(ctx, doc, vp, scaleFactor, annotations);
        ctx.restore();
      }
    } else {
      await renderBaseContent(canvas, ctx, annotations);
    }

    const blob: Blob = await new Promise((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Canvas export failed'))),
        mime,
        mime === 'image/jpeg' ? 0.94 : 1.0
      );
    });
    const arr = new Uint8Array(await blob.arrayBuffer());
    return { bytes: arr, widthPx: w, heightPx: h };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

async function renderHandoutPageToPngBytes(
  renderer: SlideRenderer,
  doc: SlideFlowDocument,
  slide: SlideModel,
  scaleFactor: number,
  annotations?: AnnotationItem[],
  activePdfBundle?: ParsedPdfBundle,
  radiologyFilter?: RadiologyFilter,
  dicomWindowLevel?: DicomWindowLevel | null,
  dicomStore?: DicomSliceStore
): Promise<{ bytes: Uint8Array; pageW: number; pageH: number }> {
  // Portrait handout page (pt): slide frame on top + pin legend & notes below (UTF-8 Arabic+English via Canvas 2D)
  const pageW = 794;
  const pageH = 1123;
  const dpr = Math.max(1.5, Math.min(2.5, scaleFactor));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(pageW * dpr);
  canvas.height = Math.round(pageH * dpr);
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Unable to create offscreen 2D canvas for study handout');

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, pageW, pageH);

    // Header
    ctx.fillStyle = '#0F172A';
    ctx.font = '700 18px Inter, -apple-system, sans-serif';
    ctx.fillText(`Slide ${slide.index + 1}: ${slide.title}`, 40, 44, pageW - 80);
    ctx.fillStyle = '#64748B';
    ctx.font = '11px Inter, -apple-system, sans-serif';
    ctx.fillText(doc.title, 40, 64, pageW - 80);

    // Slide snapshot
    const forcedPins = annotations?.map((a) => (a.kind === 'pin' ? { ...a, revealed: true } : a));
    const { bytes: slidePng } = await renderSlideToDataUrl(
      renderer,
      doc,
      slide,
      Math.max(2, scaleFactor),
      'image/png',
      forcedPins,
      activePdfBundle,
      radiologyFilter,
      dicomWindowLevel,
      dicomStore
    );
    const blobUrl = URL.createObjectURL(new Blob([slidePng as unknown as BlobPart], { type: 'image/png' }));
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Failed to decode slide image for handout'));
        el.src = blobUrl;
      });
      const maxW = pageW - 80;
      const aspect = doc.slideHeight / Math.max(1, doc.slideWidth);
      const drawW = maxW;
      const drawH = Math.min(460, Math.round(drawW * aspect));
      ctx.drawImage(img, 40, 82, drawW, drawH);
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 1;
      ctx.strokeRect(40, 82, drawW, drawH);

      let y = 82 + drawH + 28;
      const pins = (annotations ?? []).filter((a) => a.kind === 'pin' && a.text);
      if (pins.length > 0) {
        ctx.fillStyle = '#1E293B';
        ctx.font = '700 13px Inter, -apple-system, sans-serif';
        ctx.fillText('Key Structures / Labels:', 40, y);
        y += 20;
        ctx.font = '12px Inter, -apple-system, sans-serif';
        for (const pin of pins) {
          ctx.fillStyle = pin.color || '#EF4444';
          ctx.fillText(`#${pin.pinNumber ?? '?'}`, 44, y);
          ctx.fillStyle = '#0F172A';
          ctx.fillText(pin.text ?? '', 76, y, pageW - 116);
          y += 18;
          if (y > pageH - 80) break;
        }
        y += 10;
      }

      if (slide.notes?.trim() && y < pageH - 60) {
        ctx.fillStyle = '#1E293B';
        ctx.font = '700 13px Inter, -apple-system, sans-serif';
        ctx.fillText('Speaker / Teaching Notes:', 40, y);
        y += 20;
        ctx.fillStyle = '#334155';
        ctx.font = '12px Inter, -apple-system, sans-serif';
        const paragraphs = slide.notes.split('\n');
        for (const para of paragraphs) {
          const words = para.split(/\s+/);
          let line = '';
          for (const word of words) {
            const test = line ? `${line} ${word}` : word;
            if (ctx.measureText(test).width > pageW - 80 && line) {
              ctx.fillText(line, 40, y);
              y += 18;
              line = word;
              if (y > pageH - 40) break;
            } else {
              line = test;
            }
          }
          if (line && y <= pageH - 40) {
            ctx.fillText(line, 40, y);
            y += 20;
          }
          if (y > pageH - 40) break;
        }
      }
    } finally {
      URL.revokeObjectURL(blobUrl);
    }

    const outBlob: Blob = await new Promise((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Handout export failed'))), 'image/png', 1.0);
    });
    return { bytes: new Uint8Array(await outBlob.arrayBuffer()), pageW, pageH };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function exportSlidesToPdfBytes(
  doc: SlideFlowDocument,
  options: Omit<ExportOptions, 'format'>
): Promise<Uint8Array> {
  const indices =
    options.slideIndices.length > 0
      ? options.slideIndices
      : doc.slides.map((_, idx) => idx);
  const needsPdfBundle =
    doc.sourceFormat === 'pdf' && indices.some((idx) => Boolean(doc.slides[idx]?.pdfPageIndex));
  const pdfLease = needsPdfBundle ? acquirePdfLease(doc.id, 'export') : null;
  if (needsPdfBundle && !pdfLease) {
    throw new Error('PDF resources are unavailable or have been released for export');
  }

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(doc.title);
  pdfDoc.setCreator('SlideFlow Studio');

  const renderer = new SlideRenderer();
  try {
    for (const idx of indices) {
      const slide = doc.slides[idx];
      if (!slide) continue;
      const rawAnnotations = options.includeAnnotations ? options.annotationsBySlide[slide.id] : undefined;
      const annotations = filterExportAnnotations(rawAnnotations, options.visibleLayerIds);
      if (options.layout === 'handout') {
        const { bytes, pageW, pageH } = await renderHandoutPageToPngBytes(
          renderer,
          doc,
          slide,
          options.scaleFactor,
          annotations,
          pdfLease?.bundle,
          options.radiologyFilter,
          options.dicomWindowLevel,
          options.dicomStore
        );
        const embedded = await pdfDoc.embedPng(bytes);
        const page = pdfDoc.addPage([pageW, pageH]);
        page.drawImage(embedded, { x: 0, y: 0, width: pageW, height: pageH });
      } else {
        const { bytes } = await renderSlideToDataUrl(
          renderer,
          doc,
          slide,
          Math.max(2, options.scaleFactor),
          'image/png',
          annotations,
          pdfLease?.bundle,
          options.radiologyFilter,
          options.dicomWindowLevel,
          options.dicomStore
        );
        const embedded = await pdfDoc.embedPng(bytes);
        const page = pdfDoc.addPage([doc.slideWidth, doc.slideHeight]);
        page.drawImage(embedded, {
          x: 0,
          y: 0,
          width: doc.slideWidth,
          height: doc.slideHeight,
        });
      }
    }

    return await pdfDoc.save();
  } finally {
    renderer.imageCache.clear();
    await pdfLease?.release();
  }
}

export async function exportSlideToImageBytes(
  doc: SlideFlowDocument,
  slideIndex: number,
  format: 'png' | 'jpeg',
  scaleFactor: number,
  annotations?: AnnotationItem[],
  options?: {
    pdfBundle?: ParsedPdfBundle;
    radiologyFilter?: RadiologyFilter;
    visibleLayerIds?: AnnotationLayerId[];
    dicomWindowLevel?: DicomWindowLevel | null;
    dicomStore?: DicomSliceStore;
  }
): Promise<Uint8Array> {
  const slide = doc.slides[slideIndex];
  if (!slide) throw new Error(`Slide index ${slideIndex} out of range`);
  const needsPdfBundle = doc.sourceFormat === 'pdf' && Boolean(slide.pdfPageIndex);
  const ownedLease = needsPdfBundle && !options?.pdfBundle ? acquirePdfLease(doc.id, 'export') : null;
  const activeBundle = options?.pdfBundle ?? ownedLease?.bundle;
  if (needsPdfBundle && (!activeBundle || activeBundle.isReleased())) {
    await ownedLease?.release();
    throw new Error('PDF resources are unavailable or have been released for export');
  }

  const renderer = new SlideRenderer();
  try {
    const mime = format === 'jpeg' ? 'image/jpeg' : 'image/png';
    const filteredAnnotations = filterExportAnnotations(annotations, options?.visibleLayerIds);
    const { bytes } = await renderSlideToDataUrl(
      renderer,
      doc,
      slide,
      scaleFactor,
      mime,
      filteredAnnotations,
      activeBundle,
      options?.radiologyFilter,
      options?.dicomWindowLevel,
      options?.dicomStore
    );
    return bytes;
  } finally {
    renderer.imageCache.clear();
    await ownedLease?.release();
  }
}
