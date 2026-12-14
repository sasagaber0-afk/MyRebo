import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Columns2,
  GripHorizontal,
  GripVertical,
  Highlighter,
  PanelLeftClose,
  PanelLeftOpen,
  Pen,
  ScanSearch,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { QuickDockPosition, QuickOverlayMode } from '@shared/controlsModes';

export interface QuickSmartBoardDockProps {
  position: QuickDockPosition;
  freePos: { x: number; y: number } | null;
  panelsCollapsed: boolean;
  splitViewActive: boolean;
  quickOverlayEnabled: boolean;
  quickOverlayMode: QuickOverlayMode;
  hasQuickInk: boolean;
  canPrevSlide: boolean;
  canNextSlide: boolean;
  onPrevSlide: () => void;
  onNextSlide: () => void;
  onToggleZoomOverview: () => void;
  onToggleCollapsePanels: () => void;
  onToggleSplitView: () => void;
  onCycleQuickOverlayMode: () => void;
  onClearQuickOverlay: () => void;
  onChangeDockPosition: (pos: QuickDockPosition) => void;
  onChangeFreePos: (pos: { x: number; y: number }) => void;
  bottomOffsetPx?: number;
}

export const QuickSmartBoardDock: React.FC<QuickSmartBoardDockProps> = ({
  position,
  freePos,
  panelsCollapsed,
  splitViewActive,
  quickOverlayEnabled,
  quickOverlayMode,
  hasQuickInk,
  canPrevSlide,
  canNextSlide,
  onPrevSlide,
  onNextSlide,
  onToggleZoomOverview,
  onToggleCollapsePanels,
  onToggleSplitView,
  onCycleQuickOverlayMode,
  onClearQuickOverlay,
  onChangeDockPosition,
  onChangeFreePos,
  bottomOffsetPx = 18,
}) => {
  const dockRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    offsetX: number;
    offsetY: number;
  } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [dragFreePosOverride, setDragFreePosOverride] = useState<{ x: number; y: number } | null>(null);
  const dragLatestFreePosRef = useRef<{ x: number; y: number } | null>(null);

  const freePosRef = useRef(freePos);
  freePosRef.current = freePos;
  const onChangeFreePosRef = useRef(onChangeFreePos);
  onChangeFreePosRef.current = onChangeFreePos;

  useEffect(() => {
    if (position !== 'free') return;
    const dockEl = dockRef.current;
    const parentEl = dockEl?.offsetParent as HTMLElement | null;
    if (!dockEl || !parentEl) return;

    const clampToParent = () => {
      const curPos = freePosRef.current;
      if (!curPos) return;
      const parentRect = parentEl.getBoundingClientRect();
      const dockRect = dockEl.getBoundingClientRect();
      const maxX = Math.max(8, parentRect.width - dockRect.width - 8);
      const maxY = Math.max(8, parentRect.height - dockRect.height - 8);
      const clampedX = Math.round(Math.max(8, Math.min(maxX, curPos.x)));
      const clampedY = Math.round(Math.max(8, Math.min(maxY, curPos.y)));
      if (clampedX !== curPos.x || clampedY !== curPos.y) {
        onChangeFreePosRef.current({ x: clampedX, y: clampedY });
      }
    };

    const ro = new ResizeObserver(clampToParent);
    ro.observe(parentEl);
    clampToParent();
    return () => ro.disconnect();
  }, [position]);

  const effectivePosition = dragFreePosOverride ? 'free' : position;
  const effectiveFreePos = dragFreePosOverride ?? freePos;
  const isVertical = effectivePosition === 'left' || effectivePosition === 'right';

  const anchorStyle: React.CSSProperties =
    effectivePosition === 'left'
      ? { left: 14, top: '50%', transform: 'translateY(-50%)', flexDirection: 'column' }
      : effectivePosition === 'right'
      ? { right: 14, top: '50%', transform: 'translateY(-50%)', flexDirection: 'column' }
      : effectivePosition === 'free' && effectiveFreePos
      ? { left: effectiveFreePos.x, top: effectiveFreePos.y, flexDirection: 'row' }
      : { bottom: bottomOffsetPx, left: '50%', transform: 'translateX(-50%)', flexDirection: 'row' };

  const OverlayIcon =
    quickOverlayMode === 'pen' ? Pen : quickOverlayMode === 'highlighter' ? Highlighter : Sparkles;

  return (
    <div
      ref={dockRef}
      role="toolbar"
      aria-label="Smart Board Quick Dock"
      className="sf-quick-dock"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      style={{
        position: 'absolute',
        zIndex: 55,
        flexWrap: 'wrap',
        maxWidth: isVertical ? undefined : 'calc(100% - 28px)',
        ...anchorStyle,
      }}
    >
      {/* Drag handle */}
      <div
        role="button"
        tabIndex={0}
        aria-label="Drag Quick Dock"
        title="Drag anywhere (or tap B / L / R to dock)"
        onPointerDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const dockEl = dockRef.current;
          const parentEl = dockEl?.offsetParent as HTMLElement | null;
          if (!dockEl || !parentEl) return;
          const dockRect = dockEl.getBoundingClientRect();
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // ignore
          }
          dragLatestFreePosRef.current = null;
          dragRef.current = {
            pointerId: e.pointerId,
            offsetX: e.clientX - dockRect.left,
            offsetY: e.clientY - dockRect.top,
          };
          setDragging(true);
        }}
        onPointerMove={(e) => {
          const d = dragRef.current;
          const dockEl = dockRef.current;
          const parentEl = dockEl?.offsetParent as HTMLElement | null;
          if (!d || !dockEl || !parentEl) return;
          const parentRect = parentEl.getBoundingClientRect();
          const dockRect = dockEl.getBoundingClientRect();
          const maxX = Math.max(8, parentRect.width - dockRect.width - 8);
          const maxY = Math.max(8, parentRect.height - dockRect.height - 8);
          const x = Math.round(Math.max(8, Math.min(maxX, e.clientX - parentRect.left - d.offsetX)));
          const y = Math.round(Math.max(8, Math.min(maxY, e.clientY - parentRect.top - d.offsetY)));
          dragLatestFreePosRef.current = { x, y };
          setDragFreePosOverride({ x, y });
        }}
        onPointerUp={(e) => {
          if (dragRef.current) {
            dragRef.current = null;
            setDragging(false);
            const finalPos = dragLatestFreePosRef.current;
            dragLatestFreePosRef.current = null;
            setDragFreePosOverride(null);
            try {
              e.currentTarget.releasePointerCapture(e.pointerId);
            } catch {
              // ignore
            }
            if (finalPos) {
              if (position !== 'free') onChangeDockPosition('free');
              onChangeFreePos(finalPos);
            }
          }
        }}
        onPointerCancel={() => {
          dragRef.current = null;
          dragLatestFreePosRef.current = null;
          setDragFreePosOverride(null);
          setDragging(false);
        }}
        onLostPointerCapture={() => {
          dragRef.current = null;
          dragLatestFreePosRef.current = null;
          setDragFreePosOverride(null);
          setDragging(false);
        }}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          minWidth: isVertical ? 48 : 28,
          minHeight: isVertical ? 28 : 48,
          borderRadius: 10,
          cursor: dragging ? 'grabbing' : 'grab',
          color: 'var(--text-muted)',
          background: dragging ? 'var(--bg-hover)' : 'transparent',
          touchAction: 'none',
        }}
      >
        {isVertical ? <GripHorizontal size={18} aria-hidden="true" /> : <GripVertical size={18} aria-hidden="true" />}
      </div>

      <button
        type="button"
        className="sf-btn sf-btn-outline sf-quick-dock-btn"
        disabled={!canPrevSlide}
        onClick={onPrevSlide}
        aria-label="Quick Dock Previous Slide"
        title="Previous Slide"
      >
        <ChevronLeft size={20} aria-hidden="true" />
      </button>

      <button
        type="button"
        className="sf-btn sf-btn-primary sf-quick-dock-btn"
        disabled={!canNextSlide}
        onClick={onNextSlide}
        aria-label="Quick Dock Next Slide"
        title="Next Slide"
      >
        <ChevronRight size={20} aria-hidden="true" />
      </button>

      <button
        type="button"
        className="sf-btn sf-btn-outline sf-quick-dock-btn"
        onClick={onToggleZoomOverview}
        aria-label="Quick Dock Zoom Overview or Reset"
        title="Zoom-out Overview / Restore Detail"
      >
        <ScanSearch size={19} aria-hidden="true" />
      </button>

      <button
        type="button"
        className={`sf-btn sf-btn-outline sf-quick-dock-btn ${panelsCollapsed ? 'active' : ''}`}
        aria-pressed={panelsCollapsed}
        onClick={onToggleCollapsePanels}
        aria-label="Quick Dock Collapse or Expand Panels"
        title={panelsCollapsed ? 'Expand Side Panels' : 'Collapse Side Panels'}
      >
        {panelsCollapsed ? <PanelLeftOpen size={19} aria-hidden="true" /> : <PanelLeftClose size={19} aria-hidden="true" />}
      </button>

      <button
        type="button"
        className={`sf-btn sf-btn-outline sf-quick-dock-btn ${splitViewActive ? 'active' : ''}`}
        aria-pressed={splitViewActive}
        onClick={onToggleSplitView}
        aria-label="Quick Dock Toggle Split View"
        title="Toggle 1x2 Split View"
      >
        <Columns2 size={19} aria-hidden="true" />
      </button>

      {quickOverlayEnabled && (
        <>
          <button
            type="button"
            className="sf-btn sf-btn-primary sf-quick-dock-btn"
            onClick={onCycleQuickOverlayMode}
            aria-label={`Quick Overlay Mode: ${quickOverlayMode}`}
            title={`Quick Overlay: ${quickOverlayMode} (Tap to cycle Laser / Pen / Highlighter)`}
            style={{ textTransform: 'capitalize' }}
          >
            <OverlayIcon size={18} aria-hidden="true" />
          </button>
          {hasQuickInk && (
            <button
              type="button"
              className="sf-btn sf-btn-danger sf-quick-dock-btn"
              onClick={onClearQuickOverlay}
              aria-label="Clear Quick Overlay Ink"
              title="Clear Quick Overlay Ink"
            >
              <Trash2 size={18} aria-hidden="true" />
            </button>
          )}
        </>
      )}

      {/* Compact edge-snap pills so presenter can stand on left, center, or right */}
      <div
        style={{
          display: 'flex',
          flexDirection: isVertical ? 'column' : 'row',
          gap: 3,
          paddingLeft: isVertical ? 0 : 4,
          paddingTop: isVertical ? 4 : 0,
          borderLeft: isVertical ? 'none' : '1px solid var(--border-hairline)',
          borderTop: isVertical ? '1px solid var(--border-hairline)' : 'none',
        }}
      >
        {(
          [
            { id: 'left', label: 'L', title: 'Dock Left Edge' },
            { id: 'bottom', label: 'B', title: 'Dock Bottom Edge' },
            { id: 'right', label: 'R', title: 'Dock Right Edge' },
          ] as const
        ).map((edge) => (
          <button
            key={edge.id}
            type="button"
            className={`sf-btn ${position === edge.id ? 'sf-btn-primary' : ''}`}
            aria-pressed={position === edge.id}
            onClick={() => onChangeDockPosition(edge.id)}
            title={edge.title}
            style={{
              minWidth: 26,
              minHeight: 26,
              padding: '2px 5px',
              fontSize: 10.5,
              borderRadius: 6,
            }}
          >
            {edge.label}
          </button>
        ))}
      </div>
    </div>
  );
};
