import React, { useEffect, useRef, useState } from 'react';
import type { AnnotationItem, SlideFlowDocument, SlideModel } from '@shared/documentModel';
import { SlideRenderer } from '@engine/renderer/slideRenderer';
import { fitSlide } from '@engine/zoom/zoomEngine';
import { getPdfBundle } from '@engine/parser/pdfParser';

interface SlideThumbnailProps {
  doc: SlideFlowDocument;
  slide: SlideModel;
  renderer: SlideRenderer;
  width?: number;
  annotations?: AnnotationItem[];
}

export const SlideThumbnail: React.FC<SlideThumbnailProps> = React.memo(({
  doc,
  slide,
  renderer,
  width = 168,
  annotations,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [assetTick, setAssetTick] = useState(0);
  const [settledWidth, setSettledWidth] = useState(width);

  useEffect(() => {
    if (width === settledWidth) return;
    const t = window.setTimeout(() => setSettledWidth(width), 90);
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
      { rootMargin: '220px' }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || !hasImages) return;
    return renderer.imageCache.subscribeReady(() => {
      setAssetTick((t) => t + 1);
    });
  }, [visible, hasImages, renderer]);

  useEffect(() => {
    if (!visible) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;

    const rafId = window.requestAnimationFrame(() => {
      if (cancelled) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const targetW = Math.round(settledWidth * dpr);
      const targetH = Math.round(settledHeight * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const render = async () => {
        const pdfBundle = doc.sourceFormat === 'pdf' ? getPdfBundle(doc.id) : undefined;
        if (pdfBundle && slide.pdfPageIndex) {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, targetW, targetH);
          const vp = fitSlide(settledWidth, settledHeight, doc.slideWidth, doc.slideHeight, 0);
          await pdfBundle.renderPageViewport(slide.pdfPageIndex - 1, ctx, vp.zoom, vp.panX, vp.panY, dpr);
          if (cancelled) return;
          renderer.renderSlideToCanvas(
            ctx,
            doc,
            slide,
            vp,
            dpr,
            { skipBaseBackdrop: true, preserveCanvas: true },
            annotations
          );
        } else {
          const vp = fitSlide(settledWidth, settledHeight, doc.slideWidth, doc.slideHeight, 0);
          renderer.renderSlideToCanvas(ctx, doc, slide, vp, dpr, undefined, annotations);
        }
      };
      void render();
    });

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
    };
  }, [visible, doc.id, doc.sourceFormat, doc.slideWidth, doc.slideHeight, doc.assets, slide, renderer, settledWidth, settledHeight, annotations, assetTick]);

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
