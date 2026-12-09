import React from 'react';
import { Box, Eye, EyeOff, Shield, SlidersHorizontal, Download } from 'lucide-react';
import {
  DICOM_WINDOW_PRESETS,
  resolveDicomBurnInWarning,
  type DicomSliceMeta,
  type DicomWindowLevel,
} from '@shared/dicomModel';
import type { SlideFlowDocument } from '@shared/documentModel';
import { computeAutoWindowLevel } from '@engine/dicom/dicomPixelPipeline';
import { dicomRuntimeStore } from '@engine/dicom/dicomPixelPipeline';

interface DicomToolbarStripProps {
  doc: SlideFlowDocument;
  slideIndex: number;
  windowLevel: DicomWindowLevel | null;
  onChangeWindowLevel: (next: DicomWindowLevel) => void;
  privacyMask: boolean;
  onTogglePrivacyMask: () => void;
  onJumpToSlide?: (index: number) => void;
  onExportAnonymized?: () => void;
  mprActive?: boolean;
  onToggleMpr?: () => void;
}

export const DicomToolbarStrip: React.FC<DicomToolbarStripProps> = ({
  doc,
  slideIndex,
  windowLevel,
  onChangeWindowLevel,
  privacyMask,
  onTogglePrivacyMask,
  onJumpToSlide,
  onExportAnonymized,
  mprActive = false,
  onToggleMpr,
}) => {
  const slide = doc.slides[slideIndex];
  const meta: DicomSliceMeta | undefined = slide?.dicomMeta;
  if (doc.sourceFormat !== 'dicom' || !meta) return null;

  const burnInWarning = resolveDicomBurnInWarning(meta);
  const currentInvert = Boolean(windowLevel?.invert);
  const activePresetId = windowLevel?.presetId ?? 'auto';
  const effectiveWw =
    windowLevel && windowLevel.windowWidth > 0
      ? windowLevel.windowWidth
      : meta.defaultWindowWidth && meta.defaultWindowWidth > 0
      ? meta.defaultWindowWidth
      : 400;
  const effectiveWc =
    windowLevel && windowLevel.windowWidth > 0
      ? windowLevel.windowCenter
      : meta.defaultWindowCenter ?? 40;
  const fmtWl = (n: number) =>
    Math.abs(n) >= 10 || Number.isInteger(n) ? String(Math.round(n)) : Number(n.toFixed(3)).toString();

  const handlePresetClick = (presetId: string, ww: number, wc: number) => {
    if (presetId === 'auto' || ww <= 0) {
      const sliceEntry = dicomRuntimeStore.getSlice(doc.id, meta.sliceKey);
      const autoWl = computeAutoWindowLevel(sliceEntry?.pixels, meta);
      onChangeWindowLevel({ ...autoWl, invert: currentInvert, presetId: 'auto' });
      return;
    }
    onChangeWindowLevel({
      windowWidth: ww,
      windowCenter: wc,
      invert: currentInvert,
      presetId,
    });
  };

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '4px 10px',
        background: 'var(--bg-surface-2)',
        borderBottom: '1px solid var(--border-hairline)',
        fontSize: 11,
        gap: 8,
        flexWrap: 'wrap',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <span className="sf-badge sf-badge-primary">
          <SlidersHorizontal size={11} /> {meta.modality || 'DICOM'} · 16-bit W/L
        </span>
        {(doc.dicomSeries?.length ?? 0) > 1 && onJumpToSlide && (
          <select
            className="sf-input"
            aria-label="DICOM Series"
            value={
              doc.dicomSeries?.find(
                (s) => slideIndex >= s.startSlideIndex && slideIndex < s.startSlideIndex + s.sliceCount
              )?.startSlideIndex ?? 0
            }
            onChange={(e) => onJumpToSlide(Number(e.target.value))}
            style={{ width: 'auto', minWidth: 130, height: 24, fontSize: 11, padding: '0 6px' }}
          >
            {doc.dicomSeries!.map((s) => (
              <option key={s.seriesInstanceUid} value={s.startSlideIndex}>
                S{s.seriesNumber}: {s.seriesDescription} ({s.sliceCount})
              </option>
            ))}
          </select>
        )}
        <div style={{ display: 'flex', alignItems: 'center', gap: 3, flexWrap: 'wrap' }}>
          {DICOM_WINDOW_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              className="sf-btn"
              title={p.label}
              aria-pressed={activePresetId === p.id}
              onClick={() => handlePresetClick(p.id, p.windowWidth, p.windowCenter)}
              style={{
                minHeight: 22,
                padding: '1px 7px',
                fontSize: 11,
                border:
                  activePresetId === p.id
                    ? '1px solid var(--accent-primary)'
                    : '1px solid var(--border-subtle)',
                background:
                  activePresetId === p.id ? 'var(--accent-primary-muted, rgba(59,130,246,0.18))' : undefined,
              }}
            >
              {p.shortLabel}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="sf-btn"
          aria-pressed={currentInvert}
          onClick={() =>
            onChangeWindowLevel({
              windowWidth: effectiveWw,
              windowCenter: effectiveWc,
              invert: !currentInvert,
              presetId: windowLevel?.presetId ?? 'custom',
            })
          }
          style={{
            minHeight: 22,
            padding: '1px 7px',
            fontSize: 11,
            border: currentInvert ? '1px solid var(--accent-primary)' : '1px solid var(--border-subtle)',
          }}
        >
          Invert
        </button>
        <span className="sf-tabular" style={{ color: 'var(--text-secondary)', fontSize: 11 }}>
          W:{fmtWl(effectiveWw)} L:{fmtWl(effectiveWc)}
        </span>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        {burnInWarning && (
          <span
            className="sf-badge sf-badge-amber"
            title="Ultrasound / Secondary Capture / Burned-in Flagged files may contain PHI burned into pixels — masking header tags does not erase burned-in image text."
          >
            Burned-in PHI Warning
          </span>
        )}
        <button
          type="button"
          className="sf-btn"
          aria-pressed={privacyMask}
          onClick={onTogglePrivacyMask}
          title={
            privacyMask
              ? 'Patient overlay info is masked (Teaching Mode)'
              : 'Showing DICOM Patient Name / ID / Accession on canvas'
          }
          style={{
            minHeight: 22,
            padding: '1px 7px',
            fontSize: 11,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            border: privacyMask ? '1px solid #10b981' : '1px solid #f59e0b',
          }}
        >
          {privacyMask ? <EyeOff size={11} /> : <Eye size={11} />}
          <span>{privacyMask ? 'PHI Masked' : 'PHI Visible'}</span>
        </button>
        {onToggleMpr && (
          <button
            type="button"
            className="sf-btn"
            aria-pressed={mprActive}
            onClick={onToggleMpr}
            title="Toggle 3D Multi-Planar Reconstruction (Axial / Coronal / Sagittal)"
            style={{
              minHeight: 22,
              padding: '1px 8px',
              fontSize: 11,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              border: mprActive ? '1px solid var(--accent-primary)' : '1px solid var(--border-subtle)',
              background: mprActive ? 'rgba(59,130,246,0.2)' : undefined,
            }}
          >
            <Box size={11} />
            <span>{mprActive ? '2D Stack' : 'MPR 3D'}</span>
          </button>
        )}
        {onExportAnonymized && (
          <button
            type="button"
            className="sf-btn"
            onClick={onExportAnonymized}
            title="Export a header-scrubbed copy (.dcm) for teaching"
            style={{
              minHeight: 22,
              padding: '1px 8px',
              fontSize: 11,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              border: '1px solid var(--border-subtle)',
            }}
          >
            <Shield size={11} />
            <Download size={11} />
            <span>Export Anon .dcm</span>
          </button>
        )}
      </div>
    </div>
  );
};
