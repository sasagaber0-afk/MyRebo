import React, { useEffect, useRef, useState } from 'react';
import type { AnnotationItem, SlideFlowDocument, SlideModel } from '@shared/documentModel';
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
    if (!visible) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;

    const rafId = window.requestAnimationFrame(() => {
      if (cancelled) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const targetW = Math.max(1, Math.round(settledWidth * dpr));
      const targetH = Math.max(1, Math.round(settledHeight * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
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
