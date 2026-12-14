import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Crosshair, Layers, X } from 'lucide-react';
import type { DicomWindowLevel } from '@shared/dicomModel';
import type { SlideFlowDocument } from '@shared/documentModel';
import { dicomRuntimeStore } from '@engine/dicom/dicomPixelPipeline';
import {
  extractMprPlaneRgba,
  getOrBuildMprVolume,
  mapPlaneClickToCursor,
  releaseMprVolume,
  sampleMprCursorValue,
  stepMprCursorAlongPlane,
  validateSeriesForMpr,
  type DicomMprVolume,
  type MprCursor3D,
  type MprPlane,
  type MprSlabMode,
} from '@engine/dicom/mprVolume';

interface MprViewerProps {
  doc: SlideFlowDocument;
  activeSlideIndex: number;
  windowLevel: DicomWindowLevel | null;
  onChangeWindowLevel: (wl: DicomWindowLevel) => void;
  onExitMpr: () => void;
}

const PLANE_META: Record<
  MprPlane,
  {
    label: string;
    badgeColor: string;
    hLineColor: string;
    vLineColor: string;
  }
> = {
  axial: {
    label: 'Axial',
    badgeColor: '#38BDF8',
    hLineColor: '#10B981', // Coronal cut line
    vLineColor: '#F59E0B', // Sagittal cut line
  },
  coronal: {
    label: 'Coronal',
    badgeColor: '#10B981',
    hLineColor: '#38BDF8', // Axial cut line
    vLineColor: '#F59E0B', // Sagittal cut line
  },
  sagittal: {
    label: 'Sagittal',
    badgeColor: '#F59E0B',
    hLineColor: '#38BDF8', // Axial cut line
    vLineColor: '#10B981', // Coronal cut line
  },
};

interface MprPlanePaneProps {
  volume: DicomMprVolume;
  plane: MprPlane;
  cursor: MprCursor3D;
  windowLevel: DicomWindowLevel | null;
  slabMode: MprSlabMode;
  slabThicknessMm: number;
  showCrosshairs: boolean;
  onChangeCursor: (next: MprCursor3D) => void;
  onChangeWindowLevel: (wl: DicomWindowLevel) => void;
}

