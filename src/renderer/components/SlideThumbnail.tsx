import React, { useEffect, useRef, useState } from 'react';
import type { AnnotationItem, SlideFlowDocument, SlideModel } from '@shared/documentModel';
import {
  computeAutoWindowLevel,
  dicomRuntimeStore,
  renderDicomSliceToRgba,
} from '@engine/dicom/dicomPixelPipeline';
import { fitSlide } from '@engine/zoom/zoomEngine';
import { SlideRenderer } from '@engine/renderer/slideRenderer';
import {
  sharedThumbnailService,
  type SlideThumbnailService,
} from '@engine/renderer/thumbnailCache';

interface SlideThumbnailProps {
  doc: SlideFlowDocument;
  slide: SlideModel;
  renderer: SlideRenderer;
  width?: number;
  annotations?: AnnotationItem[];
  thumbnailService?: SlideThumbnailService;
}

export const SlideThumbnail: React.FC<SlideThumbnailProps> = React.memo(({
  doc,
  slide,
  renderer,
  width = 168,
  annotations,
  thumbnailService = sharedThumbnailService,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [assetTick, setAssetTick] = useState(0);
  const [dicomReadyTick, setDicomReadyTick] = useState(0);
  const [settledWidth, setSettledWidth] = useState(width);

  useEffect(() => {
    if (width === settledWidth) return;
    const t = window.setTimeout(() => setSettledWidth(width), 80);
    return () => window.clearTimeout(t);
  }, [width, settledWidth]);

  const aspect = doc.slideHeight / Math.max(1, doc.slideWidth);
  const height = Math.max(48, Math.round(width * aspect));
  const settledHeight = Math.max(48, Math.round(settledWidth * aspect));
  const hasImages =
    slide.background.type === 'image' ||
    slide.elements.some((el) => el.type === 'image' || el.type === 'group');

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
        }
      },
      { rootMargin: '260px' }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || !hasImages) return;
    return renderer.imageCache.subscribeReady(() => {
      thumbnailService.invalidateSlide(slide.id);
      setAssetTick((t) => t + 1);
    });
  }, [visible, hasImages, renderer, slide.id, thumbnailService]);

  useEffect(() => {
    if (!visible || doc.sourceFormat !== 'dicom' || !slide.dicomMeta) return;
    const targetSliceKey = slide.dicomMeta.sliceKey;
    return dicomRuntimeStore.subscribeSliceReady((readyDocId, readySliceKey) => {
      if (readyDocId === doc.id && readySliceKey === targetSliceKey) {
        setDicomReadyTick((t) => t + 1);
      }
    });
  }, [visible, doc.id, doc.sourceFormat, slide.dicomMeta?.sliceKey]);

  useEffect(() => {
    if (!visible) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    let restoreAbort: AbortController | null = null;

    const rafId = window.requestAnimationFrame(() => {
      if (cancelled) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const targetW = Math.max(1, Math.round(settledWidth * dpr));
      const targetH = Math.max(1, Math.round(settledHeight * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      if (doc.sourceFormat === 'dicom' && slide.dicomMeta) {
        const meta = slide.dicomMeta;
        const entry = dicomRuntimeStore.getSlice(doc.id, meta.sliceKey);
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.fillStyle = '#020617';
        ctx.fillRect(0, 0, targetW, targetH);

        if (!entry && !meta.unsupportedCodecReason && dicomRuntimeStore.hasSliceSource(doc.id, meta.sliceKey)) {
          restoreAbort = new AbortController();
          void dicomRuntimeStore
            .ensureSlice(doc.id, meta.sliceKey, { priority: 'low', signal: restoreAbort.signal })
            .then((restored) => {
              if (!cancelled && restored) {
                setDicomReadyTick((t) => t + 1);
              }
            })
            .catch(() => {});
        }

        const drawOverlayAnnotations = () => {
          if (!annotations || annotations.length === 0) return;
          const vp = fitSlide(targetW, targetH, doc.slideWidth, doc.slideHeight, 0);
          renderer.renderSlideToCanvas(
            ctx,
            doc,
            slide,
            vp,
            1,
            { skipBaseBackdrop: true, preserveCanvas: true },
            annotations
          );
        };

        if (entry?.pixels) {
          const cols = Math.max(1, entry.meta.columns);
          const rows = Math.max(1, entry.meta.rows);
          const autoWl = computeAutoWindowLevel(entry.pixels, entry.meta);
          const rgba = renderDicomSliceToRgba(entry, autoWl);
          const off = document.createElement('canvas');
          off.width = cols;
          off.height = rows;
          const octx = off.getContext('2d');
          if (octx) {
            octx.putImageData(new ImageData(new Uint8ClampedArray(rgba), cols, rows), 0, 0);
            const scale = Math.min(targetW / cols, targetH / rows);
            const dw = Math.max(1, cols * scale);
            const dh = Math.max(1, rows * scale);
            const dx = (targetW - dw) / 2;
            const dy = (targetH - dh) / 2;
            ctx.imageSmoothingEnabled = true;
            ctx.drawImage(off, dx, dy, dw, dh);
            drawOverlayAnnotations();
          }
          off.width = 0;
          off.height = 0;
          return;
        }

        if (entry?.encodedFrameBytes && entry.encodedFrameBytes.byteLength > 0 && typeof createImageBitmap === 'function') {
          const blob = new Blob([entry.encodedFrameBytes as unknown as BlobPart], {
            type: entry.encodedMimeType || 'image/jpeg',
          });
          void createImageBitmap(blob)
            .then((bmp) => {
              if (!cancelled && canvasRef.current) {
                const c2 = canvasRef.current.getContext('2d');
                if (c2) {
                  const scale = Math.min(targetW / Math.max(1, bmp.width), targetH / Math.max(1, bmp.height));
                  const dw = Math.max(1, bmp.width * scale);
                  const dh = Math.max(1, bmp.height * scale);
                  c2.imageSmoothingEnabled = true;
                  c2.drawImage(bmp, (targetW - dw) / 2, (targetH - dh) / 2, dw, dh);
                  drawOverlayAnnotations();
                }
              }
              bmp.close?.();
            })
            .catch(() => {});
          return;
        }

        drawOverlayAnnotations();
        return;
      }

      void thumbnailService
        .getOrRender({
          doc,
          slide,
          renderer,
          logicalWidth: settledWidth,
          dpr,
          annotations,
        })
        .then((bitmap) => {
          if (cancelled || !bitmap || !canvasRef.current) return;
          const ctx = canvasRef.current.getContext('2d');
          if (!ctx) return;
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, targetW, targetH);
          if (bitmap.width > 0 && bitmap.height > 0) {
            ctx.drawImage(bitmap, 0, 0, targetW, targetH);
          }
        });
    });

    return () => {
      cancelled = true;
      restoreAbort?.abort();
      window.cancelAnimationFrame(rafId);
    };
  }, [
    visible,
    doc,
    slide,
    renderer,
    settledWidth,
    settledHeight,
    annotations,
    assetTick,
    dicomReadyTick,
    thumbnailService,
  ]);

  return (
    <canvas
      ref={canvasRef}
      style={{
        width: `${width}px`,
        height: `${height}px`,
        display: 'block',
        borderRadius: 4,
        background: '#ffffff',
      }}
    />
  );
});
