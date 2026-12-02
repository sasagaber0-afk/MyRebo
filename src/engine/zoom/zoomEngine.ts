export const ZOOM_MIN = 0.1; // 10%
export const ZOOM_MAX = 36.0; // 3600%

export const ZOOM_PRESETS_PERCENT = [
  10, 25, 50, 75, 100, 125, 150, 200, 300, 400, 600, 800, 1200, 1600, 2400, 3000, 3600,
] as const;

export interface ViewportState {
  zoom: number; // scale factor: 1.0 == 100% (1 pt = 1 CSS px at 100% or calibrated DPI)
  panX: number; // screen CSS px offset of slide origin X
  panY: number; // screen CSS px offset of slide origin Y
  viewportWidth: number;
  viewportHeight: number;
}

export interface SlideBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1.0;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
}

export function zoomToPercent(zoom: number): number {
  return Math.round(clampZoom(zoom) * 1000) / 10;
}

export function percentToZoom(percent: number): number {
  return clampZoom(percent / 100);
}

export function screenToSlide(
  viewport: Pick<ViewportState, 'zoom' | 'panX' | 'panY'>,
  screenX: number,
  screenY: number
): { x: number; y: number } {
  const z = clampZoom(viewport.zoom);
  return {
    x: (screenX - viewport.panX) / z,
    y: (screenY - viewport.panY) / z,
  };
}

export function slideToScreen(
  viewport: Pick<ViewportState, 'zoom' | 'panX' | 'panY'>,
  slideX: number,
  slideY: number
): { x: number; y: number } {
  const z = clampZoom(viewport.zoom);
  return {
    x: slideX * z + viewport.panX,
    y: slideY * z + viewport.panY,
  };
}

/**
 * Zooms to `targetZoom` while holding the slide coordinate under `(focalScreenX, focalScreenY)` fixed.
 * Guarantees focal-point invariance across the entire 10% - 3600% range without viewport jumps.
 */
export function zoomAtPoint(
  viewport: ViewportState,
  targetZoom: number,
  focalScreenX: number,
  focalScreenY: number
): ViewportState {
  const nextZoom = clampZoom(targetZoom);
  const slideFocal = screenToSlide(viewport, focalScreenX, focalScreenY);
  const nextPanX = focalScreenX - slideFocal.x * nextZoom;
  const nextPanY = focalScreenY - slideFocal.y * nextZoom;
  return {
    ...viewport,
    zoom: nextZoom,
    panX: nextPanX,
    panY: nextPanY,
  };
}

export function zoomByFactor(
  viewport: ViewportState,
  factor: number,
  focalScreenX?: number,
  focalScreenY?: number
): ViewportState {
  const fx = focalScreenX ?? viewport.viewportWidth / 2;
  const fy = focalScreenY ?? viewport.viewportHeight / 2;
  return zoomAtPoint(viewport, viewport.zoom * factor, fx, fy);
}

export function stepZoomPreset(currentZoom: number, direction: 'in' | 'out'): number {
  const currentPct = currentZoom * 100;
  if (direction === 'in') {
    const next = ZOOM_PRESETS_PERCENT.find((p) => p > currentPct + 0.5);
    return percentToZoom(next ?? 3600);
  }
  for (let i = ZOOM_PRESETS_PERCENT.length - 1; i >= 0; i--) {
    if (ZOOM_PRESETS_PERCENT[i] < currentPct - 0.5) {
      return percentToZoom(ZOOM_PRESETS_PERCENT[i]);
    }
  }
  return percentToZoom(10);
}

export function panBy(viewport: ViewportState, deltaScreenX: number, deltaScreenY: number): ViewportState {
  return {
    ...viewport,
    panX: viewport.panX + deltaScreenX,
    panY: viewport.panY + deltaScreenY,
  };
}

export function clampPanToSlide(
  viewport: ViewportState,
  slideWidth: number,
  slideHeight: number,
  minVisiblePx = 80
): ViewportState {
  const z = clampZoom(viewport.zoom);
  const scaledW = slideWidth * z;
  const scaledH = slideHeight * z;
  const visX = Math.min(minVisiblePx, scaledW * 0.5, viewport.viewportWidth * 0.5);
  const visY = Math.min(minVisiblePx, scaledH * 0.5, viewport.viewportHeight * 0.5);

  const minPanX = visX - scaledW;
  const maxPanX = viewport.viewportWidth - visX;
  const minPanY = visY - scaledH;
  const maxPanY = viewport.viewportHeight - visY;

  return {
    ...viewport,
    zoom: z,
    panX: Math.min(maxPanX, Math.max(minPanX, viewport.panX)),
    panY: Math.min(maxPanY, Math.max(minPanY, viewport.panY)),
  };
}

