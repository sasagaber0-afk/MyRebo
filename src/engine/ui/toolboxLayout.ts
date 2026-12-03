export type ToolboxOrientation = 'horizontal' | 'vertical';
export type ToolboxEdgeSnap = 'free' | 'left' | 'right' | 'top' | 'bottom';

export interface ToolboxRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ToolboxPlacementState {
  x: number;
  y: number;
  orientation: ToolboxOrientation;
  compact: boolean;
  snappedEdge: ToolboxEdgeSnap;
}

export function clampToolboxPosition(
  pos: { x: number; y: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 8
): { x: number; y: number } {
  const maxX = Math.max(margin, viewport.width - size.width - margin);
  const maxY = Math.max(margin, viewport.height - size.height - margin);
  return {
    x: Math.round(Math.max(margin, Math.min(maxX, pos.x))),
    y: Math.round(Math.max(margin, Math.min(maxY, pos.y))),
  };
}

export function computeEdgeSnap(
  pos: { x: number; y: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  threshold = 22,
  margin = 10
): { x: number; y: number; snappedEdge: ToolboxEdgeSnap } {
  const clamped = clampToolboxPosition(pos, size, viewport, margin);
  const rightGap = viewport.width - (clamped.x + size.width);
  const bottomGap = viewport.height - (clamped.y + size.height);

  if (clamped.x <= margin + threshold) {
    return { x: margin, y: clamped.y, snappedEdge: 'left' };
  }
  if (rightGap <= margin + threshold) {
    return { x: Math.max(margin, viewport.width - size.width - margin), y: clamped.y, snappedEdge: 'right' };
  }
  if (clamped.y <= margin + threshold) {
    return { x: clamped.x, y: margin, snappedEdge: 'top' };
  }
  if (bottomGap <= margin + threshold) {
    return { x: clamped.x, y: Math.max(margin, viewport.height - size.height - margin), snappedEdge: 'bottom' };
  }
  return { x: clamped.x, y: clamped.y, snappedEdge: 'free' };
}

export function defaultToolboxPlacement(
  viewport: { width: number; height: number },
  size = { width: 640, height: 54 }
): ToolboxPlacementState {
  const x = Math.round(Math.max(12, (viewport.width - size.width) / 2));
  const y = Math.round(Math.max(12, viewport.height - size.height - 46));
  return {
    x,
    y,
    orientation: 'horizontal',
    compact: false,
    snappedEdge: 'bottom',
  };
}
