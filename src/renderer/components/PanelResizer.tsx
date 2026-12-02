import React, { useRef, useState } from 'react';

interface PanelResizerProps {
  onResize: (deltaX: number) => void;
  onReset: () => void;
  ariaLabel: string;
}

export const PanelResizer: React.FC<PanelResizerProps> = ({
  onResize,
  onReset,
  ariaLabel,
}) => {
  const [active, setActive] = useState(false);
  const [hovered, setHovered] = useState(false);
  const lastXRef = useRef<number | null>(null);

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={ariaLabel}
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
        width: 5,
        marginLeft: -2,
        marginRight: -2,
        flexShrink: 0,
        cursor: 'col-resize',
        display: 'flex',
        justifyContent: 'center',
        position: 'relative',
        zIndex: 15,
        touchAction: 'none',
      }}
    >
      <div
        style={{
          width: active || hovered ? 2 : 1,
          height: '100%',
          background: active || hovered ? 'var(--accent-primary)' : 'transparent',
          opacity: active ? 0.95 : hovered ? 0.7 : 0,
          transition: 'background-color 110ms ease, opacity 110ms ease, width 110ms ease',
        }}
      />
    </div>
  );
};