export function toNormalizedViewport(
  viewport: ViewportState,
  slideWidth: number,
  slideHeight: number,
  fitPaddingPx = 32
): { centerSlideX: number; centerSlideY: number; relativeZoom: number } {
  const fitZoom = fitSlide(
    viewport.viewportWidth,
    viewport.viewportHeight,
    slideWidth,
    slideHeight,
    fitPaddingPx
  ).zoom;
  const relativeZoom = clampZoom(viewport.zoom) / Math.max(0.05, fitZoom);
  const center = screenToSlide(viewport, viewport.viewportWidth / 2, viewport.viewportHeight / 2);
  return {
    centerSlideX: center.x,
    centerSlideY: center.y,
    relativeZoom,
  };
}

export function fromNormalizedViewport(
  norm: { centerSlideX: number; centerSlideY: number; relativeZoom: number },
  targetWidth: number,
  targetHeight: number,
  slideWidth: number,
  slideHeight: number,
  fitPaddingPx = 0
): ViewportState {
  const targetFit = fitSlide(targetWidth, targetHeight, slideWidth, slideHeight, fitPaddingPx);
  const zoom = clampZoom(targetFit.zoom * Math.max(0.05, norm.relativeZoom));
  const panX = targetWidth / 2 - norm.centerSlideX * zoom;
  const panY = targetHeight / 2 - norm.centerSlideY * zoom;
  return {
    zoom,
    panX,
    panY,
    viewportWidth: targetWidth,
    viewportHeight: targetHeight,
  };
}

export function fitSlide(
  viewportWidth: number,
  viewportHeight: number,
  slideWidth: number,
  slideHeight: number,
  paddingPx = 32
): ViewportState {
  const availW = Math.max(32, viewportWidth - paddingPx * 2);
  const availH = Math.max(32, viewportHeight - paddingPx * 2);
  const zoom = clampZoom(Math.min(availW / slideWidth, availH / slideHeight));
  const panX = (viewportWidth - slideWidth * zoom) / 2;
  const panY = (viewportHeight - slideHeight * zoom) / 2;
  return { zoom, panX, panY, viewportWidth, viewportHeight };
}

export function fitWidth(
  viewportWidth: number,
  viewportHeight: number,
  slideWidth: number,
  slideHeight: number,
  paddingPx = 32
): ViewportState {
  const availW = Math.max(32, viewportWidth - paddingPx * 2);
  const zoom = clampZoom(availW / slideWidth);
  const panX = (viewportWidth - slideWidth * zoom) / 2;
  const panY = (viewportHeight - slideHeight * zoom) / 2;
  return { zoom, panX, panY, viewportWidth, viewportHeight };
}

export function fitHeight(
  viewportWidth: number,
  viewportHeight: number,
  slideWidth: number,
  slideHeight: number,
  paddingPx = 32
): ViewportState {
  const availH = Math.max(32, viewportHeight - paddingPx * 2);
  const zoom = clampZoom(availH / slideHeight);
  const panX = (viewportWidth - slideWidth * zoom) / 2;
  const panY = (viewportHeight - slideHeight * zoom) / 2;
  return { zoom, panX, panY, viewportWidth, viewportHeight };
}

export function actualSize(
  viewportWidth: number,
  viewportHeight: number,
  slideWidth: number,
  slideHeight: number
): ViewportState {
  const zoom = 1.0;
  const panX = (viewportWidth - slideWidth * zoom) / 2;
  const panY = (viewportHeight - slideHeight * zoom) / 2;
  return { zoom, panX, panY, viewportWidth, viewportHeight };
}

export function getVisibleSlideBounds(viewport: ViewportState, marginScreenPx = 48): SlideBounds {
  const topLeft = screenToSlide(viewport, -marginScreenPx, -marginScreenPx);
  const bottomRight = screenToSlide(
    viewport,
    viewport.viewportWidth + marginScreenPx,
    viewport.viewportHeight + marginScreenPx
  );
  return {
    minX: topLeft.x,
    minY: topLeft.y,
    maxX: bottomRight.x,
    maxY: bottomRight.y,
  };
}

export function isRectVisibleInBounds(
  rect: { x: number; y: number; width: number; height: number; rotation?: number },
  bounds: SlideBounds
): boolean {
  const rot = Math.abs(rect.rotation ?? 0);
  // Expand AABB conservatively when rotated
  const pad = rot > 0.01 ? Math.hypot(rect.width, rect.height) * 0.5 : 0;
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const minX = rot > 0.01 ? cx - pad : rect.x;
  const maxX = rot > 0.01 ? cx + pad : rect.x + rect.width;
  const minY = rot > 0.01 ? cy - pad : rect.y;
  const maxY = rot > 0.01 ? cy + pad : rect.y + rect.height;

  return maxX >= bounds.minX && minX <= bounds.maxX && maxY >= bounds.minY && minY <= bounds.maxY;
}