const MprPlanePane: React.FC<MprPlanePaneProps> = ({
  volume,
  plane,
  cursor,
  windowLevel,
  slabMode,
  slabThicknessMm,
  showCrosshairs,
  onChangeCursor,
  onChangeWindowLevel,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const offscreenRef = useRef<HTMLCanvasElement | null>(null);
  const dragModeRef = useRef<
    | { kind: 'none' }
    | { kind: 'crosshair' }
    | { kind: 'wl'; startX: number; startY: number; initWw: number; initWc: number }
  >({ kind: 'none' });
  const [boxSize, setBoxSize] = useState({ width: 400, height: 300 });

  const renderRes = useMemo(
    () =>
      extractMprPlaneRgba(volume, {
        plane,
        cursor,
        windowLevel,
        slabMode,
        slabThicknessMm,
      }),
    [volume, plane, cursor, windowLevel, slabMode, slabThicknessMm]
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(80, Math.round(entry.contentRect.width));
        const h = Math.max(80, Math.round(entry.contentRect.height));
        setBoxSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    return () => {
      if (offscreenRef.current) {
        offscreenRef.current.width = 0;
        offscreenRef.current.height = 0;
        offscreenRef.current = null;
      }
    };
  }, []);

  // Compute aspect-correct target rect inside container
  const drawRect = useMemo(() => {
    const pad = 16;
    const availW = Math.max(40, boxSize.width - pad);
    const availH = Math.max(40, boxSize.height - pad);
    const ar = Math.max(0.1, renderRes.aspectRatio);
    let drawW = availW;
    let drawH = drawW / ar;
    if (drawH > availH) {
      drawH = availH;
      drawW = drawH * ar;
    }
    return {
      x: (boxSize.width - drawW) / 2,
      y: (boxSize.height - drawH) / 2,
      width: drawW,
      height: drawH,
    };
  }, [boxSize, renderRes.aspectRatio]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const tw = Math.max(1, Math.round(boxSize.width * dpr));
    const th = Math.max(1, Math.round(boxSize.height * dpr));
    if (canvas.width !== tw || canvas.height !== th) {
      canvas.width = tw;
      canvas.height = th;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#020617';
    ctx.fillRect(0, 0, tw, th);

    const off = offscreenRef.current ?? document.createElement('canvas');
    offscreenRef.current = off;
    if (off.width !== renderRes.width || off.height !== renderRes.height) {
      off.width = renderRes.width;
      off.height = renderRes.height;
    }
    const octx = off.getContext('2d');
    if (octx) {
      octx.putImageData(
        new ImageData(new Uint8ClampedArray(renderRes.rgba), renderRes.width, renderRes.height),
        0,
        0
      );
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(
        off,
        drawRect.x * dpr,
        drawRect.y * dpr,
        drawRect.width * dpr,
        drawRect.height * dpr
      );
    }

    if (showCrosshairs) {
      const meta = PLANE_META[plane];
      const cxPx = (drawRect.x + renderRes.crosshairNorm.u * drawRect.width) * dpr;
      const cyPx = (drawRect.y + renderRes.crosshairNorm.v * drawRect.height) * dpr;
      ctx.save();
      ctx.setLineDash([5 * dpr, 4 * dpr]);
      ctx.lineWidth = 1.25 * dpr;

      ctx.strokeStyle = meta.hLineColor;
      ctx.beginPath();
      ctx.moveTo(drawRect.x * dpr, cyPx);
      ctx.lineTo((drawRect.x + drawRect.width) * dpr, cyPx);
      ctx.stroke();

      ctx.strokeStyle = meta.vLineColor;
      ctx.beginPath();
      ctx.moveTo(cxPx, drawRect.y * dpr);
      ctx.lineTo(cxPx, (drawRect.y + drawRect.height) * dpr);
      ctx.stroke();

      ctx.restore();
    }
  }, [boxSize, drawRect, plane, renderRes, showCrosshairs]);

  const updateCursorFromPointer = (clientX: number, clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || drawRect.width <= 0 || drawRect.height <= 0) return;
    const lx = clientX - rect.left;
    const ly = clientY - rect.top;
    const normU = (lx - drawRect.x) / drawRect.width;
    const normV = (ly - drawRect.y) / drawRect.height;
    onChangeCursor(mapPlaneClickToCursor(volume, plane, normU, normV, cursor));
  };

  const pMeta = PLANE_META[plane];

  return (
    <div
      ref={containerRef}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (e.button === 2) {
          e.preventDefault();
          const eff = windowLevel && windowLevel.windowWidth > 0 ? windowLevel : volume.defaultWindowLevel;
          dragModeRef.current = {
            kind: 'wl',
            startX: e.clientX,
            startY: e.clientY,
            initWw: eff.windowWidth,
            initWc: eff.windowCenter,
          };
          try {
            e.currentTarget.setPointerCapture?.(e.pointerId);
          } catch {
            // ignore
          }
          return;
        }
        if (e.button === 0) {
          dragModeRef.current = { kind: 'crosshair' };
          try {
            e.currentTarget.setPointerCapture?.(e.pointerId);
          } catch {
            // ignore
          }
          updateCursorFromPointer(e.clientX, e.clientY);
        }
      }}
      onPointerMove={(e) => {
        const d = dragModeRef.current;
        if (d.kind === 'crosshair') {
          updateCursorFromPointer(e.clientX, e.clientY);
        } else if (d.kind === 'wl') {
          const isNarrow = d.initWw < 20;
          const stepScale = isNarrow ? Math.max(1e-5, Math.abs(d.initWw) / 240) : Math.max(0.5, d.initWw / 240);
          const rawWw = Math.max(1e-6, d.initWw + (e.clientX - d.startX) * stepScale * 2);
          const rawWc = d.initWc - (e.clientY - d.startY) * stepScale * 2;
          const windowWidth = isNarrow ? Math.round(rawWw * 1e4) / 1e4 : Math.max(1, Math.round(rawWw));
          const windowCenter = isNarrow ? Math.round(rawWc * 1e4) / 1e4 : Math.round(rawWc);
          onChangeWindowLevel({
            windowWidth,
            windowCenter,
            invert: Boolean(windowLevel?.invert),
            presetId: 'custom',
          });
        }
      }}
      onPointerUp={(e) => {
        dragModeRef.current = { kind: 'none' };
        if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
          try {
            e.currentTarget.releasePointerCapture(e.pointerId);
          } catch {
            // ignore
          }
        }
      }}
      onPointerCancel={(e) => {
        dragModeRef.current = { kind: 'none' };
        if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
          try {
            e.currentTarget.releasePointerCapture(e.pointerId);
          } catch {
            // ignore
          }
        }
      }}
      onLostPointerCapture={() => {
        dragModeRef.current = { kind: 'none' };
      }}
      onWheel={(e) => {
        e.preventDefault();
        const delta = e.deltaY > 0 ? 1 : e.deltaY < 0 ? -1 : 0;
        if (delta === 0) return;
        onChangeCursor(stepMprCursorAlongPlane(volume, plane, cursor, delta));
      }}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        background: '#020617',
        overflow: 'hidden',
        cursor: 'crosshair',
        touchAction: 'none',
      }}
    >
      <canvas
        ref={canvasRef}
        style={{ width: '100%', height: '100%', display: 'block', pointerEvents: 'none' }}
      />
      <div
        className="sf-hud-pill sf-tabular"
        style={{
          position: 'absolute',
          left: 8,
          top: 8,
          borderColor: pMeta.badgeColor,
          fontSize: 11,
          pointerEvents: 'none',
        }}
      >
        <span style={{ color: pMeta.badgeColor, fontWeight: 700 }}>{pMeta.label}</span>
        <span> · {renderRes.sliceIndex + 1}/{renderRes.sliceCount}</span>
        {slabMode !== 'slice' && renderRes.slabVoxelCount > 1 && (
          <span> · {slabMode.toUpperCase()} ({renderRes.slabVoxelCount} sl)</span>
        )}
      </div>
    </div>
  );
};

