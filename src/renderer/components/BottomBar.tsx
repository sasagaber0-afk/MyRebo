import React, { useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  LayoutGrid,
  Maximize2,
  Minimize2,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { RenderDiagnostics } from '@engine/renderer/slideRenderer';
import {
  percentToZoom,
  stepZoomPreset,
  ZOOM_PRESETS_PERCENT,
  zoomToPercent,
  type ViewportState,
} from '@engine/zoom/zoomEngine';

interface BottomBarProps {
  currentSlideIndex: number;
  totalSlides: number;
  viewport: ViewportState;
  diagnostics: RenderDiagnostics | null;
  showDiagnostics: boolean;
  onPrevSlide: () => void;
  onNextSlide: () => void;
  onJumpToSlide: (idx: number) => void;
  onSetZoomPercent: (percent: number) => void;
  onFitSlide: () => void;
  onFitWidth: () => void;
  onFitHeight: () => void;
  onActualSize: () => void;
  onResetZoom: () => void;
  onOpenSlideBrowser?: () => void;
}

export const BottomBar: React.FC<BottomBarProps> = ({
  currentSlideIndex,
  totalSlides,
  viewport,
  diagnostics,
  showDiagnostics,
  onPrevSlide,
  onNextSlide,
  onJumpToSlide,
  onSetZoomPercent,
  onFitSlide,
  onFitWidth,
  onFitHeight,
  onActualSize,
  onResetZoom,
  onOpenSlideBrowser,
}) => {
  const pct = zoomToPercent(viewport.zoom);
  const [manualInput, setManualInput] = useState<string | null>(null);
  const progressPct = totalSlides > 0 ? Math.round(((currentSlideIndex + 1) / totalSlides) * 100) : 0;

  // Logarithmic slider mapping for smooth control across 10% -> 3600%
  const minLog = Math.log(10);
  const maxLog = Math.log(3600);
  const sliderValue = Math.round(((Math.log(Math.max(10, Math.min(3600, pct))) - minLog) / (maxLog - minLog)) * 1000);

  return (
    <footer
      className="no-print sf-tabular"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        padding: '0 12px',
        height: 30,
        background: 'var(--bg-surface)',
        borderTop: '1px solid var(--border-hairline)',
        fontSize: 11.5,
        color: 'var(--text-secondary)',
        flexShrink: 0,
      }}
    >
      {/* Left: Slide Navigation & Reading Progress */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
        <button
          type="button"
          className="sf-btn sf-icon-btn"
          disabled={currentSlideIndex <= 0}
          onClick={onPrevSlide}
          aria-label="Previous slide"
          style={{ minHeight: 22, minWidth: 22 }}
        >
          <ChevronLeft size={13} aria-hidden="true" />
        </button>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>Slide</span>
          <input
            type="number"
            min={1}
            max={Math.max(1, totalSlides)}
            value={currentSlideIndex + 1}
            onChange={(e) => {
              const val = parseInt(e.target.value, 10);
              if (!Number.isNaN(val)) onJumpToSlide(Math.max(0, Math.min(totalSlides - 1, val - 1)));
            }}
            className="sf-input sf-tabular"
            style={{ width: 46, textAlign: 'center', minHeight: 21, padding: '1px 4px', fontSize: 11.5 }}
            aria-label="Current slide number"
          />
          <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>/ {totalSlides}</span>
        </div>
        <button
          type="button"
          className="sf-btn sf-icon-btn"
          disabled={currentSlideIndex >= totalSlides - 1}
          onClick={onNextSlide}
          aria-label="Next slide"
          style={{ minHeight: 22, minWidth: 22 }}
        >
          <ChevronRight size={13} aria-hidden="true" />
        </button>
        {onOpenSlideBrowser && (
          <button
            type="button"
            className="sf-btn sf-icon-btn"
            onClick={onOpenSlideBrowser}
            title="Full-Screen Slide Browser (Shift+G)"
            aria-label="Open Full-Screen Slide Browser"
            style={{ minHeight: 22, minWidth: 22 }}
          >
            <LayoutGrid size={12.5} aria-hidden="true" />
          </button>
        )}
        <div
          title={`Reading progress: ${progressPct}%`}
          style={{
            width: 58,
            height: 3,
            borderRadius: 99,
            background: 'var(--bg-elevated)',
            overflow: 'hidden',
            marginLeft: 6,
          }}
        >
          <div style={{ width: `${progressPct}%`, height: '100%', background: 'var(--accent-primary)', borderRadius: 99 }} />
        </div>
      </div>

      {/* Center: Diagnostics if enabled */}
      {showDiagnostics && diagnostics && (
        <div
          className="sf-tabular"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            fontSize: 10.5,
            fontFamily: 'var(--font-mono)',
            color: 'var(--text-muted)',
            padding: '2px 8px',
            background: 'var(--bg-surface-2)',
            borderRadius: 4,
            border: '1px solid var(--border-hairline)',
          }}
        >
          <span>{diagnostics.renderMs}ms</span>
          <span>{diagnostics.elementsDrawn} drawn</span>
          <span>{diagnostics.elementsCulled} culled</span>
          <span>{diagnostics.cachedImages} imgs ({diagnostics.mipLevelsTotal} mips)</span>
        </div>
      )}

      {/* Right: 10% - 3600% Zoom Controls */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        <button type="button" className="sf-btn" onClick={onFitSlide} title="Fit Slide to View" style={{ minHeight: 22, padding: '1px 7px', fontSize: 11 }}>
          <Maximize2 size={11} aria-hidden="true" />
          <span>Fit</span>
        </button>
        <button type="button" className="sf-btn" onClick={onFitWidth} title="Fit Width" style={{ minHeight: 22, padding: '1px 7px', fontSize: 11 }}>
          Width
        </button>
        <button type="button" className="sf-btn" onClick={onFitHeight} title="Fit Height" style={{ minHeight: 22, padding: '1px 7px', fontSize: 11 }}>
          Height
        </button>
        <button type="button" className="sf-btn" onClick={onActualSize} title="Actual Size (100%)" style={{ minHeight: 22, padding: '1px 7px', fontSize: 11 }}>
          100%
        </button>
        <button type="button" className="sf-btn sf-icon-btn" onClick={onResetZoom} title="Reset Zoom" style={{ minHeight: 22, minWidth: 22 }}>
          <RotateCcw size={11} aria-hidden="true" />
        </button>

        <span className="sf-divider-v" />

        <button
          type="button"
          className="sf-btn sf-icon-btn"
          onClick={() => onSetZoomPercent(Math.round(stepZoomPreset(viewport.zoom, 'out') * 100))}
          aria-label="Zoom out"
          style={{ minHeight: 22, minWidth: 22 }}
        >
          <ZoomOut size={12} aria-hidden="true" />
        </button>

        <input
          type="range"
          min={0}
          max={1000}
          value={sliderValue}
          onChange={(e) => {
            const t = Number(e.target.value) / 1000;
            const z = Math.exp(minLog + t * (maxLog - minLog));
            onSetZoomPercent(Math.round(z * 10) / 10);
          }}
          aria-label="Zoom percentage slider (10% to 3600%)"
          style={{ width: 96 }}
        />

        <button
          type="button"
          className="sf-btn sf-icon-btn"
          onClick={() => onSetZoomPercent(Math.round(stepZoomPreset(viewport.zoom, 'in') * 100))}
          aria-label="Zoom in"
          style={{ minHeight: 22, minWidth: 22 }}
        >
          <ZoomIn size={12} aria-hidden="true" />
        </button>

        <div className="sf-zoom-combo">
          <input
            type="text"
            className="sf-zoom-combo-input sf-tabular"
            aria-label="Manual zoom percentage"
            value={manualInput ?? `${pct}%`}
            onFocus={(e) => {
              setManualInput(String(pct));
              e.target.select();
            }}
            onChange={(e) => setManualInput(e.target.value)}
            onBlur={() => {
              if (manualInput !== null) {
                const parsed = parseFloat(manualInput.replace('%', ''));
                if (!Number.isNaN(parsed)) onSetZoomPercent(Math.round(percentToZoom(parsed) * 1000) / 10);
                setManualInput(null);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                const parsed = parseFloat((manualInput ?? '').replace('%', ''));
                if (!Number.isNaN(parsed)) onSetZoomPercent(Math.round(percentToZoom(parsed) * 1000) / 10);
                setManualInput(null);
              }
            }}
          />
          <select
            className="sf-select sf-zoom-combo-select sf-tabular"
            aria-label="Zoom presets"
            value={ZOOM_PRESETS_PERCENT.includes(Math.round(pct) as any) ? Math.round(pct) : ''}
            onChange={(e) => {
              if (e.target.value) onSetZoomPercent(Number(e.target.value));
            }}
            title="Select zoom preset"
          >
            <option value="">{pct}%</option>
            {ZOOM_PRESETS_PERCENT.map((p) => (
              <option key={p} value={p}>
                {p}%
              </option>
            ))}
          </select>
        </div>
      </div>
    </footer>
  );
};
