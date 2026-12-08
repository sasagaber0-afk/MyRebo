import React, { useRef, useState } from 'react';

interface PanelResizerProps {
  onResize: (deltaX: number) => void;
  onReset: () => void;
  ariaLabel: string;
  className?: string;
  touchExpanded?: boolean;
  showGrip?: boolean;
}

export const PanelResizer: React.FC<PanelResizerProps> = ({
  onResize,
  onReset,
  ariaLabel,
  className,
  touchExpanded = false,
  showGrip = false,
}) => {
  const [active, setActive] = useState(false);
  const [hovered, setHovered] = useState(false);
  const lastXRef = useRef<number | null>(null);

  const hitWidth = touchExpanded ? 24 : showGrip ? 10 : 5;
  const sideMargin = touchExpanded ? -10 : showGrip ? -4 : -2;

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={ariaLabel}
      className={className ? `sf-panel-resizer ${className}` : 'sf-panel-resizer'}
      title="Drag to resize panel (Double-click to reset)"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onReset();
      }}
      onPointerDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        lastXRef.current = e.clientX;
        setActive(true);
      }}
      onPointerMove={(e) => {
        if (lastXRef.current === null) return;
        const dx = e.clientX - lastXRef.current;
        if (dx !== 0) {
          lastXRef.current = e.clientX;
          onResize(dx);
        }
      }}
      onPointerUp={(e) => {
        if (lastXRef.current !== null) {
          lastXRef.current = null;
          setActive(false);
          try {
            e.currentTarget.releasePointerCapture(e.pointerId);
          } catch {
            // ignore
          }
        }
      }}
      onPointerCancel={(e) => {
        lastXRef.current = null;
        setActive(false);
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      }}
      style={{
        width: hitWidth,
        marginLeft: sideMargin,
        marginRight: sideMargin,
        flexShrink: 0,
        cursor: 'col-resize',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        position: 'relative',
        zIndex: 15,
        touchAction: 'none',
      }}
    >
      <div
        style={{
          width: active || hovered ? 3 : 1,
          height: '100%',
          background: active || hovered ? 'var(--accent-primary)' : showGrip ? 'var(--border-strong)' : 'transparent',
          opacity: active ? 0.95 : hovered ? 0.78 : showGrip ? 0.65 : 0,
          transition: 'background-color 110ms ease, opacity 110ms ease, width 110ms ease',
        }}
      />
      {(touchExpanded || showGrip) && (
        <div
          aria-hidden="true"
          className="sf-resizer-grip"
          style={{
            position: 'absolute',
            width: touchExpanded ? 8 : 5,
            height: touchExpanded ? 44 : 32,
            borderRadius: 999,
            background: active || hovered ? 'var(--accent-primary)' : 'var(--bg-elevated)',
            border: '1px solid var(--border-strong)',
            boxShadow: 'var(--shadow-sm)',
            pointerEvents: 'none',
          }}
        />
      )}
    </div>
  );
};
