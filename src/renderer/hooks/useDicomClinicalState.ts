import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';
import {
  createDefaultTeachingCase,
  type TeachingCaseData,
} from '@shared/clinicalTools';
import {
  getEffectivePixelSpacing,
  type DicomWindowLevel,
} from '@shared/dicomModel';
import type { SlideFlowDocument, SlideModel } from '@shared/documentModel';
import type { AnnotationToolSettings } from '@engine/annotations/annotationEngine';
import { scrubDicomMetadataBytes } from '@engine/dicom/dicomParser';
import { computeAutoWindowLevel, dicomRuntimeStore } from '@engine/dicom/dicomPixelPipeline';
import { releaseMprVolume } from '@engine/dicom/mprVolume';
import { uint8ArrayToBase64 } from '@engine/parser/documentLoader';
import { releaseAllPdfBundles, releasePdfBundle } from '@engine/parser/pdfParser';
import { sharedThumbnailService } from '@engine/renderer/thumbnailCache';

interface UseDicomClinicalStateParams {
  activeDoc: SlideFlowDocument;
  activeSlide: SlideModel;
  setAnnotationSettings: React.Dispatch<React.SetStateAction<AnnotationToolSettings>>;
  showToast: (msg: string, durationMs?: number) => void;
}

export function releaseDocRuntimeResources(doc: Pick<SlideFlowDocument, 'id' | 'sourceFormat'>): void {
  sharedThumbnailService.invalidateDoc(doc.id);
  if (doc.sourceFormat === 'pdf') {
    void releasePdfBundle(doc.id);
  }
  if (doc.sourceFormat === 'dicom') {
    dicomRuntimeStore.releaseDocument(doc.id);
    releaseMprVolume(doc.id);
  }
}

export function releaseAllDocRuntimeResources(
  docs: Array<Pick<SlideFlowDocument, 'id' | 'sourceFormat'>>
): void {
  sharedThumbnailService.clear();
  for (const d of docs) {
    if (d.sourceFormat === 'dicom') {
      dicomRuntimeStore.releaseDocument(d.id);
      releaseMprVolume(d.id);
    }
  }
  void releaseAllPdfBundles({ force: true });
}

