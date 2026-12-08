import type { DicomSeriesSummary, DicomSliceMeta } from '@shared/dicomModel';
import type { SlideFlowDocument, SlideModel, SlideSection } from '@shared/documentModel';
import { createBlankDocument, makeId } from '@engine/document/documentFactory';
import { parseDicomPart10, type ParsedDicomFrame } from './dicomParser';
import { dicomRuntimeStore, DicomSliceStore } from './dicomPixelPipeline';

function computeNormalDotDistance(meta: DicomSliceMeta): number | null {
  const ipp = meta.imagePositionPatient;
  const iop = meta.imageOrientationPatient;
  if (!ipp) return null;
  if (iop) {
    // Row cosines r = (iop[0..2]), Column cosines c = (iop[3..5]), slice normal n = r x c
    const nx = iop[1] * iop[5] - iop[2] * iop[4];
    const ny = iop[2] * iop[3] - iop[0] * iop[5];
    const nz = iop[0] * iop[4] - iop[1] * iop[3];
    const mag = Math.hypot(nx, ny, nz);
    if (mag > 1e-6) {
      return (ipp[0] * nx + ipp[1] * ny + ipp[2] * nz) / mag;
    }
  }
  return ipp[2];
}

export function sortDicomSlicesInPatientSpace<T extends { meta: DicomSliceMeta }>(entries: T[]): T[] {
  const bySeries = new Map<string, T[]>();
  for (const entry of entries) {
    const key = entry.meta.seriesInstanceUid || 'series_default';
    const arr = bySeries.get(key) ?? [];
    arr.push(entry);
    bySeries.set(key, arr);
  }

  const seriesGroups = Array.from(bySeries.values()).sort((a, b) => {
    const ma = a[0].meta;
    const mb = b[0].meta;
    if (ma.seriesNumber !== mb.seriesNumber) return ma.seriesNumber - mb.seriesNumber;
    return ma.seriesDescription.localeCompare(mb.seriesDescription);
  });

  const sortedAll: T[] = [];
  for (const group of seriesGroups) {
    group.sort((a, b) => {
      const ma = a.meta;
      const mb = b.meta;
      const na = computeNormalDotDistance(ma);
      const nb = computeNormalDotDistance(mb);
      if (na !== null && nb !== null && Math.abs(na - nb) > 1e-4) {
        return na - nb;
      }
      if (
        ma.sliceLocation !== undefined &&
        mb.sliceLocation !== undefined &&
        Math.abs(ma.sliceLocation - mb.sliceLocation) > 1e-4
      ) {
        return ma.sliceLocation - mb.sliceLocation;
      }
      if (ma.instanceNumber !== mb.instanceNumber) {
        return ma.instanceNumber - mb.instanceNumber;
      }
      if (ma.frameIndex !== mb.frameIndex) {
        return ma.frameIndex - mb.frameIndex;
      }
      return ma.fileName.localeCompare(mb.fileName);
    });
    sortedAll.push(...group);
  }
  return sortedAll;
}

export function loadDicomFilesIntoDocument(
  files: Array<{ fileName: string; bytes: Uint8Array }>,
  options: {
    title?: string;
    filePath?: string;
    store?: DicomSliceStore;
  } = {}
): SlideFlowDocument {
  const allFrames: ParsedDicomFrame[] = [];
  const rawFiles: Array<{ fileName: string; bytes: Uint8Array }> = [];
  const parseWarnings: SlideFlowDocument['warnings'] = [];

  for (const f of files) {
    try {
      const parsed = parseDicomPart10(f.bytes, { fileName: f.fileName });
      if (parsed.unsupportedCodecReason) {
        parseWarnings.push({
          code: 'DICOM_UNSUPPORTED_CODEC',
          severity: 'warning',
          message: `${f.fileName}: ${parsed.unsupportedCodecReason}`,
        });
      }
      allFrames.push(...parsed.frames);
      rawFiles.push({ fileName: f.fileName, bytes: f.bytes });
    } catch (err) {
      parseWarnings.push({
        code: 'DICOM_PARSE_SKIPPED',
        severity: 'warning',
        message: `${f.fileName}: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  if (allFrames.length === 0) {
    throw new Error(
      parseWarnings[0]?.message || 'No valid DICOM image instances were found in the selected source.'
    );
  }

  const sortedFrames = sortDicomSlicesInPatientSpace(allFrames);
  const firstMeta = sortedFrames[0].meta;
  const fallbackTitle =
    options.title ||
    firstMeta.studyDescription ||
    firstMeta.seriesDescription ||
    firstMeta.fileName.replace(/\.[^.]+$/, '') ||
    'DICOM Series';

  const doc = createBlankDocument(fallbackTitle);
  doc.sourceFormat = 'dicom';
  doc.readOnlySource = true;
  doc.filePath = options.filePath;
  doc.dirty = false;
  doc.slideWidth = 960;
  doc.slideHeight = Math.max(
    360,
    Math.min(960, Math.round((960 * firstMeta.rows) / Math.max(1, firstMeta.columns)))
  );
  doc.warnings = parseWarnings;

  const store = options.store ?? dicomRuntimeStore;
  store.registerDocumentSlices(doc.id, sortedFrames, rawFiles);

  const sections: SlideSection[] = [];
  const seriesSummaries: DicomSeriesSummary[] = [];
  const seriesToSectionId = new Map<string, string>();
  const slides: SlideModel[] = [];

  sortedFrames.forEach((frame, index) => {
    const m = frame.meta;
    let secId = seriesToSectionId.get(m.seriesInstanceUid);
    if (!secId) {
      secId = makeId('sec');
      seriesToSectionId.set(m.seriesInstanceUid, secId);
      const secName = `${m.modality || 'DICOM'} · ${m.seriesDescription || `Series ${m.seriesNumber}`}`;
      sections.push({ id: secId, name: secName });
      seriesSummaries.push({
        seriesInstanceUid: m.seriesInstanceUid,
        seriesNumber: m.seriesNumber,
        seriesDescription: m.seriesDescription,
        modality: m.modality,
        sliceCount: 0,
        startSlideIndex: index,
      });
    }
    const summary = seriesSummaries.find((s) => s.seriesInstanceUid === m.seriesInstanceUid);
    if (summary) summary.sliceCount += 1;

    slides.push({
      id: makeId('dcm_slide'),
      index,
      title: `${m.seriesDescription || m.modality} · Im ${m.instanceNumber}${
        m.totalFramesInInstance > 1 ? ` (F${m.frameIndex + 1})` : ''
      }`,
      layout: 'blank',
      hidden: false,
      sectionId: secId,
      background: { type: 'solid', color: '#020617', opacity: 1 },
      elements: [],
      notes: '',
      animationsCount: 0,
      dicomMeta: m,
    });
  });

  doc.slides = slides;
  doc.sections = sections;
  doc.dicomSeries = seriesSummaries;
  return doc;
}