export const MprViewer: React.FC<MprViewerProps> = ({
  doc,
  activeSlideIndex,
  windowLevel,
  onChangeWindowLevel,
  onExitMpr,
}) => {
  const activeSlide = doc.slides[activeSlideIndex] ?? doc.slides[0];
  const seriesUid = activeSlide?.dicomMeta?.seriesInstanceUid;
  const [restoreTick, setRestoreTick] = useState(0);
  const [restoreProgress, setRestoreProgress] = useState<{ done: number; total: number } | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      releaseMprVolume(doc.id);
    };
  }, [doc.id]);

  const targetSlides = useMemo(
    () => doc.slides.filter((s) => s.dicomMeta && (!seriesUid || s.dicomMeta.seriesInstanceUid === seriesUid)),
    [doc.slides, seriesUid]
  );

  const preflightCompat = useMemo(() => {
    const metaInputs = targetSlides
      .map((s) => (s.dicomMeta ? { meta: s.dicomMeta, pixels: undefined } : null))
      .filter((x): x is { meta: NonNullable<typeof activeSlide.dicomMeta>; pixels: undefined } => Boolean(x));
    return validateSeriesForMpr(metaInputs, { ignoreMissingPixels: true });
  }, [targetSlides]);

  useEffect(() => {
    setRestoreError(null);
    if (!preflightCompat.compatible || !seriesUid) {
      setRestoreProgress(null);
      return;
    }
    const missingKeys: string[] = [];
    for (const s of targetSlides) {
      const m = s.dicomMeta;
      if (!m) continue;
      if (!dicomRuntimeStore.getSlice(doc.id, m.sliceKey) && dicomRuntimeStore.hasSliceSource(doc.id, m.sliceKey)) {
        missingKeys.push(m.sliceKey);
      }
    }
    if (missingKeys.length === 0) {
      setRestoreProgress(null);
      return;
    }

    const ac = new AbortController();
    setRestoreProgress({ done: 0, total: missingKeys.length });
    void dicomRuntimeStore
      .ensureSlices(doc.id, missingKeys, {
        signal: ac.signal,
        concurrency: 4,
        priority: 'high',
        onProgress: (done, total) => {
          if (!ac.signal.aborted) {
            setRestoreProgress({ done, total });
          }
        },
      })
      .then(() => {
        if (!ac.signal.aborted) {
          setRestoreProgress(null);
          setRestoreTick((t) => t + 1);
        }
      })
      .catch((err) => {
        if (ac.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return;
        setRestoreProgress(null);
        setRestoreError(err instanceof Error ? err.message : String(err));
      });

    return () => ac.abort();
  }, [doc.id, seriesUid, preflightCompat.compatible, targetSlides]);

  const seriesData = useMemo(() => {
    void restoreTick;
    if (!preflightCompat.compatible || !seriesUid) {
      return { compat: preflightCompat, volume: null as DicomMprVolume | null, initialZ: 0 };
    }
    const sliceInputs = targetSlides
      .map((s) => {
        const cached = s.dicomMeta ? dicomRuntimeStore.getSlice(doc.id, s.dicomMeta.sliceKey) : null;
        return cached
          ? { meta: cached.meta, pixels: cached.pixels }
          : s.dicomMeta
          ? { meta: s.dicomMeta, pixels: undefined }
          : null;
      })
      .filter((x): x is { meta: NonNullable<typeof activeSlide.dicomMeta>; pixels: undefined } => Boolean(x));

    const compat = validateSeriesForMpr(sliceInputs);
    if (!compat.compatible) {
      return { compat, volume: null as DicomMprVolume | null, initialZ: 0 };
    }

    const volume = getOrBuildMprVolume(doc.id, seriesUid, sliceInputs);
    const idxInSeries = targetSlides.findIndex((s) => s.id === activeSlide?.id);
    return {
      compat,
      volume,
      initialZ: idxInSeries >= 0 ? idxInSeries : Math.floor(volume.dims[2] / 2),
    };
  }, [doc.id, targetSlides, seriesUid, activeSlide?.id, preflightCompat, restoreTick]);

  const [cursor, setCursor] = useState<MprCursor3D>(() =>
    seriesData.volume
      ? {
          x: Math.floor(seriesData.volume.dims[0] / 2),
          y: Math.floor(seriesData.volume.dims[1] / 2),
          z: seriesData.initialZ,
        }
      : { x: 0, y: 0, z: 0 }
  );
  const [slabMode, setSlabMode] = useState<MprSlabMode>('slice');
  const [slabThicknessMm, setSlabThicknessMm] = useState(5);
  const [showCrosshairs, setShowCrosshairs] = useState(true);

  useEffect(() => {
    if (!seriesData.volume) return;
    setCursor({
      x: Math.floor(seriesData.volume.dims[0] / 2),
      y: Math.floor(seriesData.volume.dims[1] / 2),
      z: seriesData.initialZ,
    });
  }, [seriesData.volume, seriesData.initialZ]);

  if (restoreProgress && !seriesData.volume) {
    return (
      <div
        style={{
          flex: 1,
          display: 'grid',
          placeItems: 'center',
          background: 'var(--bg-canvas)',
          padding: 24,
        }}
      >
        <div
          style={{
            maxWidth: 420,
            padding: 20,
            borderRadius: 12,
            border: '1px solid var(--border-subtle)',
            background: 'var(--bg-surface-1)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 14 }}>
            <Box size={16} style={{ color: '#38BDF8' }} />
            <span>Preparing 3D MPR Volume…</span>
          </div>
          <p className="sf-tabular" style={{ fontSize: 12, color: 'var(--text-secondary)', margin: 0 }}>
            Restoring slices from authorized DICOM source ({restoreProgress.done} / {restoreProgress.total})
          </p>
          <div>
            <button type="button" className="sf-btn sf-btn-outline" onClick={onExitMpr}>
              Cancel
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!seriesData.compat.compatible || !seriesData.volume) {
    return (
      <div
        style={{
          flex: 1,
          display: 'grid',
          placeItems: 'center',
          background: 'var(--bg-canvas)',
          padding: 24,
        }}
      >
        <div
          style={{
            maxWidth: 460,
            padding: 20,
            borderRadius: 12,
            border: '1px solid var(--border-subtle)',
            background: 'var(--bg-surface-1)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 14 }}>
            <Box size={16} style={{ color: '#F59E0B' }} />
            <span>2D Fallback — Volumetric MPR Unavailable</span>
          </div>
          <p style={{ fontSize: 12, color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>
            {restoreError || (!seriesData.compat.compatible ? seriesData.compat.reason : 'No active DICOM series found.')}
          </p>
          <div>
            <button type="button" className="sf-btn sf-btn-primary" onClick={onExitMpr}>
              Return to 2D Stack
            </button>
          </div>
        </div>
      </div>
    );
  }

  const vol = seriesData.volume;
  const cursorSample = sampleMprCursorValue(vol, cursor);
  const formattedSampleValue = Number.isInteger(cursorSample.value)
    ? String(cursorSample.value)
    : cursorSample.value.toFixed(1);

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', background: '#020617' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '5px 12px',
          background: 'var(--bg-surface-2)',
          borderBottom: '1px solid var(--border-hairline)',
          fontSize: 11,
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span className="sf-badge sf-badge-primary">
            <Box size={11} /> 3D MPR · {vol.dims[0]}×{vol.dims[1]}×{vol.dims[2]}
          </span>
          <span className="sf-tabular" style={{ color: 'var(--text-secondary)' }}>
            Spacing: {vol.spacingMm[0].toFixed(2)}×{vol.spacingMm[1].toFixed(2)}×{vol.spacingMm[2].toFixed(2)} mm
            {vol.uncalibratedSpacing ? ' (uncalibrated)' : ''}
          </span>
          <span className="sf-tabular" style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
            Cursor ({cursor.x}, {cursor.y}, {cursor.z}) · {formattedSampleValue} {cursorSample.unit}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <div className="sf-segmented">
            {(['slice', 'mip', 'minip', 'avg'] as MprSlabMode[]).map((m) => (
              <button
                key={m}
                type="button"
                className="sf-segmented-btn"
                aria-pressed={slabMode === m}
                onClick={() => setSlabMode(m)}
                style={{ fontSize: 11, padding: '2px 7px', textTransform: 'uppercase' }}
              >
                {m}
              </button>
            ))}
          </div>
          {slabMode !== 'slice' && (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Layers size={11} />
              <span>Slab:</span>
              <input
                type="range"
                min={1}
                max={30}
                value={slabThicknessMm}
                onChange={(e) => setSlabThicknessMm(Number(e.target.value))}
                style={{ width: 68 }}
              />
              <span className="sf-tabular">{slabThicknessMm} mm</span>
            </label>
          )}
          <button
            type="button"
            className="sf-btn"
            aria-pressed={showCrosshairs}
            onClick={() => setShowCrosshairs((v) => !v)}
            style={{
              minHeight: 24,
              padding: '0 8px',
              fontSize: 11,
              border: showCrosshairs ? '1px solid var(--accent-primary)' : '1px solid var(--border-subtle)',
            }}
          >
            <Crosshair size={11} />
            <span>Crosshairs</span>
          </button>
          <button
            type="button"
            className="sf-btn sf-btn-outline"
            onClick={onExitMpr}
            style={{ minHeight: 24, padding: '0 8px', fontSize: 11 }}
          >
            <X size={11} />
            <span>Back to 2D</span>
          </button>
        </div>
      </div>

      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'grid',
          gridTemplateColumns: '1.25fr 1fr',
          gridTemplateRows: '1fr 1fr',
          gap: 2,
          background: 'var(--border-subtle)',
        }}
      >
        <div style={{ gridRow: '1 / 3', minWidth: 0, minHeight: 0 }}>
          <MprPlanePane
            volume={vol}
            plane="axial"
            cursor={cursor}
            windowLevel={windowLevel}
            slabMode={slabMode}
            slabThicknessMm={slabThicknessMm}
            showCrosshairs={showCrosshairs}
            onChangeCursor={setCursor}
            onChangeWindowLevel={onChangeWindowLevel}
          />
        </div>
        <div style={{ minWidth: 0, minHeight: 0 }}>
          <MprPlanePane
            volume={vol}
            plane="coronal"
            cursor={cursor}
            windowLevel={windowLevel}
            slabMode={slabMode}
            slabThicknessMm={slabThicknessMm}
            showCrosshairs={showCrosshairs}
            onChangeCursor={setCursor}
            onChangeWindowLevel={onChangeWindowLevel}
          />
        </div>
        <div style={{ minWidth: 0, minHeight: 0 }}>
          <MprPlanePane
            volume={vol}
            plane="sagittal"
            cursor={cursor}
            windowLevel={windowLevel}
            slabMode={slabMode}
            slabThicknessMm={slabThicknessMm}
            showCrosshairs={showCrosshairs}
            onChangeCursor={setCursor}
            onChangeWindowLevel={onChangeWindowLevel}
          />
        </div>
      </div>
    </div>
  );
};