export function useDicomClinicalState({
  activeDoc,
  activeSlide,
  setAnnotationSettings,
  showToast,
}: UseDicomClinicalStateParams) {
  const [dicomWindowLevel, setDicomWindowLevel] = useState<DicomWindowLevel | null>(null);
  const [dicomPrivacyMask, setDicomPrivacyMask] = useState(true);
  const [calibrationsBySlide, setCalibrationsBySlide] = useState<Record<string, number>>({});
  const [teachingCaseOpen, setTeachingCaseOpen] = useState(false);
  const [teachingCase, setTeachingCase] = useState<TeachingCaseData>(() => createDefaultTeachingCase());
  const [mprOpen, setMprOpen] = useState(false);

  const dicomWindowLevelRef = useRef(dicomWindowLevel);
  dicomWindowLevelRef.current = dicomWindowLevel;
  const dicomPrivacyMaskRef = useRef(dicomPrivacyMask);
  dicomPrivacyMaskRef.current = dicomPrivacyMask;
  const calibrationsBySlideRef = useRef(calibrationsBySlide);
  calibrationsBySlideRef.current = calibrationsBySlide;
  const teachingCaseRef = useRef(teachingCase);
  teachingCaseRef.current = teachingCase;

  useEffect(() => {
    const firstSlice = activeDoc.slides[0];
    if (activeDoc.sourceFormat === 'dicom' && firstSlice?.dicomMeta) {
      const firstMeta = firstSlice.dicomMeta;
      const entry = dicomRuntimeStore.getSlice(activeDoc.id, firstMeta.sliceKey);
      if (entry?.pixels || !dicomRuntimeStore.hasSliceSource(activeDoc.id, firstMeta.sliceKey)) {
        setDicomWindowLevel(computeAutoWindowLevel(entry?.pixels, firstMeta));
        return;
      }
      setDicomWindowLevel(computeAutoWindowLevel(undefined, firstMeta));
      const ac = new AbortController();
      void dicomRuntimeStore
        .ensureSlice(activeDoc.id, firstMeta.sliceKey, { priority: 'high', signal: ac.signal })
        .then((restored) => {
          if (!ac.signal.aborted && restored?.pixels) {
            setDicomWindowLevel((prev) =>
              prev && prev.presetId && prev.presetId !== 'auto'
                ? prev
                : {
                    ...computeAutoWindowLevel(restored.pixels, restored.meta),
                    invert: Boolean(prev?.invert),
                  }
            );
          }
        })
        .catch(() => {});
      return () => ac.abort();
    } else {
      setDicomWindowLevel(null);
      setMprOpen(false);
    }
  }, [activeDoc.id, activeDoc.sourceFormat, activeDoc.slides]);

  useEffect(() => {
    const savedPerSlide = calibrationsBySlide[activeSlide.id];
    if (savedPerSlide && savedPerSlide > 0) {
      setAnnotationSettings((prev) =>
        prev.mmPerPt === savedPerSlide ? prev : { ...prev, mmPerPt: savedPerSlide }
      );
      return;
    }
    const sp = getEffectivePixelSpacing(activeSlide.dicomMeta);
    if (activeDoc.sourceFormat === 'dicom' && sp && activeSlide.dicomMeta) {
      const nextMmPerPt = (sp[1] * activeSlide.dicomMeta.columns) / Math.max(1, activeDoc.slideWidth);
      setCalibrationsBySlide((prev) =>
        prev[activeSlide.id] === nextMmPerPt ? prev : { ...prev, [activeSlide.id]: nextMmPerPt }
      );
      setAnnotationSettings((prev) =>
        prev.mmPerPt === nextMmPerPt ? prev : { ...prev, mmPerPt: nextMmPerPt }
      );
    } else {
      setAnnotationSettings((prev) => (prev.mmPerPt === null ? prev : { ...prev, mmPerPt: null }));
    }
  }, [
    activeDoc.id,
    activeDoc.sourceFormat,
    activeDoc.slideWidth,
    activeSlide.id,
    activeSlide.dicomMeta,
    calibrationsBySlide,
    setAnnotationSettings,
  ]);

  const handleExportAnonymizedDicom = useCallback(async () => {
    if (!window.slideflow || activeDoc.sourceFormat !== 'dicom' || !activeSlide.dicomMeta) {
      return;
    }
    let raw: Uint8Array | null = null;
    try {
      raw = await dicomRuntimeStore.getOrLoadRawFileBytes(activeDoc.id, activeSlide.dicomMeta.fileName);
    } catch {
      raw = null;
    }
    if (!raw) {
      showToast('Original DICOM bytes unavailable for header scrubbing.');
      return;
    }
    let scrubbed: ReturnType<typeof scrubDicomMetadataBytes>;
    try {
      scrubbed = scrubDicomMetadataBytes(raw);
    } catch (err) {
      showToast(
        `Cannot export anonymized DICOM: ${err instanceof Error ? err.message : String(err)}`,
        5500
      );
      return;
    }
    const { bytes, scrubbedTags, burnedInWarning } = scrubbed;
    const baseName = activeSlide.dicomMeta.fileName.split(/[/\\]/).pop() || 'slice.dcm';
    const outName = baseName.toLowerCase().endsWith('.dcm') ? `anon_${baseName}` : `anon_${baseName}.dcm`;
    const saved = await window.slideflow.saveFileDialog({
      defaultPath: outName,
      base64: uint8ArrayToBase64(bytes),
      filters: [{ name: 'DICOM Medical Image', extensions: ['dcm'] }],
    });
    if (saved) {
      showToast(
        burnedInWarning
          ? `Exported ${saved.fileName} (${scrubbedTags.length} PHI tags scrubbed). Warning: US/SC/Burned-in images may still have text inside pixels!`
          : `Exported anonymized DICOM "${saved.fileName}" (${scrubbedTags.length} header PHI tag(s) scrubbed).`,
        burnedInWarning ? 7500 : 4500
      );
    }
  }, [activeDoc.id, activeDoc.sourceFormat, activeSlide.dicomMeta, showToast]);

  return {
    dicomWindowLevel,
    setDicomWindowLevel,
    dicomWindowLevelRef,
    dicomPrivacyMask,
    setDicomPrivacyMask,
    dicomPrivacyMaskRef,
    calibrationsBySlide,
    setCalibrationsBySlide,
    calibrationsBySlideRef,
    teachingCaseOpen,
    setTeachingCaseOpen,
    teachingCase,
    setTeachingCase,
    teachingCaseRef,
    mprOpen,
    setMprOpen,
    handleExportAnonymizedDicom,
  };
}
